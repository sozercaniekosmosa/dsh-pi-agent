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
import type { Context } from '@deepseek-ai/cordis';
import { type Agent, type AgentEventDispatch, type AgentOptions, type AgentStatus, type Inbox as InboxContract, type InboxTarget, type Model, type CancelOptions } from '@deepseek-ai/dsh-agent';
import { type MessageId, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { AgentCancelCause, Session, SessionId } from '@deepseek-ai/dsh-session';
import { PiRpcClient } from './rpc-client.ts';
export interface PiAgentOptions {
    /** Base context whose dependency API the agent's own scope inherits. */
    ctx: Context;
    session: Session;
    agentOptions: AgentOptions;
    rpc: PiRpcClient;
    /** Working directory reported on the session header. */
    cwd: string;
    /** Diagnostics sink for image resolution and protocol notices. */
    logger?: (line: string) => void;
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
declare class PiInbox implements InboxContract {
    private readonly session;
    private readonly dispatch;
    private state;
    constructor(session: Session, dispatch: AgentEventDispatch);
    get nextTurn(): readonly UserMessage[];
    get nextStep(): readonly UserMessage[];
    clear(): void;
    append(target: InboxTarget, message: UserMessage): void;
    prepend(target: InboxTarget, message: UserMessage): void;
    replace(messageId: MessageId, newMessage: UserMessage): boolean;
    remove(messageId: MessageId): boolean;
    splice(target: InboxTarget, start: number, deleteCount: number, inserted: UserMessage[]): UserMessage[];
    /**
     * Remove and return the batch one step proposes: pending next-step input
     * followed by the queued turn. Claiming never reports the messages as
     * discarded — they are entering a turn, which the `claimed` event announces.
     */
    claim(target: InboxTarget, turn: number): UserMessage[];
    private locate;
    private mutate;
}
/**
 * Rewrite a leading DSH slash command `/name` into Pi's `/skill:name` when
 * `name` is a loaded Pi skill. Everything else (leading whitespace, arguments,
 * unknown commands, paths, fractions, commands in the middle of the text) is
 * left untouched.
 */
export declare function rewriteLeadingSkillCommand(text: string, skills: ReadonlySet<string> | undefined): string;
export declare class PiAgent implements Agent {
    readonly id: SessionId;
    readonly options: AgentOptions;
    readonly session: Session;
    readonly inbox: PiInbox;
    readonly ctx: Context;
    readonly model: Model;
    private readonly rpc;
    private readonly cwd;
    private readonly scope;
    private readonly dispatch;
    private readonly disposeScope;
    private readonly unwatch;
    private _status;
    private driver;
    private maintenance;
    private maintenanceAbort;
    private turn;
    private step;
    private stepOpen;
    private firstAssistant;
    private aborted;
    private settleResolvers;
    private readonly toolCallSeqs;
    /** Tool calls advertised by the committed assistant message but not yet resolved. */
    private readonly pendingToolCalls;
    private currentProvider;
    private currentModel;
    private selection;
    private attemptCounter;
    private streamRevision;
    private attempt;
    private disposed;
    private wakeRequested;
    private skillCommands;
    private skillCommandsLoading;
    private readonly logger?;
    constructor(options: PiAgentOptions);
    get status(): AgentStatus;
    private setStatus;
    send(message: UserMessage, target: InboxTarget, wakeup: boolean): void;
    followup(message: UserMessage): void;
    steer(message: UserMessage): void;
    /** Forward one live-run steering message, images included. */
    private steerPi;
    /**
     * Translate a leading DSH skill command `/name` to Pi's `/skill:name`.
     * Only names reported by Pi's `get_commands` (`source === 'skill'`) are
     * eligible. The successful response is cached; failures are not cached and
     * leave the text unchanged.
     */
    private preparePromptText;
    private loadSkillCommands;
    private fetchSkillCommands;
    inject(message: UserMessage): void;
    /**
     * DSH 0.4: wake the driver for input already placed in the inbox without
     * inserting a new message. A wake can open a turn for queued next-turn input
     * or, as the native loop does, for injected next-step context waiting alone.
     */
    wake(): void;
    cancel(cause: AgentCancelCause, options?: CancelOptions): void;
    whenIdle(): Promise<void>;
    runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>;
    private drive;
    private runDriver;
    private runTurn;
    private waitSettled;
    private openStep;
    /**
     * DSH v4 requires a protected `system/message` at the head of the surface
     * before any user/assistant/tool message. The native loop writes one on its
     * first step; the Pi loop must do the same, otherwise a later Pi → native
     * switch appends the native system message mid-surface and the session log
     * becomes corrupt on the next resume. An empty system message carries no
     * prompt (nothing is injected into Pi or relayed to a future native turn)
     * while still establishing the protected head.
     */
    private appendSystemHeadIfNeeded;
    private hasSurfaceHead;
    private closeStep;
    /**
     * Close every tool call advertised by an assistant message before a step
     * ends without its result. DSH v4 rejects dangling advertised calls; a call
     * with no durable tool/call is TOOL_NOT_STARTED, and one whose call/record
     * exists without a result is TOOL_OUTCOME_UNKNOWN. The exact repair shapes
     * and ids are those of DSH's interruptedTurnClosers / ToolCallRecovery.
     */
    private repairPendingToolCalls;
    /** One live model attempt per Pi assistant message; the frontend renders it. */
    private openAttempt;
    private onPiEvent;
    /** Tear down: stop Pi and unwind the scoped context. */
    dispose(): void;
}
/** Create a PiAgent instance plus its owning scope and session. */
export declare function createPiAgent(options: PiAgentOptions): PiAgent;
export {};
