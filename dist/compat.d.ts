/**
 * DSH 0.3 / 0.4 AgentFactory compatibility.
 *
 * DSH 0.3 registered a factory with three methods (`createAgent`,
 * `createFromData`, `resume`). DSH 0.4 replaced them with a single `start`
 * request entry point. The plugin ships one package that must keep working on
 * both lines, so runtime code detects the host shape and drives the matching
 * entry points while the shared types below describe the legacy calls without
 * making the 0.4 build depend on 0.3 packages.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { AgentFactory, AgentHandle, AgentStartRequest, CreateAgentOptions } from '@deepseek-ai/dsh-agent';
import type { SessionHeaderMeta, SessionId } from '@deepseek-ai/dsh-session';
import type { ReadonlySessionData, SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data';
/** DSH 0.3 `CreateAgentOptions` (the 0.4 type dropped seed/fork fields). */
export interface LegacyCreateAgentOptions {
    readonly sessionId: SessionId;
    readonly meta?: SessionHeaderMeta;
    readonly seed?: SessionDataCreateOptions['seed'];
    readonly inheritedEventCount?: SessionDataCreateOptions['inheritedEventCount'];
    readonly parentSource?: SessionDataCreateOptions['parentSource'];
    readonly agentOptions?: CreateAgentOptions['agentOptions'];
    readonly signal?: AbortSignal;
    readonly setup?: CreateAgentOptions['setup'];
}
/** DSH 0.3 `ResumeAgentOptions`. */
export interface LegacyResumeAgentOptions {
    readonly resumeSessionId: SessionId;
    readonly agentOptions?: CreateAgentOptions['agentOptions'];
    readonly signal?: AbortSignal;
    readonly setup?: CreateAgentOptions['setup'];
}
/** DSH 0.3 `CreateAgentFromDataOptions`. */
export interface LegacyCreateAgentFromDataOptions {
    readonly mode: 'create' | 'restore';
    readonly agentOptions?: CreateAgentOptions['agentOptions'];
    readonly signal?: AbortSignal;
    readonly setup?: CreateAgentOptions['setup'];
}
/** The legacy three-method factory surface. */
export interface LegacyAgentFactory {
    createAgent(ownerCtx: Context, options: LegacyCreateAgentOptions): Promise<AgentHandle>;
    createFromData(ownerCtx: Context, data: SessionData, options: LegacyCreateAgentFromDataOptions): Promise<AgentHandle>;
    resume(ownerCtx: Context, options: LegacyResumeAgentOptions): Promise<AgentHandle>;
}
/** A factory that may expose the 0.4 entry point, the 0.3 methods, or both. */
export type CompatAgentFactory = Partial<AgentFactory> & Partial<LegacyAgentFactory>;
/** Read access to stored session data used by the preset dispatcher. */
export interface PresetDataService {
    open(id: SessionId, options: {
        readonly mode: 'read';
        readonly signal?: AbortSignal;
    }): Promise<ReadonlySessionData>;
}
export declare function hasStart(factory: unknown): factory is Pick<AgentFactory, 'start'>;
export declare function hasLegacy(factory: unknown): factory is LegacyAgentFactory;
/**
 * Call a factory's resume path in the API style the host uses. In 0.4 mode
 * `start({ kind: 'resume' })` is canonical; in 0.3 mode the legacy `resume`
 * method is. Both factories in this package implement both surfaces, so the
 * explicit style keeps a 0.3 host on its legacy contract and vice versa.
 */
export declare function resumeFactory(factory: CompatAgentFactory, hostApi: 'start' | 'legacy', ownerCtx: Context, options: LegacyResumeAgentOptions): Promise<AgentHandle>;
export declare function startRequestFactory(factory: CompatAgentFactory, hostApi: 'start' | 'legacy', ownerCtx: Context, request: AgentStartRequest): Promise<AgentHandle>;
