# dsh-pi-agent

**Версия / 版本 / Version: 0.4.1**

**Русский** | [中文](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/README-zh.md) | [English](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/README-en.md)

## Скриншоты / 截图 / Screenshots

| Главный экран / 主界面 / Home | Выбор режима / 模式选择 / Mode picker |
| --- | --- |
| ![Режим PI на главном экране](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-1.png) | ![Выбор режима PI](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-2.png) |

Плагин DeepSeek Harness, который запускает сессии на движке Pi coding agent (`pi --mode rpc`), сохраняя сессии, историю и интерфейс DSH.

## Русский

### Что это

**Режим PI** — новый плагин агента в DeepSeek Harness. Сессии, созданные в этом режиме, работают на Pi coding agent; все остальные режимы DSH (Standard, PTC и др.) продолжают использовать нативный движок DSH.

### Возможности

- Переключение между нативным движком DSH и Pi для разных задач, включая живую смену пресета внутри открытой сессии (Pi ↔ нативный цикл) без её пересоздания.
- Полная история сессии сохраняется в DSH и передаётся в Pi при создании или возобновлении сессии.
- Вложенные изображения передаются в Pi как полноценные изображения.
- Субагенты могут работать через `pi -p`.
- Навыки проекта (skills) из `.agents/skills` появляются в `/`-меню DSH и вызываются в Pi командой `/name`.
- Ненужные инструменты Pi можно скрыть опцией `excludeTools`: имена или шаблоны уходят в `pi` флагом `--exclude-tools` (для субагентов — свой такой же ключ).

### Установка

Для работы нужны Node.js `^24.22.3 || >=26.13.1`, DSH 0.3.x / 0.4.x (проверено на 0.3.0-rc.5, 0.4.0-rc.2 и 0.4.1-alpha.1) и сам **Pi coding agent** (CLI `pi`). Без установленного Pi сессии в режиме PI не запустятся.

1. Установите Pi CLI глобально:
   ```bash
   npm i -g @earendil-works/pi-coding-agent
   ```
2. Проверьте, что команда доступна:
   ```bash
   pi --version
   ```
   Если `pi` не находится, добавьте в `PATH` папку, куда npm устанавливает глобальные пакеты, или укажите `piPath` в конфиге плагина.
3. Установите плагин в DSH:
   ```bash
   dsh plugin --profile <name> add dsh-pi-agent@0.4.1
   ```

После установки выберите **Режим PI** при создании сессии. Плагин автоматически применяет патч `dsh.bundle`.

### Подробнее

Настройка, ручное монтирование, параметры, Windows и диагностика: [DETAILS.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.md).

История изменений: [CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md).

## 中文

### 这是什么

**PI 模式**是 DeepSeek Harness 中新增的代理插件。使用该模式创建的会话由 Pi coding agent 执行；DSH 的其他模式（Standard、PTC 等）继续使用 DSH 原生引擎。

### 功能

- 可为不同任务在 DSH 原生引擎和 Pi 之间切换，包括在当前会话中实时切换预设（Pi ↔ 原生循环），无需重建会话。
- 完整的会话历史保存在 DSH 中，并在创建或恢复会话时传给 Pi。
- 图片附件会以真实图片形式传给 Pi。
- 子代理可通过 `pi -p` 运行。
- 项目 `.agents/skills` 中的技能会出现在 DSH 的 `/` 菜单中，并可在 Pi 中通过 `/name` 调用。
- 不需要的 Pi 工具可用 `excludeTools` 隐藏：工具名或通配模式会以 `--exclude-tools` 传给 `pi`（子代理有自己同名的键）。

### 安装

运行需要 Node.js `^24.22.3 || >=26.13.1`、DSH 0.3.x / 0.4.x（已在 0.3.0-rc.5、0.4.0-rc.2 和 0.4.1-alpha.1 上验证），以及 **Pi coding agent** 本身（CLI `pi`）。没有安装 Pi 就无法启动 PI 模式会话。

1. 全局安装 Pi CLI：
   ```bash
   npm i -g @earendil-works/pi-coding-agent
   ```
2. 检查命令是否可用：
   ```bash
   pi --version
   ```
   如果找不到 `pi`，请把 npm 全局可执行文件目录加入 `PATH`，或在插件配置中指定 `piPath`。
3. 在 DSH 中安装插件：
   ```bash
   dsh plugin --profile <name> add dsh-pi-agent@0.4.1
   ```

安装后，新建会话时选择 **PI 模式**。插件会自动应用 `dsh.bundle` 补丁。

### 详细文档

配置、手动挂载、参数、Windows 和诊断：[DETAILS.zh.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.zh.md)。

更新记录：[CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md)。

## English

### What it is

**PI Mode** is a new agent plugin in DeepSeek Harness. Sessions created in this mode run on the Pi coding agent; all other DSH modes (Standard, PTC, etc.) keep using DSH's native engine.

### Features

- Switch between DSH's native engine and Pi per task, including a live preset switch inside an open session (Pi ↔ native loop) without recreating it.
- The full session history stays in DSH and is passed to Pi when a session is created or resumed.
- Image attachments are passed to Pi as actual images.
- Subagents can run through `pi -p`.
- Project skills from `.agents/skills` appear in the DSH `/` menu and can be invoked in Pi with `/name`.
- Unneeded Pi tools can be hidden with `excludeTools`: names or glob patterns are passed to `pi` as `--exclude-tools` (subagents have their own key of the same name).

### Install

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

### Details

Configuration, manual mounting, options, Windows notes, and diagnostics: [DETAILS.en.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.en.md).

Changelog: [CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md).
