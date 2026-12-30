import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPiRpcArgs } from '../dist/rpc-client.js'
import { normalizeExcludeTools, excludeToolsArgs, extractRawExcludeTools } from '../dist/tool-list.js'
import { buildSubagentArgs } from '../dist/subagent.js'
import { Config } from '../dist/index.js'

test('pi rpc argv is unchanged when excludeTools is absent or empty', () => {
  assert.deepEqual(buildPiRpcArgs({}), ['--mode', 'rpc', '--approve', '--no-session'])
  assert.deepEqual(
    buildPiRpcArgs({ sessionFile: 'C:/pi/sessions/s.jsonl' }),
    ['--mode', 'rpc', '--approve', '--session', 'C:/pi/sessions/s.jsonl'],
  )
  for (const empty of [undefined, [], [''], [' , '], [null, 1]]) {
    assert.deepEqual(buildPiRpcArgs({ excludeTools: empty }), ['--mode', 'rpc', '--approve', '--no-session'])
    assert.deepEqual(buildPiRpcArgs({ sessionFile: 's.jsonl', excludeTools: empty }), ['--mode', 'rpc', '--approve', '--session', 's.jsonl'])
  }
})

test('excludeTools is appended as one comma-separated --exclude-tools argument in both branches', () => {
  const excludeTools = ['subagent', 'mcp__*', 'web_search']
  assert.deepEqual(buildPiRpcArgs({ excludeTools }), [
    '--mode', 'rpc', '--approve', '--no-session',
    '--exclude-tools', 'subagent,mcp__*,web_search',
  ])
  assert.deepEqual(buildPiRpcArgs({ sessionFile: 'a b/s.jsonl', excludeTools }), [
    '--mode', 'rpc', '--approve', '--session', 'a b/s.jsonl',
    '--exclude-tools', 'subagent,mcp__*,web_search',
  ])
})

test('normalizeExcludeTools trims, splits on commas, dedupes and keeps order', () => {
  assert.deepEqual(
    normalizeExcludeTools([' read ', 'write,edit', 'read', '', '  ', 'mcp__*', 'b, a ,b']),
    ['read', 'write', 'edit', 'mcp__*', 'b', 'a'],
  )
  assert.deepEqual(normalizeExcludeTools(['mcp__srv__tool', 'read', 'mcp__*']), ['mcp__srv__tool', 'read', 'mcp__*'])
  assert.deepEqual(normalizeExcludeTools(undefined), [])
  assert.deepEqual(normalizeExcludeTools('read'), [])
  assert.deepEqual(normalizeExcludeTools([null, 42, {}, ['read']]), [])
  assert.deepEqual(excludeToolsArgs([' only ']), ['--exclude-tools', 'only'])
  assert.deepEqual(excludeToolsArgs(['']), [])
})

test('plugin config schema accepts excludeTools and defaults it to an empty list', () => {
  const config = Config({ excludeTools: ['subagent', 'mcp__*'] })
  assert.deepEqual(config.excludeTools, ['subagent', 'mcp__*'])
  assert.deepEqual(Config({}).excludeTools, [])
  assert.throws(() => Config({ excludeTools: 'read' }))
  assert.throws(() => Config({ excludeTools: [42] }))
})

test('subagent argv carries excludeTools before the model and task', () => {
  assert.deepEqual(buildSubagentArgs({}, 'do the thing'), ['-p', 'do the thing'])
  assert.deepEqual(buildSubagentArgs({ excludeTools: ['bash', 'mcp__*'], model: 'p/m' }, 'task'), [
    '-p', '--exclude-tools', 'bash,mcp__*', '--model', 'p/m', 'task',
  ])
})

test('subagent excludeTools is additive with a raw --exclude-tools instead of shadowing it', () => {
  assert.deepEqual(
    buildSubagentArgs({ args: ['--no-context-files', '--exclude-tools', 'read'], excludeTools: ['bash'], model: '' }, 'task'),
    ['-p', '--no-context-files', '--exclude-tools', 'read,bash', 'task'],
  )
})

test('subagent merges short, long, repeated and comma-separated raw flags with the typed list', () => {
  assert.deepEqual(
    buildSubagentArgs({
      args: ['-xt', 'read, write', '--exclude-tools', 'read', '-xt', 'grep'],
      excludeTools: ['bash,read'],
      model: '',
    }, 'task'),
    ['-p', '--exclude-tools', 'read,write,grep,bash', 'task'],
  )
})

test('an empty typed list keeps raw args byte-for-byte, including a hand-written exclude flag', () => {
  const args = ['--exclude-tools', 'read', '--no-context-files']
  assert.deepEqual(
    buildSubagentArgs({ args, model: 'p/m' }, 'task'),
    ['-p', ...args, '--model', 'p/m', 'task'],
  )
  assert.deepEqual(buildSubagentArgs({ args, excludeTools: [] }, 'task'), ['-p', ...args, 'task'])
})

test('scanner ignores flag-looking values of ordinary options', () => {
  assert.deepEqual(
    extractRawExcludeTools(['--append-system-prompt', '--exclude-tools read', '--model', '-xt', '--name', 'x']),
    {
      args: ['--append-system-prompt', '--exclude-tools read', '--model', '-xt', '--name', 'x'],
      values: [],
      dangling: false,
      terminator: -1,
    },
  )
  assert.deepEqual(
    buildSubagentArgs({
      args: ['--append-system-prompt', '--exclude-tools read', '--model', '-xt'],
      excludeTools: ['bash'],
    }, 'task'),
    [
      '-p', '--append-system-prompt', '--exclude-tools read', '--model', '-xt',
      '--exclude-tools', 'bash', 'task',
    ],
  )
})

test('options are placed before a raw -- terminator; flags after it are messaging', () => {
  assert.deepEqual(
    extractRawExcludeTools(['--name', '--', '--', '--exclude-tools', 'not-an-option']),
    {
      args: ['--name', '--', '--', '--exclude-tools', 'not-an-option'],
      values: [],
      dangling: false,
      terminator: 2,
    },
  )
  assert.deepEqual(
    buildSubagentArgs({
      args: ['--name', '--', '--', '--exclude-tools', 'not-an-option'],
      excludeTools: ['bash'],
      model: 'p/m',
    }, 'task'),
    [
      '-p', '--name', '--', '--exclude-tools', 'bash', '--model', 'p/m',
      '--', '--exclude-tools', 'not-an-option', 'task',
    ],
  )
})

test('a dangling raw exclude flag fails loud when the typed list is used', () => {
  assert.throws(
    () => buildSubagentArgs({ args: ['--exclude-tools'], excludeTools: ['bash'] }, 'task'),
    /without a value/,
  )
  assert.throws(
    () => buildSubagentArgs({ args: ['-xt'], excludeTools: ['bash'] }, 'task'),
    /without a value/,
  )
})
