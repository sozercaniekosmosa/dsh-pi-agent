// Local end-to-end harness: drives the real PiAgent against a real `pi --mode
// rpc` child and a real event-sourced DSH Session, with no DSH app in between.
// Run: node harness.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { PiAgent } from './dist/pi-agent.js'
import { PiRpcClient } from './dist/rpc-client.js'
import { buildPiSessionFile } from './dist/history.js'

const cwd = process.cwd()
const ctx = new Context()

const frames = []
ctx.on('agent/assistant-stream', (payload) => {
  frames.push(payload.frame)
})

const id = `harness-${Date.now().toString(36)}`
// Minimal event-sourced Session stand-in: PiAgent only needs append() and
// snapshotEvents(); the real DSH integration is tested by booting a profile.
const events = []
const session = {
  id,
  header: { version: 4, id, createdAt: Date.now(), cwd, isSeeded: false },
  get seq() { return events.length },
  append(type, data, opts) {
    const event = { type, seq: events.length, time: Date.now(), data, ...(opts ?? {}) }
    events.push(event)
    return event
  },
  snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
}

const piPath = process.env.PI_PATH ?? 'pi'
const rpcLog = process.env.DEBUG ? (line) => console.error('[rpc]', line) : () => {}
const rpc = new PiRpcClient({ cwd, piPath, logger: rpcLog })
const agent = new PiAgent({ ctx, session, agentOptions: {}, rpc, cwd })

const ask = (text) => agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))

ask('Reply with exactly the two characters: OK')
await agent.whenIdle()

ask('Use the bash tool to run `echo tool-works` and then reply with its output only.')
await agent.whenIdle()
await new Promise((resolve) => setTimeout(resolve, 500))

console.log('=== EVENT LOG ===')
for (const event of session.snapshotEvents()) {
  const data = event.data
  const summary = event.type === 'assistant/message'
    ? `${data.message.content.map((b) => b.type).join(',')} stream=${data.stream.length} usage=${JSON.stringify(data.usage ?? null)}`
    : event.type === 'user/message'
      ? JSON.stringify(data.content).slice(0, 70)
      : event.type === 'tool/call' ? `${data.name}(${String(data.arguments).slice(0, 60)})`
        : event.type === 'tool/result' ? `isError=${data.message.isError} ${JSON.stringify(data.message.content).slice(0, 60)}`
          : JSON.stringify(data).slice(0, 70)
  console.log(`${String(event.seq).padStart(3)} ${event.type} ${summary}`)
}

console.log('\n=== STREAM FRAMES ===')
console.log(`total=${frames.length} start=${frames.filter((f) => f.type === 'start').length} chunk=${frames.filter((f) => f.type === 'chunk').length} end=${frames.filter((f) => f.type === 'end').length}`)
console.log('outcomes:', [...new Set(frames.filter((f) => f.type === 'end').map((f) => JSON.stringify(f.outcome)))].join(' '))

console.log('\n=== HISTORY HANDOFF ===')
const filePath = await buildPiSessionFile({
  session,
  cwd,
  filePath: join(tmpdir(), `pi-handoff-${Date.now().toString(36)}.jsonl`),
  logger: (line) => console.log('[history]', line),
})
const lines = readFileSync(filePath, 'utf8').trim().split('\n')
console.log(`entries=${lines.length}`)
for (const line of lines) console.log(line.slice(0, 170))

console.log('\n=== RESUME CHILD (loads the rebuilt file) ===')
const resumed = new PiRpcClient({
  cwd,
  piPath,
  sessionFile: filePath,
  logger: (line) => console.log('[resume-rpc]', line.slice(0, 160)),
})
let answer = ''
const settled = new Promise((resolve) => {
  resumed.onEvent((event) => { if (event.type === 'agent_settled') resolve(undefined) })
})
const off = resumed.onEvent((event) => {
  console.log('[resume-event]', event.type, event.message?.role ?? '')
  if (event.type === 'message_end') {
    const message = event.message
    if (message?.role === 'assistant' && Array.isArray(message.content)) {
      answer = message.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ')
    }
  }
})
await resumed.prompt('In one short sentence: what was the first thing I asked you?')
await settled
await new Promise((resolve) => setTimeout(resolve, 300))
off()
console.log('ANSWER:', JSON.stringify(answer))
resumed.close()

agent.dispose()
process.exit(0)
