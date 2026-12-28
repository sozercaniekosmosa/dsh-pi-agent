/**
 * Durable-log compatibility tests against DSH's own released V4 format codec
 * and relationship validator (from the installed `@deepseek-ai/dsh-*` 0.3.0
 * packages, not a hand-written mock validator).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import { SessionFormatEventCollector } from '@deepseek-ai/dsh-session-format'
import {
  releasedV4SessionFormatCodec,
  restoreReleasedV4Artifact,
} from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { PiAgent } from '../dist/pi-agent.js'

function freshHeader(id) {
  return {
    version: 4,
    id,
    createdAt: 1790000000000,
    cwd: 'D:/',
    isSeeded: false,
    delegationDepth: 0,
  }
}

function makeSession(header, initialEvents = []) {
  const events = initialEvents.map((event) => ({ ...event }))
  return {
    id: header.id,
    header,
    events,
    get seq() { return events.length },
    append(type, data, options = {}) {
      const { surfaceOp, sourceEventSeqs, ignorable } = options
      const event = {
        type,
        seq: events.length,
        time: 1000 + events.length,
        data,
        ...(surfaceOp === undefined ? {} : { surfaceOp }),
        ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }),
        ...(ignorable === undefined ? {} : { ignorable }),
      }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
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

function userMessage(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function newPiAgent(session) {
  return new PiAgent({
    ctx: new Context(),
    session,
    rpc: settlingRpc(),
    agentOptions: {},
    cwd: 'D:/',
  })
}

/**
 * Encode the logical log as physical V4 rows (JSON-serialized, as persistence
 * would), decode it with DSH's released codec, then run DSH's relationship and
 * vocabulary validation. Throws a SessionFormatError on any invalid log.
 */
function validateWithDsh(header, events) {
  const encodedHeader = releasedV4SessionFormatCodec.encodeHeader(header, 0)
  const decoder = releasedV4SessionFormatCodec.createDecoder(
    JSON.parse(JSON.stringify(encodedHeader)),
    'strict',
  )
  const collector = new SessionFormatEventCollector()
  for (const event of events) {
    const encoded = releasedV4SessionFormatCodec.encodeEvent(event)
    decoder.decodeRow(JSON.parse(JSON.stringify(encoded)), collector)
  }
  const inheritedEventCount = decoder.finish(collector) ?? 0
  const artifact = {
    header: decoder.header,
    events: collector.values,
    inheritedEventCount,
  }
  restoreReleasedV4Artifact(artifact, KNOWN_SESSION_EVENT_TYPES)
  return artifact
}

