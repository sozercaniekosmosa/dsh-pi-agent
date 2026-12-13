/**
 * History handoff — bridge a DSH session's durable event log into a Pi
 * session file.
 *
 * The Pi child processes we spawn (`pi --mode rpc`) normally start with an
 * empty context: the bridge translates new turns as they arrive, but nothing
 * tells the child what happened BEFORE it took over. That is fine for a
 * session born under Pi, and it is the gap this module closes for
 * mid-session handoff: a session that already ran turns under DSH's own
 * loop (or under an earlier Pi child) is rebuilt as a Pi v3 session file, so
 * the new child resumes with the full conversation in its context window.
 *
 * DSH is the durable source of truth. Every turn — DSH-native or Pi-driven —
 * lands in the session's event log (`user/message`, `assistant/message`,
 * `tool/call`, `tool/result`). Each `create`/`resume` rebuilds the Pi file
 * from that log, so the child always sees the complete history regardless of
 * which engine produced any given turn.
 *
 * Pi session files are JSONL, one entry per line:
 *
 *   {"type":"session","version":3,"id":"uuid","timestamp":"…","cwd":"…"}
 *   {"type":"message","id":"a1b2c3d4","parentId":null,"timestamp":"…","message":{…}}
 *
 * The v3 shape is what `pi --session <file>` loads natively (auto-migrated to
 * the current internal version on open). DSH message blocks map to Pi blocks
 * as follows:
 *
 *   dsh text          → pi text
 *   dsh reasoning     → pi thinking
 *   dsh tool-call     → pi toolCall  (arguments JSON string re-parsed)
 *   dsh image         → pi image     (bytes read through the attachment reader)
 *   dsh tool-result   → pi toolResult (tool name recovered from the call log)
 */
import type { Session } from '@deepseek-ai/dsh-session';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
/** Pi v3 session file entry shapes (structural mirror, no pi dependency). */
export interface PiSessionHeader {
    type: 'session';
    version: 3;
    id: string;
    timestamp: string;
    cwd: string;
    parentSession?: string;
}
interface PiTextBlock {
    type: 'text';
    text: string;
}
interface PiThinkingBlock {
    type: 'thinking';
    thinking: string;
}
interface PiToolCallBlock {
    type: 'toolCall';
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}
/** Pi's encoded image part; DSH image blocks are resolved to bytes first. */
interface PiImageBlock {
    type: 'image';
    data: string;
    mimeType: string;
}
/** Every Pi content block this bridge can write. */
type PiContentBlock = PiTextBlock | PiThinkingBlock | PiToolCallBlock | PiImageBlock;
/** One durable image block of a DSH message (bytes live in the attachment service). */
type ImageBlock = Extract<ContentBlock, {
    type: 'image';
}>;
/**
 * Read one durable image attachment back as bytes. Supplied by the caller that
 * owns the mounted attachment service; without it image blocks are dropped
 * with a log notice instead of terminating the rebuild.
 */
export type ReadImage = (ref: ImageBlock['attachment']) => Promise<{
    data: Uint8Array;
    mediaType?: string;
} | undefined>;
/** Pi's per-request token accounting (required on assistant entries). */
export interface PiUsage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        total: number;
    };
}
export interface PiMessage {
    role: 'user' | 'assistant' | 'toolResult';
    content: string | PiContentBlock[];
    /** assistant-only */
    provider?: string;
    model?: string;
    stopReason?: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted';
    usage?: PiUsage;
    /** toolResult-only */
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
    timestamp?: number;
}
export interface PiMessageEntry {
    type: 'message';
    id: string;
    parentId: string | null;
    timestamp: string;
    message: PiMessage;
}
export interface BuildPiSessionFileOptions {
    /** DSH session whose event log is the history source. */
    session: Session;
    /** Working directory recorded on the Pi session header. */
    cwd: string;
    /** Destination file path for the Pi session. */
    filePath: string;
    /** Diagnostics sink. */
    logger?: (line: string) => void;
    /** Image byte reader; without it image blocks are dropped with a notice. */
    readImage?: ReadImage;
}
/**
 * Rebuild a Pi v3 session file from a DSH session's event log.
 *
 * @returns the written file path (the `filePath` argument).
 */
export declare function buildPiSessionFile(options: BuildPiSessionFileOptions): Promise<string>;
export {};
