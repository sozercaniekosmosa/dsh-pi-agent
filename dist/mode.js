/**
 * Mode-aware loop selection for DSH 0.3.x.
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
import { symbols } from '@deepseek-ai/cordis';
import { installModelSelection } from '@deepseek-ai/dsh-agent';
/** Read one optional Host service without a package-level type dependency. */
export function getService(ctx, name) {
    const getter = ctx.get;
    if (typeof getter !== 'function')
        return undefined;
    try {
        return getter.call(ctx, name);
    }
    catch {
        return undefined;
    }
}
/** Unwrap a traced Cordis service to its concrete implementation. */
function concrete(value) {
    if (value === null || typeof value !== 'object')
        return value;
    const original = value[symbols.original];
    return original ?? value;
}
/**
 * Locate the native `agent-loop` factory.
 * @param ctx - Host context carrying the `agentLoop` service.
 * @returns the concrete factory, or undefined when the row is disabled/absent.
 */
export function nativeAgentFactory(ctx) {
    const service = getService(ctx, 'agentLoop');
    if (service === undefined)
        return undefined;
    const target = concrete(service);
    if (target === null || typeof target !== 'object')
        return undefined;
    const candidate = target;
    return typeof candidate.createAgent === 'function'
        && typeof candidate.resume === 'function'
        && typeof candidate.createFromData === 'function'
        ? candidate
        : undefined;
}
/** Read the latest durable preset selection from a session log or its header. */
function presetFromLog(data) {
    let preset = data.header.agentPreset;
    for (const event of data.snapshotEvents()) {
        const record = event;
        if (record.type !== 'agent-preset/selected')
            continue;
        const selected = record.data?.agentPreset;
        if (typeof selected === 'string')
            preset = selected;
    }
    return preset;
}
/** Route create/resume calls to Pi or the native loop based on the session preset. */
export class ModeAwareAgentFactory {
    options;
    records = new Map();
    switches = new Map();
    constructor(options) {
        this.options = options;
    }
    async createAgent(ownerCtx, options) {
        const preset = this.presetForCreate(options);
        const engine = this.engineFor(preset);
        const handle = await this.factoryFor(engine).createAgent(ownerCtx, options);
        return this.track(engine, preset, ownerCtx, options.agentOptions, handle);
    }
    async resume(ownerCtx, options) {
        const preset = await this.presetForResume(options.resumeSessionId, options.signal);
        const engine = this.engineFor(preset);
        const handle = await this.factoryFor(engine).resume(ownerCtx, options);
        return this.track(engine, preset, ownerCtx, options.agentOptions, handle);
    }
    async createFromData(ownerCtx, data, options) {
        const preset = this.presetForData(data);
        const engine = this.engineFor(preset);
        const handle = await this.factoryFor(engine).createFromData(ownerCtx, data, options);
        return this.track(engine, preset, ownerCtx, options.agentOptions, handle);
    }
    /** Keep one live Agent per session and wrap its disposer so stale records cannot leak. */
    track(engine, preset, ownerCtx, agentOptions, handle) {
        const id = handle.agent.id;
        const record = {
            engine,
            ownerCtx,
            agentOptions,
            preset,
            agent: handle.agent,
            handle,
        };
        const wrapped = {
            agent: handle.agent,
            dispose: async () => {
                if (this.records.get(id) === record)
                    this.records.delete(id);
                await handle.dispose();
            },
        };
        record.handle = wrapped;
        this.records.set(id, record);
        return wrapped;
    }
    /** React to a durable preset change (stock API or dsh-preset-switcher). */
    handlePresetSelected(sessionId, presetId) {
        const record = this.records.get(sessionId);
        if (record === undefined)
            return;
        // Same-engine is a no-op only when no switch is already queued: if one is
        // pending (e.g. waiting for a running turn), this event is the newer user
        // intent and must be queued behind it so the session ends on this preset.
        if (this.engineFor(presetId) === record.engine && !this.switches.has(sessionId)) {
            record.preset = presetId;
            return;
        }
        const tail = this.switches.get(sessionId) ?? Promise.resolve();
        const next = tail.catch(() => undefined).then(() => this.switchEngine(sessionId, presetId));
        this.switches.set(sessionId, next.then(() => undefined, () => undefined));
        void next.catch((error) => {
            this.options.trace?.(`live engine switch FAILED id=${String(sessionId)} preset=${presetId}: ${String(error)}`);
        });
    }
    /** Dispose the old loop and resume the same durable session on the new engine. */
    async switchEngine(sessionId, presetId) {
        const record = this.records.get(sessionId);
        if (record === undefined)
            return;
        const target = this.engineFor(presetId);
        if (target === record.engine) {
            record.preset = presetId;
            return;
        }
        this.options.trace?.(`live engine switch id=${String(sessionId)} ${record.engine}->${target} preset=${presetId}`);
        const liveModel = record.agent.model?.current?.();
        const agentOptions = liveModel === undefined
            ? record.agentOptions
            : { ...record.agentOptions, ...liveModel };
        // A running turn keeps its current driver until idle; swapping mid-stream
        // would lose the settlement events the frontend is still rendering.
        if (record.agent.status === 'running') {
            await record.agent.whenIdle();
        }
        if (this.records.get(sessionId) !== record)
            return;
        await record.handle.dispose();
        if (this.records.get(sessionId) === record)
            this.records.delete(sessionId);
        const handle = await this.factoryFor(target).resume(record.ownerCtx, {
            resumeSessionId: sessionId,
            ...(agentOptions === undefined ? {} : { agentOptions }),
            setup: this.switchSetup(presetId),
        });
        this.track(target, presetId, record.ownerCtx, agentOptions, handle);
    }
    /** Compose the target preset on the replacement Agent, exactly like a fresh resume. */
    switchSetup(presetId) {
        return async (agentCtx) => {
            installModelSelection(agentCtx);
            const presets = getService(this.options.host, 'agentPresets');
            if (presets?.mount !== undefined)
                await presets.mount(agentCtx, presetId);
        };
    }
    /** The preset recorded on a new session's creation metadata. */
    presetForCreate(options) {
        const fromMeta = options.meta?.agentPreset;
        if (typeof fromMeta === 'string' && fromMeta !== '')
            return fromMeta;
        return this.defaultPreset();
    }
    presetForData(data) {
        try {
            return presetFromLog(data) ?? this.defaultPreset();
        }
        catch (error) {
            this.options.trace?.(`createFromData preset lookup failed: ${String(error)}`);
            return this.defaultPreset();
        }
    }
    /**
     * The latest preset recorded for a stored session: the header value followed
     * by every later `agent-preset/selected` event. The log is opened read-only;
     * the selected factory opens it again for real.
     */
    async presetForResume(id, signal) {
        const sessionData = getService(this.options.host, 'sessionData');
        if (sessionData === undefined || typeof sessionData.open !== 'function')
            return this.defaultPreset();
        try {
            const data = await sessionData.open(id, {
                mode: 'read',
                ...(signal === undefined ? {} : { signal }),
            });
            return presetFromLog(data) ?? this.defaultPreset();
        }
        catch (error) {
            this.options.trace?.(`resume preset lookup failed id=${String(id)}: ${String(error)}`);
            return this.defaultPreset();
        }
    }
    defaultPreset() {
        const presets = getService(this.options.host, 'agentPresets');
        return presets?.defaultId;
    }
    /** Select the engine for one preset id. */
    engineFor(preset) {
        const usePi = preset === undefined || preset === ''
            ? this.options.fallback === 'pi'
            : preset === this.options.piPresetId;
        this.options.trace?.(`mode dispatch preset=${preset ?? '<none>'} engine=${usePi ? 'pi' : 'native'}`);
        return usePi ? 'pi' : 'native';
    }
    factoryFor(engine) {
        return engine === 'pi' ? this.options.pi : this.options.native;
    }
}
/**
 * Patch the native loop's create/resume/createFromData entry points so every
 * call first consults the dispatcher. The native registration remains
 * untouched, which keeps the hot swap reversible and factory ownership intact.
 */
