import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { PiAgent } from '../dist/pi-agent.js'

function fakeAgent() {
  const events = []
  const session = {
    id: 'session-test',
    header: { id: 'session-test', version: 4, createdAt: 1, cwd: 'D:/' },
    get seq() { return events.length },
    snapshotEvents() { return events },
    append(type, data, options = {}) {
      const { surfaceOp, sourceEventSeqs } = options
      const event = {
        type,
        seq: events.length,
        time: 1000 + events.length,
        data,
        ...(surfaceOp === undefined ? {} : { surfaceOp }),
        ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }),
      }
      events.push(event)
      return event
    },
  }
  const rpc = {
    running: false,
    onEvent() { return () => {} },
    async send() { return { success: true, data: {} } },
  }
  const agent = new PiAgent({
    ctx: new Context(),
    session,
    rpc,
    agentOptions: { provider: 'test', model: 'm' },
    cwd: 'D:/',
  })
  return { agent, events }
}

function interruptedAssistant(toolCall) {
  return {
    type: 'message_end',
    message: {
      role: 'assistant',
      provider: 'test',
      model: 'm',
      stopReason: 'aborted',
      content: [
        { type: 'thinking', thinking: 'working' },
        { type: 'toolCall', id: 'call_x', name: 'bash', arguments: toolCall },
      ],
    },
  }
}

test('interrupted advertised call without a start closes with TOOL_NOT_STARTED repair', () => {
  const { agent, events } = fakeAgent()
  agent.turn = 1
  agent.step = 1
  agent.stepOpen = true
  agent.aborted = true
  events.push({ type: 'step/start', seq: 0, time: 1000, data: { turn: 1, step: 1 } })
  agent.onPiEvent(interruptedAssistant('{}'))
  agent.closeStep()

  assert.deepEqual(events.map((event) => event.type), [
    'step/start',
    'assistant/message',
    'tool/result',
    'step/end',
  ])
  const repair = events[2]
  assert.equal(repair.seq, 2)
  assert.equal(repair.surfaceOp, 'append')
  assert.equal(repair.sourceEventSeqs, undefined)
  assert.equal(repair.data.message.id, 'interrupted-tool-result-call_x-2')
  assert.equal(repair.data.error.code, 'TOOL_NOT_STARTED')
  assert.equal(repair.data.error.name, 'ToolNotStartedError')
  assert.equal(repair.data.message.content[0].text,
    'The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.')
})

test('interrupted call that reached tool/call closes with TOOL_OUTCOME_UNKNOWN repair', () => {
  const { agent, events } = fakeAgent()
  agent.turn = 1
  agent.step = 1
  agent.stepOpen = true
  agent.aborted = true
  events.push({ type: 'step/start', seq: 0, time: 1000, data: { turn: 1, step: 1 } })
  agent.onPiEvent(interruptedAssistant('{}'))
  agent.onPiEvent({ type: 'tool_execution_start', toolCallId: 'call_x', toolName: 'bash', args: '{}' })
  agent.closeStep()

  assert.deepEqual(events.map((event) => event.type), [
    'step/start',
    'assistant/message',
    'tool/call',
    'tool/result',
    'step/end',
  ])
  const repair = events[3]
  assert.equal(repair.seq, 3)
  assert.equal(repair.surfaceOp, 'append')
  assert.deepEqual(repair.sourceEventSeqs, [2])
  assert.equal(repair.data.message.id, 'interrupted-tool-result-call_x-3')
  assert.equal(repair.data.error.code, 'TOOL_OUTCOME_UNKNOWN')
  assert.equal(repair.data.error.name, 'ToolOutcomeUnknownError')
  assert.match(repair.data.message.content[0].text, /outcome is unknown/i)
})
