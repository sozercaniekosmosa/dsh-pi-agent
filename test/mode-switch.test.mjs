import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ModeAwareAgentFactory, installModeDispatcher } from '../dist/mode.js'

function fakeAgent(id, options = {}) {
  return {
    id,
    status: options.status ?? 'idle',
    whenIdle: options.whenIdle ?? (() => Promise.resolve()),
    model: { current: () => (options.modelOverride ? options.modelOverride() : { provider: 'test', model: 'm' }) },
    options: {},
    session: { id },
  }
}

function fakeFactory(kind, calls, options = {}) {
  return {
    async start(_ownerCtx, request) {
      const method = request.kind === 'create' ? 'create'
        : request.kind === 'resume' ? 'resume'
          : request.kind === 'data' ? 'createFromData' : undefined
      assert.ok(method, `unexpected start request kind: ${String(request.kind)}`)
      const id = request.kind === 'data' ? request.data.header.id : request.sessionId
      calls.push({
        kind, method,
        ...(request.kind === 'create'
          ? { preset: request.meta?.agentPreset }
          : { sessionId: id }),
        ...(request.kind === 'resume' && request.agentOptions !== undefined
          ? { agentOptions: request.agentOptions }
          : {}),
      })
      const agent = fakeAgent(id, options)
      if (request.setup) await request.setup(new Context(), agent)
      return { agent, dispose: async () => { calls.push({ kind, method: 'dispose' }) } }
    },
  }
}

function hostWithPresets(mounted) {
  return {
    get(name) {
      if (name !== 'agentPresets') return undefined
      return {
        defaultId: 'standard',
        async mount(_ctx, id) { mounted.push(id) },
      }
    },
  }
}

function hostWithLog(mounted, openImpl) {
  return {
    get(name) {
      if (name === 'agentPresets') return hostWithPresets(mounted).get(name)
      if (name === 'sessionData') return { open: openImpl }
      return undefined
    },
  }
}

function logData(id, headerPreset, selected = []) {
  return {
    header: { id, ...(headerPreset === undefined ? {} : { agentPreset: headerPreset }) },
    snapshotEvents: () => selected.map((agentPreset) => ({ type: 'agent-preset/selected', data: { agentPreset } })),
  }
}

async function tick() {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

test('live preset change swaps Pi session to native loop and back', async () => {
  const calls = []
  const mounted = []
  const pi = fakeFactory('pi', calls)
  const native = fakeFactory('native', calls)
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi,
    native,
  })
  const ownerCtx = new Context()
  const handle = await dispatcher.start(ownerCtx, {
    kind: 'create',
    sessionId: 'session-1',
    meta: { agentPreset: 'pi' },
  })
  assert.equal(handle.agent.id, 'session-1')

  dispatcher.handlePresetSelected('session-1', 'ptc')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-1', agentOptions: { provider: 'test', model: 'm' } },
  ])
  assert.deepEqual(mounted, ['ptc'])

  dispatcher.handlePresetSelected('session-1', 'pi')
  await tick()
  assert.deepEqual(calls.slice(3), [
    { kind: 'native', method: 'dispose' },
    { kind: 'pi', method: 'resume', sessionId: 'session-1', agentOptions: { provider: 'test', model: 'm' } },
  ])
  assert.deepEqual(mounted, ['ptc', 'pi'])
})

test('same-engine preset change and unknown/disposed sessions do not swap loops', async () => {
  const calls = []
  const mounted = []
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls),
    native: fakeFactory('native', calls),
  })
  const handle = await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-same',
    meta: { agentPreset: 'standard' },
  })
  // native -> native and pi -> pi are preset-only changes: no dispose/resume.
  dispatcher.handlePresetSelected('session-same', 'ptc')
  dispatcher.handlePresetSelected('no-such-session', 'pi')
  await tick()
  assert.deepEqual(calls, [{ kind: 'native', method: 'create', preset: 'standard' }])
  // A disposed session must not be resurrected by a late preset event.
  await handle.dispose()
  dispatcher.handlePresetSelected('session-same', 'pi')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'native', method: 'create', preset: 'standard' },
    { kind: 'native', method: 'dispose' },
  ])
})

test('rapid preset flips are serialized and end on the last engine', async () => {
  const calls = []
  const mounted = []
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls),
    native: fakeFactory('native', calls),
  })
  await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-flip',
    meta: { agentPreset: 'pi' },
  })
  dispatcher.handlePresetSelected('session-flip', 'ptc')
  dispatcher.handlePresetSelected('session-flip', 'pi')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-flip', agentOptions: { provider: 'test', model: 'm' } },
    { kind: 'native', method: 'dispose' },
    { kind: 'pi', method: 'resume', sessionId: 'session-flip', agentOptions: { provider: 'test', model: 'm' } },
  ])
  assert.deepEqual(mounted, ['ptc', 'pi'])
})