export function installModeDispatcher(ctx, options) {
    const native = nativeAgentFactory(ctx);
    if (native === undefined)
        throw new Error('dsh-pi-agent: native agent-loop factory is not available');
    const target = native;
    const ownCreate = Object.getOwnPropertyDescriptor(target, 'createAgent');
    const ownResume = Object.getOwnPropertyDescriptor(target, 'resume');
    const ownCreateFromData = Object.getOwnPropertyDescriptor(target, 'createFromData');
    // Bind the originals before patching: the dispatcher must delegate to the
    // real loop, not back into its own wrapper.
    const nativeDelegate = {
        createAgent: target.createAgent.bind(target),
        resume: target.resume.bind(target),
        createFromData: target.createFromData.bind(target),
    };
    const dispatcher = new ModeAwareAgentFactory({
        host: ctx,
        piPresetId: options.piPresetId,
        fallback: options.fallback,
        pi: options.pi,
        native: nativeDelegate,
        ...(options.trace === undefined ? {} : { trace: options.trace }),
    });
    target.createAgent = (ownerCtx, createOptions) => dispatcher.createAgent(ownerCtx, createOptions);
    target.resume = (ownerCtx, resumeOptions) => dispatcher.resume(ownerCtx, resumeOptions);
    target.createFromData = (ownerCtx, data, createOptions) => dispatcher.createFromData(ownerCtx, data, createOptions);
    const restore = (key, descriptor) => {
        if (descriptor !== undefined) {
            Object.defineProperty(target, key, descriptor);
            return;
        }
        delete target[key];
    };
    const events = ctx;
    let offPreset;
    try {
        offPreset = events.on?.('agent-preset/selected', (sessionId, presetId) => {
            dispatcher.handlePresetSelected(sessionId, presetId);
        }, { global: true });
    }
    catch (error) {
        options.trace?.(`preset change listener failed: ${String(error)}`);
    }
    ctx.effect(() => () => {
        offPreset?.();
        restore('createAgent', ownCreate);
        restore('resume', ownResume);
        restore('createFromData', ownCreateFromData);
    }, 'pi-mode.dispatcher');
    options.trace?.('mode-aware dispatcher installed over the native agent-loop');
    return dispatcher;
}
/**
 * Register the `pi` preset when the deployment has an `agentPresets` registry.
 * Registration is optional: without the registry DSH has no mode picker, and
 * the plugin runs in its legacy single-loop form.
 */
