# dsh-pi-agent

**版本：0.4.1**

[Русский](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/README.md) | **中文** | [English](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/README-en.md)

## 截图

| 主界面 | 模式选择 |
| --- | --- |
| ![主界面中的 PI 模式](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-1.png) | ![选择 PI 模式](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-2.png) |

**PI 模式**是 DeepSeek Harness 中新增的代理插件。使用该模式创建的会话由 Pi coding agent（`pi --mode rpc`）执行；DSH 的其他模式（Standard、PTC 等）继续使用 DSH 原生引擎。

## 功能

- 可为不同任务在 DSH 原生引擎和 Pi 之间切换，包括在当前会话中实时切换预设（Pi ↔ 原生循环），无需重建会话。
- 完整的会话历史保存在 DSH 中，并在创建或恢复会话时传给 Pi。
- 图片附件会以真实图片形式传给 Pi。
- 子代理可通过 `pi -p` 运行。
- 项目 `.agents/skills` 中的技能会出现在 DSH 的 `/` 菜单中，并可在 Pi 中通过 `/name` 调用。
- 不需要的 Pi 工具可用 `excludeTools` 隐藏：工具名或通配模式会以 `--exclude-tools` 传给 `pi`（子代理有自己同名的键）。

## 安装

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

## 文档

详细说明、配置、手动挂载、子代理、Windows 和诊断：[DETAILS.zh.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/DETAILS.zh.md)。

更新记录：[CHANGES.md](https://github.com/sozercaniekosmosa/dsh-pi-agent/blob/main/CHANGES.md)。
