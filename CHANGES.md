# Changes relative to upstream (Micheleww/dsh-pi-agent)

Upstream targeted **DSH 0.1.0-rc.7**. This tree supports **DSH 0.3.x and
0.4.x** (verified on 0.3.0-rc.5, 0.4.0-rc.2 and 0.4.1-alpha.1;
`@deepseek-ai/cordis` 4.2.1 / 4.3.0 / 4.3.1-alpha.1, `@deepseek-ai/schemastery`
3.20.1 / 3.21.0 / 3.21.1-alpha.1) and keeps the earlier 0.3.x, 0.2.x and 0.1.x
compatibility notes below.

## 0.4.1

### DSH 0.3.x restored alongside DSH 0.4.x

The 0.4.0 release replaced the 0.3 `AgentFactory` methods with 0.4's
`start(ownerCtx, request)` and narrowed the peer ranges to 0.4 only. On
DSH 0.3.x (for example the current desktop runtime 0.3.0-rc.5) the plugin was
therefore rejected/missing from the plugin list. This release makes one package
serve both DSH lines again.

- `PiAgentFactory` now implements both surfaces: the 0.4 `start` entry point
  and the legacy 0.3 `createAgent` / `createFromData` / `resume` methods,
  including the 0.3 seed/fork fields (`seed`, `inheritedEventCount`,
  `parentSource`) and the `create` / `restore` mode for caller-owned data.
- `ModeAwareAgentFactory` exposes both APIs and routes legacy
  `createAgent` / `createFromData` / `resume` calls by durable preset, keeping
  serialized live switches, model carry-over, join-live-resume and teardown
  error handling. Live switches use `start({ kind: 'resume' })` on 0.4 and
  legacy `resume` on 0.3.
- `installModeDispatcher` detects the host factory shape: on 0.4 it patches the
  native `agentLoop.factory.start` entry point; on 0.3 it patches the service's
  `createAgent` / `resume` / `createFromData` methods (the methods the 0.3
  holder delegates to) and restores each original descriptor on unload.
- The subagent capability declaration reports `outputSchema: false` again,
  which DSH 0.3 requires, while remaining harmless on 0.4.
- Peer dependency ranges now accept DSH `0.3.0-rc.5` and the 0.4 prereleases
  (`0.4.0-rc.2`, `0.4.1-alpha.1`), plus cordis `4.2.1` / `4.3.x` and
  schemastery `3.20.1` / `3.21.x`.
- Tests: new `test/dsh03-compat.test.mjs` (legacy dispatcher routing and live
  switch; installer over the 0.3 service/holder shape and teardown restore) and
  legacy `createAgent` / `createFromData` / `resume` cases in
  `test/factory-start.test.mjs`. Full suite: 56 pass / 0 fail.
- README and DETAILS (all three languages) state DSH 0.3.x / 0.4.x support and
  the 0.4.1 install command.

## 0.4.0

### DSH 0.4 compatibility

- Ported the plugin from DSH 0.3's three-method `AgentFactory`
  (`createAgent` / `createFromData` / `resume`) to 0.4's single
  `start(ownerCtx, request)` entry point. `PiAgentFactory` now handles all three
  request shapes: `create` (new empty Session), `data` (imported/forked or
  otherwise caller-owned data, always announced as `startup` with `mode: 'create'`)
  and `resume` (reopens the stored writer and restores it). It passes the
  caller signal to SessionData, closes an acquired writer on cancellation or
  setup failure, keeps one owner for the live writer, and tracks published Pi
  handles so unloading the factory drains them. It removes the deleted
  0.3-only `seed` / `inheritedEventCount` / `parentSource` fields from the
  `create` path (0.4 imports that history through `createFromData` / `data`).
