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
import type { Context } from '@deepseek-ai/cordis';
import type { AgentFactory, AgentHandle, AgentStartRequest } from '@deepseek-ai/dsh-agent';
import type { SessionData } from '@deepseek-ai/dsh-session-data';
import type { LegacyAgentFactory, LegacyCreateAgentFromDataOptions, LegacyCreateAgentOptions, LegacyResumeAgentOptions } from './compat.ts';
export interface PiFactoryOptions {
    /** Absolute path to the Pi executable (defaults to `pi` on PATH). */
    piPath?: string;
    /** Working directory for Pi sessions (defaults to process.cwd()). */
    cwd: string;
    /** Pi model route (`provider/model`, e.g. `anthropic/claude-sonnet-4-5`). */
    model?: string;
    /** Pi tool names or glob patterns excluded from every Pi child (`--exclude-tools`). */
    excludeTools?: readonly string[];
    /** Diagnostics sink; omit to keep quiet. */
    logger?: (line: string) => void;
    /** Lifecycle trace sink (apply/start); omit to keep quiet. */
    trace?: (line: string) => void;
}
export declare class PiAgentFactory implements AgentFactory, LegacyAgentFactory {
    private readonly options;
    private readonly registryCtx;
    private readonly live;
    private unloaded;
    constructor(options: PiFactoryOptions, registryCtx: Context);
    /**
     * DSH 0.4's single AgentFactory entry point. The registry resolves a fresh
     * Session, supplied data, or a stored Session into one of three request
     * shapes; all three still produce the same Pi loop and publication order.
     */
    start(ownerCtx: Context, request: AgentStartRequest): Promise<AgentHandle>;
    private startFresh;
    /**
     * `data` always describes new/imported/forked history in DSH 0.4: the
     * registry announces it as `startup`, never `resume`. Taking the request
     * takes ownership of its writer from this point on.
     */
    private startFromData;
    private startResume;
    /**
     * DSH 0.3 entry point: create an empty (or seeded/forked) session. Kept
     * alongside 0.4 `start({ kind: 'create' })` so one package serves both
     * DSH lines; its seed/fork fields are ignored only when the host does not
     * send them.
     */
    createAgent(ownerCtx: Context, options: LegacyCreateAgentOptions): Promise<AgentHandle>;
    /** DSH 0.3 entry point for caller-owned session data (create or restore). */
    createFromData(ownerCtx: Context, data: SessionData, options: LegacyCreateAgentFromDataOptions): Promise<AgentHandle>;
    /** DSH 0.3 entry point: reopen a persisted session for writing. */
    resume(ownerCtx: Context, options: LegacyResumeAgentOptions): Promise<AgentHandle>;
    /** Release a writer acquired for a request that lost its cancellation race. */
    private closeAfterAbort;
    /** Refuse new work once the owning plugin context has begun unloading. */
    private assertActive;
    /**
     * Drain every live Pi handle when the factory's provider unloads. Handles
     * are idempotent, so owner-initiated disposal racing this pass is safe.
     */
    private unload;
    /**
     * Resolve a reader for durable image attachments from the host's attachment
     * service. The service (`@deepseek-ai/dsh-attachment`) is optional host
     * middleware, so it is looked up structurally instead of being declared as a
     * peer dependency: a profile without it simply keeps the ref-only history.
     * @returns the reader, or undefined when no attachment service is mounted.
     */
    private attachmentReader;
    /** Mint the Pi RPC child, build the scoped PiAgent, and publish the pair. */
    private assembleAndPublish;
}
