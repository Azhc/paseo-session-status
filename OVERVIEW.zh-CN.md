Session Status 为 Paseo 提供输入框上方的 Status 快捷弹窗、可常驻侧边栏或工作区的会话状态面板以及 `/status` 命令，用于集中查看并一键复制当前会话的主机信息、工作目录、Git 分支、Paseo ID、底层 CLI 会话 ID、恢复命令和宿主机本地对话文件路径。

它适合经常跨多台 Paseo 主机和频繁开启新对话的工作流。点击输入框上方的 Status 胶囊会展开可滚动的简易弹窗，点击任意行即可复制完整值；顶部提供「复制全部」「交接模板（Markdown）」「展开面板」「脱敏切换」和「刷新」操作。展开为常驻面板后，最近一次解析的状态快照会保留在标签页状态中，切走再切回仍可直接查看。

无需任何账号、Token 或额外配置。斜杠命令支持 `/status`（复制纯文本状态）、`/status md` 或 `/status handoff`（复制 Markdown 交接卡片）以及 `/status panel`（打开常驻面板），同时在命令面板中提供对应快捷操作。

客户端侧仅读取 Paseo 暴露的 Agent、Workspace 和 Host 元数据，并自动解析 Antigravity (`agy`)、Claude Code、Codex、Pi、Hermes、OMP、OpenCode 等驱动的底层会话 ID 与恢复命令。宿主机 Daemon 侧通过只读的 `status.resolve` RPC 获取 `os.hostname()`、`os.platform()`、`os.homedir()` 与 `PASEO_HOME`，并仅使用有界目录遍历与 `fs.stat` 定位 `~/.paseo/agents/*/<agentId>.json` 与底层对话文件路径；不读取任何对话或配置文件正文，不执行外部命令，不写删文件，也不发起任何网络请求。