- `ModeAwareAgentFactory` now routes `start` requests by `request.kind`, keeping
  the durable preset lookup, serialized live switches, model carry-over and
  resume-vs-switch race handling. `installModeDispatcher` patches the native
  0.4 factory holder (`agentLoop.factory.start`) instead of the removed
  `createAgent` / `createFromData` / `resume` methods, and restores the exact
  original property descriptor on unload. Live engine switches resume through
  `start({ kind: 'resume', sessionId })`.
- `PiAgent` implements the new required `Agent.wake()` method and follows the
  0.4 inbox/activity semantics around it: wake consumes queued next-turn input
  or injected next-step context when idle; waking input submitted behind an
  in-flight turn is held until that activity settles; `runMaintenance` owns the
  idle phase, keeps public status `idle`, aborts on `cancel`, and releases
  queued work only afterwards; `whenIdle` follows maintenance and replacement
  drivers. Cancelling an idle Agent no longer arms the following turn.
- Dropped the removed `outputSchema` field from the subagent capability
  declaration; the provider still runs `pi -p` unchanged.
- Updated all DSH devDependencies to `0.4.0-rc.2` and peer ranges to the 0.4
  line. The peer ranges also accept the tested `0.4.1-alpha.1` prerelease
  (cordis `4.3.1-alpha.1`, schemastery `3.21.1-alpha.1`). Node must satisfy
  DSH 0.4's engine: `^24.22.3 || >=26.13.1`.
- Tests: added `test/factory-start.test.mjs` (start request shapes, writer
  ownership and cancellation, setup rollback, factory unload draining handles),
  updated `test/mode-switch.test.mjs` to the 0.4 `start` contract and kept the
  full live-switch coverage, added wake regressions (next-turn and next-step)
  to `test/pi-agent-resume-turn.test.mjs`, and added
  `test/pi-agent-lifecycle.test.mjs` for maintenance, wake-behind-maintenance,
  `whenIdle` and idle cancellation. The 51-test suite passes on both
  `0.4.0-rc.2` and `0.4.1-alpha.1`.
- Also verified outside the unit suite by booting real DSH 0.4.0-rc.2 with this
  plugin and a scripted Pi RPC child: `dsh headless` completed a Pi turn, and a
  DSH runtime driver created a Pi session, resumed it for a second turn,
  exercised `agents.createFromData`, switched Pi → native → Pi mid-session, and
  stopped the Pi process on context disposal. No user session logs were edited.
- README and DETAILS (all three languages) now state the DSH 0.4 / Node
  requirements and the factory migration; DSH 0.3.x stays on the previous
  plugin release.

### `excludeTools`: hide Pi tools without touching Pi's own settings

- New `excludeTools` option on the main plugin: an array of Pi tool names or
  glob patterns (`['subagent', 'mcp__*']`). It is forwarded to every
  `pi --mode rpc` child as Pi's own `--exclude-tools <comma-list>` flag — both
  for fresh/handoff sessions (`--session`) and for the ephemeral branch — so
  Pi registers only the remaining tools and the model never sees the excluded
  ones. With the default empty list the argv is unchanged.
- Normalisation lives in `src/tool-list.ts`: array items and comma-separated
  strings both work, entries are trimmed, blank/non-string entries are dropped
  and duplicates collapse (order preserved). Matching stays Pi's job.
- The subagent provider (`dsh-pi-agent/subagent`) accepts the same
  `excludeTools` key for `pi -p` delegations. It is additive with raw `args`:
  when the typed list is non-empty, raw `--exclude-tools` / `-xt` pairs are
  pulled out and merged with it into one canonical flag (raw values first,
  then typed; duplicates collapse). Neither source can silently shadow the
  other. A flag-looking value of another option (e.g. `--append-system-prompt
  '--exclude-tools read'`) and anything after a raw `--` are left alone; the
  merged flag and `--model` are placed before a raw `--` terminator. A
  dangling raw flag with no value fails loud when the typed list is used.
  With an empty `excludeTools`, raw `args` pass through byte-for-byte
  (legacy behavior, including a hand-written exclude flag).
