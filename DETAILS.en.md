# dsh-pi-agent

**Version: 0.4.1**

[Multilingual README](README.md) | [中文](DETAILS.zh.md) | **English**

> **This is a port.** The original plugin by [@Micheleww](https://github.com/Micheleww)
> ([Micheleww/dsh-pi-agent](https://github.com/Micheleww/dsh-pi-agent)) targeted DSH
> 0.1.0-rc.7. This repository is that plugin ported to **DSH 0.3.x / 0.4.x** (verified on 0.3.0-rc.5, 0.4.0-rc.2 and 0.4.1-alpha.1), with
> mode-aware preset routing, a Windows launch fix, race-free startup preset
> registration, durable inbox/persistence wiring, and `dist/` committed so a
> `git` install works out of the box. See
> [CHANGES.md](CHANGES.md) for the full diff summary.

Run the [Pi coding agent](https://github.com/earendil-works/pi) ([`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)) as the agent loop inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) ([`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)): a DSH `Agent` plugin that drives a headless `pi --mode rpc` child process, so DSH's frontend — session log, hooks, presets, web UI — works unchanged.

By default the plugin is **mode-aware**: it adds a **Режим PI** / `pi` entry to
the agent-preset picker and routes only sessions created under that preset to
the Pi child. Sessions in Standard / PTC / Minimal / Creator keep DSH's native
`agent-loop`. A legacy Pi-for-everything mode is still available with
`modeAware: false`.

> **Looking for one of these?**
> - *"How do I use pi inside DeepSeek Harness / DSH?"* — you are in the right place.
> - *"Swap the DSH agent-loop for the pi coding agent loop?"* — use `modeAware: false` and disable the native `agent-loop` row, or select **Режим PI** per session.
> - *"Run pi with a web UI / browser frontend?"* — dsh-pi-agent + the official DSH web app gives pi the full web interface: session persistence, hooks, presets, model selection.
> - *"Use a minimal clean prompt inside DSH?"* — the pi engine keeps its ~300-token system prompt and four tools; DSH's prompt assembly never reaches the model. Zero prompt injection.
> - *"Claude Code / Codex subagents inside DSH?"* — DSH already supports those natively; this plugin adds pi as an engine option the same way.

```
DSH frontend (sessions, hooks, presets, SQLite persistence, web UI)
        │
dsh-pi-agent  (this plugin: AgentFactory + event translation + history handoff)
        │  spawn + JSONL over stdio
        │  commands: set_model / prompt / steer / abort
        ▼
pi --mode rpc --session <rebuilt-history>   (the Pi agent loop, untouched)
```

On every create/resume the plugin rebuilds a Pi session file from DSH's durable event log and launches the child with `--session`, so the child's context window already holds the full conversation — including turns that ran under DSH's own loop before the switch (see [Mid-session handoff](#mid-session-handoff)).

## Why

Pi is a minimal harness: a ~300-token system prompt, four tools (`read`/`bash`/`edit`/`write`), and zero mid-session injections. DSH ([DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)) is a plugin-based platform: durable sessions, policies, approval chains, and a full prompt-assembly registry.

This plugin gives you both at once: **DSH's engineering infrastructure with Pi's clean engine.** When a session runs on the Pi engine, the model sees exactly what it would see running `pi` directly in the same working directory — no extra prompt sections, no extra tools, no hidden reminders. DSH's own prompt assembly (`dsh-system-prompt`) and tool set are bypassed entirely for sessions driven by the Pi factory.

It also makes a clean A/B experiment: same frontend, same session format, switch to **Режим PI** (or disable the plugin) to compare DSH's native loop against the plain Pi loop.

## What changes vs. what doesn't

| Layer | Behavior |
| --- | --- |
| System prompt / tools / context | **Untouched** — identical to running `pi` in the same directory (context files like `AGENTS.md` are loaded by Pi itself) |
| Model routing | `set_model` per session; a delegated subagent's requested model wins over the factory default |
| Steering | DSH `send(..., 'next-turn' \| 'next-step')` maps to Pi's `steer` — inject instructions mid-run |
| Session persistence | DSH's session events remain the durable source of truth; a Pi session file is rebuilt from them on every create/resume so the child starts with full history |
| Approval / permissions | Pi's local-trust model applies — Pi tool calls do not pass through DSH's approval chain |
| Fallback | Disable the `pi` preset/plugin entry and DSH's own `dsh-agent-loop` becomes active again immediately |
| Attachments | Pasted screenshots and tool-produced images reach Pi as real pixels: `image` blocks are read back through DSH's attachment service (`ctx.attachments.readImage`) and sent as base64 `images` parts on `prompt`/`steer`, and converted to `image` blocks when a session file is rebuilt |
| Project skills | The `pi` preset mounts only the `skill-filesystem` provider, so the DSH `/` menu lists `.agents/skills`; a leading `/name` is rewritten to Pi's `/skill:name` |

## Project skills in PI mode

The `pi` preset mounts `@deepseek-ai/dsh-skill-filesystem` without any DSH tools or prompt sections (and without `dsh-skill-hub`). The DSH `/` menu therefore lists the current project's `.agents/skills` and updates via the provider watcher. Choosing `/name` sends the command to Pi, and `PiAgent` rewrites a leading `/name` to Pi's `/skill:name` using names reported by Pi's `get_commands` (`source: skill`; the successful result is cached). Unknown commands, paths, fractions, and occurrences not at the start of the message are left unchanged, as are arguments and leading whitespace.

**Limitation:** a skill is invoked only by a leading `/name` (arguments follow after whitespace), because Pi expands only a leading `/skill:`.

## Mid-session handoff

A session does not have to start on Pi to be driven by Pi. If a session already ran turns under DSH's own loop (or under an earlier Pi child), resuming it through this plugin picks the conversation up where it left off: DSH's event log (`user/message`, `assistant/message`, `tool/call`, `tool/result`) is converted into a Pi session file and the new child loads it with `--session`, so the full history — earlier DSH-native turns included — lands in its context window.

- DSH remains the single source of truth; the Pi file is a rebuilt snapshot, regenerated on every create/resume (no drift, no duplication).
- DSH message blocks map natively: `text` → `text`, `reasoning` → `thinking`, `tool-call` → `toolCall` (arguments re-parsed), `tool/result` → `toolResult` (tool name recovered from the call log), `image` → `image` (bytes read back through the mounted attachment service, see below).
- Session files land under `~/.dsh/pi-sessions/<session-id>.jsonl` for audit.

```
DSH standard mode:   turn 1 ── turn 2 ── turn 3        (native loop)
                                        │
            resume via this plugin ─────┘  rebuild Pi session from DSH log
                                        ▼
pi mode:              [history loaded] ── turn 4 ── …  (Pi loop, full context)
```

## Subagents on Pi

Separate config from the main loop: the provider plugin is its own profile row, and the two engines are independently switchable — `pi` main loop with native subagents, native main loop with `pi` subagents, or both on `pi`.

```yaml
# Subagent delegation on the Pi engine (independent of the main loop row):
- insert:
    - id: subagent-pi
      name: 'dsh-pi-agent/subagent'
      config:
        providerName: pi
        piPath: 'pi'                  # defaults to PATH lookup
        model: 'provider/model'      # omit for pi's configured default
        # excludeTools: ['bash', 'mcp__*']  # optional deny-list for pi -p
        timeoutMs: 600000

    - id: tool-subagent
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: pi                  # 'spawn'/'fork' for DSH-native children
        toolName: subagent
        backgroundMode: one-shot
        maxDepth: 'provider-managed'
```

Each delegation spawns a fresh `pi -p <task>` in the parent session's working directory: plain Pi system prompt, its own tools, its own `AGENTS.md` discovery. Nothing from the parent conversation, role instructions, or tool set crosses the process boundary — `inheritsParentContext: false`, and the prompts do not overlap.

## Requirements

- Node.js `^24.22.3 || >=26.13.1` (the DSH 0.3/0.4 engine requirement)
- [`pi`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) (`npm i -g @earendil-works/pi-coding-agent`) on `PATH` (or pass `piPath`)
- [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) **0.3.x / 0.4.x** (verified on 0.3.0-rc.5, 0.4.0-rc.2 and 0.4.1-alpha.1; `@deepseek-ai/cordis` 4.2.1 / 4.3.0 / 4.3.1-alpha.1, `@deepseek-ai/schemastery` 3.20.1 / 3.21.0 / 3.21.1-alpha.1, and `dsh-agent`, `dsh-llm`, `dsh-session`, `dsh-session-data`, `dsh-scope`, `dsh-subagent`, `dsh-session-persistence` at the matching DSH version) with a profile exposing `sessions`, `sessionData`, `agents` (the standard frontend assembly)
- Peer deps: `@deepseek-ai/cordis`, `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-scope`, `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-session-data`

## Install

`dsh-pi-agent` supports **DSH 0.3.x and 0.4.x** (verified on 0.3.0-rc.5,
0.4.0-rc.2 and 0.4.1-alpha.1; the `@deepseek-ai/dsh-agent` / `dsh-llm` /
`dsh-session` / `dsh-session-data` / `dsh-scope` / `dsh-subagent` packages
follow the DSH version). The same build detects the host factory API: DSH 0.4
implements the single `AgentFactory.start(ownerCtx, request)` entry point with
`create` / `data` / `resume` requests, and the mode dispatcher wraps that one
`start` method; DSH 0.3 uses the separate `createAgent` / `createFromData` /
`resume` methods, and the dispatcher wraps those. The 0.2.x line targeted DSH
0.2.2-rc.3; the 0.1.x line targeted DSH 0.1.0-rc.7.

The package ships a `dsh.bundle` manifest (`cordis.patch.yml` at its root) and a
prebuilt `dist/`, so an install needs no profile edit and no local build:

```bash
   dsh plugin --profile <name> add dsh-pi-agent@0.4.1
# or directly from GitHub:
dsh plugin --profile <name> add github:sozercaniekosmosa/dsh-pi-agent#v0.4.1
```

The bundle patch inserts the mode-aware `pi-agent` row and adds the **Режим PI**
preset to the picker. If the profile already carries a manual `- insert:` block
for `pi-agent` in its own `cordis.patch.yml`, delete it first — two inserts
would mount two Pi factories.

> **Default preset note.** Do not set `selectedDefault: pi` in
> `agent-preset-registry` if the plugin may be disabled or uninstalled: with no
> registered `pi` preset DSH cannot create new sessions. Keep the standard
> default and pick **Режим PI** from the mode picker. `0.3.1` registers the
> preset even when `agentPresets` appears after `agentLoop`, but that cannot
> cover a removed plugin with a stale `selectedDefault: pi`.

Pin a commit when you want a fixed snapshot rather than `main`'s head:
`github:sozercaniekosmosa/dsh-pi-agent#<sha>`.

Building from source is only needed for development:

```bash
npm install                 # devDependencies are the DSH 0.4.x type packages (0.3.x compatibility is covered by tests)
npm run build               # -> dist/ (committed, so this is a refresh)
npm pack                    # -> dsh-pi-agent-<version>.tgz
```

A self-built tarball installs the same way:

```bash
   dsh plugin --profile <name> add "file:/absolute/path/dsh-pi-agent-0.4.1.tgz"
```

### Mounting on DSH 0.3.x / 0.4.x

The bundle patch above covers the default mode-aware deployment. Mounting by
hand is still supported — `ctx.agents.setFactory` accepts exactly **one**
factory, so a manual deployment is either the mode-aware row (native loop stays
on):

```yaml
- insert:
    - id: pi-agent
      name: dsh-pi-agent
      config:
        piPath: 'pi'
        cwd: '/path/to/project'
        debug: true
        # excludeTools: ['subagent', 'mcp__*']
        # presetId: 'pi'
        # presetName: 'Режим PI'
        # presetOrder: 10
        # fallbackEngine: 'native'
```

…or the legacy Pi-only swap (mode-aware routing off, native loop disabled):

```yaml
- id: agent-loop
  disabled: true

- insert:
    - id: pi-agent
      name: dsh-pi-agent
      config:
        modeAware: false
        piPath: 'pi'
```

Rollback is the inverse: drop the `pi-agent` insert (and the `agent-loop`
disable, if any), then reload — the native loop registers again.

### Windows

`pi` is installed as a `pi.cmd` shim. Node cannot `spawn` a `.cmd` directly
(`ENOENT` / `EINVAL`), so the plugin launches it through `cmd.exe /d /s /c`
with one properly quoted command line (`src/spawn-pi.ts`). A bare `piPath: 'pi'`
stays unquoted so cmd resolves `pi.cmd` through `PATHEXT`; an absolute path
(e.g. `C:/Users/<you>/.pi/agent/bin/pi.cmd`) is quoted as one token.

### Diagnostics

With `debug: true` every RPC command/event, the factory lifecycle, and the
rebuilt-history summary are appended to `<os tmpdir>/dsh-pi-agent.log`
(`%TEMP%\dsh-pi-agent.log` on Windows) and mirrored to stderr.

Related: the [pi ecosystem](https://github.com/earendil-works/pi) also has [pi-gui](https://github.com/minghinmatthewlam/pi-gui), [pi-hosts](https://github.com/hunvreus/pi-hosts), [pi-zentui](https://www.npmjs.com/package/pi-zentui); DSH natively bridges [Claude Code](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent-claude-code) and [Codex](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent-codex) as subagent engines — dsh-pi-agent adds **pi** as an engine and loop option the same way.

## Usage

Mount in the profile patch layer (`cordis.patch.yml`):

```yaml
# Mode-aware: add the PI preset and route only that preset to Pi.
- insert:
    - id: pi-agent
      name: 'dsh-pi-agent'
      config:
        piPath: 'pi'                      # or an absolute path
        cwd: '/path/to/your/project'      # fallback working directory
        model: 'anthropic/claude-sonnet-4-5'  # provider/model route
        presetId: 'pi'
        presetName: 'Режим PI'
        debug: false

# Legacy Pi-only: use Pi for every session and disable agent-loop.
# - id: agent-loop
#   disabled: true
# - insert:
#     - id: pi-agent
#       name: 'dsh-pi-agent'
#       config:
#         modeAware: false
#         piPath: 'pi'

# Disable just the plugin: disable the pi-agent row (and re-enable agent-loop
# if you had disabled it for legacy mode).
```

### Config

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `piPath` | `string` | `'pi'` | Pi executable; resolved from `PATH` |
| `cwd` | `string` | `process.cwd()` | Fallback working directory for Pi sessions (a session's own workspace `cwd` wins) |
| `model` | `string` | — | Pi model route (`provider/model`); a session's own model selection wins |
| `excludeTools` | `string[]` | `[]` | Pi tool names or patterns to hide from the model: forwarded to the child `pi` as `--exclude-tools`; empty = flag not passed |
| `debug` | `boolean` | `false` | Append protocol diagnostics to `<os tmpdir>/dsh-pi-agent.log` |
| `modeAware` | `boolean` | `true` | Route only the `pi` preset to Pi; `false` = Pi for every session |
| `presetId` | `string` | `'pi'` | Preset id added to the agent-preset roster |
| `presetName` | `string` | `'Режим PI'` | Preset display name in the mode picker |
| `presetDescription` | `string` | built-in | Preset description shown in the picker |
| `presetOrder` | `number` | `10` | Preset sort order (after the shipped DSH presets) |
| `registerPreset` | `boolean` | `true` | Add the preset to the picker |
| `fallbackEngine` | `'native' \| 'pi'` | `'native'` | Engine for sessions that name no preset |

`excludeTools` applies to every child `pi --mode rpc` — on create, resume and the
mid-session handoff. It is Pi's own flag (see `pi --help`): the listed tools are
not registered in the session, so the model never sees them and cannot call
them. Both concrete names (`subagent`) and glob patterns (`mcp__*`) work.
Entries may be separate array items or comma-separated inside one string;
surrounding spaces are trimmed and blank or duplicate entries are dropped.
Which tools exist and which patterns match is decided by Pi, not by this
plugin. Subagents are not covered automatically: the `dsh-pi-agent/subagent`
row has its own `excludeTools` key (alongside the generic `args`). If `args`
already carries `--exclude-tools` or `-xt`, a non-empty `excludeTools` merges
both lists into one flag — neither source shadows the other, and duplicates
collapse. With an empty `excludeTools`, `args` pass through unchanged.

## Debugging

Set `debug: true` (or mount with a `logger`): every RPC command, event, child-process exit, and factory lifecycle step is appended to `<os tmpdir>/dsh-pi-agent.log`. Pi's own stderr is forwarded into the same log.

## License

MIT
