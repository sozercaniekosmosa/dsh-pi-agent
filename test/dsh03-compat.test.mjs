/**
 * DSH 0.3 compatibility: the same package must expose and route through the
 * legacy three-method AgentFactory (createAgent / createFromData / resume) as
 * well as the 0.4 single `start` entry point.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ModeAwareAgentFactory, installModeDispatcher } from '../dist/mode.js'

function fakeAgent(id) {
  return {
    id,
    status: 'idle',
    whenIdle: () => Promise.resolve(),
    model: { current: () => ({ provider: 'test', model: 'm' }) },
    options: {},
    session: { id },
  }
}

function fakeLegacyFactory(kind, calls) {
  return {
    async createAgent(_ownerCtx, options) {
      calls.push({
        kind, method: 'createAgent', sessionId: options.sessionId,
        ...(options.meta?.agentPreset === undefined ? {} : { preset: options.meta.agentPreset }),
      })
      return { agent: fakeAgent(options.sessionId), dispose: async () => { calls.push({ kind, method: 'dispose' }) } }
    },
    async createFromData(_ownerCtx, data, options) {
      calls.push({ kind, method: 'createFromData', sessionId: data.header.id, mode: options.mode })
      return { agent: fakeAgent(data.header.id), dispose: async () => { calls.push({ kind, method: 'dispose' }) } }
    },
    async resume(_ownerCtx, options) {
      calls.push({
        kind, method: 'resume', sessionId: options.resumeSessionId,
        ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
      })
      return { agent: fakeAgent(options.resumeSessionId), dispose: async () => { calls.push({ kind, method: 'dispose' }) } }
    },
  }
}

function host(preset, logPreset) {
  return {
    get(name) {
      if (name === 'agentPresets') {
        return { defaultId: 'standard', async mount() {} }
      }
      if (name === 'sessionData') {
        return {
          async open(id) {
            return {
              header: { id, ...(logPreset === undefined ? {} : { agentPreset: logPreset }) },
              snapshotEvents: () => [],
            }
          },
        }
      }
      return undefined
    },
  }
}

function logData(id, preset) {
  return {
    header: { id, ...(preset === undefined ? {} : { agentPreset: preset }) },
    snapshotEvents: () => [],
  }
}

async function tick() {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

test('legacy dispatcher exposes createAgent/createFromData/resume and live-switches through legacy resume', async () => {
  const calls = []
  const pi = fakeLegacyFactory('pi', calls)
  const native = fakeLegacyFactory('native', calls)
  const dispatcher = new ModeAwareAgentFactory({
    host: host(),
    piPresetId: 'pi',
    fallback: 'native',
    pi,
    native,
  })
  const ownerCtx = new Context()

  await dispatcher.createAgent(ownerCtx, {
    sessionId: 'legacy-1',
    meta: { agentPreset: 'pi' },
  })
  // A live switch on a 0.3 host must use the legacy resume method, carrying the
  // live model selection like the 0.4 path.
  dispatcher.handlePresetSelected('legacy-1', 'ptc')
  await tick()

  await dispatcher.createFromData(ownerCtx, logData('legacy-data', 'pi'), { mode: 'restore' })
  await dispatcher.resume(ownerCtx, { resumeSessionId: 'legacy-resume' })

  assert.deepEqual(calls, [
    { kind: 'pi', method: 'createAgent', sessionId: 'legacy-1', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native', method: 'resume', sessionId: 'legacy-1', agentOptions: { provider: 'test', model: 'm' } },
    { kind: 'pi', method: 'createFromData', sessionId: 'legacy-data', mode: 'restore' },
    { kind: 'native', method: 'resume', sessionId: 'legacy-resume' },
  ])
})

test('installer patches the DSH 0.3 factory holder path and restores it on teardown', async () => {
  const calls = []
  const effects = []
  const listeners = new Map()
  const nativeService = {
    async createAgent(ownerCtx, options) {
      return fakeLegacyFactory('native-original', calls).createAgent(ownerCtx, options)
    },
    async createFromData(ownerCtx, data, options) {
      return fakeLegacyFactory('native-original', calls).createFromData(ownerCtx, data, options)
    },
    async resume(ownerCtx, options) {
      return fakeLegacyFactory('native-original', calls).resume(ownerCtx, options)
    },
  }
  // Mirrors DSH 0.3 AgentLoop: the service owns the methods, and the plain
  // factory registered on ctx.agents delegates to them dynamically.
  const holder = {
    createAgent: (ownerCtx, options) => nativeService.createAgent(ownerCtx, options),
    createFromData: (ownerCtx, data, options) => nativeService.createFromData(ownerCtx, data, options),
    resume: (ownerCtx, options) => nativeService.resume(ownerCtx, options),
  }
  nativeService.factory = holder
  const originalCreate = nativeService.createAgent
  const originalResume = nativeService.resume
  const originalFromData = nativeService.createFromData
  const ctx = {
    get(name) {
      if (name === 'agentLoop') return nativeService
      if (name === 'agentPresets') return host().get(name)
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
    pi: fakeLegacyFactory('pi', calls),
  })
  assert.equal(listeners.get('agent-preset/selected')?.opts?.global, true)

  await holder.createAgent(new Context(), {
    sessionId: 'legacy-wired',
    meta: { agentPreset: 'pi' },
  })
  listeners.get('agent-preset/selected')?.listener('legacy-wired', 'ptc')
  await tick()

  assert.deepEqual(calls, [
    { kind: 'pi', method: 'createAgent', sessionId: 'legacy-wired', preset: 'pi' },
    { kind: 'pi', method: 'dispose' },
    { kind: 'native-original', method: 'resume', sessionId: 'legacy-wired', agentOptions: { provider: 'test', model: 'm' } },
  ])

  for (const fn of effects) fn()()
  assert.equal(nativeService.createAgent, originalCreate)
  assert.equal(nativeService.resume, originalResume)
  assert.equal(nativeService.createFromData, originalFromData)
  assert.equal(listeners.has('agent-preset/selected'), false)
})
