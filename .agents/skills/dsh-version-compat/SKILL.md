---
name: dsh-version-compat
description: Bring dsh-pi-agent into compliance with a DSH version by running tests, validating session logs with DSH's own format codec, fixing plugin code and regression tests, and rebuilding dist. Use after a DSH upgrade, before a release, or when DSH rejects a session log as corrupt.
metadata:
  short-description: Make dsh-pi-agent compatible with the installed DSH version
---

# DSH Version Compatibility

## Purpose

Keep `dsh-pi-agent` compatible with the DSH version the user actually runs.
The plugin writes durable DSH session events, so a green fake-session unit
suite is not enough: DSH v4 validates event relationships on resume.

This skill turns a DSH update or a "corrupt session log" report into a verified
fix: reproduce with DSH's own validator, fix the plugin (never the user's
session logs), add a regression test, rebuild `dist`, and leave the full gate
green.

## When to use

- DSH was upgraded (desktop app, profile package, or local checkout).
- A session fails to open/resume with `SessionFormatError` or
  `SessionPersistenceCorruptionError`.
- The plugin's peer/dev dependency range is being updated.
- Before releasing `dsh-pi-agent` (then continue with `dsh-plugin-release`).

## Rules

- Never edit, delete, or hand-patch files under `~/.dsh/sessions/` to make a
  check pass. Fix the plugin so it writes valid logs.
- Never weaken, skip, or delete DSH validation/regression tests to go green.
- Build with `npm run build`; never edit `dist/` by hand.
- Add a failing regression test before the fix whenever practical. Verify it
  fails on the old code, then make it pass.
- Do not publish, tag, or sync DSH profiles unless the user asked for that;
  release steps belong to `dsh-plugin-release`.

## Workflow

### 1. Identify the target DSH version

Find the DSH version and the runtime that owns session format validation:

```bash
# Active profile packages
cat ~/.dsh/profiles/desktop/package.json
# Installed app/runtime metadata
cat ~/.dsh/dsh-runtimes/*/runtime.json
# Local DSH checkout, if used for development
find /d/Dev/JS/Prj/2026/DSH -maxdepth 4 -name package.json \
  -path '*@deepseek-ai/dsh-session-format*'
```

Record the versions of at least:

- `@deepseek-ai/dsh-session-format-v3-to-v4`
- `@deepseek-ai/dsh-session`
- `@deepseek-ai/dsh-agent-loop`
- `@deepseek-ai/dsh-llm`

Compare them with the plugin's `peerDependencies` and `devDependencies`.
Note any drift (validation code must come from the **target** version).

### 2. Run the baseline gate

```bash
npm test
node --test \
  test/mode-switch.test.mjs \
  test/pi-agent-resume-turn.test.mjs \
  test/interrupted-tool-result.test.mjs
```

If `npm test` fails because of a missing/broken build, fix that first before
changing behavior.

### 3. Reproduce against DSH's validator

For the reported failure, extract the raw session log (zstd JSONL) and run it
through the target DSH session format decoder/validator. Do not trust the
plugin's in-memory event array as proof.

See `references/session-validation.md` for a ready-to-adapt Node script.
A validated log must pass:

1. header/row decoding (`releasedV4SessionFormatCodec.createDecoder`);
2. relationship validation (`assertReleasedV4Relationships` /
   `restoreReleasedV4Artifact`) with DSH's known event types.

Typical errors to map back to plugin code:

- `system/message requires a protected first surface head` — Pi wrote a
  surface before any `system/message`.
- `turn/start does not open the expected turn` — Pi resumed with `turn: 1`
  instead of `lastTurn + 1`.
- `leaves unresolved tool call ...` — a step ended without canonical
  `TOOL_NOT_STARTED` / `TOOL_OUTCOME_UNKNOWN` repair.
- `surface replacement cannot shadow the protected system head` — plugin
  rewrote/shadowed the protected head incorrectly.

### 4. Add the regression test

Extend the closest existing test file or create a focused one:

- `test/pi-agent-resume-turn.test.mjs` — turn numbering and Pi turn events.
- `test/interrupted-tool-result.test.mjs` — dangling tool-call repairs.
- `test/mode-switch.test.mjs` — preset/engine handoff behavior.
- any new `test/*.test.mjs` — format-validation round trip.

Required coverage for session-format changes:

- fresh Pi session writes a valid protected head;
- Pi → native preset switch, then another turn, then resume;
- Pi session resumed after a native turn;
- existing logs without a system head are not made worse (no mid-surface
  `system/message` injection).

Run the new test against the pre-fix code when possible and confirm it fails
for the expected reason.

### 5. Fix the plugin

Inspect the relevant writer paths:

- `src/pi-agent.ts` — Pi loop durable event translation, turn/step and tool
  repair logic.
- `src/mode.ts` — Pi ↔ native preset switching and routing.
- `src/factory.ts` — session creation/resume and Pi session file rebuild.
- `src/history.ts` — DSH log → Pi session conversion.

Prefer emitting DSH canonical helpers/events over hand-written approximations.
For example, `createSystemMessage('')` writes a valid empty protected head
without injecting a prompt.

Keep existing invariants:

- `src/pi-agent.ts` writes complete turn/step lifecycle and repairs dangling
  tool calls;
- `src/mode.ts` waits for idle and never runs two loops for one session;
- resume always continues durable turn numbering;
- legacy Pi logs without a head are not retroactively given a mid-surface
  `system/message`.

Then:

```bash
npm run build
node --test test/<your-new-or-updated-test>.mjs
```

### 6. Run the full gate

```bash
npm test
node --test \
  test/mode-switch.test.mjs \
  test/pi-agent-resume-turn.test.mjs \
  test/interrupted-tool-result.test.mjs
```

Require all green. If `dist/` changed after the last run, re-run before
reporting success.

If the target DSH version changed the format generation (for example a newer
`dsh-session-format-*` migration), also validate an old fixture through the
new migration chain and record the result.

### 7. Update metadata and docs

Only what the change requires:

- `package.json` devDependencies/peer ranges aligned with the tested DSH
  version;
- `CHANGES.md` entry describing the compatibility fix;
- README/DETAILS only if supported-version instructions changed;
- rebuild `dist/` last.

Do not bump/publish/tag unless requested; hand off to `dsh-plugin-release`
when the user wants propagation.

### 8. Report

Report concisely:

- target DSH version and where validation code came from;
- failing validator/test before the fix;
- plugin files changed and why;
- new/updated regression tests;
- final test counts and validator result;
- any user sessions that remain corrupt (these need a separate backup/repair
  operation, not part of the plugin fix).
