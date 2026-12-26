# dsh-pi-agent

**Русский** | [中文](README.zh.md) | [English](README.en.md)

**Версия / 版本 / Version: 0.3.3**

## Скриншоты / 截图 / Screenshots

| Главный экран / 主界面 / Home | Выбор режима / 模式选择 / Mode picker |
| --- | --- |
| ![Режим PI на главном экране](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-1.png) | ![Выбор режима PI](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-2.png) |

Плагин DeepSeek Harness, который запускает сессии на движке Pi coding agent (`pi --mode rpc`), сохраняя сессии, историю и интерфейс DSH.

## Русский

### Что это

**Режим PI** — новый пресет агента в DeepSeek Harness. Сессии, созданные с этим пресетом, работают на Pi coding agent; все остальные режимы DSH (Standard, PTC и др.) продолжают использовать нативный движок DSH.

### Возможности

- Переключение между нативным движком DSH и Pi для разных задач.
- Полная история сессии сохраняется в DSH и передаётся в Pi при создании или возобновлении сессии.
- Вложения-изображения передаются в Pi как реальные изображения.
- Субагенты могут работать через `pi -p`.
- Проектные skills из `.agents/skills` появляются в `/`-меню DSH и вызываются в Pi командой `/name`.

### Установка

Нужны Node.js ≥ 20, DSH 0.3.x и Pi CLI в `PATH`:

```bash
npm i -g @earendil-works/pi-coding-agent
dsh plugin --profile <name> add dsh-pi-agent@0.3.3
```

После установки выберите **Режим PI** при создании сессии. Плагин устанавливает `dsh.bundle`-патч автоматически.

### Подробнее

Настройка, ручное монтирование, параметры, Windows и диагностика: [DETAILS.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.md).

История изменений: [CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md).

## 中文

### 这是什么

**PI 模式**是 DeepSeek Harness 中新增的代理预设。使用该预设创建的会话由 Pi coding agent 执行；DSH 的其他模式（Standard、PTC 等）继续使用 DSH 原生引擎。

### 功能

- 可为不同任务在 DSH 原生引擎和 Pi 之间切换。
- 完整的会话历史保存在 DSH 中，并在创建或恢复会话时传给 Pi。
- 图片附件会以真实图片形式传给 Pi。
- 子代理可通过 `pi -p` 运行。
- 项目 `.agents/skills` 中的技能会出现在 DSH 的 `/` 菜单中，并可在 Pi 中通过 `/name` 调用。

### 安装

需要 Node.js ≥ 20、DSH 0.3.x，以及 `PATH` 中的 Pi CLI：

```bash
npm i -g @earendil-works/pi-coding-agent
dsh plugin --profile <name> add dsh-pi-agent@0.3.3
```

安装后，新建会话时选择 **PI 模式**。插件会自动应用 `dsh.bundle` 补丁。

### 详细文档

配置、手动挂载、参数、Windows 和诊断：[DETAILS.zh.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.zh.md)。

更新记录：[CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md)。

## English

### What it is

**PI Mode** is a new agent preset in DeepSeek Harness. Sessions created with this preset run on the Pi coding agent; all other DSH modes (Standard, PTC, etc.) keep using DSH's native engine.

### Features

- Switch between DSH's native engine and Pi per task.
- The full session history stays in DSH and is handed to Pi on create/resume.
- Image attachments are forwarded to Pi as real images.
- Subagents can run through `pi -p`.
- Project skills from `.agents/skills` appear in the DSH `/` menu and can be invoked in Pi with `/name`.

### Install

Requires Node.js ≥ 20, DSH 0.3.x, and the Pi CLI on `PATH`:

```bash
npm i -g @earendil-works/pi-coding-agent
dsh plugin --profile <name> add dsh-pi-agent@0.3.3
```

After installing, pick **PI Mode** when creating a session. The plugin applies its `dsh.bundle` patch automatically.

### Details

Configuration, manual mounting, options, Windows notes, and diagnostics: [DETAILS.en.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.en.md).

Changelog: [CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md).
