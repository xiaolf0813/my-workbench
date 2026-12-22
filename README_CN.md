[English](README.md) | 简体中文

# my-workbench

可移植的 [OpenCode](https://opencode.ai) + Claude Code + ZCode + ChatGPT / Codex 智能体配置，一条命令即可安装 —— 全部安装到用户级（`~/.config/opencode/`、`~/.claude/`、`~/.zcode/`，以及默认 `~/.codex/` 的 CODEX_HOME），不在你的任何项目中写入内容。

已停止维护的自研 Tauri 桌面应用保留在 [`desktop`](https://github.com/xiaolf0813/my-workbench/tree/desktop) 分支，`main` 不再维护它。

> 本文件为参考翻译，以[英文版](README.md)为准。

```bash
npx my-workbench
```

`my-workbench` 安装一套精心整理的多智能体配置：

- **`~/.config/opencode/`** — 用户级 OpenCode 核心配置与原生 `agents/` 子智能体：九个智能体 — `orchestrator`、`explorer`、`librarian`、`oracle`、`designer`、`developer`、`visual`、`driver`、`intake`。
- **`~/.claude/`** — 同一批专家智能体的 Claude Code 原生子智能体形态（`~/.claude/agents/*.md`），外加 `~/.claude/settings.json`。
- **`~/.zcode/`** — 可选的 ZCode 支持（`--zcode`）：用户级全局指令，外加各专家子智能体作为 ZCode 用户级 agents（`~/.zcode/agents/*.md`）。
- **`~/.codex/`** — 可选的本地 ChatGPT / Codex 支持（`--chatgpt` 或 `--codex`）：全局短入口、编排策略、八个原生 TOML 子智能体、方案指南及带桌面侧栏入口的 **Subagent Config** 插件；支持 `CODEX_HOME`。

orchestrator 提示词还内置一条持久任务队列：`intake` 专家 —— 仅当你明确点名或 @-提及时才被调用 —— 把你的原始输入整理为确认后的任务文件，存入项目的 `.oxbench/` 目录；orchestrator 在完成工作、空闲或被唤醒时展示该队列。你选一条任务执行，或（在带定时器的平台上，即 ZCode）两分钟后自动开始第一条；每条任务都在独立的新会话中执行，且只有 orchestrator 验收通过后才标记为已完成。

`visual` 默认只读分析已有媒体，只有明确要求现场采集时才可执行采集命令。两种模式共用宿主权限。新建时优先沿用 `observer` 的指定模型，其次是 `spotter`。强制升级保留已有 `visual` 模型设置，将识别出的旧角色归档到 `my-workbench-agent-backups/`。

## OpenCode 目标

- **`--opencode`（原生）** — 在 `~/.config/opencode/` 下安装核心配置（`opencode.jsonc`）和原生 `agents/*.md` 子智能体。恒为用户级。要求已安装 OpenCode（PATH 上有 `opencode`）。不下载任何东西。通用行为规则（`agents/disciplines.md`）在组装时被追加进每个 agent 自己的提示词，因此每个 agent 自带这套纪律，orchestrator 不再把它粘贴进委派简报。

## 用法

```bash
npx my-workbench                    # ~/.config/opencode/ + ~/.claude/
npx my-workbench --opencode         # 仅 OpenCode 配置
npx my-workbench --claude           # 仅 Claude Code 配置
npx my-workbench --force            # 覆盖已存在的文件
npx my-workbench --dry-run          # 预览，不写入
npx my-workbench --zcode            # 仅 ZCode 用户级安装（~/.zcode）
npx my-workbench --codex            # 仅本地 ChatGPT / Codex 安装（CODEX_HOME）
npx my-workbench assemble [--check] # 本仓库内：重新生成 .claude/agents/ 和 .opencode/
```

`--chatgpt` 是 `--codex` 的别名。

除非给出 `--force`，已存在的文件会被跳过，因此重复运行是安全的。`--force` 覆盖前会先快照并还原你的模型设置 —— 即每个 `agents/*.md` 按后端各自的 `model`/`effort`/`variant`/`thoughtLevel` 行 —— 你手动调整的模型指定在升级后依然保留。它部署的两个 JSON 文件是种子桩文件，不是被接管的文件：`--force` 只把桩文件自带的键（`.claude/settings.json` 的 `agent`、`opencode.jsonc` 的 `$schema`，由桩文件内容解析得出）调和进已有文件，其余任何字节都不会被改动。

## 版本管理

每次安装都会写入一个小的标记文件，记录部署该处的 CLI 版本，**每个部署域（realm）一个**：所有用户级安装 —— OpenCode、Claude Code、ZCode —— 共享 `~/.my-workbench.version`，每个 Codex home 则写在 `<CODEX_HOME>/my-workbench.version`。源码仓库内的 `assemble` 渲染同样在仓库根目录写入 `my-workbench.version`。该标记每次运行都会无条件刷新，因此始终是当前运行版本。

```bash
npx my-workbench --upgrade   # compare deployed versions with the npm latest
```

`--upgrade` 将所选各域的标记与 npm registry 上的最新版本比较（尊重 `npm_config_registry`，默认为 `https://registry.npmjs.org`）。发现过期的标记时会**自动升级**：以 `npx --yes my-workbench@latest [<targets>] --force` 重新运行安装 —— 重新部署会覆盖已部署的文件（对升级而言是有意为之），且需要 PATH 上有 `npm`/`npx`。数值上比 registry 最新版本更新的部署不会被改动。仅当运行结束后所有被检查的标记都与最新版本一致时 `--upgrade` 退出码为 `0`；registry 错误、完全找不到标记（请先运行安装）、或重新部署失败时退出码为 `1`。

## 安装位置

每次安装都是用户级的，无论在哪个目录运行，都会对所有会话生效：OpenCode 部署到 `~/.config/opencode/`，Claude Code 部署到 `~/.claude/`（`settings.json` + `agents/*.md` + `my-workbench-solutions/`），可选的 ZCode 与 Codex 目标则部署到 `~/.zcode/` 和 CODEX_HOME（默认 `~/.codex/`）。任何内容都不会写入你的当前目录。用户级文件不用于版本控制。项目中已有的 `.claude/` 或 `.opencode/` 文件属于你自己，会保持原样；若它们遮蔽了全局 agents，请自行移除过时的副本。

## ZCode 目标

`npx my-workbench --zcode` 仅在**用户级**安装 ZCode 支持：`~/.zcode/AGENTS.md`（主智能体的全局指令）和 `~/.zcode/agents/*.md`（子智能体）。ZCode 没有可配置的主智能体，也没有按项目划分的子智能体，因此 `~/.zcode/` 就是全部安装内容。

- 全局文件就是 `agents/prompts/orchestrator.md` — orchestrator 提示词驱动主智能体，其中 ZCode 的派发约定由 `backends/zcode/slots/dispatch.md` 填入。
- 子智能体以 `injectAgentsMd: false` 运行：全局文件不会注入它们，因此每个委派简报必须自带完整上下文。
- 仅按需启用（`--zcode` 或 `zcode`）— 默认目标仍是 OpenCode + Claude Code。不下载任何东西。已存在的文件除非 `--force` 否则跳过。重启 ZCode 会话以生效。

## ChatGPT / Codex 目标

`npx my-workbench --chatgpt`（别名 `--codex`）把原生本地子智能体安装到 **CODEX_HOME**，默认 `~/.codex/`。适用于当前 ChatGPT 桌面程序的本地 Codex 运行时及 Codex CLI；云端聊天和自定义 GPT 不读取这些本地文件。

- 当前生效的全局 AGENTS 文件：`AGENTS.override.md` 含有用户指令时在其中维护一个带标记的加载块，否则维护在 `AGENTS.md`；块外用户内容原样保留。该加载块指向 `my-workbench-orchestrator.md`，避免完整策略挤占 AGENTS.md 自动发现的大小预算。
- `agents/*.toml`：八个原生专家子智能体，使用 `name`、`description`、`developer_instructions`，由共享提示词和 Codex 专属 roster 组装。源码不固定模型。
- `my-workbench-plugin-marketplace/`：包含 **Subagent Config** 的离线本地 marketplace，提供桌面侧栏配置页，可为每个子智能体选择模型。部署通过 `codex plugin` 注册插件。
- `my-workbench-solutions/`：每次安装刷新的平台指南。

仅用户级，按需启用，不下载、不写项目文件；要求 PATH 中存在 Node.js 以及支持 `codex plugin` 的 Codex CLI。已有智能体文件默认跳过；`--force` 保留子智能体顶层的 `model`、`model_reasoning_effort`、`model_reasoning_summary`、`model_verbosity` 设置，而当前生效的 AGENTS 加载块、内置 marketplace 与插件运行时每次部署都会刷新。插件注册通过官方 CLI 完成，由该 CLI 管理必要的 `config.toml` 变更；注册失败会恢复部署前的受管文件、`config.toml` 与插件缓存，也不会写入 CODEX_HOME 本地版本戳。成功后需要重启 ChatGPT / Codex。用户设置禁用子智能体时仍可能无法委派。职责指令不会授予工具权限，也不会建立独立沙箱。

重启后从 ChatGPT 左侧边栏打开 **Subagent Config**。给每个子智能体直接选择 Codex 当前模型列表中的模型，也可继承会话模型。保存后写入该子智能体的 TOML。SSH 同步只复制 MyWorkbench 编排文件，包含已保存的模型选择。

格式及发现规则依据 OpenAI 官方文档：[自定义智能体](https://learn.chatgpt.com/docs/agent-configuration/subagents)、[AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)。

## 单一来源，组装输出

共享提示词位于 `agents/`；各后端的原生元数据和行为位于一级目录 `backends/`：

```
agents/
├── disciplines.md    # 通用纪律，组装时追加到每个 agent 提示词末尾
├── disciplines_cn.md # disciplines.md 的中文参考译文（永不打包）
├── prompts/          # 每个智能体的提示词正文，仅一份（署名声明留在此处，组装时剥离）
└── prompts_cn/       # 中文参考翻译（永不打包）
backends/             # 后端 roster、原生文件及 {{slot:...}} 提示词文本
    ├── claude/
    │   ├── roster.json     # Claude 智能体描述与元数据
    │   ├── settings.json   # 主线程智能体设置
    │   └── slots/          # Claude 专属提示词文本
    ├── opencode/
    │   ├── roster.json           # OpenCode 智能体描述与元数据
    │   ├── slots/                # OpenCode 专属提示词文本
    │   └── opencode.jsonc        # 核心配置
    ├── zcode/
    │   ├── roster.json     # ZCode 智能体描述与元数据
    │   └── slots/          # dispatch.md（每个后端都有，不逐一列出）
    └── codex/
        ├── roster.json     # Codex 智能体描述与原生 TOML 元数据
        ├── slots/          # Codex 专属提示词文本
        └── subagent-config/ # 内置 Subagent Config 插件
```

在本源码仓库中，`assemble` 生成本地 `.claude/agents/` 和 `.opencode/` 产物，供开发与校验；OpenCode 安装则写入 `~/.config/opencode/`。编辑共享的 `agents/prompts/` 或对应的 `backends/<backend>/`，然后运行 `npx my-workbench assemble`（`--check` 检测漂移）。每个 `backends/<backend>/roster.json` 分别保存该后端的描述与原生元数据，检查会拒绝没有记录的提示词。提示词正文可以引用 `{{slot:<name>}}`；每个后端在 `backends/<backend>/slots/` 中提供对应文本，缺少 slot 会导致组装失败。

## 署名

智能体提示词改编自 [oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim)（MIT 许可证，© 2025），`intake` 与 `driver` 除外 —— 它们由本项目原创。该声明位于 `agents/prompts/` 下每个改编文件的开头 —— 出处与源码放在一起 —— 组装时会被剥离，因此交付给 agent 的提示词里不含许可证声明。`agents/prompts_cn/` 与 `agents/disciplines_cn.md` 仅供参考，永不打包。

## 许可证

MIT。