test('installer wires the global agent-preset/selected event to the live switch', async () => {
  const calls = []
  const mounted = []
  const listeners = new Map()
  const effects = []
  const nativeTarget = fakeFactory('native', calls)
  const nativeLoop = { factory: nativeTarget }
  const originalStart = nativeTarget.start
  const ctx = {
    get(name) {
      if (name === 'agentLoop') return nativeLoop
      if (name === 'agentPresets') return hostWithPresets(mounted).get(name)
      return undefined
    },
    on(name, listener, opts) {
      listeners.set(name, { listener, opts })
      return () => listeners.delete(name)
    },
    effect(fn) { effects.push(fn) },
  }
  installModeDispatcher(ctx, {
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls),
  })
  // The regression: without this global listener a mode switch in the UI
  // silently kept the old engine running on the session.
  assert.equal(listeners.get('agent-preset/selected')?.opts?.global, true)
  const emit = (sessionId, presetId) => listeners.get('agent-preset/selected')?.listener(sessionId, presetId)

  await nativeTarget.start(new Context(), {
    kind: 'create', sessionId: 'session-wired', meta: { agentPreset: 'pi' },
  })
  emit('session-wired', 'ptc')
  await tick()
  emit('session-wired', 'pi')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-wired', agentOptions: { provider: 'test', model: 'm' } },
    { kind: 'native', method: 'dispose' },
    { kind: 'pi', method: 'resume', sessionId: 'session-wired', agentOptions: { provider: 'test', model: 'm' } },
  ])
  assert.deepEqual(mounted, ['ptc', 'pi'])

  // Teardown restores the native factory and unsubscribes the listener.
  // Cordis effects return their cleanup callback; invoke it like the host does.
  for (const fn of effects) fn()()
  assert.equal(nativeTarget.start, originalStart)
  assert.equal(listeners.has('agent-preset/selected'), false)
})

test('live switch waits for a running turn before disposing the old loop', async () => {
  const calls = []
  const mounted = []
  const gate = Promise.withResolvers()
  const pi = fakeFactory('pi', calls, { status: 'running', whenIdle: () => gate.promise })
  const native = fakeFactory('native', calls)
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi,
    native,
  })
  await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-running',
    meta: { agentPreset: 'pi' },
  })

  dispatcher.handlePresetSelected('session-running', 'ptc')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
  ])
  gate.resolve()
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-running', agentOptions: { provider: 'test', model: 'm' } },
  ])
})

test('resume routes by the latest durable preset in the log, not the header', async () => {
  const calls = []
  const mounted = []
  // header says pi, but the log later selected ptc -> native must win on resume.
  const byId = {
    'session-log-ptc': logData('session-log-ptc', 'pi', ['ptc']),
    // header says standard, but the log later selected pi -> pi must win.
    'session-log-pi': logData('session-log-pi', 'standard', ['standard', 'pi']),
  }
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithLog(mounted, async (id) => byId[id]),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls),
    native: fakeFactory('native', calls),
  })
  const ownerCtx = new Context()
  await dispatcher.start(ownerCtx, { kind: 'resume', sessionId: 'session-log-ptc' })
  await dispatcher.start(ownerCtx, { kind: 'resume', sessionId: 'session-log-pi' })
  // createFromData reads the same durable log: latest selection wins there too.
  await dispatcher.start(ownerCtx, {
    kind: 'data', data: logData('session-data-pi', 'standard', ['pi']),
  })
  assert.deepEqual(calls, [
    { kind: 'native', method: 'resume', sessionId: 'session-log-ptc' },
    { kind: 'pi', method: 'resume', sessionId: 'session-log-pi' },
    { kind: 'pi', method: 'createFromData', sessionId: 'session-data-pi' },
  ])
})

test('resume falls back to the default preset when the session log cannot be opened', async () => {
  const calls = []
  const mounted = []
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithLog(mounted, async () => { throw new Error('log unreadable') }),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls),
    native: fakeFactory('native', calls),
  })
  // defaultId is 'standard' (native); a broken log lookup must not crash resume
  // or silently land on the Pi engine.
  await dispatcher.start(new Context(), { kind: 'resume', sessionId: 'session-broken-log' })
  assert.deepEqual(calls, [
    { kind: 'native', method: 'resume', sessionId: 'session-broken-log' },
  ])
})

