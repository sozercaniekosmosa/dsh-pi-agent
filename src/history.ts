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

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type {
  AssistantMessage,
  ContentBlock,
  ToolResultMessage,
  UserMessage,
} from '@deepseek-ai/dsh-llm'

/** Pi v3 session file entry shapes (structural mirror, no pi dependency). */
export interface PiSessionHeader {
  type: 'session'
  version: 3
  id: string
  timestamp: string
  cwd: string
  parentSession?: string
}

interface PiTextBlock { type: 'text'; text: string }
interface PiThinkingBlock { type: 'thinking'; thinking: string }
interface PiToolCallBlock { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
/** Pi's encoded image part; DSH image blocks are resolved to bytes first. */
interface PiImageBlock { type: 'image'; data: string; mimeType: string }

/** Every Pi content block this bridge can write. */
type PiContentBlock = PiTextBlock | PiThinkingBlock | PiToolCallBlock | PiImageBlock

/** One durable image block of a DSH message (bytes live in the attachment service). */
type ImageBlock = Extract<ContentBlock, { type: 'image' }>

/**
 * Read one durable image attachment back as bytes. Supplied by the caller that
 * owns the mounted attachment service; without it image blocks are dropped
 * with a log notice instead of terminating the rebuild.
 */
export type ReadImage = (ref: ImageBlock['attachment']) => Promise<
  { data: Uint8Array; mediaType?: string } | undefined
>

/** Pi user content may be a bare string; assistant/toolResult content is blocks. */
type PiUserContent = string | PiContentBlock[]
type PiAssistantContent = PiContentBlock[]

/** Pi's per-request token accounting (required on assistant entries). */
export interface PiUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
}

export interface PiMessage {
  role: 'user' | 'assistant' | 'toolResult'
  content: string | PiContentBlock[]
  /** assistant-only */
  provider?: string
  model?: string
  stopReason?: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'
  usage?: PiUsage
  /** toolResult-only */
  toolCallId?: string
  toolName?: string
  isError?: boolean
  timestamp?: number
}

export interface PiMessageEntry {
  type: 'message'
  id: string
  parentId: string | null
  timestamp: string
  message: PiMessage
}

export interface BuildPiSessionFileOptions {
  /** DSH session whose event log is the history source. */
  session: Session
  /** Working directory recorded on the Pi session header. */
  cwd: string
  /** Destination file path for the Pi session. */
  filePath: string
  /** Diagnostics sink. */
  logger?: (line: string) => void
  /** Image byte reader; without it image blocks are dropped with a notice. */
  readImage?: ReadImage
}

/** Pi requires a usage record on every assistant entry; DSH may omit it. */
function toPiUsage(usage: { inputTokens: number; outputTokens: number; totalTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | undefined): PiUsage {
  const input = usage?.inputTokens ?? 0
  const output = usage?.outputTokens ?? 0
  const cacheRead = usage?.cacheReadTokens ?? 0
  const cacheWrite = usage?.cacheWriteTokens ?? 0
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: usage?.totalTokens ?? input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
}

/** Map a DSH finish reason to the Pi stopReason vocabulary. */
function mapStopReason(reason: { kind: string } | undefined, hasToolCalls: boolean): PiMessage['stopReason'] {
  if (hasToolCalls) return 'toolUse'
  switch (reason?.kind) {
    case 'max-tokens': return 'length'
    case 'aborted': return 'aborted'
    case 'error': return 'error'
    default: return 'stop'
  }
}

/** Convert one DSH content block to Pi blocks; returns [] when skipped. */
async function convertBlocks(
  blocks: readonly ContentBlock[],
  logger?: (line: string) => void,
  readImage?: ReadImage,
): Promise<PiContentBlock[]> {
  const out: PiContentBlock[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        out.push({ type: 'text', text: block.text })
        break
      case 'reasoning':
        out.push({ type: 'thinking', thinking: block.text })
        break
      case 'tool-call': {
        let argumentsRecord: Record<string, unknown> = {}
        if (block.arguments !== '') {
          try {
            const parsed: unknown = JSON.parse(block.arguments)
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
              argumentsRecord = parsed as Record<string, unknown>
            }
          } catch {
            argumentsRecord = { raw: block.arguments }
          }
        }
        out.push({ type: 'toolCall', id: String(block.id), name: block.name, arguments: argumentsRecord })
        break
      }
      case 'image': {
        // DSH stores a durable reference; Pi wants the encoded bytes, so the
        // image is read back through the attachment service when one is wired in.
        if (block.offloaded === true) {
          logger?.('[history] skipping offloaded image block')
          break
        }
        if (readImage === undefined) {
          logger?.('[history] skipping image block (no attachment reader)')
          break
        }
        const ref = block.attachment
        if (ref === undefined) break
        try {
          const stored = await readImage(ref)
          if (stored === undefined) {
            logger?.(`[history] skipping image block ${String(ref.attachmentId)} (unreadable attachment)`)
            break
          }
          out.push({
            type: 'image',
            data: Buffer.from(stored.data).toString('base64'),
            mimeType: stored.mediaType ?? ref.mediaType ?? 'image/png',
          })
        } catch (error: unknown) {
          logger?.(`[history] skipping image block ${String(ref.attachmentId)}: ${String(error)}`)
        }
        break
      }
      default:
        break
    }
  }
  return out
}

