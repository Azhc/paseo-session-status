# Session Status (`/status`) for Paseo

A lightweight plugin for [Paseo](https://paseo.sh) that gives every agent session a `/status`-style popover, a persistent status panel, and one-click copying for cross-host and new-session workflows.

![Session Status Popover](assets/screenshot-zh-CN.png)

## Features

- **Composer Pill (`Status`)**: Click the `Status` pill above the chat composer to open a scrollable popover with one-click copy on every row.
- **Persistent Agent Panel**: Pin the full status view to the Explorer sidebar or a workspace tab; keeps the latest snapshot preserved in tab state.
- **One-Click Copy & Handoff**:
  - Copy individual rows (Host, Hostname, Server ID, CWD, Workspace Dir, Project Root, Git Branch, Paseo ID, Workspace ID, CLI ID, Resume command, Transcript path, Session dir, Paseo record, Model / Context).
  - **Copy `/status`**: Plain-text summary block.
  - **Copy Handoff**: Ready-to-paste Markdown block for starting a new conversation on the same or another host.
  - **Privacy Mask Toggle**: Mask/unmask sensitive IDs before taking screenshots.
- **Multi-Provider CLI ID & Path Resolution**:
  - Automatically parses underlying CLI session IDs and resume commands for **Antigravity (`agy`)**, **Claude Code**, **Codex**, **Pi**, **Hermes**, **OMP**, and **OpenCode**.
  - Resolves real hostname, Paseo agent record path, and provider transcript file paths directly on the target daemon host.
- **Slash Commands & Command Center**:
  - `/status` — copy plain-text status block
  - `/status md` or `/status handoff` — copy Markdown handoff snippet
  - `/status panel` — open the persistent status panel
- **Localized**: Built-in English and Simplified Chinese (`zh-CN`).

## Installation

### From GitHub

```bash
paseo plugin add git:Azhc/paseo-session-status
```

### From a local directory

```bash
paseo plugin add /path/to/paseo-session-status
```

### Reload after local edits

```bash
paseo plugin reload session-status
```

## Privacy & Security

- **Zero network requests**: No external HTTP/WebSocket traffic or telemetry.
- **Metadata & path lookup only**: The host RPC only checks file existence (`fs.stat` / bounded `fs.readdir`) and `os.hostname()`. It never reads conversation contents, credentials, or `.env` files.
- **No subprocesses or file mutations**: Pure read-only inspection plus local clipboard copy.
- **Path traversal validation**: Agent and session identifiers are validated before resolving local directories.

## Development

```bash
npm install
npm run typecheck
```

Requires Paseo `>=0.20.0`.

## License

[Apache-2.0](LICENSE)
