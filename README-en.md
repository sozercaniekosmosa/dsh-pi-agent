# dsh-pi-agent

**Version: 0.4.1**

[Русский](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/README.md) | [中文](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/README-zh.md) | **English**

## Screenshots

| Home | Mode picker |
| --- | --- |
| ![PI Mode on the home screen](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-1.png) | ![PI Mode in the mode picker](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-2.png) |

**PI Mode** is a new agent plugin in DeepSeek Harness. Sessions created in this mode run on the Pi coding agent (`pi --mode rpc`); all other DSH modes (Standard, PTC, etc.) keep using DSH's native engine.

## Features

- Switch between DSH's native engine and Pi per task, including a live preset switch inside an open session (Pi ↔ native loop) without recreating it.
- The full session history stays in DSH and is passed to Pi when a session is created or resumed.
- Image attachments are passed to Pi as actual images.
- Subagents can run through `pi -p`.
- Project skills from `.agents/skills` appear in the DSH `/` menu and can be invoked in Pi with `/name`.
- Unneeded Pi tools can be hidden with `excludeTools`: names or glob patterns are passed to `pi` as `--exclude-tools` (subagents have their own key of the same name).

## Install

Requires Node.js `^24.22.3 || >=26.13.1`, DSH 0.3.x / 0.4.x (verified on 0.3.0-rc.5, 0.4.0-rc.2 and 0.4.1-alpha.1), and the **Pi coding agent** itself (the `pi` CLI). PI Mode sessions cannot start without Pi installed.

1. Install the Pi CLI globally:
   ```bash
   npm i -g @earendil-works/pi-coding-agent
   ```
2. Verify that the command is available:
   ```bash
   pi --version
   ```
   If `pi` is not found, add the npm global bin directory to `PATH` or set `piPath` in the plugin config.
3. Install the plugin in DSH:
   ```bash
   dsh plugin --profile <name> add dsh-pi-agent@0.4.1
   ```

After installing, pick **PI Mode** when creating a session. The plugin applies its `dsh.bundle` patch automatically.

## Documentation

Configuration, manual mounting, options, Windows notes, and diagnostics: [DETAILS.en.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.en.md).

Changelog: [CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md).
