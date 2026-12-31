/**
 * PiAgentFactory — the `AgentFactory` (`ctx.agents.setFactory`) that turns
 * DSH's frontend into a client for the Pi coding agent loop.
 *
 * When this plugin is loaded in legacy mode, every new session the frontend
 * creates is driven by a Pi child process (`pi --mode rpc`) instead of DSH's
 * own `dsh-agent-loop`. In mode-aware mode the factory is one branch of the
 * dispatcher installed by `mode.ts`. The factory mints the session data, the
 * scoped PiAgent, and the Pi RPC child, then publishes both through the same
 * ordered boundary the default loop uses (`session/created`, `agent/created`),
 * so DSH's frontend, hooks, and session log work unchanged.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  AgentFactory,
  AgentHandle,
  AgentOptions,
  AgentSetup,
  AgentStartRequest,
} from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'

import { join } from 'node:path'
import { homedir } from 'node:os'
import type {
  LegacyAgentFactory,
  LegacyCreateAgentFromDataOptions,
  LegacyCreateAgentOptions,
  LegacyResumeAgentOptions,
} from './compat.ts'
import { buildPiSessionFile, type ReadImage } from './history.ts'
import { PiAgent } from './pi-agent.ts'
import { PiRpcClient } from './rpc-client.ts'

export interface PiFactoryOptions {
  /** Absolute path to the Pi executable (defaults to `pi` on PATH). */
  piPath?: string
  /** Working directory for Pi sessions (defaults to process.cwd()). */
  cwd: string
  /** Pi model route (`provider/model`, e.g. `anthropic/claude-sonnet-4-5`). */
  model?: string
  /** Pi tool names or glob patterns excluded from every Pi child (`--exclude-tools`). */
  excludeTools?: readonly string[]
  /** Diagnostics sink; omit to keep quiet. */
  logger?: (line: string) => void
  /** Lifecycle trace sink (apply/start); omit to keep quiet. */
  trace?: (line: string) => void
}

export class PiAgentFactory implements AgentFactory, LegacyAgentFactory {
  private readonly registryCtx: Context
  private readonly live = new Set<() => Promise<void>>()
  private unloaded = false

  constructor(
    private readonly options: PiFactoryOptions,
    registryCtx: Context,
  ) {
    this.registryCtx = registryCtx
    // AgentFactory.start's provider is a structural owner: unloading the
    // plugin must stop and drain every Pi loop it published, even though the
    // Pi branch bypasses the native AgentLoop's own ownership tracker.
    registryCtx.effect(() => () => this.unload(), 'pi-agent.factory')
  }

  /**
   * DSH 0.4's single AgentFactory entry point. The registry resolves a fresh
   * Session, supplied data, or a stored Session into one of three request
   * shapes; all three still produce the same Pi loop and publication order.
   */
  async start(ownerCtx: Context, request: AgentStartRequest): Promise<AgentHandle> {
    this.assertActive()
    switch (request.kind) {
      case 'create':
        return this.startFresh(ownerCtx, request)
      case 'data':
        return this.startFromData(ownerCtx, request)
      case 'resume':
        return this.startResume(ownerCtx, request)
    }
  }