- The default `presetOrder` is now `10` (sorting after the shipped DSH
  presets, which use 1–5) instead of `5`; an explicit `presetOrder` still wins.
- Docs (README ×3, DETAILS ×3, `cordis.patch.yml` example) and the new
  `test/exclude-tools.test.mjs` (argv for both RPC branches, normalisation,
  config schema, subagent argv, union with raw flags, option-value shielding
  and `--` handling) cover the change.

## 0.3.7

### DSH 0.3.0-rc.5 compatibility: protected system head for new PI sessions

- `src/pi-agent.ts`: a fresh Pi session now writes an empty protected
  `system/message` (`createSystemMessage('')`) after its first `step/start` and
  before its first `user/message`. DSH v4 requires a `system/message` to be the
  protected first surface node. Previously the Pi-first turn had no head, so a
  later switch to a native preset appended the native prompt mid-surface and
  the next resume failed with
  `SessionFormatError: system/message requires a protected first surface head`.
  The empty message stores no prompt and is not sent to Pi or to a later native
  turn.
- Existing logs that already have a surface but no system head are never given
  a retroactive mid-surface `system/message`; Pi can still resume and continue
  them, while switching such legacy logs to a native preset would need a
  separate log repair.
- `test/session-format.test.mjs`: validator-backed regression tests now encode
  and decode the log through `releasedV4SessionFormatCodec`, then run
  `restoreReleasedV4Artifact` with DSH's `KNOWN_SESSION_EVENT_TYPES`. Covers a
  fresh PI session, PI -> native -> PI resume, the next turn after a native
  turn, and a legacy Pi log without a head. On the pre-fix code the first two
  fail with the exact DSH v4 error above.
- devDependencies and peerDependencies aligned to DSH `0.3.0-rc.5`
  (`@deepseek-ai/cordis` 4.2.1, `@deepseek-ai/schemastery` 3.20.1), with
  `@deepseek-ai/dsh-session-format` and
  `@deepseek-ai/dsh-session-format-v3-to-v4` added as devDependencies for the
  validator test.

## 0.3.6

### npm package page shows the main README again

- Renamed the localized readmes to `README-zh.md` / `README-en.md`. npm's
  package normalizer picks the first match of `{README,README.*}` as
  `readmeFilename`; here it selected `README.zh.md`, so npmjs.com reported
  "This package does not have a README" and the registry stored the Chinese
  translation as the package readme. With the hyphenated names only
  `README.md` matches, and the npm page renders the main readme again.
- README language links now use absolute GitHub URLs (they work from npm and
  from the repository), and the release skill documents the naming pitfall.

## 0.3.5

### Live switch survives DSH's background re-promotion

- `src/mode.ts`: a `ctx.agents.resume` that DSH sends while a preset switch is
  between disposing the old loop and publishing its replacement now waits for
  that switch and borrows the live new agent instead of racing it to the
  session's single-writer lock. Losing that race made the UI's background
  promotion fail with `SessionAlreadyOwned` even though the switch had
  succeeded, or left a resumed session pointing at a dead request. A borrow
  handle never disposes the replacement agent.
- `src/mode.ts`: the switch now always waits for the old agent's `whenIdle()`
  before disposal, so standalone maintenance such as automatic DCP compaction
  is allowed to settle instead of being cancelled or raced mid-flight. A
  rejected idle promise is traced but does not skip teardown.
- `src/mode.ts`: native `AgentLoop` teardown may report a failure after it has
  already detached the agent and released the session writer. The switch now
  logs that error and continues when the host agent registry confirms the old
  agent is gone; it still aborts (and never starts a second loop) while the old
  agent remains registered. Errors are rendered with their stack and
  `AggregateError` members in the debug trace.
- `test/mode-switch.test.mjs`: covers the resume-vs-switch race and borrowed
  handle, continuing after a late teardown error, and refusing to start a
  replacement while the old agent is still live.

## 0.3.4

