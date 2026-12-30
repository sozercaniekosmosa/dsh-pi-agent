/**
 * PiAgent — the `Agent` DSH drives while the Pi child process owns the loop.
 *
 * Pi streams events over the RPC protocol (see `rpc-client.ts`); this class
 * translates them into the durable DSH session log (`turn/*`, `step/*`,
 * `user/message`, `assistant/message`, `tool/call`, `tool/result`) and into
 * the live agent events the frontend renders (`agent/status`,
 * `agent/assistant-stream`, `agent/inbox/*`).
 *
 * DSH 0.4 Agent contract notes:
 *  - an assistant settlement embeds its exact provider stream
 *    (`AssistantStreamRecord[]`); incremental output is published live through
 *    `agent/assistant-stream` frames instead of durable `assistant/chunk`
 *    events;
 *  - the agent owns an `Inbox` (durable `agent/inbox/spliced` splices) and a
 *    `Model` facade, both driver-provided;
 *  - the agent's scope key is the agent object itself.
 */

import type { Context } from '@deepseek-ai/cordis'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import {
  agentEvents,
  type Agent,
  type AgentEventDispatch,
  type AgentOptions,
  type AgentStatus,
  type Inbox as InboxContract,
  type InboxState,
  type InboxTarget,
  type Model,
  type ModelSelection,
  type CancelOptions,
  type AssistantStreamFrame,
} from '@deepseek-ai/dsh-agent'
import {
  AssistantStreamAccumulator,
  LlmAttemptId,
  ToolCallId,
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  type AssistantStreamRecord,
  type ContentBlock,
  type MessageId,
  type StreamChunk,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import type {
  AgentCancelCause,
  Session,
  SessionId,
  SessionSeq,
  TurnEndReason,
} from '@deepseek-ai/dsh-session'
import { PiRpcClient, type PiEvent, type PiImageContent } from './rpc-client.ts'

export interface PiAgentOptions {
  /** Base context whose dependency API the agent's own scope inherits. */
  ctx: Context
  session: Session
  agentOptions: AgentOptions
  rpc: PiRpcClient
  /** Working directory reported on the session header. */
  cwd: string
  /** Diagnostics sink for image resolution and protocol notices. */
  logger?: (line: string) => void
}

/** One pending-message list plus its durable splice bookkeeping. */
interface InboxLocation {
  target: InboxTarget
  index: number
}

/**
 * Driver-owned inbox for the Pi loop.
 *
 * `dsh-agent` exposes no reusable Inbox implementation — the durable
 * one lives in `dsh-agent-loop` and is not exported. This is the same protocol
 * the default loop speaks: every mutation is a durable
 * `agent/inbox/spliced` event (so the `inbox` session projection and the
 * frontend's pending-message view stay correct) mirrored into local state.
 */
class PiInbox implements InboxContract {
  private state: { 'next-turn': UserMessage[]; 'next-step': UserMessage[] } = {
    'next-turn': [],
    'next-step': [],
  }

  constructor(
    private readonly session: Session,
    private readonly dispatch: AgentEventDispatch,
  ) {}

  get nextTurn(): readonly UserMessage[] {
    return this.state['next-turn']
  }

  get nextStep(): readonly UserMessage[] {
    return this.state['next-step']
  }

  clear(): void {
    this.splice('next-step', 0, this.nextStep.length, [])
    this.splice('next-turn', 0, this.nextTurn.length, [])
  }

  append(target: InboxTarget, message: UserMessage): void {
    this.splice(target, this.state[target].length, 0, [message])
  }

  prepend(target: InboxTarget, message: UserMessage): void {
    this.splice(target, 0, 0, [message])
  }

  replace(messageId: MessageId, newMessage: UserMessage): boolean {
    const location = this.locate(messageId)
    if (location === undefined) return false
    this.splice(location.target, location.index, 1, [newMessage])
    return true
  }

  remove(messageId: MessageId): boolean {
    const location = this.locate(messageId)
    if (location === undefined) return false
    this.splice(location.target, location.index, 1, [])
    return true
  }

  splice(target: InboxTarget, start: number, deleteCount: number, inserted: UserMessage[]): UserMessage[] {
    return this.mutate(target, start, deleteCount, inserted, true)
  }

  /**
   * Remove and return the batch one step proposes: pending next-step input
   * followed by the queued turn. Claiming never reports the messages as
   * discarded — they are entering a turn, which the `claimed` event announces.
   */
  claim(target: InboxTarget, turn: number): UserMessage[] {
    const claimed = this.mutate('next-step', 0, this.nextStep.length, [], false)
    if (target === 'next-turn') claimed.push(...this.mutate('next-turn', 0, 1, [], false))
    for (const message of claimed) this.dispatch.emit('agent/inbox/claimed', { message, turn })
    return claimed
  }

  private locate(messageId: MessageId): InboxLocation | undefined {
    for (const target of ['next-turn', 'next-step'] as const) {
      const index = this.state[target].findIndex((message) => message.id === messageId)
      if (index >= 0) return { target, index }
    }
    return undefined
  }

  private mutate(
    target: InboxTarget,
    start: number,
    deleteCount: number,
    inserted: UserMessage[],
    discardRemoved: boolean,
  ): UserMessage[] {
    const inbox = this.state[target]
    const offset = Number.isNaN(Math.trunc(start)) ? 0 : Math.trunc(start)
    const actualStart = offset < 0 ? Math.max(inbox.length + offset, 0) : Math.min(offset, inbox.length)
    const truncatedDelete = Number.isNaN(Math.trunc(deleteCount)) ? 0 : Math.trunc(deleteCount)
    const actualDeleteCount = Math.min(Math.max(truncatedDelete, 0), inbox.length - actualStart)
    if (actualDeleteCount === 0 && inserted.length === 0) return []

    const candidate = inbox.toSpliced(actualStart, actualDeleteCount, ...inserted)
    const ids = new Set<string>()
    for (const message of target === 'next-turn' ? [...candidate, ...this.state['next-step']] : [...this.state['next-turn'], ...candidate]) {
      if (ids.has(message.id)) throw new Error(`message "${message.id}" is already pending`)
      ids.add(message.id)
    }

    const splice = {
      target,
      start: actualStart,
      ...actualDeleteCount === 0 ? {} : { removedCount: actualDeleteCount },
      inserted,
      ...discardRemoved && actualDeleteCount > 0 ? { outcome: 'canceled' as const } : {},
    }
    const removed = inbox.slice(actualStart, actualStart + actualDeleteCount)
    // The agent may accept input before it is published into the store (the
    // factory's setup window); an unannounced session rejects appends, and the
    // queue still has to work, so the durable record is best-effort here.
    try {
      this.session.append('agent/inbox/spliced', splice)
    } catch {
      /* not published yet (or persistence refused the splice) — keep in memory */
    }
    this.state = target === 'next-turn'
      ? { 'next-turn': candidate, 'next-step': this.state['next-step'] }
      : { 'next-turn': this.state['next-turn'], 'next-step': candidate }

    if (discardRemoved) {
      for (const message of removed) this.dispatch.emit('agent/inbox/discarded', { message })
    }
    for (const message of inserted) this.dispatch.emit('agent/inbox/inserted', { message })
    return removed
  }
}

/** Extract the text payload of a DSH UserMessage for the Pi prompt command. */
/**
 * Highest durable turn number already committed to the session log. DSH v4
 * validates that every resumed `turn/start` opens the next sequential turn, so
 * a new driver instance (a fresh Pi factory resume after a mode switch or a
 * process restart) must continue after this value instead of restarting at 1.
 */
function lastRecordedTurn(session: Session): number {
  let last = 0
  for (const event of session.snapshotEvents()) {
    if (event.type !== 'turn/start') continue
    const turn = event.data.turn
    if (Number.isSafeInteger(turn) && turn > last) last = turn
  }
  return last
}

function extractDshText(message: UserMessage): string {
  return message.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
}

/** A leading DSH slash command: optional whitespace, `/name`, then a boundary. */
const LEADING_SLASH_COMMAND = /^(\s*)\/([^\s/]+)(?=\s|$)/

/**
 * Rewrite a leading DSH slash command `/name` into Pi's `/skill:name` when
 * `name` is a loaded Pi skill. Everything else (leading whitespace, arguments,
 * unknown commands, paths, fractions, commands in the middle of the text) is
 * left untouched.
 */
export function rewriteLeadingSkillCommand(
  text: string,
  skills: ReadonlySet<string> | undefined,
): string {
  if (skills === undefined || skills.size === 0) return text
  const match = LEADING_SLASH_COMMAND.exec(text)
  if (match === null) return text
  const name = match[2] ?? ''
  if (!skills.has(name)) return text
  return `${match[1] ?? ''}/skill:${name}${text.slice(match[0].length)}`
}

/** Command entry returned by Pi's `get_commands` RPC. */
interface PiCommandInfo {
  readonly name?: unknown
  readonly source?: unknown
}

/** One durable image block of a DSH message (bytes live in the attachment service). */
type ImageBlock = Extract<ContentBlock, { type: 'image' }>

/**
 * Structural view of the mounted attachment service (`ctx.attachments`).
 * `@deepseek-ai/dsh-attachment` is not a peer dependency of this plugin, so the
 * service is reached through `ctx.get('attachments')` and consumed structurally.
 */
interface AttachmentReader {
  readImage(ref: ImageBlock['attachment']): Promise<{
    data: Uint8Array
    ref: ImageBlock['attachment']
  }>
}

/**
 * Locate the attachment service on a context, tolerating hosts that do not
 * mount one (a Pi-only deployment, or a store that only persists refs).
 * @returns the reader, or undefined when the service is not reachable.
 */
function attachmentService(ctx: Context): AttachmentReader | undefined {
  try {
    const read = (ctx as unknown as { get(name: string): unknown }).get('attachments')
    return read === undefined || read === null ? undefined : (read as AttachmentReader)
  } catch {
    return undefined
  }
}

/**
 * Resolve the image blocks of one message into Pi `ImageContent` parts.
 *
 * DSH stores an attached image as `{ type: 'image', attachment: … }`, a durable
 * reference whose bytes live in the attachment service; Pi's RPC surface wants
 * base64 payloads. Blocks marked `offloaded` keep DSH's own request-limit
 * decision (text placeholder only), a ref that cannot be read is logged and
 * skipped so text still reaches the child, and order is preserved.
 */
async function resolveImages(
  ctx: Context,
  message: UserMessage,
  logger?: (line: string) => void,
): Promise<PiImageContent[]> {
  const content = Array.isArray(message.content) ? message.content : []
  if (!content.some((block) => block.type === 'image')) return []
  const attachments = attachmentService(ctx)
  if (attachments === undefined) {
    logger?.('[pi] image blocks skipped: attachment service is not mounted')
    return []
  }
  const images: PiImageContent[] = []
  for (const block of content) {
    if (block.type !== 'image' || block.offloaded === true) continue
    const ref = block.attachment
    if (ref === undefined) continue
    try {
      const stored = await attachments.readImage(ref)
      images.push({
        type: 'image',
        data: Buffer.from(stored.data).toString('base64'),
        mimeType: stored.ref?.mediaType ?? ref.mediaType ?? 'image/png',
      })
    } catch (error: unknown) {
      logger?.(`[pi] image ${String(ref.attachmentId)} skipped: ${String(error)}`)
    }
  }
  return images
}

/**
 * One Pi run folded into a compact durable stream plus the live frames the
 * frontend renders while the run is in flight.
 */
class PiStreamAttempt {
  private readonly accumulator = new AssistantStreamAccumulator()
  private index = 0
  private terminal = false
  readonly attemptId: LlmAttemptId

  constructor(
    private readonly counter: number,
    private readonly nextRevision: () => number,
    private readonly turn: number,
    private readonly step: number,
    private readonly emit: (frame: AssistantStreamFrame) => void,
  ) {
    this.attemptId = LlmAttemptId(`pi:${String(counter)}`)
  }

  start(): void {
    this.emit({
      type: 'start',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      turn: this.turn,
      step: this.step,
    })
  }

  push(chunk: StreamChunk): void {
    const timed = this.accumulator.push({ time: Date.now(), chunk })
    this.emit({
      type: 'chunk',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index++,
      time: timed.time,
      chunk: timed.chunk,
    })
  }

  settle(eventType: 'assistant/message' | 'assistant/attempt', append: () => SessionSeq): void {
    let seq: SessionSeq
    try {
      seq = append()
    } catch (error: unknown) {
      this.abandon()
      throw error
    }
    this.terminal = true
    this.emit({
      type: 'end',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index,
      outcome: { kind: 'committed', eventType, seq },
    })
  }

  abandon(): void {
    if (this.terminal) return
    this.terminal = true
    this.emit({
      type: 'end',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index,
      outcome: { kind: 'abandoned' },
    })
  }

  get stream(): AssistantStreamRecord[] {
    return [...this.accumulator.snapshot()]
  }
}

export class PiAgent implements Agent {
  readonly id: SessionId
  readonly options: AgentOptions
  readonly session: Session
  readonly inbox: PiInbox
  readonly ctx: Context
  readonly model: Model

  private readonly rpc: PiRpcClient
  private readonly cwd: string
  private readonly scope: Scope
  private readonly dispatch: AgentEventDispatch
  private readonly disposeScope: () => Promise<void> | void
  private readonly unwatch: () => void

  private _status: AgentStatus = 'idle'
  private driver: Promise<void> | null = null
  private maintenance: Promise<unknown> | null = null
  private maintenanceAbort: AbortController | null = null
  private turn = 0
  private step = 0
  private stepOpen = false
  private firstAssistant = true
  private aborted = false
  private settleResolvers: (() => void)[] = []
  private readonly toolCallSeqs = new Map<string, SessionSeq>()
  /** Tool calls advertised by the committed assistant message but not yet resolved. */
  private readonly pendingToolCalls = new Map<string, { turn: number; step: number; callSeq?: SessionSeq }>()
  private currentProvider = ''
  private currentModel = ''
  private selection: Readonly<ModelSelection> | undefined
  private attemptCounter = 0
  private streamRevision = 0
  private attempt: PiStreamAttempt | null = null
  private disposed = false
  private wakeRequested = false
  private skillCommands: ReadonlySet<string> | null = null
  private skillCommandsLoading: Promise<ReadonlySet<string> | undefined> | undefined
  private readonly logger?: (line: string) => void

  constructor(options: PiAgentOptions) {
    this.rpc = options.rpc
    this.cwd = options.cwd
    this.logger = options.logger
    this.id = options.session.id
    this.options = options.agentOptions
    this.session = options.session
    this.turn = lastRecordedTurn(options.session)
    // Agent contract: each Agent owns a scope keyed by ITSELF, and its ctx
    // shadows the inherited dependency API with agent-local registrations.
    this.scope = createScope(options.ctx, this)
    this.ctx = this.scope.ctx
    this.disposeScope = () => void this.scope.dispose()
    this.dispatch = agentEvents(options.ctx, this)
    this.inbox = new PiInbox(this.session, this.dispatch)
    if (this.options.provider !== undefined && this.options.model !== undefined) {
      this.selection = { provider: this.options.provider, model: this.options.model }
    }
    this.model = {
      current: () => this.selection,
      select: (selection: Readonly<ModelSelection>) => {
        this.selection = { ...selection }
        void this.rpc
          .send({ type: 'set_model', provider: selection.provider, modelId: selection.model })
          .catch(() => undefined)
      },
    }
    this.unwatch = this.rpc.onEvent((event) => this.onPiEvent(event))
  }

  get status(): AgentStatus {
    return this._status
  }

  private setStatus(status: AgentStatus): void {
    if (this._status === status) return
    this._status = status
    this.dispatch.emit('agent/status', { status })
  }

  // ---- Agent interface: message intake ----

  send(message: UserMessage, target: InboxTarget, wakeup: boolean): void {
    this.inbox.append(target, message)
    if (wakeup) this.drive(target === 'next-step')
  }

  followup(message: UserMessage): void {
    this.inbox.append('next-turn', message)
    void this.drive()
  }

  steer(message: UserMessage): void {
    this.inbox.append('next-step', message)
    // Pi supports interrupting a live run with its `steer` command; when idle
    // the next prompt carries the message.
    if (this.rpc.running && this._status === 'running') {
      void this.steerPi(message)
    } else {
      this.drive(true)
    }
  }

  /** Forward one live-run steering message, images included. */
  private async steerPi(message: UserMessage): Promise<void> {
    const images = await resolveImages(this.ctx, message, this.logger)
    const text = await this.preparePromptText(extractDshText(message))
    await this.rpc
      .send({
        type: 'steer',
        message: text,
        ...(images.length === 0 ? {} : { images }),
      })
      .catch(() => undefined)
  }

  /**
   * Translate a leading DSH skill command `/name` to Pi's `/skill:name`.
   * Only names reported by Pi's `get_commands` (`source === 'skill'`) are
   * eligible. The successful response is cached; failures are not cached and
   * leave the text unchanged.
   */
  private async preparePromptText(text: string): Promise<string> {
    if (LEADING_SLASH_COMMAND.exec(text) === null) return text
    const skills = await this.loadSkillCommands()
    return rewriteLeadingSkillCommand(text, skills)
  }

  private async loadSkillCommands(): Promise<ReadonlySet<string> | undefined> {
    if (this.skillCommands !== null) return this.skillCommands
    if (this.skillCommandsLoading !== undefined) return this.skillCommandsLoading
    const loading = this.fetchSkillCommands()
    this.skillCommandsLoading = loading
    try {
      return await loading
    } finally {
      if (this.skillCommandsLoading === loading) this.skillCommandsLoading = undefined
    }
  }

  private async fetchSkillCommands(): Promise<ReadonlySet<string> | undefined> {
    try {
      const response = await this.rpc.send({ type: 'get_commands' })
      if (!response.success) return undefined
      const data = response.data as { commands?: unknown } | undefined
      if (data === undefined || data === null || !Array.isArray(data.commands)) return undefined
      const skillNames = new Set<string>()
      for (const entry of data.commands as PiCommandInfo[]) {
        if (entry === null || typeof entry !== 'object') continue
        if (entry.source !== 'skill' || typeof entry.name !== 'string') continue
        if (!entry.name.startsWith('skill:')) continue
        const name = entry.name.slice('skill:'.length)
        if (name !== '') skillNames.add(name)
      }
      this.skillCommands = skillNames
      return skillNames
    } catch {
      return undefined
    }
  }

  inject(message: UserMessage): void {
    this.inbox.append('next-step', message)
  }

  /**
   * DSH 0.4: wake the driver for input already placed in the inbox without
   * inserting a new message. A wake can open a turn for queued next-turn input
   * or, as the native loop does, for injected next-step context waiting alone.
   */
  wake(): void {
    if (this.inbox.nextTurn.length > 0 || this.inbox.nextStep.length > 0) this.drive(true)
  }

  cancel(cause: AgentCancelCause, options?: CancelOptions): void {
    if (!options?.keepInbox) {
      this.inbox.clear()
      this.wakeRequested = false
    }
    if (this.driver !== null) {
      this.aborted = true
      // Pi has one process-wide abort; the DSH cause is not carried across the
      // process boundary (the turn/end event records it instead).
      void this.rpc.abort().catch(() => undefined)
    }
    this.maintenanceAbort?.abort(cause)
  }

  whenIdle(): Promise<void> {
    return (async () => {
      for (;;) {
        const maintenance = this.maintenance
        if (maintenance !== null) {
          await maintenance.then(() => undefined, () => undefined)
          continue
        }
        const current = this.driver
        if (current === null) return
        await current.then(() => undefined, () => undefined)
      }
    })()
  }

  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.driver !== null || this.maintenance !== null) {
      throw new Error(`agent "${String(this.id)}" already has active work`)
    }
    const controller = new AbortController()
    this.maintenanceAbort = controller
    let settle!: (outcome: { value: T } | { failure: unknown }) => void
    const result = new Promise<T>((resolve, reject) => {
      settle = (outcome) => {
        if ('failure' in outcome) reject(outcome.failure)
        else resolve(outcome.value)
      }
    })
    this.maintenance = result
    void (async () => {
      try {
        settle({ value: await task(controller.signal) })
      } catch (error: unknown) {
        settle({ failure: error })
      } finally {
        if (this.maintenanceAbort === controller) this.maintenanceAbort = null
        this.maintenance = null
        if (!this.disposed && this.wakeRequested) {
          this.wakeRequested = false
          this.drive(true)
        }
      }
    })()
    return result
  }

  // ---- Driver ----

  private drive(allowNextStepOnly = false): void {
    if (this.disposed) return
    if (this.maintenance !== null) {
      this.wakeRequested = true
      return
    }
    if (this.driver !== null) {
      // A wake/steer submitted behind an aborting turn (or an explicit wake
      // while running) must survive until the driver reaches quiescence.
      if (allowNextStepOnly || this.aborted) this.wakeRequested = true
      return
    }
    this.driver = this.runDriver(allowNextStepOnly).finally(() => {
      this.driver = null
      const restart = this.wakeRequested && !this.disposed
        && (this.inbox.nextTurn.length > 0 || this.inbox.nextStep.length > 0)
      this.wakeRequested = false
      if (restart) {
        this.drive(true)
      } else {
        this.setStatus('idle')
      }
    })
    void this.driver
  }

  private async runDriver(allowNextStepOnly: boolean): Promise<void> {
    let mayOpenWithStepOnly = allowNextStepOnly
    while (!this.aborted) {
      const hasQueuedTurn = this.inbox.nextTurn.length > 0
      const hasSteering = this.inbox.nextStep.length > 0
      if (!hasQueuedTurn && !(mayOpenWithStepOnly && hasSteering)) break
      mayOpenWithStepOnly = false
      this.turn += 1
      await this.runTurn()
    }
    this.aborted = false
  }

  private async runTurn(): Promise<void> {
    this.setStatus('running')
    this.step = 0
    this.firstAssistant = true
    this.aborted = false
    const turn = this.turn
    let endReason: TurnEndReason = { kind: 'completed' }
    try {
      this.session.append('turn/start', { turn })
      // One claim takes every pending next-step message plus the queued turn.
      const claimed = this.inbox.claim('next-turn', turn)
      const primary = claimed[claimed.length - 1]
      if (primary === undefined) {
        endReason = { kind: 'blocked' }
        return
      }
      this.openStep()
      this.appendSystemHeadIfNeeded(turn, this.step)
      this.session.append('user/message', primary, { surfaceOp: 'append' })
      const steerText = claimed
        .slice(0, -1)
        .map((steered) => extractDshText(steered))
        .filter((text) => text !== '')
        .join('\n')
      const rawPromptText = steerText === '' ? extractDshText(primary) : `${extractDshText(primary)}\n${steerText}`
      // Screenshots and other pasted images are durable attachment refs in DSH's
      // log; Pi needs the encoded bytes, so resolve every claimed message before
      // issuing the prompt. An image-only message still needs a non-empty prompt.
      const images: PiImageContent[] = []
      for (const claimedMessage of claimed) {
        images.push(...(await resolveImages(this.ctx, claimedMessage, this.logger)))
      }
      const promptText =
        rawPromptText.trim() === '' && images.length > 0 ? '[image attachment]' : rawPromptText
      const preparedPromptText = await this.preparePromptText(promptText)
      // Arm the settle wait BEFORE issuing the prompt: `agent_settled` can
      // arrive before the prompt response envelope.
      const settled = this.waitSettled()
      await this.rpc.prompt(preparedPromptText, images)
      await settled
    } catch (error: unknown) {
      endReason = this.aborted
        ? { kind: 'aborted', reason: { kind: 'user' } }
        : { kind: 'error', error: { message: String(error), code: 'UNKNOWN' } }
    } finally {
      this.closeStep()
      try {
        this.session.append('turn/end', { turn, reason: endReason })
      } catch (error: unknown) {
        this.dispatch.emit('agent/error', { turn, step: this.step, error })
      }
    }
  }

  private waitSettled(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.settleResolvers.push(resolve)
    })
  }

  private openStep(): void {
    if (this.stepOpen) return
    this.step += 1
    this.stepOpen = true
    this.session.append('step/start', { turn: this.turn, step: this.step })
  }

  /**
   * DSH v4 requires a protected `system/message` at the head of the surface
   * before any user/assistant/tool message. The native loop writes one on its
   * first step; the Pi loop must do the same, otherwise a later Pi → native
   * switch appends the native system message mid-surface and the session log
   * becomes corrupt on the next resume. An empty system message carries no
   * prompt (nothing is injected into Pi or relayed to a future native turn)
   * while still establishing the protected head.
   */
  private appendSystemHeadIfNeeded(turn: number, step: number): void {
    if (this.hasSurfaceHead()) return
    try {
      this.session.append('system/message', {
        turn,
        step,
        message: createSystemMessage(''),
      }, { surfaceOp: 'append' })
    } catch {
      // A pre-existing log without a head cannot be repaired retroactively by
      // prepending; leave it to the host rather than failing the turn.
    }
  }

  private hasSurfaceHead(): boolean {
    for (const event of this.session.snapshotEvents()) {
      switch (event.type) {
        case 'system/message':
        case 'developer/message':
        case 'user/message':
        case 'assistant/message':
        case 'tool/result':
          return true
        default:
          break
      }
    }
    return false
  }

  private closeStep(): void {
    if (!this.stepOpen) return
    this.repairPendingToolCalls()
    this.stepOpen = false
    this.session.append('step/end', { turn: this.turn, step: this.step })
  }

  /**
   * Close every tool call advertised by an assistant message before a step
   * ends without its result. DSH v4 rejects dangling advertised calls; a call
   * with no durable tool/call is TOOL_NOT_STARTED, and one whose call/record
   * exists without a result is TOOL_OUTCOME_UNKNOWN. The exact repair shapes
   * and ids are those of DSH's interruptedTurnClosers / ToolCallRecovery.
   */
  private repairPendingToolCalls(): void {
    for (const [callId, entry] of this.pendingToolCalls) {
      const started = entry.callSeq !== undefined
      const nextSeq = Number(this.session.seq)
      const message = {
        ...createToolResultMessage({
          callId: ToolCallId(callId),
          content: [{
            type: 'text',
            text: started
              ? 'The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.'
              : 'The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.',
          }],
          isError: true,
        }),
        id: `interrupted-tool-result-${callId}-${nextSeq}` as MessageId,
      }
      this.session.append(
        'tool/result',
        {
          turn: entry.turn,
          step: entry.step,
          message,
          error: started
            ? { name: 'ToolOutcomeUnknownError', code: 'TOOL_OUTCOME_UNKNOWN' }
            : { name: 'ToolNotStartedError', code: 'TOOL_NOT_STARTED' },
        },
        { surfaceOp: 'append', ...(entry.callSeq === undefined ? {} : { sourceEventSeqs: [entry.callSeq] }) },
      )
      this.pendingToolCalls.delete(callId)
    }
  }

  /** One live model attempt per Pi assistant message; the frontend renders it. */
  private openAttempt(): PiStreamAttempt {
    this.attempt?.abandon()
    const attempt = new PiStreamAttempt(
      ++this.attemptCounter,
      () => ++this.streamRevision,
      this.turn,
      this.step,
      (frame) => {
        this.dispatch.emit('agent/assistant-stream', { frame })
      },
    )
    attempt.start()
    this.attempt = attempt
    return attempt
  }

  // ---- Pi event translation ----

  private onPiEvent(event: PiEvent): void {
    switch (event.type) {
      case 'message_start': {
        const message = event.message as { role?: string } | undefined
        if (message?.role !== 'assistant') return
        if (this.firstAssistant) {
          this.firstAssistant = false
          return
        }
        // A further assistant message means Pi looped through tools: close the
        // previous step and open a fresh one.
        this.closeStep()
        this.openStep()
        return
      }
      case 'message_update': {
        const assistantEvent = event.assistantMessageEvent as
          | { type: string; contentIndex?: number; delta?: string; text?: string; toolCall?: { id?: string; name?: string } }
          | undefined
        if (!assistantEvent) return
        const index = assistantEvent.contentIndex ?? 0
        this.openStep()
        const attempt = this.attempt ?? this.openAttempt()
        switch (assistantEvent.type) {
          case 'text_delta': {
            attempt.push({ type: 'text-delta', index, text: assistantEvent.delta ?? assistantEvent.text ?? '' })
            return
          }
          case 'thinking_delta': {
            attempt.push({ type: 'reasoning-delta', index, text: assistantEvent.delta ?? assistantEvent.text ?? '' })
            return
          }
          case 'toolcall_delta': {
            const tool = assistantEvent.toolCall
            attempt.push({
              type: 'tool-call-delta',
              index,
              id: ToolCallId(String(tool?.id ?? '')),
              ...(tool?.name !== undefined ? { name: tool.name } : {}),
              argumentsDelta: assistantEvent.delta ?? '',
            })
            return
          }
          default:
            return
        }
      }
      case 'message_end': {
        const message = event.message as
          | {
            role?: string
            content?: unknown
            provider?: string
            model?: string
            stopReason?: string
            usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number; reasoning?: number }
          }
          | undefined
        if (message?.role !== 'assistant') return
        const content = Array.isArray(message.content) ? message.content : []
        const blocks = content.map(convertBlock).filter((block): block is ContentBlock => block !== undefined)
        const attempt = this.attempt ?? this.openAttempt()
        if (blocks.length === 0) {
          attempt.abandon()
          this.attempt = null
          return
        }
        const sourceProvider = typeof message.provider === 'string' ? message.provider : this.options.provider ?? ''
        const sourceModel = typeof message.model === 'string' ? message.model : this.options.model ?? ''
        this.currentProvider = sourceProvider
        this.currentModel = sourceModel
        this.openStep()
        const usage = toTokenUsage(message.usage)
        if (usage !== undefined) attempt.push({ type: 'usage', usage })
        attempt.settle('assistant/message', () =>
          this.session.append(
            'assistant/message',
            {
              turn: this.turn,
              step: this.step,
              message: createAssistantMessage({
                content: blocks,
                source: { provider: sourceProvider, model: sourceModel },
              }),
              ...usage === undefined ? {} : { usage },
              ...this.aborted ? { interrupted: true as const } : {},
              stream: attempt.stream,
            },
            { surfaceOp: 'append' },
          ).seq)
        for (const block of blocks) {
          if (block.type !== 'tool-call') continue
          this.pendingToolCalls.set(String(block.id), { turn: this.turn, step: this.step })
        }
        this.attempt = null
        return
      }
      case 'tool_execution_start': {
        const start = event as { toolCallId?: unknown; toolName?: unknown; args?: unknown }
        const callId = ToolCallId(String(start.toolCallId ?? ''))
        const name = String(start.toolName ?? '')
        const args = start.args
        const argumentsText = typeof args === 'string' ? args : JSON.stringify(args ?? {})
        const callEvent = this.session.append('tool/call', {
          turn: this.turn,
          step: this.step,
          callId,
          name,
          arguments: argumentsText,
        })
        this.toolCallSeqs.set(String(callId), callEvent.seq)
        const pending = this.pendingToolCalls.get(String(callId))
        if (pending !== undefined) pending.callSeq = callEvent.seq
        return
      }
      case 'tool_execution_end': {
        const end = event as { toolCallId?: unknown; toolName?: unknown; result?: unknown; isError?: boolean }
        const callId = ToolCallId(String(end.toolCallId ?? ''))
        const resultText = toolResultText(end.result)
        const isError = end.isError === true
        const message = createToolResultMessage({
          callId,
          content: [{ type: 'text', text: resultText }],
          isError,
        })
        const callSeq = this.toolCallSeqs.get(String(callId))
        this.session.append(
          'tool/result',
          { turn: this.turn, step: this.step, message },
          { surfaceOp: 'append', ...(callSeq !== undefined ? { sourceEventSeqs: [callSeq] } : {}) },
        )
        this.pendingToolCalls.delete(String(callId))
        return
      }
      case 'agent_settled': {
        // Only `agent_settled` marks the end of a run. `agent_end` can arrive
        // slightly before it, and settling on `agent_end` lets a stale
        // `agent_settled` from the previous turn resolve the next turn's wait
        // before the new run's events even start.
        const resolvers = this.settleResolvers.splice(0)
        for (const resolve of resolvers) resolve()
        return
      }
      default:
        return
    }
  }

  /** Tear down: stop Pi and unwind the scoped context. */
  dispose(): void {
    this.disposed = true
    this.wakeRequested = false
    this.maintenanceAbort?.abort({ kind: 'disposed' })
    this.unwatch()
    this.attempt?.abandon()
    this.attempt = null
    this.skillCommands = null
    this.skillCommandsLoading = undefined
    this.rpc.close()
    void this.disposeScope()
  }
}

