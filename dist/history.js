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
 *   dsh image         → skipped (attachment refs need the attachment service)
 *   dsh tool-result   → pi toolResult (tool name recovered from the call log)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
/** Pi requires a usage record on every assistant entry; DSH may omit it. */
function toPiUsage(usage) {
    const input = usage?.inputTokens ?? 0;
    const output = usage?.outputTokens ?? 0;
    const cacheRead = usage?.cacheReadTokens ?? 0;
    const cacheWrite = usage?.cacheWriteTokens ?? 0;
    return {
        input,
        output,
        cacheRead,
        cacheWrite,
        totalTokens: usage?.totalTokens ?? input + output + cacheRead + cacheWrite,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
}
/** Map a DSH finish reason to the Pi stopReason vocabulary. */
function mapStopReason(reason, hasToolCalls) {
    if (hasToolCalls)
        return 'toolUse';
    switch (reason?.kind) {
        case 'max-tokens': return 'length';
        case 'aborted': return 'aborted';
        case 'error': return 'error';
        default: return 'stop';
    }
}
/** Convert one DSH content block to Pi blocks; returns [] when skipped. */
function convertBlocks(blocks, logger) {
    const out = [];
    for (const block of blocks) {
        switch (block.type) {
            case 'text':
                out.push({ type: 'text', text: block.text });
                break;
            case 'reasoning':
                out.push({ type: 'thinking', thinking: block.text });
                break;
            case 'tool-call': {
                let argumentsRecord = {};
                if (block.arguments !== '') {
                    try {
                        const parsed = JSON.parse(block.arguments);
                        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                            argumentsRecord = parsed;
                        }
                    }
                    catch {
                        argumentsRecord = { raw: block.arguments };
                    }
                }
                out.push({ type: 'toolCall', id: String(block.id), name: block.name, arguments: argumentsRecord });
                break;
            }
            case 'image':
                // Attachment refs resolve through the attachment service at run time;
                // the rebuild path has no such handle. Text history carries context;
                // images are dropped with a notice.
                logger?.(`[history] skipping image block (attachment ref)`);
                break;
            default:
                break;
        }
    }
    return out;
}
/** Convert a DSH user message to the Pi user message shape. */
function toPiUserMessage(message, logger) {
    const blocks = convertBlocks(message.content, logger);
    const text = blocks
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
    // Pure-text user input takes the compact string form pi writes itself.
    return { role: 'user', content: text === '' ? blocks : text };
}
/** Convert a DSH assistant message to the Pi assistant message shape. */
function toPiAssistantMessage(event, finishReasons, logger) {
    const message = event.data.message;
    const blocks = convertBlocks(message.content, logger);
    if (blocks.length === 0)
        return undefined;
    const hasToolCalls = blocks.some((block) => block.type === 'toolCall');
    const source = message.source;
    return {
        role: 'assistant',
        content: blocks,
        ...(source?.provider !== undefined ? { provider: source.provider } : {}),
        ...(source?.model !== undefined ? { model: source.model } : {}),
        stopReason: mapStopReason(finishReasons.get(event.data.turn), hasToolCalls),
        usage: toPiUsage(event.data.usage),
        timestamp: event.time,
    };
}
/** Convert a DSH tool result to the Pi toolResult message shape. */
function toPiToolResultMessage(event, toolNames, logger) {
    const message = event.data.message;
    const callId = String(message.toolCallId ?? '');
    const content = convertBlocks(message.content, logger);
    return {
        role: 'toolResult',
        content,
        toolCallId: callId,
        toolName: toolNames.get(callId) ?? 'unknown',
        isError: message.isError === true,
    };
}
/** Deterministic 8-char hex entry id from the source event seq. */
function entryId(seq) {
    return `e${seq.toString(16).padStart(7, '0')}`;
}
/**
 * Rebuild a Pi v3 session file from a DSH session's event log.
 *
 * @returns the written file path (the `filePath` argument).
 */
export function buildPiSessionFile(options) {
    const { session, cwd, filePath, logger } = options;
    const toolNames = new Map();
    const finishReasons = new Map();
    const entries = [];
    let parentId = null;
    for (const event of session.snapshotEvents()) {
        switch (event.type) {
            case 'turn/end': {
                const reason = event.data.reason;
                finishReasons.set(event.data.turn, reason);
                break;
            }
            case 'tool/call':
                toolNames.set(String(event.data.callId), event.data.name);
                break;
            case 'user/message': {
                const message = toPiUserMessage(event.data, logger);
                const id = entryId(event.seq);
                entries.push({ type: 'message', id, parentId, timestamp: new Date(event.time).toISOString(), message });
                parentId = id;
                break;
            }
            case 'assistant/message': {
                const message = toPiAssistantMessage(event, finishReasons, logger);
                if (message === undefined)
                    break;
                const id = entryId(event.seq);
                entries.push({ type: 'message', id, parentId, timestamp: new Date(event.time).toISOString(), message });
                parentId = id;
                break;
            }
            case 'tool/result': {
                const message = toPiToolResultMessage(event, toolNames, logger);
                const id = entryId(event.seq);
                entries.push({ type: 'message', id, parentId, timestamp: new Date(event.time).toISOString(), message });
                parentId = id;
                break;
            }
            default:
                break;
        }
    }
    const header = {
        type: 'session',
        version: 3,
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        cwd,
    };
    const lines = [JSON.stringify(header), ...entries.map((entry) => JSON.stringify(entry))];
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${lines.join('\n')}\n`);
    logger?.(`[history] wrote ${entries.length} message entries to ${filePath}`);
    return filePath;
}
