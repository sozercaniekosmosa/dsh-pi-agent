import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { PiAgent, rewriteLeadingSkillCommand } from '../dist/pi-agent.js'
import { registerPiPreset } from '../dist/mode.js'

const SKILLS = [{ name: 'skill:check', source: 'skill', description: 'check' }]

function userMessage(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function fakeSession() {
  const events = []
  const id = `test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return {
    id,
    header: { version: 4, id, createdAt: Date.now(), cwd: process.cwd(), isSeeded: false },
    get seq() { return events.length },
    append(type, data, opts) {
      const event = { type, seq: events.length, time: Date.now(), data, ...(opts ?? {}) }
      events.push(event)
      return event
    },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to) },
  }
}

function fakeRpc(getCommands) {
  const listeners = new Set()
  const calls = { prompts: [], sends: [], getCommands: 0 }
  return {
    running: true,
    calls,
    async send(command) {
      calls.sends.push(command)
      if (command.type === 'get_commands') {
        calls.getCommands += 1
        return getCommands()
      }
      return { type: 'response', command: command.type, success: true }
    },
    async prompt(message) {
      calls.prompts.push(message)
      for (const listener of listeners) listener({ type: 'agent_settled' })
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onExit() { return () => undefined },
    abort: async () => undefined,
    close() { this.running = false },
  }
}

function makeAgent(rpc) {
  return new PiAgent({
    ctx: new Context(),
    session: fakeSession(),
    agentOptions: {},
    rpc,
    cwd: process.cwd(),
  })
}

async function ask(agent, text) {
  agent.followup(userMessage(text))
  await agent.whenIdle()
}

test('rewriteLeadingSkillCommand rewrites only known leading DSH commands', () => {
  const skills = new Set(['check'])
  assert.equal(rewriteLeadingSkillCommand('/check x', skills), '/skill:check x')
  assert.equal(rewriteLeadingSkillCommand('/check', skills), '/skill:check')
  assert.equal(rewriteLeadingSkillCommand('  /check x', skills), '  /skill:check x')
  assert.equal(rewriteLeadingSkillCommand('/unknown x', skills), '/unknown x')
  assert.equal(rewriteLeadingSkillCommand('hello /check x', skills), 'hello /check x')
  assert.equal(rewriteLeadingSkillCommand('/check/path', skills), '/check/path')
  assert.equal(rewriteLeadingSkillCommand('1/check', skills), '1/check')
  assert.equal(rewriteLeadingSkillCommand('/skill:check x', skills), '/skill:check x')
  assert.equal(rewriteLeadingSkillCommand('/check x', undefined), '/check x')
  assert.equal(rewriteLeadingSkillCommand('/check x', new Set()), '/check x')
})

test('prompt rewrites known skill and caches get_commands', async () => {
  const rpc = fakeRpc(() => ({ type: 'response', command: 'get_commands', success: true, data: { commands: SKILLS } }))
  const agent = makeAgent(rpc)
  await ask(agent, '/check first')
  await ask(agent, '/check second')
  await ask(agent, 'ordinary text')
  await ask(agent, '/unknown x')
  await ask(agent, 'text with /check inside')
  assert.deepEqual(rpc.calls.prompts, [
    '/skill:check first',
    '/skill:check second',
    'ordinary text',
    '/unknown x',
    'text with /check inside',
  ])
  assert.equal(rpc.calls.getCommands, 1)
  agent.dispose()
})

test('failed get_commands is not cached and leaves text unchanged', async () => {
  let succeed = false
  const rpc = fakeRpc(() => succeed
    ? { type: 'response', command: 'get_commands', success: true, data: { commands: SKILLS } }
    : { type: 'response', command: 'get_commands', success: false, error: 'unavailable' })
  const agent = makeAgent(rpc)
  await ask(agent, '/check x')
  assert.deepEqual(rpc.calls.prompts, ['/check x'])
  assert.equal(rpc.calls.getCommands, 1)
  succeed = true
  await ask(agent, '/check x')
  assert.deepEqual(rpc.calls.prompts, ['/check x', '/skill:check x'])
  assert.equal(rpc.calls.getCommands, 2)
  agent.dispose()
})

test('rejected get_commands RPC leaves text unchanged', async () => {
  const rpc = fakeRpc(() => { throw new Error('rpc unavailable') })
  const agent = makeAgent(rpc)
  await ask(agent, '/check x')
  assert.deepEqual(rpc.calls.prompts, ['/check x'])
  agent.dispose()
})

test('steer path rewrites known skill', async () => {
  const rpc = fakeRpc(() => ({ type: 'response', command: 'get_commands', success: true, data: { commands: SKILLS } }))
  const agent = makeAgent(rpc)
  await agent.steerPi(userMessage('/check arg1 arg2'))
  const steer = rpc.calls.sends.find((command) => command.type === 'steer')
  assert.equal(steer?.message, '/skill:check arg1 arg2')
  assert.equal(rpc.calls.getCommands, 1)
  agent.dispose()
})

test('registerPiPreset mounts skill-filesystem without DSH tools/prompt', async () => {
  let definition
  const ctx = {
    get(name) {
      if (name === 'agentPresets') {
        return {
          async register(value) {
            definition = value
            return async () => undefined
          },
        }
      }
      return undefined
    },
    effect(fn) { fn() },
  }
  await registerPiPreset(ctx, {
    id: 'pi',
    name: 'PI',
    description: 'test',
    order: 5,
  })
  assert.deepEqual(definition?.plugins, [
    { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
  ])
})
