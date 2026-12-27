import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { PiAgent } from '../dist/pi-agent.js'

function resumedSession() {
  const events = [
    { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
    { type: 'step/start', seq: 1, time: 1001, data: { turn: 1, step: 1 } },
    { type: 'step/end', seq: 2, time: 1002, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 3, time: 1003, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  return {
    id: 'session-resumed',
    header: { id: 'session-resumed', version: 4, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 2000 + events.length, data, ...options }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
    events,
  }
}

function settlingRpc() {
  const listeners = new Set()
  return {
    running: true,
    async send() { return { success: true, data: {} } },
    async prompt() {
      for (const listener of listeners) listener({ type: 'agent_settled' })
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async abort() {},
    close() {},
  }
}

test('resumed Pi agent continues durable turn numbering instead of repeating turn 1', async () => {
  const session = resumedSession()
  const agent = new PiAgent({
    ctx: new Context(),
    session,
    rpc: settlingRpc(),
    agentOptions: {},
    cwd: 'D:/',
  })

  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } }))
  await agent.whenIdle()

  const appended = session.events.slice(4)
  const turnStart = appended.find((event) => event.type === 'turn/start')
  assert.equal(turnStart?.data.turn, 2)
  const turnEnd = appended.find((event) => event.type === 'turn/end')
  assert.equal(turnEnd?.data.turn, 2)
  const stepStart = appended.find((event) => event.type === 'step/start')
  assert.deepEqual(stepStart?.data, { turn: 2, step: 1 })
  agent.dispose()
})