/** Convert a DSH user message to the Pi user message shape. */
async function toPiUserMessage(
  message: UserMessage,
  logger?: (line: string) => void,
  readImage?: ReadImage,
): Promise<PiMessage> {
  const blocks = await convertBlocks(message.content, logger, readImage)
  const hasNonText = blocks.some((block) => block.type !== 'text')
  const text = blocks
    .filter((block): block is PiTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  // Pure-text user input takes the compact string form pi writes itself; a
  // message carrying an image keeps the block array so the pixels survive.
  return { role: 'user', content: text === '' || hasNonText ? blocks : text }
}

/** Convert a DSH assistant message to the Pi assistant message shape. */
async function toPiAssistantMessage(
  event: SessionEvent<'assistant/message'>,
  finishReasons: ReadonlyMap<number, { kind: string }>,
  logger?: (line: string) => void,
  readImage?: ReadImage,
): Promise<PiMessage | undefined> {
  const message = event.data.message as AssistantMessage
  const blocks = await convertBlocks(message.content, logger, readImage)
  if (blocks.length === 0) return undefined
  const hasToolCalls = blocks.some((block) => block.type === 'toolCall')
  const source = message.source as { kind?: string; provider?: string; model?: string } | undefined
  return {
    role: 'assistant',
    content: blocks,
    ...(source?.provider !== undefined ? { provider: source.provider } : {}),
    ...(source?.model !== undefined ? { model: source.model } : {}),
    stopReason: mapStopReason(finishReasons.get(event.data.turn), hasToolCalls),
    usage: toPiUsage(event.data.usage),
    timestamp: event.time,
  }
}

/** Convert a DSH tool result to the Pi toolResult message shape. */
async function toPiToolResultMessage(
  event: SessionEvent<'tool/result'>,
  toolNames: ReadonlyMap<string, string>,
  logger?: (line: string) => void,
  readImage?: ReadImage,
): Promise<PiMessage> {
  const message = event.data.message as ToolResultMessage
  const callId = String(message.toolCallId ?? '')
  const content = await convertBlocks(message.content, logger, readImage)
  return {
    role: 'toolResult',
    content,
    toolCallId: callId,
    toolName: toolNames.get(callId) ?? 'unknown',
    isError: message.isError === true,
  }
}

/** Deterministic 8-char hex entry id from the source event seq. */
function entryId(seq: number): string {
  return `e${seq.toString(16).padStart(7, '0')}`
}

/**
 * Rebuild a Pi v3 session file from a DSH session's event log.
 *
 * @returns the written file path (the `filePath` argument).
 */
export async function buildPiSessionFile(options: BuildPiSessionFileOptions): Promise<string> {
  const { session, cwd, filePath, logger, readImage } = options

  const toolNames = new Map<string, string>()
  const finishReasons = new Map<number, { kind: string }>()
  const entries: PiMessageEntry[] = []
  let parentId: string | null = null

  for (const event of session.snapshotEvents()) {
    switch (event.type) {
      case 'turn/end': {
        const reason = event.data.reason
        finishReasons.set(event.data.turn, reason as { kind: string })
        break
      }
      case 'tool/call':
        toolNames.set(String(event.data.callId), event.data.name)
        break
      case 'user/message': {
        const message = await toPiUserMessage(event.data as UserMessage, logger, readImage)
        const id = entryId(event.seq)
        entries.push({ type: 'message', id, parentId, timestamp: new Date(event.time).toISOString(), message })
        parentId = id
        break
      }
      case 'assistant/message': {
        const message = await toPiAssistantMessage(event, finishReasons, logger, readImage)
        if (message === undefined) break
        const id = entryId(event.seq)
        entries.push({ type: 'message', id, parentId, timestamp: new Date(event.time).toISOString(), message })
        parentId = id
        break
      }
      case 'tool/result': {
        const message = await toPiToolResultMessage(event, toolNames, logger, readImage)
        const id = entryId(event.seq)
        entries.push({ type: 'message', id, parentId, timestamp: new Date(event.time).toISOString(), message })
        parentId = id
        break
      }
      default:
        break
    }
  }

  const header: PiSessionHeader = {
    type: 'session',
    version: 3,
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    cwd,
  }
  const lines = [JSON.stringify(header), ...entries.map((entry) => JSON.stringify(entry))]
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${lines.join('\n')}\n`)
  logger?.(`[history] wrote ${entries.length} message entries to ${filePath}`)
  return filePath
}
