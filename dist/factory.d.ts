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
import type { AgentFactory, AgentHandle, CreateAgentFromDataOptions, CreateAgentOptions, ResumeAgentOptions } from '@deepseek-ai/dsh-agent';
import type { SessionData } from '@deepseek-ai/dsh-session-data';
export interface PiFactoryOptions {
    /** Absolute path to the Pi executable (defaults to `pi` on PATH). */
    piPath?: string;
    /** Working directory for Pi sessions (defaults to process.cwd()). */
    cwd: string;
    /** Pi model route (`provider/model`, e.g. `anthropic/claude-sonnet-4-5`). */
    model?: string;
    /** Diagnostics sink; omit to keep quiet. */
    logger?: (line: string) => void;
    /** Lifecycle trace sink (apply/createAgent/resume); omit to keep quiet. */
    trace?: (line: string) => void;
}
export declare class PiAgentFactory implements AgentFactory {
    private readonly options;
    private readonly registryCtx;
    constructor(options: PiFactoryOptions, registryCtx: Context);
    createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle>;
    createFromData(ownerCtx: Context, data: SessionData, options: CreateAgentFromDataOptions): Promise<AgentHandle>;
    resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle>;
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