### Live preset switch between Pi and native DSH loop

- `src/mode.ts`: `ModeAwareAgentFactory` now tracks every live Agent it creates
  and listens to `agent-preset/selected`. If a session that was started on Pi
  is switched to a native preset (for example PTC) via `dsh-preset-switcher` or
  the stock preset API, the old Pi handle is disposed after the current turn
  settles and the same durable session is resumed on the native loop with the
  target preset composed in `setup` (model selection + `agentPresets.mount`).
  Switching a native session back to `pi` performs the reverse handoff and
  rebuilds the Pi history from the DSH log. A preset event that arrives while
  a switch is already queued (for example during a running turn) is queued
  behind it rather than treated as a same-engine no-op, so back-to-back flips
  end on the last selected preset.
- `test/mode-switch.test.mjs`: covers Pi -> native -> Pi handoff and waiting for
  a running turn before disposing the old loop, same-engine/unknown/disposed
  no-ops, rapid-flip serialization, and the `installModeDispatcher` wiring of
  the global `agent-preset/selected` event (teardown restores the factory);
  also resume/`createFromData` routing by the latest durable preset, dispose
  during a queued switch, failed target resume, and model carry-over.
- `src/pi-agent.ts`: a resumed Pi driver now starts from the highest durable
  `turn/start` number already in the session log instead of resetting to 1.
  Previously Standard -> PI wrote a second `turn: 1` (after the native turn),
  which DSH v4 rejects as corrupt on the next resume, so switching back to
  Standard disposed PI and failed to bring the native loop up. The new
  `test/pi-agent-resume-turn.test.mjs` asserts the next turn is 2.

### Interrupted tool calls close with valid DSH repairs

- `src/pi-agent.ts`: a step that ends while an advertised assistant tool call
  has no result now appends the canonical DSH `tool/result` repair
  (`TOOL_NOT_STARTED` when no `tool/call` was recorded, `TOOL_OUTCOME_UNKNOWN`
  when the call was recorded without a result) before `step/end`. This keeps
  aborted or malformed tool calls from leaving a session log that DSH v4
  rejects as corrupt on resume.
- `test/interrupted-tool-result.test.mjs`: covers both repair shapes and ids.

## 0.3.3

### Project skills in PI mode

- `src/mode.ts`: the `pi` preset now mounts the `skill-filesystem` provider
  (`@deepseek-ai/dsh-skill-filesystem`) with no DSH tools or prompt sections
  and without `dsh-skill-hub`. The preset scope is inherited by the Agent scope
  through DSH's `setup` mount, so `skills/list` sees the project's
  `.agents/skills` (watcher updates included) and the DSH `/` menu is populated.
  Native presets and their skill layers are unchanged.
- `src/pi-agent.ts`: before `rpc.prompt` and `rpc.steer`, a leading DSH command
  `/name` is rewritten to Pi's `/skill:name` when `name` is reported by Pi's
  `get_commands` with `source: 'skill'`. The successful command list is cached;
  failed or unavailable RPCs are not cached and leave the text unchanged.
  Unknown commands, paths, fractions, and non-leading occurrences are untouched;
  arguments and leading whitespace are preserved. Limitation: invocation works
  only for a leading `/name` (Pi expands only a leading `/skill:`).
- `src/rpc-client.ts`: the headless RPC child now starts with `--approve`
  because RPC has no interactive trust prompt; otherwise Pi silently skipped
  project-local `.agents/skills` in untrusted projects and `/name` could not
  resolve to a loaded skill.
- `test/skills.test.mjs`: unit coverage for rewriting, caching, failure
  fallback, steer path, and preset composition; `npm test` runs the build and
  tests.

## 0.3.2

### Fix: PI sessions failed when `dsh-cua` was enabled

- `src/index.ts`: the plugin context now declares the same host services as
  the native `agent-loop` (`tools`, `systemPrompt`, `llm`, `sessionProjections`,
  plus the existing `sessions`, `agents`, `sessionData`). The Agent's scoped
  context inherits these declarations, matching DSH's native loop.