export async function registerPiPreset(ctx, options) {
    const presets = getService(ctx, 'agentPresets');
    if (presets === undefined || typeof presets.register !== 'function') {
        options.trace?.('agentPresets service absent; PI mode not added to the roster');
        return undefined;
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
        ],
    };
    try {
        const unregister = await presets.register(definition);
        options.trace?.(`PI mode preset registered id=${options.id}`);
        try {
            ctx.effect(() => () => {
                void unregister().catch((error) => {
                    options.trace?.(`PI mode preset unregister failed: ${String(error)}`);
                });
            }, 'pi-mode.preset');
        }
        catch (error) {
            // The host may be tearing down while the async registration completes.
            options.trace?.(`PI mode preset effect not installed: ${String(error)}`);
            await unregister().catch(() => undefined);
            return undefined;
        }
        return unregister;
    }
    catch (error) {
        options.trace?.(`PI mode preset registration failed: ${String(error)}`);
        return undefined;
    }
}
/**
 * Run `install` once the Host Loader tree has settled, so a native
 * `agent-loop` row inserted later in the same composition is visible.
 */
export function afterLoaderSettles(ctx, install, trace) {
    const loader = getService(ctx, 'loader');
    if (loader === undefined || typeof loader.await !== 'function') {
        install(nativeAgentFactory(ctx));
        return;
    }
    void loader.await().then(() => { install(nativeAgentFactory(ctx)); }, (error) => {
        trace?.(`loader settle failed: ${String(error)}`);
        install(nativeAgentFactory(ctx));
    });
}