/** Map a Pi usage record onto the DSH token-accounting shape. */
function toTokenUsage(usage: {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  totalTokens?: number
  reasoning?: number
} | undefined): TokenUsage | undefined {
  if (usage === undefined) return undefined
  const inputTokens = Number.isFinite(usage.input) ? Number(usage.input) : 0
  const outputTokens = Number.isFinite(usage.output) ? Number(usage.output) : 0
  if (inputTokens === 0 && outputTokens === 0) return undefined
  return {
    inputTokens,
    outputTokens,
    ...Number.isFinite(usage.totalTokens) ? { totalTokens: Number(usage.totalTokens) } : {},
    ...Number.isFinite(usage.cacheRead) ? { cacheReadTokens: Number(usage.cacheRead) } : {},
    ...Number.isFinite(usage.cacheWrite) ? { cacheWriteTokens: Number(usage.cacheWrite) } : {},
    ...Number.isFinite(usage.reasoning) ? { reasoningTokens: Number(usage.reasoning) } : {},
  }
}


/** Flatten Pi's tool result into the model-facing text DSH stores. */
function toolResultText(result: unknown): string {
  if (typeof result === 'string') return result
  if (result !== null && typeof result === 'object') {
    const content = (result as { content?: unknown }).content
    if (Array.isArray(content)) {
      const text = content
        .map((block) => (block !== null && typeof block === 'object' && (block as { type?: string }).type === 'text'
          ? String((block as { text?: unknown }).text ?? '')
          : ''))
        .filter((part) => part !== '')
        .join('\n')
      if (text !== '') return text
    }
  }
  try {
    return JSON.stringify(result ?? '')
  } catch {
    return String(result)
  }
}

/** Convert one Pi content block to a DSH content block (or drop it). */
function convertBlock(block: unknown): ContentBlock | undefined {
  if (block === null || typeof block !== 'object') return undefined
  const record = block as Record<string, unknown>
  switch (record.type) {
    case 'text':
      return typeof record.text === 'string' ? { type: 'text', text: record.text } : undefined
    case 'thinking':
      return typeof record.thinking === 'string' ? { type: 'reasoning', text: record.thinking } : undefined
    case 'toolCall': {
      const id = String(record.id ?? '')
      const name = String(record.name ?? '')
      const rawArgs = record.arguments
      const args = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {})
      return { type: 'tool-call', id: ToolCallId(id), name, arguments: args }
    }
    case 'toolResult': {
      // Pi reports tool results as content blocks inside the assistant message;
      // DSH models them as a separate `tool/result` event, which the
      // `tool_execution_end` handler already produces.
      return undefined
    }
    default:
      return undefined
  }
}

/** Create a PiAgent instance plus its owning scope and session. */
export function createPiAgent(options: PiAgentOptions): PiAgent {
  return new PiAgent(options)
}
