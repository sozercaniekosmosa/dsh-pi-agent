# dsh-pi-agent

**版本：0.3.3**

[Русский](README.md) | **中文** | [English](README.en.md)

## 截图

| 主界面 | 模式选择 |
| --- | --- |
| ![主界面中的 PI 模式](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-1.png) | ![选择 PI 模式](https://raw.githubusercontent.com/sozercaniekosmosa/dsh-pi-agent/main/assets/screenshot-2.png) |

**PI 模式**是 DeepSeek Harness 中新增的代理预设。使用该预设创建的会话由 Pi coding agent（`pi --mode rpc`）执行；DSH 的其他模式（Standard、PTC 等）继续使用 DSH 原生引擎。

## 功能

- 可为不同任务在 DSH 原生引擎和 Pi 之间切换。
- 完整的会话历史保存在 DSH 中，并在创建或恢复会话时传给 Pi。
- 图片附件会以真实图片形式传给 Pi。
- 子代理可通过 `pi -p` 运行。
- 项目 `.agents/skills` 中的技能会出现在 DSH 的 `/` 菜单中，并可在 Pi 中通过 `/name` 调用。

## 安装

需要 Node.js ≥ 20、DSH 0.3.x，以及 `PATH` 中的 Pi CLI：

```bash
npm i -g @earendil-works/pi-coding-agent
dsh plugin --profile <name> add dsh-pi-agent@0.3.3
```

安装后，新建会话时选择 **PI 模式**。插件会自动应用 `dsh.bundle` 补丁。

## 文档

详细说明、配置、手动挂载、子代理、Windows 和诊断：[DETAILS.zh.md](DETAILS.zh.md)。

更新记录：[CHANGES.md](CHANGES.md)。