test('disposing a running session during a queued switch prevents resurrection', async () => {
  const calls = []
  const mounted = []
  const gate = Promise.withResolvers()
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls, { status: 'running', whenIdle: () => gate.promise }),
    native: fakeFactory('native', calls),
  })
  const handle = await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-disposed-mid-switch',
    meta: { agentPreset: 'pi' },
  })
  dispatcher.handlePresetSelected('session-disposed-mid-switch', 'ptc')
  await tick()
  assert.deepEqual(calls, [{ kind: 'pi', method: 'create', preset: 'pi' }])
  // The owner tears the session down while the switch waits for idle.
  await handle.dispose()
  gate.resolve()
  await tick()
  // Exactly one dispose (the external one) and no resume on the new engine.
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
  ])
})

test('a failed target resume is traced once, does not double-dispose, and does not poison later switches', async () => {
  const calls = []
  const mounted = []
  const traces = []
  let nativeResumeAttempts = 0
  const flakyNative = fakeFactory('native', calls)
  const baseNativeStart = flakyNative.start
  flakyNative.start = async (ownerCtx, request) => {
    if (request.kind === 'resume') {
      nativeResumeAttempts += 1
      if (nativeResumeAttempts === 1) {
        calls.push({ kind: 'native', method: 'resume', sessionId: request.sessionId })
        throw new Error('native loop unavailable')
      }
    }
    return baseNativeStart(ownerCtx, request)
  }
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls),
    native: flakyNative,
    trace: (line) => traces.push(line),
  })
  const ownerCtx = new Context()
  await dispatcher.start(ownerCtx, {
    kind: 'create', sessionId: 'session-fails', meta: { agentPreset: 'pi' },
  })
  dispatcher.handlePresetSelected('session-fails', 'ptc')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-fails' },
  ])
  assert.equal(traces.filter((line) => line.includes('live engine switch FAILED')).length, 1)

  // The failed switch left no live record: a late preset event is a no-op,
  // and a different session can still switch on the same dispatcher.
  dispatcher.handlePresetSelected('session-fails', 'pi')
  await dispatcher.start(ownerCtx, {
    kind: 'create', sessionId: 'session-survives', meta: { agentPreset: 'pi' },
  })
  dispatcher.handlePresetSelected('session-survives', 'ptc')
  await tick()
  assert.deepEqual(calls.slice(3), [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-survives', agentOptions: { provider: 'test', model: 'm' } },
  ])
})

test('live switch carries the current model selection into the replacement agent', async () => {
  const calls = []
  const mounted = []
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls, { modelOverride: () => ({ provider: 'live-provider', model: 'live-model' }) }),
    native: fakeFactory('native', calls),
  })
  await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-model',
    meta: { agentPreset: 'pi' },
    agentOptions: { cwd: 'D:/work', provider: 'stale', model: 'stale' },
  })
  dispatcher.handlePresetSelected('session-model', 'ptc')
  await tick()
  const resume = calls.find((call) => call.method === 'resume')
  // Live model wins over the stale creation-time selection; other options survive.
  assert.deepEqual(resume?.agentOptions, { cwd: 'D:/work', provider: 'live-provider', model: 'live-model' })
})

test('live switch without a live model falls back to the original agentOptions', async () => {
  const calls = []
  const mounted = []
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi: fakeFactory('pi', calls, { modelOverride: () => undefined }),
    native: fakeFactory('native', calls),
  })
  await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-model-fallback',
    meta: { agentPreset: 'pi' },
    agentOptions: { cwd: 'D:/work', provider: 'created', model: 'created' },
  })
  dispatcher.handlePresetSelected('session-model-fallback', 'ptc')
  await tick()
  const resume = calls.find((call) => call.method === 'resume')
  assert.deepEqual(resume?.agentOptions, { cwd: 'D:/work', provider: 'created', model: 'created' })
})

