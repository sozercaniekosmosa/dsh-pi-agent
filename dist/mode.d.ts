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
import { type Context } from '@deepseek-ai/cordis';
import type { AgentFactory, AgentHandle, CreateAgentFromDataOptions, CreateAgentOptions, ResumeAgentOptions } from '@deepseek-ai/dsh-agent';
import type { SessionData } from '@deepseek-ai/dsh-session-data';
import type { SessionId } from '@deepseek-ai/dsh-session';
/** Read one optional Host service without a package-level type dependency. */
export declare function getService(ctx: Context, name: string): unknown;
/** The native AgentLoop factory surface the dispatcher patches. */
type NativeFactory = AgentFactory;
/**
 * Locate the native `agent-loop` factory.
 * @param ctx - Host context carrying the `agentLoop` service.
 * @returns the concrete factory, or undefined when the row is disabled/absent.
 */
export declare function nativeAgentFactory(ctx: Context): NativeFactory | undefined;
interface ModeDispatcherOptions {
    readonly host: Context;
    readonly piPresetId: string;
    readonly fallback: 'pi' | 'native';
    readonly pi: AgentFactory;
    readonly native: AgentFactory;
    readonly trace?: (line: string) => void;
}
/** Route create/resume calls to Pi or the native loop based on the session preset. */
export declare class ModeAwareAgentFactory implements AgentFactory {
    private readonly options;
    private readonly records;
    private readonly switches;
    constructor(options: ModeDispatcherOptions);
    createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle>;
    resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle>;
    createFromData(ownerCtx: Context, data: SessionData, options: CreateAgentFromDataOptions): Promise<AgentHandle>;
    /** Keep one live Agent per session and wrap its disposer so stale records cannot leak. */
    private track;
    /**
     * A non-owning handle for a live replacement already installed by a switch.
     * Callers that raced the handoff (DSH's background session promotion) do not
     * own this agent; disposing it must not tear down the session's new loop.
     */
    private borrow;
    /** React to a durable preset change (stock API or dsh-preset-switcher). */
    handlePresetSelected(sessionId: SessionId, presetId: string): void;
    /** Dispose the old loop and resume the same durable session on the new engine. */
    private switchEngine;
    /** Compose the target preset on the replacement Agent, exactly like a fresh resume. */
    private switchSetup;
    /** The preset recorded on a new session's creation metadata. */
    private presetForCreate;
    private presetForData;
    /**
     * The latest preset recorded for a stored session: the header value followed
     * by every later `agent-preset/selected` event. The log is opened read-only;
     * the selected factory opens it again for real.
     */
    private presetForResume;
    private defaultPreset;
    /** Select the engine for one preset id. */
    private engineFor;
    private factoryFor;
}
/**
 * Patch the native loop's create/resume/createFromData entry points so every
 * call first consults the dispatcher. The native registration remains
 * untouched, which keeps the hot swap reversible and factory ownership intact.
 */
export declare function installModeDispatcher(ctx: Context, options: {
    readonly piPresetId: string;
    readonly fallback: 'pi' | 'native';
    readonly pi: AgentFactory;
    readonly trace?: (line: string) => void;
}): ModeAwareAgentFactory;
/**
 * Register the `pi` preset when the deployment has an `agentPresets` registry.
 * Registration is optional: without the registry DSH has no mode picker, and
 * the plugin runs in its legacy single-loop form.
 */
export declare function registerPiPreset(ctx: Context, options: {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly order: number;
    readonly trace?: (line: string) => void;
}): Promise<(() => Promise<void>) | undefined>;
/**
 * Run `install` once the Host Loader tree has settled, so a native
 * `agent-loop` row inserted later in the same composition is visible.
 */
export declare function afterLoaderSettles(ctx: Context, install: (native: NativeFactory | undefined) => void, trace?: (line: string) => void): void;
export {};
