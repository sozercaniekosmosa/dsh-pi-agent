/**
 * PiRpcClient — spawns a headless `pi --mode rpc` process and speaks the
 * JSONL protocol on stdin/stdout.
 *
 * Commands are JSON objects on stdin; responses and agent events are JSON
 * lines on stdout. Responses carry the caller's `id` for correlation; events
 * are streamed as they occur (see `AgentSessionEvent` in
 * `@earendil-works/pi-coding-agent`).
 */
/** Minimal structural types mirroring Pi's RPC surface (kept local to avoid a hard dependency on pi packages). */
export interface PiCommand {
    id?: string;
    type: string;
    [key: string]: unknown;
}
export interface PiResponse {
    id?: string;
    type: 'response';
    command: string;
    success: boolean;
    data?: unknown;
    error?: string;
}
/** The event envelope Pi streams on stdout during a run. */
export interface PiEvent {
    type: string;
    [key: string]: unknown;
}
/**
 * One base64 image part accepted by Pi's `prompt`/`steer`/`follow_up`.
 * DSH stores images as durable attachment refs, so bytes are resolved through
 * the mounted attachment service before they reach this shape.
 */
export interface PiImageContent {
    type: 'image';
    /** Base64-encoded image bytes. */
    data: string;
    /** e.g. `image/png`, `image/jpeg`, `image/webp`, `image/gif`. */
    mimeType: string;
}
export interface PiRpcClientOptions {
    /** Pi executable; defaults to `pi` resolved from PATH. */
    piPath?: string;
    /** Working directory for the Pi agent session. */
    cwd: string;
    /** Initial model route (`provider/model`), e.g. `anthropic/claude-sonnet-4-5`. */
    model?: string;
    /**
     * Pi session file (v3 JSONL) to load at startup. When provided, the child
     * resumes that conversation — full history in its context window — instead
     * of starting ephemeral (`--no-session`). Used by the mid-session handoff
     * bridge (see history.ts).
     */
    sessionFile?: string;
    /** Abort signal that kills the child process. */
    signal?: AbortSignal;
    /** Log sink for protocol diagnostics. */
    logger?: (line: string) => void;
    /** Pi tool names or glob patterns to hide from the model (`--exclude-tools`). */
    excludeTools?: readonly string[];
}
/**
 * Build the argument vector for one `pi --mode rpc` child. Exported so tests
 * can check both the resume and the ephemeral branch without spawning Pi.
 */
export declare function buildPiRpcArgs(options: {
    sessionFile?: string;
    excludeTools?: readonly string[];
}): string[];
export declare class PiRpcClient {
    readonly cwd: string;
    private readonly proc;
    private readonly events;
    private readonly pending;
    private buffer;
    private closed;
    private nextId;
    private readonly logger?;
    constructor(options: PiRpcClientOptions);
    private onData;
    private dispatch;
    /**
     * Send one command and await its correlated response.
     * @returns the response envelope (success or failure).
     */
    send(command: PiCommand): Promise<PiResponse>;
    /** Send a prompt, optionally with images, and await the terminal `response` (run completion signal). */
    prompt(message: string, images?: readonly PiImageContent[]): Promise<void>;
    /** Abort the active run. */
    abort(): Promise<void>;
    /** Subscribe to agent events. Returns an unsubscribe function. */
    onEvent(listener: (event: PiEvent) => void): () => void;
    /** Resolves when the child process exits. */
    onExit(listener: (info: {
        code: number | null;
        signal: NodeJS.Signals | null;
    }) => void): () => void;
    get running(): boolean;
    close(): void;
}