  private async startFresh(
    ownerCtx: Context,
    request: Extract<AgentStartRequest, { kind: 'create' }>,
  ): Promise<AgentHandle> {
    const id = request.sessionId
    this.assertActive()
    this.options.trace?.(`start create id=${String(id)} meta=${JSON.stringify(request.meta)}`)
    if (request.signal?.aborted) throw new Error(`agent "${id}" creation aborted`)

    // Seed/fork import goes through `data` in DSH 0.4, so a create request
    // only needs storage metadata plus the caller's cancellation.
    const data = await this.registryCtx.sessionData.create(
      id,
      request.meta === undefined ? undefined : { ...request.meta },
      request.signal === undefined ? undefined : { signal: request.signal },
    )
    if (request.signal?.aborted) {
      await this.closeAfterAbort(data, id)
      throw new Error(`agent "${id}" creation aborted`)
    }
    this.assertActive()

    let session: Session
    try {
      session = this.registryCtx.sessions.prepare(data, { mode: 'create' })
    } catch (error: unknown) {
      await data.close().catch(() => undefined)
      this.options.trace?.(`start create prepare FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }

    const cwd = session.header.cwd ?? this.options.cwd
    try {
      const handle = await this.assembleAndPublish(
        ownerCtx, 'startup', id, session, cwd,
        request.agentOptions, request.signal, request.setup, data,
      )
      this.options.trace?.(`start create OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`start create FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  /**
   * `data` always describes new/imported/forked history in DSH 0.4: the
   * registry announces it as `startup`, never `resume`. Taking the request
   * takes ownership of its writer from this point on.
   */
  private async startFromData(
    ownerCtx: Context,
    request: Extract<AgentStartRequest, { kind: 'data' }>,
  ): Promise<AgentHandle> {
    const data: SessionData = request.data
    const id = data.header.id
    this.assertActive()
    this.options.trace?.(`start data id=${String(id)}`)
    if (request.signal?.aborted) {
      await this.closeAfterAbort(data, id)
      throw new Error(`agent "${id}" creation aborted`)
    }
    this.assertActive()

    let session: Session
    try {
      session = this.registryCtx.sessions.prepare(data, { mode: 'create' })
    } catch (error: unknown) {
      await data.close().catch(() => undefined)
      this.options.trace?.(`start data prepare FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }

    const cwd = session.header.cwd ?? this.options.cwd
    try {
      const handle = await this.assembleAndPublish(
        ownerCtx, 'startup', id, session, cwd,
        request.agentOptions, request.signal, request.setup, data,
      )
      this.options.trace?.(`start data OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`start data FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  private async startResume(
    ownerCtx: Context,
    request: Extract<AgentStartRequest, { kind: 'resume' }>,
  ): Promise<AgentHandle> {
    const persistence = this.registryCtx.get('sessionPersistence')
    if (persistence === undefined) {
      throw new Error('cannot resume: session persistence is not configured (load a dsh-session-persistence backend)')
    }
    const id = request.sessionId
    this.assertActive()
    this.options.trace?.(`start resume id=${String(id)}`)
    if (request.signal?.aborted) throw new Error(`agent "${id}" resume aborted`)

    // `open(..., { mode: 'write' })` claims single-writer ownership and closes
    // any interrupted final turn in the opened data. SessionData owns the write
    // handle; the factory closes the data when the Agent is torn down.
    const data = await this.registryCtx.sessionData.open(id, {
      mode: 'write',
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    })
    if (request.signal?.aborted) {
      await this.closeAfterAbort(data, id)
      throw new Error(`agent "${id}" resume aborted`)
    }
    this.assertActive()

    let session: Session
    try {
      session = this.registryCtx.sessions.prepare(data, { mode: 'restore' })
    } catch (error: unknown) {
      await data.close().catch(() => undefined)
      this.options.trace?.(`start resume prepare FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }

    const cwd = session.header.cwd ?? this.options.cwd
    try {
      const handle = await this.assembleAndPublish(
        ownerCtx, 'resume', id, session, cwd,
        request.agentOptions, request.signal, request.setup, data,
      )
      this.options.trace?.(`start resume OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`start resume FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  /**
   * DSH 0.3 entry point: create an empty (or seeded/forked) session. Kept
   * alongside 0.4 `start({ kind: 'create' })` so one package serves both
   * DSH lines; its seed/fork fields are ignored only when the host does not
   * send them.
   */
  async createAgent(ownerCtx: Context, options: LegacyCreateAgentOptions): Promise<AgentHandle> {
    const id = options.sessionId
    this.assertActive()
    this.options.trace?.(`createAgent id=${String(id)} meta=${JSON.stringify(options.meta)}`)
    if (options.signal?.aborted) throw new Error(`agent "${id}" creation aborted`)

    const createOptions: SessionDataCreateOptions = {
      ...(options.seed === undefined ? {} : { seed: options.seed }),
      ...(options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount }),
      ...(options.parentSource === undefined ? {} : { parentSource: options.parentSource }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }
    const data = await this.registryCtx.sessionData.create(
      id,
      options.meta === undefined ? undefined : { ...options.meta },
      createOptions,
    )
    if (options.signal?.aborted) {
      await this.closeAfterAbort(data, id)
      throw new Error(`agent "${id}" creation aborted`)
    }
    this.assertActive()

    let session: Session
    try {
      session = this.registryCtx.sessions.prepare(data, { mode: 'create' })
    } catch (error: unknown) {
      await data.close().catch(() => undefined)
      this.options.trace?.(`createAgent prepare FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }

    const cwd = session.header.cwd ?? this.options.cwd
    try {
      const handle = await this.assembleAndPublish(
        ownerCtx, 'startup', id, session, cwd,
        options.agentOptions, options.signal, options.setup, data,
      )
      this.options.trace?.(`createAgent OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`createAgent FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  /** DSH 0.3 entry point for caller-owned session data (create or restore). */
  async createFromData(
    ownerCtx: Context,
    data: SessionData,
    options: LegacyCreateAgentFromDataOptions,
  ): Promise<AgentHandle> {
    const id = data.header.id
    this.assertActive()
    this.options.trace?.(`createFromData id=${String(id)} mode=${options.mode}`)
    if (options.signal?.aborted) {
      await this.closeAfterAbort(data, id)
      throw new Error(`agent "${id}" creation aborted`)
    }
    this.assertActive()

    let session: Session
    try {
      session = this.registryCtx.sessions.prepare(data, { mode: options.mode })
    } catch (error: unknown) {
      await data.close().catch(() => undefined)
      this.options.trace?.(`createFromData prepare FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }

    const source = options.mode === 'create' ? 'startup' : 'resume'
    const cwd = session.header.cwd ?? this.options.cwd
    try {
      const handle = await this.assembleAndPublish(
        ownerCtx, source, id, session, cwd,
        options.agentOptions, options.signal, options.setup, data,
      )
      this.options.trace?.(`createFromData OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`createFromData FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  /** DSH 0.3 entry point: reopen a persisted session for writing. */
  async resume(ownerCtx: Context, options: LegacyResumeAgentOptions): Promise<AgentHandle> {
    const persistence = this.registryCtx.get('sessionPersistence')
    if (persistence === undefined) {
      throw new Error('cannot resume: session persistence is not configured (load a dsh-session-persistence backend)')
    }
    const id = options.resumeSessionId
    this.assertActive()
    this.options.trace?.(`resume id=${String(id)}`)
    if (options.signal?.aborted) throw new Error(`agent "${id}" resume aborted`)

    const data = await this.registryCtx.sessionData.open(id, {
      mode: 'write',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (options.signal?.aborted) {
      await this.closeAfterAbort(data, id)
      throw new Error(`agent "${id}" resume aborted`)
    }
    this.assertActive()

    let session: Session
    try {
      session = this.registryCtx.sessions.prepare(data, { mode: 'restore' })
    } catch (error: unknown) {
      await data.close().catch(() => undefined)
      this.options.trace?.(`resume prepare FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }

    const cwd = session.header.cwd ?? this.options.cwd
    try {
      const handle = await this.assembleAndPublish(
        ownerCtx, 'resume', id, session, cwd,
        options.agentOptions, options.signal, options.setup, data,
      )
      this.options.trace?.(`resume OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`resume FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  /** Release a writer acquired for a request that lost its cancellation race. */
  private async closeAfterAbort(data: SessionData, id: SessionId): Promise<void> {
    try {
      await data.close()
    } catch (error: unknown) {
      this.options.trace?.(`start aborted close FAILED id=${String(id)}: ${String(error)}`)
    }
  }

  /** Refuse new work once the owning plugin context has begun unloading. */
  private assertActive(): void {
    if (this.unloaded) throw new Error('pi agent factory is not active')
  }

  /**
   * Drain every live Pi handle when the factory's provider unloads. Handles
   * are idempotent, so owner-initiated disposal racing this pass is safe.
   */
  private async unload(): Promise<void> {
    if (this.unloaded) return
    this.unloaded = true
    const releases = [...this.live]
    const settled = await Promise.allSettled(releases.map((release) => release()))
    const failures = settled
      .filter((entry): entry is PromiseRejectedResult => entry.status === 'rejected')
      .map((entry) => entry.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'pi agent factory disposal failed')
  }

  /**
   * Resolve a reader for durable image attachments from the host's attachment
   * service. The service (`@deepseek-ai/dsh-attachment`) is optional host
   * middleware, so it is looked up structurally instead of being declared as a
   * peer dependency: a profile without it simply keeps the ref-only history.
   * @returns the reader, or undefined when no attachment service is mounted.
   */
  private attachmentReader(): ReadImage | undefined {
    const service = (() => {
      try {
        return this.registryCtx.get('attachments')
      } catch {
        return undefined
      }
    })() as
      | { readImage(ref: never): Promise<{ data: Uint8Array; ref: { mediaType?: string } }> }
      | undefined
    if (service === undefined || service === null) return undefined
    return async (ref) => {
      const stored = await service.readImage(ref as never)
      return { data: stored.data, mediaType: stored.ref?.mediaType }
    }
  }

  /** Mint the Pi RPC child, build the scoped PiAgent, and publish the pair. */
  private async assembleAndPublish(
    ownerCtx: Context,
    source: 'startup' | 'resume',
    id: SessionId,
    session: Session,
    cwd: string,
    agentOptions: AgentOptions | undefined,
    signal: AbortSignal | undefined,
    setup: AgentSetup | undefined,
    data: SessionData,
  ): Promise<AgentHandle> {
    ownerCtx.fiber.assertActive()
    if (signal?.aborted) throw new Error(`agent "${id}" creation aborted`)

    // The requested per-agent model route wins over the factory default. This
    // is what lets a delegated child (whose `agentOptions` come from
    // tool-subagent's config) run on a fixed model like `provider/model`
    // while the top-level session keeps the factory default.
    const requested = agentOptions
    const model = requested?.model !== undefined && requested.model !== ''
      ? `${requested.provider ?? ''}/${requested.model}`.replace(/^\/+/, '')
      : this.options.model ?? ''
    const provider = model.split('/')[0] ?? ''
    const modelId = model.split('/').slice(1).join('/')

    // Rebuild the Pi session from DSH's durable log: the child inherits the
    // complete conversation (DSH-native turns and earlier Pi turns alike), so
    // a session handed off mid-stream continues with full context. Images are
    // durable attachment refs in that log, so the rebuild resolves them back to
    // bytes through the mounted attachment service when the profile has one.
    const attachments = this.attachmentReader()
    const sessionFile = await buildPiSessionFile({
      session,
      cwd,
      filePath: join(homedir(), '.dsh', 'pi-sessions', `${String(id).replace(/[^\w-]/g, '_')}.jsonl`),
      logger: this.options.logger,
      ...(attachments === undefined ? {} : { readImage: attachments }),
    })
    const rpc = new PiRpcClient({
      cwd,
      model: model === '' ? undefined : model,
      piPath: this.options.piPath,
      sessionFile,
      excludeTools: this.options.excludeTools,
      logger: this.options.logger,
    })
    const agent = new PiAgent({
      ctx: this.registryCtx,
      session,
      logger: this.options.logger,
      agentOptions: {
        ...agentOptions,
        // Only fill route fields the caller did not provide.
        ...(provider !== '' && requested?.provider === undefined ? { provider } : {}),
        ...(modelId !== '' && requested?.model === undefined ? { model: modelId } : {}),
      },
      rpc,
      cwd,
    })

    // Creation-window composition (the AgentFactory contract): flush seed data,
    // announce the Session so setup may append, await the caller's setup on the
    // agent's scoped context, invoke its synchronous commit if any, and only
    // then insert/announce the Agent — so no observer can see a partially
    // configured child world. Setup composes, it never drives. It runs inside
    // the try below so a rejection rolls the child back through the same
    // dispose path (agent, rpc child, session data).
    let detachSession: (() => void) | undefined
    let detachAgent: (() => void) | undefined
    let disposing: Promise<void> | undefined
    let release: (() => Promise<void>) | undefined
    const dispose = (): Promise<void> => (disposing ??= (async () => {
      try {
        agent.dispose()
        rpc.close()
        await data.close().catch(() => undefined)
      } finally {
        try {
          detachAgent?.()
          detachSession?.()
        } finally {
          // PiAgent.dispose() already unwinds its own scope.
          if (release !== undefined) this.live.delete(release)
        }
      }
    })())
    const unfollowOwner = ownerCtx.effect(() => () => {
      if (disposing !== undefined) return
      void dispose()
    })

    try {
      // Seed events, inherited markers, and synthetic closers never reach the
      // persistence backend's live feed; flush them before entering the store.
      await data.flush()

      detachSession = agent.ctx.sessions.enter(session)
      agent.ctx.sessions.announce(session)

      if (setup !== undefined) {
        try {
          const setupCommit = await setup(agent.ctx, agent)
          setupCommit?.commit()
        } catch (error: unknown) {
          this.options.trace?.(`setup FAILED id=${String(id)}: ${String(error)}`)
          throw error
        }
      }

      detachAgent = this.registryCtx.agents.enter(agent)
      await this.registryCtx.agents.announce(agent, source, signal)
      this.assertActive()
      const owned: AgentHandle = { agent, dispose: () => dispose().then(() => undefined) }
      release = owned.dispose
      this.live.add(release)
      return owned
    } catch (error: unknown) {
      unfollowOwner?.()
      await dispose()
      throw error
    }
  }
}