- Without them, `dsh-cua`'s `agent/created` listener failed for `pi` preset
  sessions with `Error: cannot get property "tools" without inject` while
  trying to register its program-mode tool scope. Session creation rolled back
  and the UI showed "failed to create new session", leaving empty session
  headers behind.
- Verified against the full desktop composition with `dsh-cua` enabled and
  `selectedDefault: pi`: `session/create` now succeeds with preset `pi`.

## 0.3.1

### Fix: missing PI preset on DSH 0.3.0-rc.5 desktop boot

- The mode-aware preset registration no longer assumes `agentPresets` is
  already published when `agentLoop` appears. `apply()` now waits for both
  services and registers the `pi` preset as soon as the registry is available,
  retrying through `ctx.inject(['agentPresets'])` and after the loader settles.
- Previously the desktop composition could publish `agentLoop` first; the
  plugin installed the dispatcher, saw no `agentPresets`, logged nothing and
  never tried again. If the profile had `selectedDefault: pi` (for example from
  an earlier manual setup), every new session failed with `agent-preset/not-found`
  and DSH could not create sessions.
- Peer requirements now use prerelease-safe upper bounds (`<0.4.0-0`) so a
  future `0.4.0-rc.*` runtime is not accepted accidentally.
- Documentation now states DSH 0.3.x support (verified on 0.3.0-rc.2 and
  0.3.0-rc.5), includes the npm install command, and warns against leaving a
  stale `selectedDefault: pi` in a profile when the plugin may be removed.

## DSH 0.3.x port and mode-aware routing (0.3.0)

### Mode-aware preset routing (default)

- New `src/mode.ts`: registers a `pi` Agent preset in `agentPresets` and wraps
  the native `agent-loop` factory with a dispatcher. Sessions created with
  `meta.agentPreset === 'pi'` run on Pi; every other preset delegates to DSH's
  own loop. The native `agent-loop` row must stay enabled.
- `installModeDispatcher` patches `createAgent`, `resume`, and the new
  `createFromData` entry points, binds the original methods before wrapping,
  and restores the original descriptors on dispose.
- Resume preset lookup uses the 0.3 `sessionData.open(id, { mode: 'read' })`
  API instead of the removed persistence stat/read handle API.
- `apply()` installs synchronously when `agentLoop` is already active (avoids
  a race with startup plugins such as the headless runner that also await the
  loader), and falls back to `loader.await()` otherwise.
- Legacy Pi-only mode remains available with `modeAware: false` (or when no
  native `agent-loop` row is present). New config keys: `modeAware`,
  `presetId`, `presetName`, `presetDescription`, `presetOrder`,
  `registerPreset`, `fallbackEngine`.

### SessionData / AgentFactory 0.3 API

- `src/factory.ts` now uses `ctx.sessionData.create()` / `ctx.sessionData.open()`
  and `ctx.sessions.prepare(data, { mode })`; the removed `sessionPersistence`
  handle read/append flow is gone (`sessionPersistence` is only checked for
  presence before resume).
- Implements `AgentFactory.createFromData()` for forks/handover data; closes
  the acquired data on every failure path and on agent teardown.
- Publication order follows `dsh-agent-loop` 0.3: flush unstored seed/closer
  data, enter/announce the Session, run `setup(agent.ctx, agent)` (so setup may
  append durable events such as `agent-preset/selected`), then enter/announce
  the Agent.
- `inject` now includes `sessionData`; `@deepseek-ai/dsh-session-data` was
  added to peer/dev dependencies and `dsh-subagent`/`dsh-session` etc. are
  aligned to 0.3.0-rc.2.

### Bundle manifest