/** Append the durable events a native DSH turn writes (system prompt included). */
function appendNativeTurn(session, turn, text) {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  session.append('system/message', {
    turn,
    step: 1,
    message: createSystemMessage('Native preset system prompt.'),
  }, { surfaceOp: 'append' })
  session.append('user/message', userMessage(text), { surfaceOp: 'append' })
  session.append('assistant/message', {
    turn,
    step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: 'native reply' }],
      source: { provider: 'test', model: 'test-model' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

/** A Pi-only log written by a pre-fix build: valid V4, but no protected head. */
function legacyPiEvents() {
  return [
    { seq: 0, time: 1000, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, time: 1001, type: 'step/start', data: { turn: 1, step: 1 } },
    { seq: 2, time: 1002, type: 'user/message', data: userMessage('old'), surfaceOp: 'append' },
    {
      seq: 3,
      time: 1003,
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'old reply' }],
          source: { provider: 'test', model: 'test-model' },
        }),
        stream: [],
      },
      surfaceOp: 'append',
    },
    { seq: 4, time: 1004, type: 'step/end', data: { turn: 1, step: 1 } },
    { seq: 5, time: 1005, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

test('fresh Pi session writes a protected system head that passes DSH v4 validation', async () => {
  const header = freshHeader('session-fresh-format')
  const session = makeSession(header)
  const agent = newPiAgent(session)

  agent.followup(userMessage('hello'))
  await agent.whenIdle()

  const indexOf = (type) => session.events.findIndex((event) => event.type === type)
  assert.ok(indexOf('turn/start') >= 0)
  assert.ok(indexOf('step/start') > indexOf('turn/start'))
  assert.equal(indexOf('system/message'), indexOf('step/start') + 1)
  assert.equal(indexOf('user/message'), indexOf('system/message') + 1)
  const head = session.events[indexOf('system/message')]
  assert.equal(head.surfaceOp, 'append')
  assert.deepEqual(head.data.message.content, [])
  const artifact = validateWithDsh(header, session.events)
  assert.equal(
    artifact.events.findIndex((event) => event.type === 'system/message'),
    artifact.events.findIndex((event) => event.type === 'step/start') + 1,
  )
  assert.equal(
    artifact.events.findIndex((event) => event.type === 'user/message'),
    artifact.events.findIndex((event) => event.type === 'system/message') + 1,
  )
  agent.dispose()
})

test('Pi -> native -> Pi resume keeps DSH v4 turn numbering and relationships valid', async () => {
  const header = freshHeader('session-switch-format')
  const session = makeSession(header)
  const firstPi = newPiAgent(session)

  firstPi.followup(userMessage('pi turn'))
  await firstPi.whenIdle()
  firstPi.dispose()

  // The native loop takes over the same durable session and writes turn 2.
  appendNativeTurn(session, 2, 'native turn')
  validateWithDsh(header, session.events)

  // Switching back to Pi resumes the log: turn 3, no second surface head.
  const resumedPi = newPiAgent(session)
  resumedPi.followup(userMessage('pi resumed'))
  await resumedPi.whenIdle()
  resumedPi.dispose()

  const piTurnStarts = session.events.filter((event) => event.type === 'turn/start')
  assert.deepEqual(piTurnStarts.map((event) => event.data.turn), [1, 2, 3])
  const systems = session.events.filter((event) => event.type === 'system/message')
  assert.equal(systems.length, 2, 'one Pi head plus one native system prompt')
  assert.equal(systems[0].data.message.content.length, 0)
  assert.equal(systems[1].data.message.content[0].text, 'Native preset system prompt.')
  const artifact = validateWithDsh(header, session.events)
  assert.equal(artifact.events.filter((event) => event.type === 'turn/start').length, 3)
})

test('Pi session resumed after a native turn starts at the next turn and validates', async () => {
  const header = freshHeader('session-native-then-pi')
  const session = makeSession(header)

  // Session created on a native preset first: native turn 1 with its own head.
  appendNativeTurn(session, 1, 'native first')
  validateWithDsh(header, session.events)

  const agent = newPiAgent(session)
  agent.followup(userMessage('now pi'))
  await agent.whenIdle()
  agent.dispose()

  const turnStarts = session.events.filter((event) => event.type === 'turn/start')
  assert.deepEqual(turnStarts.map((event) => event.data.turn), [1, 2])
  assert.equal(session.events.filter((event) => event.type === 'system/message').length, 1)
  const artifact = validateWithDsh(header, session.events)
  assert.equal(artifact.events.filter((event) => event.type === 'turn/start').length, 2)
})

test('legacy Pi log without a system head stays valid and never gains a mid-surface head', async () => {
  const header = freshHeader('session-legacy-format')
  const initialEvents = legacyPiEvents()
  // Before the fix: no head at all is accepted by V4 as long as no later
  // system/message tries to become a protected head mid-surface.
  validateWithDsh(header, initialEvents)

  const session = makeSession(header, initialEvents)
  const agent = newPiAgent(session)
  agent.followup(userMessage('continue legacy'))
  await agent.whenIdle()
  agent.dispose()

  assert.equal(session.events.some((event) => event.type === 'system/message'), false)
  const turnStarts = session.events.filter((event) => event.type === 'turn/start')
  assert.deepEqual(turnStarts.map((event) => event.data.turn), [1, 2])
  const artifact = validateWithDsh(header, session.events)
  assert.equal(artifact.events.filter((event) => event.type === 'turn/start').length, 2)
})
