import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const resolveSessionStatusRpc = defineRpc({
  name: "status.resolve",
  input: z.object({
    agentId: z.string(),
    provider: z.string(),
    cwd: z.string(),
    cliId: z.string().nullable(),
    rawSessionId: z.string().nullable(),
  }),
  output: z.object({
    hostname: z.string(),
    platform: z.string(),
    homeDir: z.string(),
    paseoHome: z.string(),
    transcriptPath: z.string().nullable(),
    transcriptDir: z.string().nullable(),
    paseoAgentRecordPath: z.string().nullable(),
  }),
});

export type ResolvedHostPaths = z.infer<typeof resolveSessionStatusRpc.output>;

export interface AgentLike {
  id: string;
  provider?: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  model?: string | null;
  title?: string | null;
  status?: string | null;
  currentModeId?: string | null;
  thinkingOptionId?: string | null;
  persistence?: {
    sessionId?: string | null;
    nativeHandle?: string | null;
    metadata?: Record<string, unknown> | null;
  } | null;
  runtimeInfo?: {
    sessionId?: string | null;
    model?: string | null;
    thinkingOptionId?: string | null;
    modeId?: string | null;
    extra?: Record<string, unknown> | null;
  } | null;
  lastUsage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    totalCostUsd?: number;
    contextWindowMaxTokens?: number;
    contextWindowUsedTokens?: number;
  } | null;
}

export interface WorkspaceLike {
  id?: string | null;
  name?: string | null;
  title?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
  worktreeSlug?: string | null;
  workspaceDirectory?: string | null;
  directory?: string | null;
  projectRootPath?: string | null;
  projectDisplayName?: string | null;
}

export interface ParsedSessionIds {
  paseoId: string;
  provider: string;
  cliId: string | null;
  rawSessionId: string | null;
  nativeHandle: string | null;
  resumeCommand: string | null;
}

export interface SessionStatusData {
  hostId: string;
  hostLabel: string;
  hostTarget: string | null;
  hostname: string | null;
  platform: string | null;
  paseoId: string;
  cliId: string | null;
  rawSessionId: string | null;
  resumeCommand: string | null;
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  title: string | null;
  status: string | null;
  cwd: string | null;
  workspaceId: string | null;
  workspaceDirectory: string | null;
  projectRootPath: string | null;
  branch: string | null;
  baseBranch: string | null;
  worktreeSlug: string | null;
  transcriptPath: string | null;
  transcriptDir: string | null;
  paseoAgentRecordPath: string | null;
  contextUsedTokens: number | null;
  contextMaxTokens: number | null;
  totalCostUsd: number | null;
}

/**
 * 4-level fallback parser for underlying CLI session ID & resume command.
 * Supports Antigravity (agy), Claude Code, Codex, Pi, Hermes, OMP, OpenCode, etc.
 */
export function parseAgentSession(agent: AgentLike): ParsedSessionIds {
  const paseoId = agent.id;
  const provider = agent.provider ?? "unknown";
  const rawSessionId =
    agent.runtimeInfo?.sessionId ?? agent.persistence?.sessionId ?? null;
  const nativeHandle = agent.persistence?.nativeHandle ?? null;

  let cliId: string | null = null;

  // 1. Decode plugin:{...} wrapper (e.g., Antigravity / plugin providers)
  if (rawSessionId && rawSessionId.startsWith("plugin:")) {
    try {
      const parsed = JSON.parse(rawSessionId.slice("plugin:".length));
      const data = parsed?.data;
      if (data && typeof data === "object") {
        for (const key of ["conversationId", "sessionId", "threadId", "id"]) {
          const val = (data as Record<string, unknown>)[key];
          if (typeof val === "string" && val.length > 0) {
            cliId = val;
            break;
          }
        }
      } else if (typeof data === "string" && data.length > 0) {
        cliId = data;
      }
    } catch {
      // Fall through to subsequent strategies
    }
  }

  // 2. Check persistence.metadata.pluginProviderPersistence
  if (!cliId && agent.persistence?.metadata) {
    const meta = agent.persistence.metadata.pluginProviderPersistence as
      | { data?: Record<string, unknown> }
      | undefined;
    const data = meta?.data;
    if (data && typeof data === "object") {
      for (const key of ["conversationId", "sessionId", "threadId", "id"]) {
        const val = data[key];
        if (typeof val === "string" && val.length > 0) {
          cliId = val;
          break;
        }
      }
    }
  }

  // 3. Direct non-plugin session ID (Claude / Codex / Pi / OpenCode)
  if (!cliId && rawSessionId && !rawSessionId.startsWith("plugin:")) {
    cliId = rawSessionId;
  }

  // 4. Fallback to nativeHandle
  if (!cliId && nativeHandle) {
    cliId = nativeHandle;
  }

  // 5. Build provider resume command
  const p = provider.toLowerCase();
  let resumeCommand: string | null = null;
  if (cliId) {
    if (p.includes("antigravity") || p === "agy") {
      resumeCommand = `agy --conversation ${cliId}`;
    } else if (p.includes("claude")) {
      resumeCommand = `claude --resume ${cliId}`;
    } else if (p.includes("codex")) {
      resumeCommand = `codex resume ${cliId}`;
    } else if (p.includes("hermes")) {
      resumeCommand = `hermes --resume ${cliId}`;
    } else if (p.includes("pi")) {
      resumeCommand = `pi --session ${cliId}`;
    } else if (p.includes("omp")) {
      resumeCommand = `omp --session ${cliId}`;
    } else if (p.includes("opencode")) {
      resumeCommand = `opencode --session ${cliId}`;
    }
  }

  return {
    paseoId,
    provider,
    cliId,
    rawSessionId,
    nativeHandle,
    resumeCommand,
  };
}

