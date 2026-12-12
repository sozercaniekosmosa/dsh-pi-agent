# Changes relative to upstream (Micheleww/dsh-pi-agent)

Upstream targeted **DSH 0.1.0-rc.7**. This tree is ported to **DSH 0.2.2-rc.3**
(`@deepseek-ai/cordis` 4.1, `dsh-agent`, `dsh-llm`, `dsh-session`, `dsh-scope`,
`dsh-subagent`, `dsh-session-persistence` 0.2.2-rc.3).

## Mounting

- `ctx.agents.setFactory` accepts exactly one factory and throws
  `an agent factory is already registered` on a second registration.
- The native `agent-loop` row is required, and a profile patch that changes its
  `name` is rejected by the loader (`patch: name mismatch … skipping`), so the
  swap is: `- id: agent-loop` + `disabled: true`, then insert `dsh-pi-agent`.
- Verified on a desktop profile: `apply` runs, the factory registers, sessions
  create/resume through the plugin, and the native loop stays off.

## Windows

- New `src/spawn-pi.ts`. On Windows `pi` is a `.cmd` shim: `spawn('pi')` throws
  `ENOENT` (CreateProcess only appends `.exe`) and `spawn('pi.cmd')` throws
  `EINVAL`. The spawn spec now builds a quoted command line and runs it through
  `cmd.exe` for `.cmd`/`.bat`/extension-less targets.
- Used by both `rpc-client.ts` (the loop) and `subagent.ts` (`pi -p`).

## DSH 0.2.x API port

`src/pi-agent.ts`

- `CallId` → `ToolCallId` (branded).
- Durable `assistant/chunk` events are gone. Incremental output is published as
  `agent/assistant-stream` frames (`start` / `chunk` / `end` with
  `LlmAttemptId` and a monotonic revision), and the compact provider stream
  (`AssistantStreamRecord[]` from `AssistantStreamAccumulator`) is embedded in
  the `assistant/message` event. Assistant messages can no longer cite
  `sourceEventSeqs`.
- `Session.append` surface intents are typed and `SessionSeq` is branded; the
  tool-call seq map stores `SessionSeq`.
- The packaged `Inbox` moved into `dsh-agent-loop` and is not exported, so the
  plugin ships its own durable `PiInbox`: `agent/inbox/spliced` events plus the
  live `inserted` / `claimed` / `discarded` notifications, with `claim()`
  semantics (claiming never reports a message as discarded).
- `Agent` now also requires `model`; the plugin exposes a small `Model` facade
  that records the selection and forwards it to the child via `set_model`.
- `createScope(ctx, this)` + `scope.ctx` (the `ctx.agent` shadow is gone in
  0.2.x); dispatcher payloads no longer carry `agent` from callers.
- Streaming tool results are flattened to their text blocks instead of storing
  the raw JSON envelope.
- The settle wait is armed before `prompt()` because `agent_settled` can arrive
  before the prompt response envelope.

`src/factory.ts`

- `agents.enter(agent)` + `await agents.announce(agent, source, signal)`;
  `agent/session-start` no longer exists (`agent/created` carries the source).
- `setup(ctx, agent)` now receives the agent.
- Resume uses the 0.2.x persistence handle API: `sessionPersistence.open(id,
  'write')` → `handle.read(0)` → `interruptedTurnClosers` → `sessions.prepare`
  with `seed`/`meta`/`inheritedEventCount`/`eventState`.
- Create acquires `sessionPersistence.create(header)`. Without an open write
  handle the backend never persists the plugin's events (it routes live
  `session/event` through the owning handle). Pre-publication events are
  appended explicitly, and the handle is closed on dispose (which also drains
  durability).

`src/history.ts`

- `session.events` → `session.snapshotEvents()`.
- Tool results read `toolCallId` / `isError` from the message (they moved off the
  block in 0.2.x).
- Assistant entries now carry the `usage` record Pi expects; without it Pi fails
  to load the rebuilt session file (`Cannot read properties of undefined
  (reading 'input')`).

`src/subagent.ts`

- `SubagentCapabilities` is now `{ agentOptions, agentPreset, outputSchema,
  depthLimit }`, and `SubagentRun` no longer has `localAgent`.

`src/index.ts`

- Diagnostics go to `path.join(os.tmpdir(), 'dsh-pi-agent.log')` (the hardcoded
  `/tmp/...` silently resolved to `C:\tmp` / `D:\tmp` on Windows and never
  existed) and are mirrored to stderr when `debug: true`.

## Verification

`harness.mjs` drives the real agent against a real `pi --mode rpc` child and a
real event-sourced DSH `Session` (no DSH app):

- two turns, one of them a tool loop (bash): `turn/start` → `step/start` →
  `user/message` → `assistant/message` (text) → `assistant/message`
  (tool-call) → `tool/call` → `tool/result` → `step/end` / `step/start` →
  `assistant/message` → `turn/end`;
- 3 attempt starts, 13 chunks, 3 committed ends;
- `session.deriveMessages()` returns the expected user/assistant/tool sequence;
- `buildPiSessionFile()` rebuilds 6 message entries and a fresh
  `pi --session <file>` child answers questions about that earlier
  conversation, so mid-session handoff and resume work.

## Known limitations

- No `request/header` / `request/context` events are logged, so DSH's per-request
  usage/model panels and the checkpoint-policy flush are not driven by the pi
  loop (the write handle still drains on dispose).
- DSH-native prompt assembly, approval chain, compaction and PTC tool executors
  are bypassed for pi-driven sessions by design (Pi brings its own prompt and
  tools).
- Image blocks in history are skipped (attachment refs need the live attachment
  service).
