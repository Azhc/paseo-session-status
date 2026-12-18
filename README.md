# Session Status (`/status`) for Paseo

A lightweight, read-only plugin for [Paseo](https://paseo.sh) that fuses **live session telemetry** (context window breakdown, cumulative tokens, output speed, cache hit rate, and TTFT / step response latency) with **`/status`-style one-click copy** for cross-host and new-session workflows.

![Session Status Telemetry Overview](assets/screenshot-en.png)

![Session Status & Paths](assets/screenshot-status-en.png)

## Features

- **Customizable Composer Pills (Up to 2 Pills × 2 Metrics)**:
  - Compact live pills above the chat composer with an SVG radial context progress ring, capped at 2 pills (max 2 metrics each, up to 4 selected) so labels never clip under Paseo's 160px pill cap.
  - Defaults to `[Ring] 67.5k · 6.4%` and `108t/s · 1.4s`, with a master toggle and live preview under **Settings → Session Status**.
  - Choose from 6 metrics: **Context Usage**, **Context %**, **Output Speed (`t/s`)**, **Response Time (`TTFT` or `Turn`)**, **Cumulative Tokens (`Σ`)**, and **Cache Hit Rate**.
- **Three-Tab Popover & Unified Persistent Panel**:
  - **Overview Tab**: Context window fill bar, multi-color category breakdown (Messages, System Prompt, System Tools, Skills & Subagents, Rules & MCP, Free Space — expandable to all granular categories; clicking a category jumps to the matching loaded-context section), cached vs. new input bar, and 4 KPI tiles (Cumulative Tokens, Output Speed, First Token Latency TTFT, and Step/Turn Duration).
  - **Status & Paths Tab**: One-click copy for Host, CWD, Workspace, Git Branch, Paseo ID, CLI Session ID, Resume Command, Transcript Path, Session Dir, and Paseo Record.
  - **Context Tab**: Lists the MCP servers (tools, instructions, source), skills, instruction files (AGENTS.md / CLAUDE.md / MEMORY.md), memory files (e.g. MEMORY.md / USER.md / failures.md), and extra non-MCP tools actually loaded by the current session, with **Project / Global / Builtin / Memory / Managed** scope badges. MCP scope is resolved from the recorded source path or a server-name lookup in provider config files (names only, never config values). Click any row for a detail page with a back button and full content. Opening from a usage category highlights the matching section, and the “View loaded MCP, Skills & Tools” link opens the full Context tab.
  - **Persistent Agent Panel**: Pin to Explorer or a workspace tab to show Telemetry, Status & Paths, and Context together with tab-state snapshot caching.
- **Clean Copy & Handoff**:
  - **Copy `/status`** or `/status` — concise plain-text status block.
  - **Copy Handoff** or `/status md` / `/status handoff` — Markdown handoff block for new chats.
  - **Privacy Mask Toggle** — mask/unmask IDs before sharing screenshots.
- **Multi-Provider Support**:
  - Live telemetry for **Antigravity (`agy`)** (exact SQLite `gen_metadata` TTFT, duration, and 9-category breakdown + JSONL fallback), **Claude Code**, **Codex**, and **Pi / OMP** (exact per-step usage and `durationMs`), plus automatic Paseo protocol `agent.lastUsage` fallback for **Hermes** and **OpenCode**.
  - Loaded MCP / skills / instruction-file / memory / extra-tool snapshots for **Pi / OMP**, **Claude Code**, **Codex**, and **Antigravity (`agy`)**, parsed from each session's own transcript or SQLite snapshot.
- **Localized**: Built-in English and Simplified Chinese (`zh-CN`).

## Installation

### From the Paseo Plugin Registry

```bash
paseo plugin add azhc/session-status
```

### From GitHub

```bash
paseo plugin add git:Azhc/paseo-session-status
```

### From a local directory

```bash
paseo plugin add /path/to/paseo-session-status
```

## Privacy & Security

- **Zero network requests, zero subprocesses, zero runtime npm dependencies**.
- **Strictly read-only local inspection**:
  - `status.resolve` checks path existence with `fs.stat` / bounded `fs.readdir` and `os.hostname()`.
  - `status.telemetry` reads only numeric usage, timing, and category byte-weight telemetry for the active session ID using Node's built-in read-only `node:sqlite` (Antigravity `conversations/<id>.db`) and bounded streaming JSONL readers (Antigravity / Claude Code / Codex / Pi).
  - `status.context` parses the active session's own loaded MCP / skill / instruction / memory / extra-tool snapshot and reads recorded `SKILL.md`, memory files, and instruction files (such as `AGENTS.md`) from allow-listed local paths, capped at 64 KB per file. For MCP scope classification it also reads provider MCP config files to extract server names only (no config values or secrets are returned). Conversation text is never returned to the client.
- **Path traversal & symlink protection**: All session/agent IDs are validated as single segments and confined inside their base directories with `lstat` regular-file checks.

## Development

```bash
npm install
npm run typecheck
```

Requires Paseo `>=0.20.0`.

## License

[Apache-2.0](LICENSE)
