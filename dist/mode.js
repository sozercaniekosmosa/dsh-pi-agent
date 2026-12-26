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
    constructor(options) {
        this.options = options;
    }
    async createAgent(ownerCtx, options) {
        const preset = this.presetForCreate(options);
        return this.route(preset).createAgent(ownerCtx, options);
    }
    async resume(ownerCtx, options) {
        const preset = await this.presetForResume(options.resumeSessionId, options.signal);
        return this.route(preset).resume(ownerCtx, options);
    }
    async createFromData(ownerCtx, data, options) {
        const preset = this.presetForData(data);
        return this.route(preset).createFromData(ownerCtx, data, options);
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
    route(preset) {
        const usePi = preset === undefined || preset === ''
            ? this.options.fallback === 'pi'
            : preset === this.options.piPresetId;
        this.options.trace?.(`mode dispatch preset=${preset ?? '<none>'} engine=${usePi ? 'pi' : 'native'}`);
        return usePi ? this.options.pi : this.options.native;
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
    ctx.effect(() => () => {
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
