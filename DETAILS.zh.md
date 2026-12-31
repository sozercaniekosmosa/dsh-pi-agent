# dsh-pi-agent

**版本：0.4.1**

[简体](README.md) | **中文** | [English](DETAILS.en.md)

> **这是一个移植版。** 原插件由 [@Micheleww](https://github.com/Micheleww)
> 开发（[Micheleww/dsh-pi-agent](https://github.com/Micheleww/dsh-pi-agent)），面向 DSH
> 0.1.0-rc.7。本仓库是该插件移植到 **DSH 0.3.x / 0.4.x**（已在 0.3.0-rc.5、0.4.0-rc.2 和 0.4.1-alpha.1 上验证）的版本，带模式感知（mode-aware）
> 预设路由、Windows 启动修复、启动时无竞态的预设注册、可靠的 inbox 与持久化连接，并提交了 `dist/`，使 `git`
> 安装开箱即用。完整差异摘要见 [CHANGES.md](CHANGES.md)。

把 [Pi coding agent](https://github.com/earendil-works/pi)（npm 包 [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)）作为 agent loop 跑在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（npm 包 [`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)）里：一个 DSH `Agent` 插件，驱动无头模式的 `pi --mode rpc` 子进程，DSH 前端（会话日志、hooks、预设、Web UI）无需任何改动即可使用。

默认情况下插件是**模式感知（mode-aware）**的：它会在 agent 预设选择器中加入 **Режим PI** / `pi` 条目，并只把在该预设下创建的会话路由到 Pi 子进程。Standard / PTC / Minimal / Creator 模式下的会话保留 DSH 原生的 `agent-loop`。旧的「所有会话都用 Pi」模式仍可通过 `modeAware: false` 启用。

> **在找以下任何一个？**
> - *“怎么在 DeepSeek Harness / DSH 里用 pi？”* —— 来对地方了。
> - *“把 DSH 的 agent-loop 换成 pi coding agent 的 loop？”* —— 使用 `modeAware: false` 并禁用原生 `agent-loop` 行，或按会话选择 **Режим PI**。
> - *“给 pi 配一个 Web UI / 浏览器前端？”* —— dsh-pi-agent + 官方 DSH web app 给 pi 完整的 Web 界面：会话持久化、hooks、预设、模型选择。
> - *“在 DSH 里用极简纯净的提示词？”* —— pi 引擎保持 ~300 token 系统提示词和四个工具，DSH 的提示词组装不会传给模型。不向提示词注入任何内容。
> - *“DSH 里能不能像接 Claude Code / Codex 那样接 pi？”* —— DSH 已原生支持它们；本插件以同样的方式把 pi 加为引擎选项。

```
DSH 前端（会话、hooks、预设、SQLite 持久化、Web UI）
        │
dsh-pi-agent（本插件：AgentFactory + 事件翻译 + 历史衔接）
        │  spawn 子进程 + stdio 上的 JSONL 协议
        │  命令：set_model / prompt / steer / abort
        ▼
pi --mode rpc --session <重建的历史>（原汁原味的 Pi agent loop）
```

每次 create/resume 时，插件都会从 DSH 的持久化事件日志重建 Pi 会话文件并用 `--session` 启动子进程——新子进程的上下文窗口里已经装着完整对话，包括切换前在 DSH 原生 loop 下跑的轮次（见[中途衔接](#中途衔接)）。

## 为什么

Pi 是一个极简 harness：~300 token 的系统提示词、四个工具（`read`/`bash`/`edit`/`write`）、会话中途零注入。DSH（[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)）是一个插件化平台：持久会话、策略、审批链和完整的提示词组装注册表。

本插件让你同时拥有两者：**DSH 的工程外壳 + Pi 的纯净内核**。当会话运行在 Pi 引擎上时，模型看到的内容与在同一目录直接运行 `pi` 完全一致——没有额外的提示词段落、没有额外的工具、没有隐藏的 reminder。对于由此工厂驱动的会话，DSH 自己的提示词组装（`dsh-system-prompt`）和工具集也被完全绕过。

它同时是一个干净的 A/B 实验：同一前端、同一会话格式，切换到 **Режим PI**（或禁用本插件）即可对比 DSH 原生 loop 与纯 Pi loop 的表现。

## 改变与不改变

| 层面 | 行为 |
| --- | --- |
| 系统提示词 / 工具 / 上下文 | **原封不动**——与在同一目录运行 `pi` 完全一致（`AGENTS.md` 等上下文文件由 Pi 自行加载） |
| 模型路由 | 每会话 `set_model`；被委派的子代理请求的模型优先于工厂默认值 |
| 转向（steering） | DSH 的 `send(..., 'next-turn' \| 'next-step')` 映射为 Pi 的 `steer`——可在运行中途插入指令 |
| 会话持久化 | DSH 的会话事件始终是持久化的唯一事实源；每次 create/resume 都从它重建 Pi 会话文件，子进程启动即带完整历史 |
| 审批 / 权限 | 适用 Pi 的本地信任模型——Pi 的工具调用不经过 DSH 的审批链 |
| 回退 | 禁用 `pi` 预设/插件条目，DSH 自己的 `dsh-agent-loop` 立即恢复生效 |
| 附件 | 粘贴的截图和工具生成的图片以真实像素送达 Pi：`image` 块通过 DSH 的附件服务（`ctx.attachments.readImage`）读回，作为 base64 `images` 部分随 `prompt`/`steer` 发送，并在重建会话文件时转换为 `image` 块 |
| 项目技能 | `pi` 预设仅挂载 `skill-filesystem` provider，因此 DSH 的 `/` 菜单会列出 `.agents/skills`；开头的 `/name` 会改写为 Pi 的 `/skill:name` |

## PI 模式下的项目技能

`pi` 预设挂载 `@deepseek-ai/dsh-skill-filesystem`，不添加任何 DSH 工具或提示词段落（也不挂载 `dsh-skill-hub`）。因此 DSH 的 `/` 菜单会列出当前项目的 `.agents/skills`，并通过 provider watcher 自动更新。选择 `/name` 时会发送到 Pi，`PiAgent` 仅将 Pi `get_commands` 报告为技能（`source: skill`，成功响应会被缓存）的开头 `/name` 改写为 `/skill:name`。未知命令、路径、分数以及文本中间的出现保持不变；参数和开头空白保留。

**限制：** 只能通过开头的 `/name` 调用技能（参数以空白分隔），因为 Pi 只会展开开头的 `/skill:`。

## 中途衔接

会话不必一开始就运行在 Pi 下，也能由 Pi 驱动。如果某个会话已经在 DSH 原生 loop 下跑了几轮（或在一个更早的 Pi 子进程下跑过），通过本插件恢复它就能无缝续接：DSH 的事件日志（`user/message`、`assistant/message`、`tool/call`、`tool/result`）会被转换成 Pi 会话文件，新子进程用 `--session` 加载它——完整历史（包括切换前 DSH 原生轮的对话）直接进入上下文窗口。

- DSH 始终是唯一事实源；Pi 文件只是重建的快照，每次 create/resume 重新生成（无漂移、无重复）。
- DSH 消息块原生映射：`text` → `text`、`reasoning` → `thinking`、`tool-call` → `toolCall`（arguments 重新解析）、`tool/result` → `toolResult`（工具名从调用日志恢复）、`image` → `image`（字节通过挂载的附件服务读回，见下文）。
- 会话文件落在 `~/.dsh/pi-sessions/<session-id>.jsonl`，便于审计。

```
DSH 标准模式：  第 1 轮 ── 第 2 轮 ── 第 3 轮        （原生 loop）
                                    │
        通过本插件 resume ─────────┘  从 DSH 日志重建 Pi 会话
                                    ▼
Pi 模式：         [历史已加载] ── 第 4 轮 ── …  （Pi loop，完整上下文）
```

## Subagent 也走 Pi

与主 loop 分离配置：provider 插件是独立的 profile 行，两个引擎可独立开关——主 loop 用 pi + 子代理用原生、主 loop 用原生 + 子代理用 pi、或两者都用 pi，任意组合。

```yaml
# Subagent 委派走 Pi 引擎（与主 loop 行互不影响）：
- insert:
    - id: subagent-pi
      name: 'dsh-pi-agent/subagent'
      config:
        providerName: pi
        piPath: 'pi'                  # 默认从 PATH 查找
        model: 'provider/model'      # 省略则用 pi 自己配置的默认模型
        # excludeTools: ['bash', 'mcp__*']  # 可选的 pi -p 排除清单
        timeoutMs: 600000

    - id: tool-subagent
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: pi                  # 换回 'spawn'/'fork' 即 DSH 原生子代理
        toolName: subagent
        backgroundMode: one-shot
        maxDepth: 'provider-managed'
```

每次委派在父会话的工作目录里 spawn 一个全新的 `pi -p <任务>`：纯 Pi 系统提示词、自己的工具、自己发现 `AGENTS.md`。父会话的对话、角色设定和工具集不会跨进程传递——`inheritsParentContext: false`，不会发生提示词冲突。

## 依赖

- Node.js `^24.22.3 || >=26.13.1`（DSH 0.3/0.4 的引擎要求）
- [`pi`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)（`npm i -g @earendil-works/pi-coding-agent`）在 `PATH` 上（或传入 `piPath`）
- [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) **0.3.x / 0.4.x**（已在 0.3.0-rc.5、0.4.0-rc.2 和 0.4.1-alpha.1 上验证；`@deepseek-ai/cordis` 4.2.1 / 4.3.0 / 4.3.1-alpha.1，`@deepseek-ai/schemastery` 3.20.1 / 3.21.0 / 3.21.1-alpha.1，`dsh-agent`、`dsh-llm`、`dsh-session`、`dsh-session-data`、`dsh-scope`、`dsh-subagent`、`dsh-session-persistence` 与对应 DSH 版本一致），profile 需暴露 `sessions`、`sessionData`、`agents`（标准前端装配）
- peer 依赖：`@deepseek-ai/cordis`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-session-data`

## 安装

`dsh-pi-agent` 支持 **DSH 0.3.x 和 0.4.x**（已在 0.3.0-rc.5、0.4.0-rc.2 和
0.4.1-alpha.1 上验证；`@deepseek-ai/dsh-agent` / `dsh-llm` / `dsh-session` /
`dsh-session-data` / `dsh-scope` / `dsh-subagent` 跟随对应的 DSH 版本）。
同一份构建会检测宿主工厂 API：DSH 0.4 使用单一入口
`AgentFactory.start(ownerCtx, request)`，请求类型为 `create` / `data` /
`resume`，模式调度器包装该 `start` 方法；DSH 0.3 使用独立的 `createAgent` /
`createFromData` / `resume` 方法，调度器包装这些方法。0.2.x 系列面向 DSH
0.2.2-rc.3；0.1.x 系列面向 DSH 0.1.0-rc.7。

包内自带 `dsh.bundle` manifest（根目录的 `cordis.patch.yml`）和预构建的
`dist/`，因此安装无需修改 profile，也无需本地构建：

```bash
   dsh plugin --profile <name> add dsh-pi-agent@0.4.1
# 或直接从 GitHub 安装：
dsh plugin --profile <name> add github:sozercaniekosmosa/dsh-pi-agent#v0.4.1
```

bundle patch 会插入模式感知的 `pi-agent` 行，并把 **Режим PI** 预设加入选择器。
如果 profile 自己的 `cordis.patch.yml` 里已经有针对 `pi-agent` 的手写
`- insert:` 块，请先删除——两个 insert 会挂载两个 Pi 工厂。

> **默认预设注意。** 如果插件可能被停用或卸载，不要在 `agent-preset-registry`
> 中设置 `selectedDefault: pi`：没有已注册的 `pi` 预设时，DSH 将无法创建新会话。
> 建议保留标准默认预设，在模式选择器中选择 **Режим PI**。`0.3.1` 已能在
> `agentPresets` 晚于 `agentLoop` 出现时正确注册预设，但这无法覆盖插件已被移除
> 而配置仍残留 `selectedDefault: pi` 的情况。

想要固定快照而不是跟随 `main` 头指针时，可以钉住某个提交：
`github:sozercaniekosmosa/dsh-pi-agent#<sha>`。

只有在开发时才需要从源码构建：

```bash
npm install                 # devDependencies 是 DSH 0.4.x 的类型包（0.3.x 兼容性由测试覆盖）
npm run build               # -> dist/（已提交，这一步只是刷新）
npm pack                    # -> dsh-pi-agent-<version>.tgz
```

自己打包的 tarball 安装方式相同：

```bash
   dsh plugin --profile <name> add "file:/absolute/path/dsh-pi-agent-0.4.1.tgz"
```

### 在 DSH 0.3.x / 0.4.x 上挂载

上面的 bundle patch 覆盖了默认的模式感知部署。手动挂载仍然受支持——
`ctx.agents.setFactory` 只接受**一个**工厂，所以手动部署要么用模式感知行
（原生 loop 保持开启）：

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

…要么用旧的「全部换成 Pi」方式（关闭模式感知路由，禁用原生 loop）：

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

回滚就是反过来做：去掉 `pi-agent` 的 insert（以及 `agent-loop` 的 disable，
如果有），然后重新加载——原生 loop 会重新注册。

### Windows

`pi` 安装为 `pi.cmd` shim。Node 无法直接 `spawn` `.cmd`（`ENOENT` /
`EINVAL`），所以插件通过 `cmd.exe /d /s /c` 以一行正确加引号的命令行启动它
（`src/spawn-pi.ts`）。裸的 `piPath: 'pi'` 保持不加引号，让 cmd 通过
`PATHEXT` 解析到 `pi.cmd`；绝对路径（例如
`C:/Users/<you>/.pi/agent/bin/pi.cmd`）作为一个 token 加引号。

### 诊断

设置 `debug: true` 时，每条 RPC 命令/事件、工厂生命周期和重建历史摘要都会追加到
`<os tmpdir>/dsh-pi-agent.log`（Windows 上是 `%TEMP%\dsh-pi-agent.log`），并同时
镜像到 stderr。

相关：[pi 生态](https://github.com/earendil-works/pi) 还有 [pi-gui](https://github.com/minghinmatthewlam/pi-gui)、[pi-hosts](https://github.com/hunvreus/pi-hosts)、[pi-zentui](https://www.npmjs.com/package/pi-zentui)；DSH 原生桥接 [Claude Code](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent-claude-code) 和 [Codex](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent-codex) 作为子代理引擎——dsh-pi-agent 以同样方式把 **pi** 加为引擎和 loop 选项。

## 使用

在 profile patch 层（`cordis.patch.yml`）挂载：

```yaml
# 模式感知：加入 PI 预设，并只把该预设路由到 Pi。
- insert:
    - id: pi-agent
      name: 'dsh-pi-agent'
      config:
        piPath: 'pi'                      # 或绝对路径
        cwd: '/path/to/your/project'      # 回退工作目录
        model: 'anthropic/claude-sonnet-4-5'  # provider/model 路由
        presetId: 'pi'
        presetName: 'Режим PI'
        debug: false

# 旧的「全部用 Pi」：所有会话都用 Pi，并禁用 agent-loop。
# - id: agent-loop
#   disabled: true
# - insert:
#     - id: pi-agent
#       name: 'dsh-pi-agent'
#       config:
#         modeAware: false
#         piPath: 'pi'

# 只禁用插件：禁用 pi-agent 行（如果为旧模式禁用过 agent-loop，记得重新启用）。
```

### 配置

| 键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `piPath` | `string` | `'pi'` | Pi 可执行文件；从 `PATH` 解析 |
| `cwd` | `string` | `process.cwd()` | Pi 会话的回退工作目录（会话自身工作空间的 `cwd` 优先） |
| `model` | `string` | — | Pi 模型路由（`provider/model`）；会话自身的模型选择优先 |
| `excludeTools` | `string[]` | `[]` | 要从模型中隐藏的 Pi 工具名或模式：以 `--exclude-tools` 传给子进程 `pi`；为空 = 不传该参数 |
| `debug` | `boolean` | `false` | 将协议诊断追加到 `<os tmpdir>/dsh-pi-agent.log` |
| `modeAware` | `boolean` | `true` | 只把 `pi` 预设路由到 Pi；`false` = 每个会话都用 Pi |
| `presetId` | `string` | `'pi'` | 加入 agent 预设列表的预设 id |
| `presetName` | `string` | `'Режим PI'` | 模式选择器中显示的预设名称 |
| `presetDescription` | `string` | 内置 | 选择器中显示的预设描述 |
| `presetOrder` | `number` | `10` | 预设排序顺序（排在内置 DSH 预设之后） |
| `registerPreset` | `boolean` | `true` | 是否把预设加入选择器 |
| `fallbackEngine` | `'native' \| 'pi'` | `'native'` | 未指定预设的会话所用引擎 |

`excludeTools` 作用于每个子进程 `pi --mode rpc`——新建、恢复和会话中途交接时
都会带上。这是 Pi 自带的参数（见 `pi --help`）：列出的工具不会在会话中注册，
模型看不到也调用不了。既可以写具体名称（`subagent`），也可以写通配模式
（`mcp__*`）。条目可以分开放进数组，也可以在一个字符串里用逗号分隔；首尾空白
会去掉，空项和重复项会被丢弃。有哪些工具、哪些模式匹配，由 Pi 决定，而不是本
插件。该设置不会自动作用于子代理：`dsh-pi-agent/subagent` 行有自己的
`excludeTools` 键（另有通用的 `args`）。如果 `args` 里已经有
`--exclude-tools` 或 `-xt`，只要 `excludeTools` 非空，两边会合并成一个
参数（互不覆盖，重复项合并）；`excludeTools` 为空时 `args` 原样传递。

## 调试

设置 `debug: true`（或挂载时传入 `logger`）：每条 RPC 命令、事件、子进程退出和工厂生命周期步骤都会追加到 `<os tmpdir>/dsh-pi-agent.log`。Pi 自身的 stderr 也转发到同一日志。

## 许可证

MIT