- `package.json` ships `dsh.manifestVersion: 1` + `dsh.bundle.patch:
  ./cordis.patch.yml` and includes the patch in `files`, so
  `dsh plugin add github:sozercaniekosmosa/dsh-pi-agent` installs the bundle
  and adds **Режим PI** to the picker without manual profile edits.
- `cordis.patch.yml` inserts the mode-aware `pi-agent` row with `piPath: 'pi'`
  and documents the optional config keys.

### Multi-turn settle race fix (0.3.0)

- `src/pi-agent.ts` now settles a turn only on Pi's `agent_settled` event.
  Settling on `agent_end` as well allowed a late `agent_settled` from the
  previous run to resolve the next turn's wait before its events arrived,
  dropping the second turn's assistant/tool events. Verified with a two-turn
  bash tool-loop harness plus history handoff and a resumed Pi child.

### Windows spawn fix (0.3.0)

- `src/spawn-pi.ts` now invokes `cmd.exe /d /s /c` with one fully quoted,
  verbatim command line (`windowsVerbatimArguments: true`) instead of letting
  Node's `shell: true` wrap an already-quoted command line. The old form
  stripped the outer quotes and broke `pi.cmd`'s `%~dp0` lookup on Windows.
- Bare `pi` stays unquoted so cmd resolves `pi.cmd` via `PATHEXT`; absolute
  paths with spaces are quoted as a whole token.
- Both `rpc-client.ts` and `subagent.ts` pass `windowsVerbatimArguments`.

### Verification

- `npm run typecheck` against the DSH 0.3.0-rc.2 type packages.
- Real DSH 0.3 headless profile (`dsh-base` + `dsh-headless` + the built
  bundle tarball): plugin load, native-loop dispatcher install, preset
  registration, `createAgent` through the Pi factory, `pi --mode rpc` child
  spawn on Windows, streamed assistant output, session persistence, and clean
  child exit all verified end to end.

## 0.2.x line

Upstream targeted **DSH 0.1.0-rc.7**. The 0.2.x line was ported to **DSH
0.2.2-rc.3** (`@deepseek-ai/cordis` 4.1, `dsh-agent`, `dsh-llm`, `dsh-session`,
`dsh-scope`, `dsh-subagent`, `dsh-session-persistence` 0.2.2-rc.3).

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

## Attachments (images)

`src/pi-agent.ts`, `src/rpc-client.ts`, `src/history.ts`, `src/factory.ts`

Pi's RPC surface accepts an optional `images` array on `prompt` / `steer` /
`follow_up`, and Pi v3 session files accept `image` content blocks — but the
bridges never produced either, so a session running on the Pi loop silently lost
every screenshot.

- DSH stores an attached image as `{ type: 'image', attachment: ImageAttachmentRef }`,
  a durable reference whose bytes live in the mounted attachment service
  (`ctx.attachments.readImage`). `resolveImages()` reads each block, base64
  encodes it, and returns Pi `ImageContent` parts; `offloaded` blocks keep DSH's
  own request-limit decision (text placeholder only) and an unreadable ref is
  logged and skipped instead of failing the turn.
- `runTurn()` collects the images of every claimed message (queued turn plus
  steering) and sends them with the prompt; an image-only message gets an
  `[image attachment]` prompt so Pi still starts a run. `steer()` forwards
  images on the live `steer` command.
- `buildPiSessionFile()` is now async and takes an optional `readImage` reader:
  image blocks become Pi `image` blocks instead of being dropped, so resumed and
  handed-off sessions keep their pictures. A user message that carries images
  keeps its block array (pure text still uses the compact string form).
- `PiAgentFactory` resolves the attachment service once and passes the reader to
  the rebuild plus the logger to `PiAgent`. Profiles without
  `@deepseek-ai/dsh-attachment` are unaffected (the service is optional and is
  looked up structurally, with no new peer dependency).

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
- `type: 'file'` blocks (verbatim file attachments) are still not forwarded:
  DSH projects them to read-only handle text, and Pi has no file part in its
  prompt surface.
