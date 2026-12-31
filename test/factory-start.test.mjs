/**
 * DSH 0.4 AgentFactory contract for PiAgentFactory.
 *
 * The factory owns SessionData acquisition, Session publication, setup and the
 * writer's lifetime. These tests drive the public `start()` entry point with
 * the same three request shapes AgentRegistry sends.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { PiAgentFactory } from '../dist/factory.js'
import { PiAgent } from '../dist/pi-agent.js'

function makeSession(id, cwd) {
  const events = []
  return {
    id,
    header: { version: 4, id, createdAt: 1790000000000, cwd, isSeeded: false, delegationDepth: 0 },
    get seq() { return events.length },
    snapshotEvents: () => events.slice(),
    append(type, data, options = {}) {
      const event = { type, seq: events.length, time: 1000 + events.length, data, ...options }
      events.push(event)
      return event
    },
  }
}

function makeData(id, cwd) {
  const session = makeSession(id, cwd)
  let closed = 0
  let flushed = 0
  return {
    header: session.header,
    session,
    get closed() { return closed },
    get flushed() { return flushed },
    snapshotEvents: session.snapshotEvents,
    flush: async () => { flushed += 1 },
    close: async () => { closed += 1 },
  }
}

function harness(t, { persistence = true } = {}) {
  const host = new Context()
  const writes = []
  const prepared = []
  const entered = []
  const announcements = []
  const detached = []
  const dataById = new Map()

  host.sessionData = {
    async create(id, meta, options) {
      writes.push({ kind: 'create', id, meta, options })
      const data = makeData(id, meta?.cwd ?? 'D:/work')
      dataById.set(id, data)
      return data
    },
    async open(id, options) {
      writes.push({ kind: 'open', id, options })
      const data = dataById.get(id) ?? makeData(id, 'D:/work')
      dataById.set(id, data)
      return data
    },
  }
  host.sessions = {
    prepare(data, options) {
      prepared.push({ data, options })
      return data.session
    },
    enter(session) {
      entered.push(session.id)
      return () => detached.push(`session:${session.id}`)
    },
    announce(session) { announcements.push({ kind: 'session', id: session.id }) },
  }
  host.agents = {
    enter(agent) {
      entered.push(agent.id)
      return () => detached.push(`agent:${agent.id}`)
    },
    async announce(agent, source, signal) {
      announcements.push({ kind: 'agent', id: agent.id, source, signal })
    },
  }
  if (persistence) host.provide('sessionPersistence', { name: 'test-persistence' })

  const factory = new PiAgentFactory({
    cwd: 'D:/work',
    // Native executable, so no shell wrapper is needed on any platform. It
    // exits immediately on Pi's --mode flag; this test only exercises the
    // factory and never sends a prompt to the child.
    piPath: process.execPath,
  }, host)
  return { host, factory, writes, prepared, entered, announcements, detached, dataById, makeData }
}

async function withTempHome(t, fn) {
  const previousHome = process.env.HOME
  const previousProfile = process.env.USERPROFILE
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pi-factory-'))
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  try {
    return await fn(dir)
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = previousProfile
    await rm(dir, { recursive: true, force: true })
  }
}

const createSessionId = (text) => /** @type {any} */ (text)

test('start(create) acquires data, publishes the Pi agent, and releases the writer on dispose', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const ownerCtx = new Context()
    const setupCalls = []
    const controller = new AbortController()
    const handle = await h.factory.start(ownerCtx, {
      kind: 'create',
      sessionId: createSessionId('session-create'),
      meta: { cwd: 'D:/work', agentPreset: 'pi' },
      agentOptions: { provider: 'test', model: 'm' },
      signal: controller.signal,
      setup: (agentCtx, agent) => { setupCalls.push({ agentCtx, agent }) },
    })

    const id = 'session-create'
    assert.equal(handle.agent.id, id)
    assert.ok(handle.agent instanceof PiAgent)
    assert.deepEqual(h.writes, [{
      kind: 'create', id, meta: { cwd: 'D:/work', agentPreset: 'pi' },
      options: { signal: controller.signal },
    }])
    assert.equal(h.prepared.length, 1)
    assert.equal(h.prepared[0].options.mode, 'create')
    assert.equal(setupCalls.length, 1)
    assert.equal(setupCalls[0].agent, handle.agent)
    assert.deepEqual(h.announcements.map(({ agent, signal, ...rest }) => rest), [
      { kind: 'session', id },
      { kind: 'agent', id, source: 'startup' },
    ])
    assert.equal(h.announcements[1].signal, controller.signal)

    const data = h.dataById.get(id)
    await handle.dispose()
    assert.equal(data.closed, 1)
    assert.deepEqual(h.detached, [`agent:${id}`, `session:${id}`])
    await data.close()
    assert.equal(data.closed, 2, 'data.close is owned by the caller-side handle')
  })
})

test('start(data) takes the supplied writer, announces startup, and closes it on teardown', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const data = makeData('session-data', 'D:/work')
    const handle = await h.factory.start(new Context(), {
      kind: 'data',
      data,
      agentOptions: {},
    })

    assert.equal(handle.agent.id, 'session-data')
    assert.deepEqual(h.writes, [])
    assert.equal(h.prepared.length, 1)
    assert.equal(h.prepared[0].data, data)
    assert.equal(h.prepared[0].options.mode, 'create')
    assert.deepEqual(h.announcements.map(({ agent, ...rest }) => rest), [
      { kind: 'session', id: 'session-data' },
      { kind: 'agent', id: 'session-data', source: 'startup', signal: undefined },
    ])

    await handle.dispose()
    assert.equal(data.closed, 1)
  })
})

