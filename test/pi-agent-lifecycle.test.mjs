/**
 * DSH 0.4 Agent lifecycle edges that the web session controller depends on:
 * maintenance owns the idle phase, waking input waits behind it, and an idle
 * cancellation must not arm the next turn.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { PiAgent } from '../dist/pi-agent.js'

function makeSession(id) {
  const events = []
  return {
    id,
    header: { version: 4, id, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 5000 + events.length, data, ...options }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
    events,
  }
}

function manualRpc() {
  const listeners = new Set()
  return {
    running: true,
    async send() { return { success: true, data: {} } },
    prompt: async () => {},
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async abort() {},
    close() {},
    settle() { for (const listener of listeners) listener({ type: 'agent_settled' }) },
  }
}

function user(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

test('waking input waits behind runMaintenance and whenIdle follows the released turn', async () => {
  const session = makeSession('session-maintenance')
  const rpc = manualRpc()
  const agent = new PiAgent({ ctx: new Context(), session, rpc, agentOptions: {}, cwd: 'D:/' })
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const maintenance = agent.runMaintenance(async (signal) => {
    started.resolve(signal)
    await gate.promise
    return 'done'
  })
  assert.equal(agent.status, 'idle', 'public status remains idle during maintenance')
  await started.promise

  agent.followup(user('queued behind maintenance'))
  await Promise.resolve()
  assert.equal(session.events.some((event) => event.type === 'turn/start'), false)

  let idle = false
  const waiting = agent.whenIdle().then(() => { idle = true })
  await Promise.resolve()
  assert.equal(idle, false)

  gate.resolve()
  assert.equal(await maintenance, 'done')
  await new Promise((resolve) => setImmediate(resolve))
  rpc.settle()
  await waiting
  assert.equal(idle, true)
  assert.equal(session.events.find((event) => event.type === 'turn/start')?.data.turn, 1)
  assert.equal(session.events.at(-1)?.type, 'turn/end')
  assert.equal(agent.status, 'idle')
  agent.dispose()
})

test('runMaintenance refuses a second owner while a turn is already driving', async () => {
  const session = makeSession('session-busy')
  const rpc = manualRpc()
  const agent = new PiAgent({ ctx: new Context(), session, rpc, agentOptions: {}, cwd: 'D:/' })
  agent.followup(user('hold the driver'))

  assert.throws(
    () => agent.runMaintenance(async () => 'should not start'),
    /already has active work/,
  )
  await new Promise((resolve) => setImmediate(resolve))
  rpc.settle()
  await agent.whenIdle()
  assert.equal(session.events.filter((event) => event.type === 'turn/end').length, 1)
  agent.dispose()
})

test('cancel during an idle phase does not arm the next follow-up turn', async () => {
  const session = makeSession('session-idle-cancel')
  const rpc = manualRpc()
  const agent = new PiAgent({ ctx: new Context(), session, rpc, agentOptions: {}, cwd: 'D:/' })
  agent.cancel({ kind: 'user' })

  agent.followup(user('runs after idle cancel'))
  await new Promise((resolve) => setImmediate(resolve))
  rpc.settle()
  await agent.whenIdle()

  assert.equal(session.events.find((event) => event.type === 'turn/start')?.data.turn, 1)
  assert.equal(session.events.some((event) => event.type === 'user/message'), true)
  assert.equal(session.events.at(-1)?.type, 'turn/end')
  agent.dispose()
})
