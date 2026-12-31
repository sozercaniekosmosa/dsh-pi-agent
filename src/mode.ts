/**
 * Mode-aware loop selection for DSH 0.4.x.
 *
 * DSH derives the "mode" picker from `agentPresets`, while the agent loop is a
 * Host-level factory registered through `ctx.agents.setFactory`. A preset
 * composes tools and prompts, it cannot replace the factory on its own. This
 * module bridges the two:
 *
 * - It registers a `pi` preset so "PI mode" appears next to the shipped modes.
 * - It wraps the native `agent-loop` factory with a dispatcher that inspects
 *   the preset a session was created (or is being resumed) with. The `pi`
 *   preset runs the `pi --mode rpc` child; every other preset delegates to
 *   DSH's own loop.
 *
 * The native `agent-loop` row must stay enabled for this to work: the
 * dispatcher needs the native factory to delegate to. Without it the plugin
 * falls back to the legacy behavior (Pi drives every session).
 */

import { symbols, type Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type {
  Agent,
  AgentFactory,
  AgentHandle,
  AgentOptions,
  AgentSetup,
  CreateAgentOptions,
  AgentStartRequest,
} from '@deepseek-ai/dsh-agent'
import type { ReadonlySessionData } from '@deepseek-ai/dsh-session-data'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  CompatAgentFactory,
  LegacyAgentFactory,
  LegacyCreateAgentFromDataOptions,
  LegacyCreateAgentOptions,
  LegacyResumeAgentOptions,
  PresetDataService,
} from './compat.ts'
import { hasLegacy, hasStart, resumeFactory, startRequestFactory } from './compat.ts'

/** Structural view of a service we reach without pulling in its package types. */
type AnyRecord = Record<string, unknown>