test('start(resume) opens the writer, restores the Session, and announces resume', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const controller = new AbortController()
    const handle = await h.factory.start(new Context(), {
      kind: 'resume',
      sessionId: createSessionId('session-resume'),
      signal: controller.signal,
      agentOptions: { model: 'm' },
    })

    assert.equal(handle.agent.id, 'session-resume')
    assert.deepEqual(h.writes, [{
      kind: 'open', id: 'session-resume', options: { mode: 'write', signal: controller.signal },
    }])
    assert.equal(h.prepared[0].options.mode, 'restore')
    assert.deepEqual(h.announcements.map(({ agent, signal, ...rest }) => rest), [
      { kind: 'session', id: 'session-resume' },
      { kind: 'agent', id: 'session-resume', source: 'resume' },
    ])

    await handle.dispose()
    assert.equal(h.dataById.get('session-resume').closed, 1)
  })
})

test('setup failure rolls back the agent, Session entry, and writer', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    await assert.rejects(
      h.factory.start(new Context(), {
        kind: 'create',
        sessionId: createSessionId('session-setup-fails'),
        setup: () => { throw new Error('setup refused') },
      }),
      /setup refused/,
    )
    const data = h.dataById.get('session-setup-fails')
    assert.equal(data.closed, 1)
    assert.deepEqual(h.entered, ['session-setup-fails'])
    assert.deepEqual(h.detached, ['session:session-setup-fails'])
    assert.equal(h.announcements.some((entry) => entry.kind === 'agent'), false)
  })
})

test('an aborted data request closes the supplied writer without preparing or announcing', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const data = makeData('session-aborted', 'D:/work')
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      h.factory.start(new Context(), { kind: 'data', data, signal: controller.signal }),
      /aborted/,
    )
    assert.equal(data.closed, 1)
    assert.equal(h.prepared.length, 0)
    assert.deepEqual(h.announcements, [])
  })
})

test('factory unload drains live Pi agents and refuses new starts', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const ownerCtx = new Context()
    const handle = await h.factory.start(ownerCtx, {
      kind: 'create',
      sessionId: createSessionId('session-owned'),
      meta: { cwd: 'D:/work' },
    })
    const data = h.dataById.get('session-owned')
    assert.equal(data.closed, 0)

    await h.host.fiber.dispose()

    assert.equal(data.closed, 1, 'the factory owns and drains its live Agents')
    await handle.dispose()
    assert.equal(data.closed, 1, 'handle disposal stays idempotent after provider unload')
    await assert.rejects(
      () => h.factory.start(ownerCtx, {
        kind: 'create',
        sessionId: createSessionId('session-late'),
        meta: { cwd: 'D:/work' },
      }),
      /not active/,
    )
  })
})

// ---- DSH 0.3 legacy AgentFactory surface ----

test('legacy createAgent forwards seed/fork options and publishes startup', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const seed = [{ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }]
    const parentSource = { sessionId: 'parent-session', endSeq: 1 }
    const handle = await h.factory.createAgent(new Context(), {
      sessionId: /** @type {any} */ ('legacy-create'),
      meta: { cwd: 'D:/work', agentPreset: 'pi', isSeeded: true },
      seed,
      inheritedEventCount: /** @type {any} */ (1),
      parentSource,
      agentOptions: { provider: 'test', model: 'm' },
    })

    assert.equal(handle.agent.id, 'legacy-create')
    assert.ok(handle.agent instanceof PiAgent)
    assert.deepEqual(h.writes, [{
      kind: 'create',
      id: 'legacy-create',
      meta: { cwd: 'D:/work', agentPreset: 'pi', isSeeded: true },
      options: { seed, inheritedEventCount: 1, parentSource },
    }])
    assert.equal(h.prepared[0].options.mode, 'create')
    assert.deepEqual(h.announcements.map(({ agent, signal, ...rest }) => rest), [
      { kind: 'session', id: 'legacy-create' },
      { kind: 'agent', id: 'legacy-create', source: 'startup' },
    ])

    await handle.dispose()
    assert.equal(h.dataById.get('legacy-create').closed, 1)
  })
})

test('legacy createFromData preserves restore mode and announces resume', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const data = makeData('legacy-restore', 'D:/work')
    const handle = await h.factory.createFromData(new Context(), data, { mode: 'restore' })

    assert.equal(handle.agent.id, 'legacy-restore')
    assert.equal(h.prepared[0].options.mode, 'restore')
    assert.deepEqual(h.announcements.map(({ agent, signal, ...rest }) => rest), [
      { kind: 'session', id: 'legacy-restore' },
      { kind: 'agent', id: 'legacy-restore', source: 'resume' },
    ])
    await handle.dispose()
    assert.equal(data.closed, 1)
  })
})

test('legacy resume opens the writer and restores the session', async (t) => {
  await withTempHome(t, async () => {
    const h = harness(t)
    const handle = await h.factory.resume(new Context(), {
      resumeSessionId: /** @type {any} */ ('legacy-resume'),
      agentOptions: { model: 'm' },
    })

    assert.equal(handle.agent.id, 'legacy-resume')
    assert.deepEqual(h.writes, [{
      kind: 'open', id: 'legacy-resume', options: { mode: 'write' },
    }])
    assert.equal(h.prepared[0].options.mode, 'restore')
    assert.deepEqual(h.announcements.map(({ agent, signal, ...rest }) => rest), [
      { kind: 'session', id: 'legacy-resume' },
      { kind: 'agent', id: 'legacy-resume', source: 'resume' },
    ])
    await handle.dispose()
    assert.equal(h.dataById.get('legacy-resume').closed, 1)
  })
})
