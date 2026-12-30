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

test('fresh Pi session writes an empty protected system/message before the first user message', async () => {
  const events = []
  const session = {
    id: 'session-fresh',
    header: { id: 'session-fresh', version: 4, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 1000 + events.length, data, ...options }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
    events,
  }
  const agent = new PiAgent({
    ctx: new Context(),
    session,
    rpc: settlingRpc(),
    agentOptions: {},
    cwd: 'D:/',
  })

  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
  await agent.whenIdle()

  const systemIndex = events.findIndex((event) => event.type === 'system/message')
  const userIndex = events.findIndex((event) => event.type === 'user/message')
  assert.ok(systemIndex >= 0, 'system/message must be present')
  assert.ok(userIndex > systemIndex, 'system/message must precede the first user message')
  assert.equal(events[systemIndex].surfaceOp, 'append')
  assert.equal(events[systemIndex].data.message.role, 'system')
  assert.deepEqual(events[systemIndex].data.message.content, [])
  assert.equal(events[systemIndex].data.turn, 1)
  assert.equal(events[systemIndex].data.step, 1)
  agent.dispose()
})

test('Pi agent never injects a system/message into a log that already has a surface', async () => {
  const events = [
    { type: 'user/message', seq: 0, time: 1000, data: { content: [{ type: 'text', text: 'old' }] }, surfaceOp: 'append' },
    { type: 'turn/start', seq: 1, time: 1001, data: { turn: 1 } },
    { type: 'turn/end', seq: 2, time: 1002, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const session = {
    id: 'session-legacy',
    header: { id: 'session-legacy', version: 4, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 2000 + events.length, data, ...options }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
    events,
  }
  const agent = new PiAgent({
    ctx: new Context(),
    session,
    rpc: settlingRpc(),
    agentOptions: {},
    cwd: 'D:/',
  })

  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } }))
  await agent.whenIdle()

  assert.equal(events.slice(3).some((event) => event.type === 'system/message'), false)
  agent.dispose()
})

test('wake starts pending input that was queued without a wakeup', async () => {
  const events = []
  const session = {
    id: 'session-sleeping',
    header: { id: 'session-sleeping', version: 4, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 3000 + events.length, data, ...options }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
    events,
  }
  const agent = new PiAgent({
    ctx: new Context(),
    session,
    rpc: settlingRpc(),
    agentOptions: {},
    cwd: 'D:/',
  })

  agent.send(
    createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } }),
    'next-turn',
    false,
  )
  assert.equal(
    events.some((event) => event.type === 'turn/start'),
    false,
    'queueing without wakeup must not start a turn',
  )

  agent.wake()
  await agent.whenIdle()

  assert.equal(events.find((event) => event.type === 'turn/start')?.data.turn, 1)
  assert.equal(events.find((event) => event.type === 'user/message')?.data.content[0].text, 'queued')
  assert.equal(events.at(-1)?.type, 'turn/end')
  agent.dispose()
})

test('wake consumes context injected into the next-step queue while idle', async () => {
  const events = []
  const session = {
    id: 'session-injected',
    header: { id: 'session-injected', version: 4, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 4000 + events.length, data, ...options }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
    events,
  }
  const agent = new PiAgent({
    ctx: new Context(),
    session,
    rpc: settlingRpc(),
    agentOptions: {},
    cwd: 'D:/',
  })

  agent.inject(createUserMessage({ content: [{ type: 'text', text: 'injected context' }], source: { kind: 'user' } }))
  assert.equal(events.some((event) => event.type === 'turn/start'), false)
  agent.wake()
  await agent.whenIdle()

  assert.equal(events.find((event) => event.type === 'turn/start')?.data.turn, 1)
  assert.equal(events.find((event) => event.type === 'user/message')?.data.content[0].text, 'injected context')
  assert.equal(events.at(-1)?.type, 'turn/end')
  agent.dispose()
})