/** Render an error (including AggregateError members) for the diagnostics sink. */
function describeError(error: unknown): string {
  if (error instanceof AggregateError) {
    const members = error.errors.map((member) => describeError(member)).join('; ')
    return `${error.message} [${members}]`
  }
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`
  return String(error)
}

/** Read one optional Host service without a package-level type dependency. */
export function getService(ctx: Context, name: string): unknown {
  const getter = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name)
  } catch {
    return undefined
  }
}

/** Unwrap a traced Cordis service to its concrete implementation. */
function concrete(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  const original = (value as AnyRecord)[symbols.original as unknown as string]
  return original ?? value
}

/** The native AgentLoop factory surface the dispatcher patches. */
type NativeFactory = CompatAgentFactory

/**
 * Locate the native `agent-loop` factory.
 * @param ctx - Host context carrying the `agentLoop` service.
 * @returns the concrete factory, or undefined when the row is disabled/absent.
 */
export function nativeAgentFactory(ctx: Context): NativeFactory | undefined {
  const service = getService(ctx, 'agentLoop')
  if (service === undefined) return undefined
  const target = concrete(service)
  if (target === null || typeof target !== 'object') return undefined

  // 0.4 keeps the factory as a plain `{ start }` holder on the AgentLoop
  // service; patch that holder. 0.3 kept the holder too, but exposed the
  // createAgent/resume/createFromData entry points on the service itself (the
  // holder delegated to those methods), so patch the service there � the shape
  // the 0.3 plugin has always intercepted.
  const holderRaw = (target as { factory?: unknown }).factory
  const holder = holderRaw !== null && typeof holderRaw === 'object' ? concrete(holderRaw) : undefined
  if (holder !== undefined && hasStart(holder)) return holder
  if (hasLegacy(target)) return target
  if (holder !== undefined && hasLegacy(holder)) return holder
  // The dispatcher also supports the 0.4 `start` entry on the service itself
  // for hosts that expose it without a holder.
  if (hasStart(target)) return target
  return undefined
}

interface PresetHint {
  readonly defaultId?: string
  mount?(ctx: Context, id?: string): Promise<unknown>
}

interface PresetPluginRow {
  readonly id?: string
  readonly name: string
  readonly config?: unknown
}

interface PresetRegistry {
  defaultId?: string
  register(definition: {
    readonly id: string
    readonly name?: string
    readonly description?: string
    readonly order?: number
    readonly plugins: readonly PresetPluginRow[]
  }): Promise<() => Promise<void>>
}

type EngineKind = 'pi' | 'native'

interface LiveAgentRecord {
  readonly engine: EngineKind
  readonly ownerCtx: Context
  readonly agentOptions: AgentOptions | undefined
  preset: string | undefined
  readonly agent: Agent
  handle: AgentHandle
}

interface ModeDispatcherOptions {
  readonly host: Context
  readonly piPresetId: string
  readonly fallback: 'pi' | 'native'
  readonly pi: CompatAgentFactory
  readonly native: CompatAgentFactory
  readonly trace?: (line: string) => void
}

/** Read the latest durable preset selection from a session log or its header. */
function presetFromLog(data: ReadonlySessionData): string | undefined {
  let preset: string | undefined = data.header.agentPreset
  for (const event of data.snapshotEvents()) {
    const record = event as { type?: string; data?: { agentPreset?: unknown } }
    if (record.type !== 'agent-preset/selected') continue
    const selected = record.data?.agentPreset
    if (typeof selected === 'string') preset = selected
  }
  return preset
}

/** Route DSH 0.3/0.4 create/resume requests to Pi or the native loop by session preset. */
export class ModeAwareAgentFactory implements AgentFactory, LegacyAgentFactory {
  private readonly records = new Map<SessionId, LiveAgentRecord>()
  private readonly switches = new Map<SessionId, Promise<void>>()
  private readonly hostApi: 'start' | 'legacy'

  constructor(private readonly options: ModeDispatcherOptions) {
    // A 0.4 native factory exposes `start`; a 0.3 one exposes the legacy
    // three-method surface. Both package factories implement both shapes, so
    // the host's native factory decides which one the dispatcher uses.
    this.hostApi = hasStart(options.native) || !hasLegacy(options.native) ? 'start' : 'legacy'
  }

  async start(ownerCtx: Context, request: AgentStartRequest): Promise<AgentHandle> {
    if (request.kind === 'create') {
      const preset = this.presetForMeta(request.meta)
      const engine = this.engineFor(preset)
      const handle = await startRequestFactory(this.factoryFor(engine), this.hostApi, ownerCtx, request)
      return this.track(engine, preset, ownerCtx, request.agentOptions, handle)
    }

    if (request.kind === 'data') {
      const preset = this.presetForData(request.data)
      const engine = this.engineFor(preset)
      const handle = await startRequestFactory(this.factoryFor(engine), this.hostApi, ownerCtx, request)
      return this.track(engine, preset, ownerCtx, request.agentOptions, handle)
    }

    return this.resumeTracked(ownerCtx, {
      resumeSessionId: request.sessionId,
      ...(request.agentOptions === undefined ? {} : { agentOptions: request.agentOptions }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.setup === undefined ? {} : { setup: request.setup }),
    })
  }

  /** DSH 0.3 entry point: create a fresh/seeded agent. */
  async createAgent(ownerCtx: Context, options: LegacyCreateAgentOptions): Promise<AgentHandle> {
    const preset = this.presetForMeta(options.meta)
    const engine = this.engineFor(preset)
    const factory = this.factoryFor(engine)
    const handle = this.hostApi === 'legacy' && typeof factory.createAgent === 'function'
      ? await factory.createAgent(ownerCtx, options)
      : await startRequestFactory(factory, this.hostApi, ownerCtx, {
        kind: 'create',
        sessionId: options.sessionId,
        ...(options.meta === undefined ? {} : { meta: options.meta }),
        ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.setup === undefined ? {} : { setup: options.setup }),
      })
    return this.track(engine, preset, ownerCtx, options.agentOptions, handle)
  }

  /** DSH 0.3 entry point: route caller-owned session data by its durable preset. */
  async createFromData(
    ownerCtx: Context,
    data: Parameters<LegacyAgentFactory['createFromData']>[1],
    options: LegacyCreateAgentFromDataOptions,
  ): Promise<AgentHandle> {
    const preset = this.presetForData(data)
    const engine = this.engineFor(preset)
    const factory = this.factoryFor(engine)
    const handle = this.hostApi === 'legacy' && typeof factory.createFromData === 'function'
      ? await factory.createFromData(ownerCtx, data, options)
      : await startRequestFactory(factory, this.hostApi, ownerCtx, {
        kind: 'data',
        data,
        ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.setup === undefined ? {} : { setup: options.setup }),
      })
    return this.track(engine, preset, ownerCtx, options.agentOptions, handle)
  }

  /** DSH 0.3 entry point: resume a persisted session, joining a live switch. */
  async resume(ownerCtx: Context, options: LegacyResumeAgentOptions): Promise<AgentHandle> {
    return this.resumeTracked(ownerCtx, options)
  }

  private async resumeTracked(
    ownerCtx: Context,
    options: LegacyResumeAgentOptions,
  ): Promise<AgentHandle> {
    const id = options.resumeSessionId
    // A preset switch replaces the loop asynchronously (dispose old, resume
    // same durable session). DSH reacts to the disposal by promoting the
    // session back to a live agent, so a second resume can arrive in the gap
    // between the two halves of the handoff. Let the switch finish and hand
    // back the live replacement it installed (if any); racing it to the single
    // writer only makes the loser fail with SessionAlreadyOwned and leaves the
    // UI pointing at a dead request.
    await this.switches.get(id)
    const live = this.records.get(id)
    if (live !== undefined) {
      this.options.trace?.(`resume joined live ${live.engine} id=${String(id)}`)
      return this.borrow(live)
    }
    const preset = await this.presetForResume(id, options.signal)
    const engine = this.engineFor(preset)
    const handle = await resumeFactory(
      this.factoryFor(engine), this.hostApi, ownerCtx, options,
    )
    return this.track(engine, preset, ownerCtx, options.agentOptions, handle)
  }

  /** Keep one live Agent per session and wrap its disposer so stale records cannot leak. */
  private track(
    engine: EngineKind,
    preset: string | undefined,
    ownerCtx: Context,
    agentOptions: AgentOptions | undefined,
    handle: AgentHandle,
  ): AgentHandle {
    const id = handle.agent.id
    const record: LiveAgentRecord = {
      engine,
      ownerCtx,
      agentOptions,
      preset,
      agent: handle.agent,
      handle,
    }
    const wrapped: AgentHandle = {
      agent: handle.agent,
      dispose: async () => {
        if (this.records.get(id) === record) this.records.delete(id)
        await handle.dispose()
      },
    }
    record.handle = wrapped
    this.records.set(id, record)
    return wrapped
  }

  /**
   * A non-owning handle for a live replacement already installed by a switch.
   * Callers that raced the handoff (DSH's background session promotion) do not
   * own this agent; disposing it must not tear down the session's new loop.
   */
  private borrow(record: LiveAgentRecord): AgentHandle {
    return {
      agent: record.agent,
      dispose: async () => undefined,
    }
  }

  /** React to a durable preset change (stock API or dsh-preset-switcher). */
  handlePresetSelected(sessionId: SessionId, presetId: string): void {
    const record = this.records.get(sessionId)
    if (record === undefined) return
    // Same-engine is a no-op only when no switch is already queued: if one is
    // pending (e.g. waiting for a running turn), this event is the newer user
    // intent and must be queued behind it so the session ends on this preset.
    if (this.engineFor(presetId) === record.engine && !this.switches.has(sessionId)) {
      record.preset = presetId
      return
    }
    const tail = this.switches.get(sessionId) ?? Promise.resolve()
    const next = tail.catch(() => undefined).then(() => this.switchEngine(sessionId, presetId))
    const settled = next.then(() => undefined, () => undefined)
    this.switches.set(sessionId, settled)
    void settled.then(() => {
      if (this.switches.get(sessionId) === settled) this.switches.delete(sessionId)
    })
    void next.catch((error: unknown) => {
      this.options.trace?.(`live engine switch FAILED id=${String(sessionId)} preset=${presetId}: ${describeError(error)}`)
    })
  }

  /** Dispose the old loop and resume the same durable session on the new engine. */
  private async switchEngine(sessionId: SessionId, presetId: string): Promise<void> {
    const record = this.records.get(sessionId)
    if (record === undefined) return
    const target = this.engineFor(presetId)
    if (target === record.engine) {
      record.preset = presetId
      return
    }
    this.options.trace?.(
      `live engine switch id=${String(sessionId)} ${record.engine}->${target} preset=${presetId}`,
    )
    const liveModel = record.agent.model?.current?.()
    const agentOptions = liveModel === undefined
      ? record.agentOptions
      : { ...record.agentOptions, ...liveModel }
    // A running turn (or a maintenance job such as standalone compaction) keeps
    // its current driver until idle; swapping mid-stream would lose settlement
    // events the frontend is still rendering and can cancel the maintenance.
    // whenIdle() follows the activity promise across a turn -> maintenance
    // handoff. A previously rejected driver promise must not prevent disposal:
    // teardown still has to reach the old loop's resources.
    this.options.trace?.(`live engine switch waiting for turn id=${String(sessionId)}`)
    try {
      await record.agent.whenIdle()
    } catch (error: unknown) {
      this.options.trace?.(`live engine switch wait FAILED id=${String(sessionId)}: ${describeError(error)}`)
    }
    this.options.trace?.(`live engine switch turn settled id=${String(sessionId)}`)
    if (this.records.get(sessionId) !== record) return
    this.options.trace?.(`live engine switch disposing ${record.engine} id=${String(sessionId)}`)
    let disposeFailure: unknown
    try {
      await record.handle.dispose()
    } catch (error: unknown) {
      disposeFailure = error
      this.options.trace?.(
        `live engine switch dispose FAILED id=${String(sessionId)}: ${describeError(error)}`,
      )
    }
    this.options.trace?.(`live engine switch disposed ${record.engine} id=${String(sessionId)}`)
    if (this.records.get(sessionId) === record) this.records.delete(sessionId)
    if (disposeFailure !== undefined) {
      // Teardown collects failures and only reports them after detaching the
      // old Agent, closing its Session data and releasing the writer. A late
      // failure (for example a rejected driver promise or a plugin disposer)
      // therefore leaves the session free for the replacement loop. Continue
      // when the registry confirms the old Agent is gone; never run two loops
      // for the same session when it is still registered.
      const registry = getService(this.options.host, 'agents') as
        | { get?(id: SessionId): Agent | undefined }
        | undefined
      const registered = typeof registry?.get === 'function' ? registry.get(sessionId) : undefined
      if (registered !== undefined) throw disposeFailure
      this.options.trace?.(
        `live engine switch continuing after dispose error id=${String(sessionId)}`,
      )
    }
    this.options.trace?.(`live engine switch resuming ${target} id=${String(sessionId)}`)
    const handle = await resumeFactory(this.factoryFor(target), this.hostApi, record.ownerCtx, {
      resumeSessionId: sessionId,
      ...(agentOptions === undefined ? {} : { agentOptions }),
      setup: this.switchSetup(presetId),
    })
    this.options.trace?.(`live engine switch resumed ${target} id=${String(sessionId)}`)
    this.track(target, presetId, record.ownerCtx, agentOptions, handle)
  }

  /** Compose the target preset on the replacement Agent, exactly like a fresh resume. */
  private switchSetup(presetId: string): AgentSetup {
    return async (agentCtx) => {
      installModelSelection(agentCtx)
      const presets = getService(this.options.host, 'agentPresets') as PresetHint | undefined
      if (presets?.mount !== undefined) await presets.mount(agentCtx, presetId)
    }
  }

  /** The preset recorded on a new session's creation metadata. */
  private presetForMeta(meta: CreateAgentOptions['meta']): string | undefined {
    const fromMeta = meta?.agentPreset
    if (typeof fromMeta === 'string' && fromMeta !== '') return fromMeta
    return this.defaultPreset()
  }

  private presetForData(data: ReadonlySessionData): string | undefined {
    try {
      return presetFromLog(data) ?? this.defaultPreset()
    } catch (error: unknown) {
      this.options.trace?.(`data preset lookup failed: ${String(error)}`)
      return this.defaultPreset()
    }
  }

  /**
   * The latest preset recorded for a stored session: the header value followed
   * by every later `agent-preset/selected` event. The log is opened read-only;
   * the selected factory opens it again for real.
   */
  private async presetForResume(id: SessionId, signal: AbortSignal | undefined): Promise<string | undefined> {
    const sessionData = getService(this.options.host, 'sessionData') as PresetDataService | undefined
    if (sessionData === undefined || typeof sessionData.open !== 'function') return this.defaultPreset()
    try {
      const data = await sessionData.open(id, {
        mode: 'read',
        ...(signal === undefined ? {} : { signal }),
      })
      return presetFromLog(data) ?? this.defaultPreset()
    } catch (error: unknown) {
      this.options.trace?.(`resume preset lookup failed id=${String(id)}: ${String(error)}`)
      return this.defaultPreset()
    }
  }

  private defaultPreset(): string | undefined {
    const presets = getService(this.options.host, 'agentPresets') as PresetHint | undefined
    return presets?.defaultId
  }

  /** Select the engine for one preset id. */
  private engineFor(preset: string | undefined): EngineKind {
    const usePi = preset === undefined || preset === ''
      ? this.options.fallback === 'pi'
      : preset === this.options.piPresetId
    this.options.trace?.(`mode dispatch preset=${preset ?? '<none>'} engine=${usePi ? 'pi' : 'native'}`)
    return usePi ? 'pi' : 'native'
  }

  private factoryFor(engine: EngineKind): CompatAgentFactory {
    return engine === 'pi' ? this.options.pi : this.options.native
  }
}

/**
 * Patch the native loop factory's entry points so every request first consults
 * the dispatcher. 0.4 exposes a single `start`; 0.3 exposes
 * createAgent/resume/createFromData. The registration remains untouched,
 * which keeps the hot swap reversible and native factory ownership intact.
 */
export function installModeDispatcher(
  ctx: Context,
  options: {
    readonly piPresetId: string
    readonly fallback: 'pi' | 'native'
    readonly pi: CompatAgentFactory
    readonly trace?: (line: string) => void
  },
): ModeAwareAgentFactory {
  const native = nativeAgentFactory(ctx)
  if (native === undefined) throw new Error('dsh-pi-agent: native agent-loop factory is not available')
  const target = native
  const legacy = !hasStart(target) && hasLegacy(target)
  const restores: (() => void)[] = []
  let nativeDelegate: CompatAgentFactory
  let dispatcher: ModeAwareAgentFactory

  if (!legacy) {
    const ownStart = Object.getOwnPropertyDescriptor(target, 'start')
    // Bind the originals before patching: the dispatcher must delegate to the
    // real loop, not back into its own wrapper.
    nativeDelegate = { start: target.start!.bind(target) }
    dispatcher = new ModeAwareAgentFactory({
      host: ctx,
      piPresetId: options.piPresetId,
      fallback: options.fallback,
      pi: options.pi,
      native: nativeDelegate,
      ...(options.trace === undefined ? {} : { trace: options.trace }),
    })
    target.start = (ownerCtx, request) => dispatcher.start(ownerCtx, request)
    restores.push(() => restoreMethod(target, 'start', ownStart))
  } else {
    const ownCreate = Object.getOwnPropertyDescriptor(target, 'createAgent')
    const ownResume = Object.getOwnPropertyDescriptor(target, 'resume')
    const ownCreateFromData = Object.getOwnPropertyDescriptor(target, 'createFromData')
    nativeDelegate = {
      createAgent: target.createAgent!.bind(target),
      resume: target.resume!.bind(target),
      createFromData: target.createFromData!.bind(target),
    }
    dispatcher = new ModeAwareAgentFactory({
      host: ctx,
      piPresetId: options.piPresetId,
      fallback: options.fallback,
      pi: options.pi,
      native: nativeDelegate,
      ...(options.trace === undefined ? {} : { trace: options.trace }),
    })
    target.createAgent = (ownerCtx, createOptions) => dispatcher.createAgent(ownerCtx, createOptions)
    target.resume = (ownerCtx, resumeOptions) => dispatcher.resume(ownerCtx, resumeOptions)
    target.createFromData = (ownerCtx, data, createOptions) =>
      dispatcher.createFromData(ownerCtx, data, createOptions)
    restores.push(() => restoreMethod(target, 'createAgent', ownCreate))
    restores.push(() => restoreMethod(target, 'resume', ownResume))
    restores.push(() => restoreMethod(target, 'createFromData', ownCreateFromData))
  }

  const events = ctx as unknown as {
    on?: (
      name: string,
      listener: (sessionId: SessionId, presetId: string) => void,
      options?: { readonly global?: boolean },
    ) => (() => void) | undefined
  }
  let offPreset: (() => void) | undefined
  try {
    offPreset = events.on?.('agent-preset/selected', (sessionId, presetId) => {
      dispatcher.handlePresetSelected(sessionId, presetId)
    }, { global: true })
  } catch (error: unknown) {
    options.trace?.(`preset change listener failed: ${String(error)}`)
  }
  ctx.effect(() => () => {
    offPreset?.()
    for (const restore of restores) restore()
  }, 'pi-mode.dispatcher')
  options.trace?.(
    `mode-aware dispatcher installed over the native agent-loop (${legacy ? '0.3' : '0.4'} API)`,
  )
  return dispatcher
}

function restoreMethod(target: object, key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor !== undefined) {
    Object.defineProperty(target, key, descriptor)
    return
  }
  delete (target as unknown as Record<string, unknown>)[key]
}

/**
 * Register the `pi` preset when the deployment has an `agentPresets` registry.
 * Registration is optional: without the registry DSH has no mode picker, and
 * the plugin runs in its legacy single-loop form.
 */
export async function registerPiPreset(
  ctx: Context,
  options: {
    readonly id: string
    readonly name: string
    readonly description: string
    readonly order: number
    readonly trace?: (line: string) => void
  },
): Promise<(() => Promise<void>) | undefined> {
  const presets = getService(ctx, 'agentPresets') as PresetRegistry | undefined
  if (presets === undefined || typeof presets.register !== 'function') {
    options.trace?.('agentPresets service absent; PI mode not added to the roster')
    return undefined
  }
  const definition = {
    id: options.id,
    name: options.name,
    description: options.description,
    order: options.order,
    // Pi brings its own prompt, tools and context. The only DSH plugin the
    // preset mounts is the filesystem skill provider: it feeds the host
    // `skills` catalog (the web UI `/` menu) from the project's `.agents/skills`
    // without adding any DSH tool or prompt section to the Pi session.
    // dsh-skill-hub is deliberately not mounted (incompatible with rc.5).
    plugins: [
      { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
    ] as const,
  }
  try {
    const unregister = await presets.register(definition)
    options.trace?.(`PI mode preset registered id=${options.id}`)
    try {
      ctx.effect(() => () => {
        void unregister().catch((error: unknown) => {
          options.trace?.(`PI mode preset unregister failed: ${String(error)}`)
        })
      }, 'pi-mode.preset')
    } catch (error: unknown) {
      // The host may be tearing down while the async registration completes.
      options.trace?.(`PI mode preset effect not installed: ${String(error)}`)
      await unregister().catch(() => undefined)
      return undefined
    }
    return unregister
  } catch (error: unknown) {
    options.trace?.(`PI mode preset registration failed: ${String(error)}`)
    return undefined
  }
}

/**
 * Run `install` once the Host Loader tree has settled, so a native
 * `agent-loop` row inserted later in the same composition is visible.
 */
export function afterLoaderSettles(
  ctx: Context,
  install: (native: NativeFactory | undefined) => void,
  trace?: (line: string) => void,
): void {
  const loader = getService(ctx, 'loader') as { await?: () => Promise<unknown> } | undefined
  if (loader === undefined || typeof loader.await !== 'function') {
    install(nativeAgentFactory(ctx))
    return
  }
  void loader.await().then(() => { install(nativeAgentFactory(ctx)) }, (error: unknown) => {
    trace?.(`loader settle failed: ${String(error)}`)
    install(nativeAgentFactory(ctx))
  })
}
