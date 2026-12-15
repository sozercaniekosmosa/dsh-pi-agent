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
  CreateAgentFromDataOptions,
  CreateAgentOptions,
  ResumeAgentOptions,
} from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'

import { join } from 'node:path'
import { homedir } from 'node:os'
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
  /** Diagnostics sink; omit to keep quiet. */
  logger?: (line: string) => void
  /** Lifecycle trace sink (apply/createAgent/resume); omit to keep quiet. */
  trace?: (line: string) => void
}

export class PiAgentFactory implements AgentFactory {
  private readonly registryCtx: Context

  constructor(
    private readonly options: PiFactoryOptions,
    registryCtx: Context,
  ) {
    this.registryCtx = registryCtx
  }

  async createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> {
    const id = options.sessionId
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
        ownerCtx, 'startup', id, session, cwd, options.agentOptions, options.signal, options.setup, data,
      )
      this.options.trace?.(`createAgent OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`createAgent FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
  }

  async createFromData(
    ownerCtx: Context,
    data: SessionData,
    options: CreateAgentFromDataOptions,
  ): Promise<AgentHandle> {
    const id = data.header.id
    this.options.trace?.(`createFromData id=${String(id)} mode=${options.mode}`)
    if (options.signal?.aborted) {
      await data.close().catch(() => undefined)
      throw new Error(`agent "${id}" creation aborted`)
    }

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
    const handle = await this.assembleAndPublish(
      ownerCtx, source, id, session, cwd, options.agentOptions, options.signal, options.setup, data,
    )
    this.options.trace?.(`createFromData OK id=${String(id)}`)
    return handle
  }

  async resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle> {
    const persistence = this.registryCtx.get('sessionPersistence')
    if (persistence === undefined) {
      throw new Error('cannot resume: session persistence is not configured (load a dsh-session-persistence backend)')
    }
    const id = options.resumeSessionId
    this.options.trace?.(`resume id=${String(id)}`)
    if (options.signal?.aborted) throw new Error(`agent "${id}" resume aborted`)

    // `open(..., { mode: 'write' })` claims single-writer ownership and closes
    // any interrupted final turn in the opened data. SessionData owns the write
    // handle; the factory only closes the data when the agent is torn down.
    const data = await this.registryCtx.sessionData.open(id, {
      mode: 'write',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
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
        ownerCtx, 'resume', id, session, cwd, options.agentOptions, options.signal, options.setup, data,
      )
      this.options.trace?.(`resume OK id=${String(id)}`)
      return handle
    } catch (error: unknown) {
      this.options.trace?.(`resume FAILED id=${String(id)}: ${String(error)}`)
      throw error
    }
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
    setup: CreateAgentOptions['setup'],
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
      return { agent, dispose: () => dispose().then(() => undefined) }
    } catch (error: unknown) {
      unfollowOwner?.()
      await dispose()
      throw error
    }
  }
}