test('a resume that races a live switch waits for it and reuses the replacement agent', async () => {
  const calls = []
  const mounted = []
  const gate = Promise.withResolvers()
  const pi = fakeFactory('pi', calls)
  const startPi = pi.start
  pi.start = async (ownerCtx, request) => {
    const handle = await startPi(ownerCtx, request)
    const dispose = handle.dispose
    handle.dispose = async () => {
      calls.push({ kind: 'pi', method: 'dispose-start' })
      await gate.promise
      await dispose()
    }
    return handle
  }
  const dispatcher = new ModeAwareAgentFactory({
    host: hostWithPresets(mounted),
    piPresetId: 'pi',
    fallback: 'native',
    pi,
    native: fakeFactory('native', calls),
    trace: () => {},
  })
  const ownerCtx = new Context()
  await dispatcher.start(ownerCtx, {
    kind: 'create',
    sessionId: 'session-racing-resume',
    meta: { agentPreset: 'pi' },
  })

  dispatcher.handlePresetSelected('session-racing-resume', 'ptc')
  await tick()
  // DSH's background promotion can resume the session in the gap after the
  // old agent was removed. It must not race the switch to the single writer.
  let joined
  const joining = dispatcher.start(ownerCtx, { kind: 'resume', sessionId: 'session-racing-resume' })
    .then((handle) => { joined = handle })
  await tick()
  assert.equal(joined, undefined)
  gate.resolve()
  await joining
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose-start' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-racing-resume', agentOptions: { provider: 'test', model: 'm' } },
  ])
  // The late caller borrowed the replacement; disposing its handle must not
  // tear the live switched agent down.
  await joined.dispose()
  assert.equal(calls.filter((call) => call.method === 'dispose').length, 1)
  // The borrowed agent is the live one: a later flip still swaps it back.
  dispatcher.handlePresetSelected('session-racing-resume', 'pi')
  await tick()
  assert.deepEqual(calls.slice(4), [
    { kind: 'native', method: 'dispose' },
    { kind: 'pi', method: 'resume', sessionId: 'session-racing-resume', agentOptions: { provider: 'test', model: 'm' } },
  ])
})

test('a dispose error reported after the old agent detached does not abort the switch', async () => {
  const calls = []
  const mounted = []
  const traces = []
  const registry = new Map()
  const pi = fakeFactory('pi', calls)
  const startPi = pi.start
  pi.start = async (ownerCtx, request) => {
    const handle = await startPi(ownerCtx, request)
    handle.dispose = async () => {
      calls.push({ kind: 'pi', method: 'dispose' })
      registry.delete(request.sessionId)
      throw new Error('late teardown failure after detach')
    }
    return handle
  }
  const host = {
    get(name) {
      if (name === 'agents') return { get: (id) => registry.get(id) }
      if (name === 'agentPresets') return hostWithPresets(mounted).get(name)
      return undefined
    },
  }
  const dispatcher = new ModeAwareAgentFactory({
    host,
    piPresetId: 'pi',
    fallback: 'native',
    pi,
    native: fakeFactory('native', calls),
    trace: (line) => traces.push(line),
  })
  const ownerCtx = new Context()
  const initial = await dispatcher.start(ownerCtx, {
    kind: 'create',
    sessionId: 'session-late-dispose-error',
    meta: { agentPreset: 'pi' },
  })
  registry.set('session-late-dispose-error', initial.agent)

  dispatcher.handlePresetSelected('session-late-dispose-error', 'ptc')
  await tick()
  // Native resume proceeded even though the old teardown reported a failure.
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'session-late-dispose-error', agentOptions: { provider: 'test', model: 'm' } },
  ])
  assert.equal(traces.some((line) => line.includes('dispose FAILED')), true)
  assert.equal(traces.some((line) => line.includes('continuing after dispose error')), true)
  assert.equal(traces.some((line) => line.includes('live engine switch FAILED')), false)
})

test('a dispose error leaves a still-registered old agent untouched and does not start a second loop', async () => {
  const calls = []
  const mounted = []
  const traces = []
  const registry = new Map()
  const pi = fakeFactory('pi', calls)
  const startPi = pi.start
  pi.start = async (ownerCtx, request) => {
    const handle = await startPi(ownerCtx, request)
    handle.dispose = async () => {
      calls.push({ kind: 'pi', method: 'dispose' })
      throw new Error('dispose refused while agent is still live')
    }
    return handle
  }
  const host = {
    get(name) {
      if (name === 'agents') return { get: (id) => registry.get(id) }
      if (name === 'agentPresets') return hostWithPresets(mounted).get(name)
      return undefined
    },
  }
  const dispatcher = new ModeAwareAgentFactory({
    host,
    piPresetId: 'pi',
    fallback: 'native',
    pi,
    native: fakeFactory('native', calls),
    trace: (line) => traces.push(line),
  })
  const initial = await dispatcher.start(new Context(), {
    kind: 'create',
    sessionId: 'session-refused-dispose',
    meta: { agentPreset: 'pi' },
  })
  registry.set('session-refused-dispose', initial.agent)

  dispatcher.handlePresetSelected('session-refused-dispose', 'ptc')
  await tick()
  assert.deepEqual(calls, [
    { kind: 'pi', method: 'create', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
  ])
  assert.equal(traces.some((line) => line.includes('live engine switch FAILED')), true)
  assert.equal(traces.some((line) => line.includes('continuing after dispose error')), false)
})
