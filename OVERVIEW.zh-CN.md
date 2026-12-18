**会话状态与遥测 (`Session Status`)** 将轻量级实时会话遥测与 `/status` 一键复制面板融合到一个插件中，提供输入栏紧凑胶囊、双 Tab 快速弹窗、常驻侧边面板以及独立设置页。

在聊天输入栏上方，插件最多显示 **2 个紧凑胶囊**（每个胶囊最多 2 项指标，总计最多选择 4 项），并带上下文进度环 SVG，避免文字截断和占用过多空间。你可以在 **设置 → 会话状态 (Status)** 中一键开关输入栏胶囊、切换响应时间口径（首字延迟 TTFT / 单步响应耗时），并从上下文占用量、上下文占比、生成速率 (`t/s`)、响应时间、会话累计 Token (`Σ`)、缓存命中率 6 项指标中自由组合（带实时预览与一键重置）。

点击任意胶囊打开顶部带快捷操作栏（复制全部 `/status`、交接模板、展开面板、脱敏打码、刷新）的三 Tab 弹窗：
- **概览遥测**：展示上下文窗口占用总量/上限/百分比、多色分类占比条（消息、系统提示、系统工具、技能与子 Agent、规则与 MCP、剩余空间，支持展开全部细分项；点击分类可直达并高亮对应的已加载上下文区块）、缓存复用与本步新增输入对比条，以及 4 项核心 KPI 卡片——会话累计 Token（含输入/缓存/输出拆解）、生成速率（最近与均值）、首字延迟 TTFT（最近与均值）、单步响应耗时（最近与均值）。
- **状态与路径**：保留原有全部一键复制能力，涵盖主机、工作目录、Git 分支、Paseo ID、底层 CLI 会话 ID（支持 Antigravity `agy`、Claude Code、Codex、Pi、Hermes、OMP、OpenCode）、原生恢复命令、对话文件路径、会话目录与 Paseo Agent 记录路径。
- **上下文**：展示当前会话实际加载的 MCP 服务器（工具列表、说明、来源）、Skills、指令文件（AGENTS.md / CLAUDE.md / MEMORY.md）、记忆文件（如 MEMORY.md / USER.md / failures.md）与额外非 MCP 工具，并带有 **项目 / 全局 / 内置 / 记忆 / 托管** 作用域标签。Skills 与指令文件按记录路径判定，MCP 按记录来源路径或读取 Provider 配置文件名（仅服务器名）判定。点击任意条目进入详情页（带返回按钮），查看完整加载内容。概览卡片中的「查看已加载的 MCP / Skills / 工具」链接与可点击的分类行可跳转到对应区块并高亮定位。

点击「展开面板」可在 Explorer 侧边栏或工作区标签页同时查看完整的遥测、状态路径与上下文信息，并将最新快照保存在 `tab.state` 中。插件同时提供 `/status`（复制简洁纯文本状态）、`/status md` 或 `/status handoff`（复制跨会话 Markdown 交接模板）、`/status panel` 及对应的 Command Center 命令。

插件无需任何账号、Token 或外部配置。宿主机服务端仅提供只读 RPC（`status.resolve`、`status.telemetry`、`status.context`）与主机级设置存储（`preferences`）：
- `status.resolve` 仅读取主机名、平台、`PASEO_HOME`、`CLAUDE_CONFIG_DIR`、`CODEX_HOME`，通过路径防穿越校验与受限 `fs.stat` / `fs.readdir` 定位记录与对话文件路径。
- `status.telemetry` 严格只读当前会话的本地遥测统计：使用 Node 内置只读 `node:sqlite` 读取 Antigravity `conversations/<id>.db`（`gen_metadata` 表），并使用受限流式 JSONL 读取器解析 Antigravity `transcript.jsonl`、Claude Code `~/.claude/projects/*/<id>.jsonl`、Codex `~/.codex/sessions/*/<id>.jsonl` 与 Pi/OMP `~/.pi/agent/sessions/*/*<id>*.jsonl`，其余 Provider 自动回退 Paseo 协议 `agent.lastUsage`。所有文件读取均经过单段 ID 校验、`lstat` 非软链校验与基准目录边界检查，仅提取数值与分类权重统计，绝不向前端回传对话正文，且无文件写入、无子进程执行、无网络请求。
- `status.context` 解析当前会话自身记录的 MCP / Skills / 指令 / 记忆 / 额外工具加载快照（Pi/OMP 系统消息与工具定义、Claude Code 附件、Codex `world_state`、Antigravity `executor_metadata`），并按记录的本地路径只读加载 `SKILL.md`、记忆文件与指令文件（AGENTS.md / CLAUDE.md / MEMORY.md），限制在用户主目录或 Paseo 目录内、单文件上限 64 KB；为判定 MCP 作用域还会读取 Provider MCP 配置文件（Pi `mcp.json` / `mcp-adapter.json`、Claude `.claude.json` / `.mcp.json`、Codex `config.toml`、Antigravity `mcp_config.json`），仅提取服务器名称，不返回任何配置值或密钥；无网络请求、无文件写入、无子进程执行。