export function formatMaskedValue(value: string | null, headLen = 12, tailLen = 8): string {
  if (!value) return "—";
  if (value.length <= headLen + tailLen + 4) return value;
  return `${value.slice(0, headLen)}…${value.slice(-tailLen)}`;
}

export function formatMaskedResume(cmd: string | null): string {
  if (!cmd) return "—";
  const parts = cmd.trim().split(/\s+/);
  if (parts.length <= 1) return cmd;
  const last = parts[parts.length - 1];
  const prefix = parts.slice(0, -1).join(" ");
  if (last.length <= 14) return cmd;
  return `${prefix} ${last.slice(0, 6)}…${last.slice(-6)}`;
}

export function formatTokens(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function formatContextSummary(data: SessionStatusData): string | null {
  const parts: string[] = [];
  if (
    typeof data.contextUsedTokens === "number" &&
    typeof data.contextMaxTokens === "number" &&
    data.contextMaxTokens > 0
  ) {
    const pct = Math.min(100, Math.round((data.contextUsedTokens / data.contextMaxTokens) * 100));
    parts.push(
      `${formatTokens(data.contextUsedTokens)} / ${formatTokens(data.contextMaxTokens)} (${pct}%)`,
    );
  } else if (typeof data.contextUsedTokens === "number") {
    parts.push(`${formatTokens(data.contextUsedTokens)} tokens`);
  }
  if (typeof data.totalCostUsd === "number" && data.totalCostUsd > 0) {
    parts.push(`$${data.totalCostUsd.toFixed(4)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function formatHostLine(data: SessionStatusData): string {
  const parts: string[] = [];
  if (data.hostLabel) parts.push(data.hostLabel);
  if (data.hostname && data.hostname !== data.hostLabel) {
    parts.push(`host=${data.hostname}`);
  }
  if (data.hostId) {
    parts.push(`serverId=${data.hostId}`);
  }
  if (data.hostTarget && data.hostTarget !== data.hostLabel) {
    parts.push(data.hostTarget);
  }
  return parts.join(" | ");
}

/**
 * Plain-text /status report suitable for clipboard or pasting into another chat.
 */
export function formatStatusText(data: SessionStatusData): string {
  const lines: string[] = ["[Paseo Session Status]"];
  const hostLine = formatHostLine(data);
  if (hostLine) lines.push(`Host: ${hostLine}`);
  if (data.title) lines.push(`Title: ${data.title}`);

  const modelMeta = [
    data.provider,
    data.model ? `model=${data.model}` : null,
    data.modeId ? `mode=${data.modeId}` : null,
    data.thinkingOptionId ? `thinking=${data.thinkingOptionId}` : null,
  ].filter(Boolean);
  if (modelMeta.length > 0) lines.push(`Agent: ${modelMeta.join(" | ")}`);

  if (data.cwd) lines.push(`CWD: ${data.cwd}`);
  if (data.workspaceDirectory && data.workspaceDirectory !== data.cwd) {
    lines.push(`Workspace Dir: ${data.workspaceDirectory}`);
  }
  if (data.projectRootPath && data.projectRootPath !== data.cwd && data.projectRootPath !== data.workspaceDirectory) {
    lines.push(`Project Root: ${data.projectRootPath}`);
  }
  if (data.branch) {
    const branchStr = data.baseBranch ? `${data.branch} (base: ${data.baseBranch})` : data.branch;
    lines.push(`Branch: ${branchStr}`);
  }
  lines.push(`Paseo ID: ${data.paseoId}`);
  if (data.workspaceId) lines.push(`Workspace ID: ${data.workspaceId}`);
  lines.push(`CLI ID: ${data.cliId ?? "(pending)"}`);
  if (data.resumeCommand) lines.push(`Resume: ${data.resumeCommand}`);
  if (data.transcriptPath) lines.push(`Transcript: ${data.transcriptPath}`);
  if (data.transcriptDir && data.transcriptDir !== data.transcriptPath) {
    lines.push(`Session Dir: ${data.transcriptDir}`);
  }
  if (data.paseoAgentRecordPath) {
    lines.push(`Paseo Record: ${data.paseoAgentRecordPath}`);
  }
  const ctx = formatContextSummary(data);
  if (ctx) lines.push(`Context: ${ctx}`);
  return lines.join("\n");
}

/**
 * Markdown handoff snippet for pasting directly into a fresh conversation across hosts/sessions.
 */
export function formatHandoffMarkdown(data: SessionStatusData): string {
  const lines: string[] = [
    "### Previous Session Context",
    `- **Host**: \`${data.hostLabel || data.hostname || data.hostId}\`${data.hostname ? ` (\`${data.hostname}\`)` : ""}${data.hostId ? ` · serverId \`${data.hostId}\`` : ""}`,
  ];
  if (data.cwd) lines.push(`- **CWD**: \`${data.cwd}\``);
  if (data.branch) lines.push(`- **Branch**: \`${data.branch}\``);
  lines.push(`- **Paseo Agent ID**: \`${data.paseoId}\``);
  if (data.cliId) lines.push(`- **CLI Session ID** (${data.provider}): \`${data.cliId}\``);
  if (data.resumeCommand) lines.push(`- **Resume Command**: \`${data.resumeCommand}\``);
  if (data.transcriptPath) lines.push(`- **Transcript Path**: \`${data.transcriptPath}\``);
  if (data.transcriptDir && data.transcriptDir !== data.transcriptPath) {
    lines.push(`- **Session Directory**: \`${data.transcriptDir}\``);
  }
  if (data.paseoAgentRecordPath) {
    lines.push(`- **Paseo Record**: \`${data.paseoAgentRecordPath}\``);
  }
  return lines.join("\n");
}
