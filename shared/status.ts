import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { SessionStatusPreferences } from "./settings";

export const CONTEXT_CATEGORY_KEYS = [
  "user_messages",
  "agent_responses",
  "tool_calls",
  "system_messages",
  "system_prompt",
  "system_tools",
  "skills",
  "subagents",
  "rules",
  "mcp_tools",
] as const;

export type ContextCategoryKey = (typeof CONTEXT_CATEGORY_KEYS)[number];

export const ContextCategoryItemSchema = z.object({
  key: z.enum(CONTEXT_CATEGORY_KEYS),
  tokens: z.number(),
});

export type ContextCategoryItem = z.infer<typeof ContextCategoryItemSchema>;

export const SessionTelemetrySchema = z.object({
  source: z.enum([
    "antigravity-db",
    "antigravity-jsonl",
    "claude-jsonl",
    "codex-jsonl",
    "pi-jsonl",
    "paseo-usage",
    "none",
  ]),
  model: z.string().nullable(),
  contextUsedTokens: z.number().nullable(),
  contextMaxTokens: z.number().nullable(),
  contextPercent: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  newInputTokens: z.number().nullable(),
  cacheHitRate: z.number().nullable(),
  sessionCacheHitRate: z.number().nullable(),
  totalTokens: z.number().nullable(),
  totalInputTokens: z.number().nullable(),
  totalCacheReadTokens: z.number().nullable(),
  totalOutputTokens: z.number().nullable(),
  stepCount: z.number(),
  lastSpeedTokPerSec: z.number().nullable(),
  avgSpeedTokPerSec: z.number().nullable(),
  lastTtftMs: z.number().nullable(),
  avgTtftMs: z.number().nullable(),
  lastTurnDurationMs: z.number().nullable(),
  avgTurnDurationMs: z.number().nullable(),
  breakdownExact: z.boolean(),
  breakdown: z.array(ContextCategoryItemSchema),
  updatedAtMs: z.number(),
});

export type SessionTelemetry = z.infer<typeof SessionTelemetrySchema>;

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

export const readSessionTelemetryRpc = defineRpc({
  name: "status.telemetry",
  input: z.object({
    agentId: z.string(),
    provider: z.string(),
    cwd: z.string(),
    cliId: z.string().nullable(),
    rawSessionId: z.string().nullable(),
    model: z.string().nullable().optional(),
  }),
  output: SessionTelemetrySchema,
});

export const SessionContextSourceSchema = z.enum([
  "antigravity-db",
  "claude-jsonl",
  "codex-jsonl",
  "pi-jsonl",
  "none",
]);

export type SessionContextSource = z.infer<typeof SessionContextSourceSchema>;

export const LoadedMcpToolSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
});

export type LoadedMcpTool = z.infer<typeof LoadedMcpToolSchema>;

export const LoadedScopeSchema = z.enum([
  "project",
  "global",
  "builtin",
  "memory",
  "managed",
  "unknown",
]);

export type LoadedScope = z.infer<typeof LoadedScopeSchema>;

export const LoadedMcpServerSchema = z.object({
  name: z.string(),
  status: z.enum(["loaded", "pending", "needs_auth", "failed"]),
  scope: LoadedScopeSchema,
  source: z.string().nullable(),
  instructions: z.string().nullable(),
  tools: z.array(LoadedMcpToolSchema),
});

export type LoadedMcpServer = z.infer<typeof LoadedMcpServerSchema>;

export const LoadedSkillContentStatusSchema = z.enum([
  "loaded",
  "missing_path",
  "not_found",
  "too_large",
  "read_error",
  "unavailable",
]);

export const LoadedSkillSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  scope: LoadedScopeSchema,
  location: z.string().nullable(),
  content: z.string().nullable(),
  contentStatus: LoadedSkillContentStatusSchema,
  truncated: z.boolean(),
});

export type LoadedSkill = z.infer<typeof LoadedSkillSchema>;

export const LoadedInstructionSchema = z.object({
  name: z.string(),
  path: z.string().nullable(),
  scope: LoadedScopeSchema,
  content: z.string().nullable(),
  truncated: z.boolean(),
});

export type LoadedInstruction = z.infer<typeof LoadedInstructionSchema>;

export const LoadedExtraToolSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
});

export type LoadedExtraTool = z.infer<typeof LoadedExtraToolSchema>;

export const SessionContextSnapshotSchema = z.object({
  source: SessionContextSourceSchema,
  provider: z.string(),
  snapshotAtMs: z.number(),
  transcriptPath: z.string().nullable(),
  mcpServers: z.array(LoadedMcpServerSchema),
  skills: z.array(LoadedSkillSchema),
  instructions: z.array(LoadedInstructionSchema),
  memories: z.array(LoadedInstructionSchema),
  extraTools: z.array(LoadedExtraToolSchema),
  note: z.string().nullable(),
});

export type SessionContextSnapshot = z.infer<typeof SessionContextSnapshotSchema>;

export function emptySessionContext(
  provider: string,
  note: string | null = null,
): SessionContextSnapshot {
  return {
    source: "none",
    provider,
    snapshotAtMs: Date.now(),
    transcriptPath: null,
    mcpServers: [],
    skills: [],
    instructions: [],
    memories: [],
    extraTools: [],
    note,
  };
}

export const readSessionContextRpc = defineRpc({
  name: "status.context",
  input: z.object({
    agentId: z.string(),
    provider: z.string(),
    cwd: z.string(),
    cliId: z.string().nullable(),
    rawSessionId: z.string().nullable(),
  }),
  output: SessionContextSnapshotSchema,
});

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

export function inferContextWindowMaxTokens(
  model: string | null | undefined,
  provider?: string | null,
): number {
  const m = (model ?? "").toLowerCase();
  const p = (provider ?? "").toLowerCase();
  if (m.includes("[1m]") || m.includes("1m")) return 1_000_000;
  if (m.includes("gemini") || p.includes("antigravity") || p === "agy") {
    return 1_048_576;
  }
  if (m.includes("claude")) {
    if (m.includes("opus-4-6") || m.includes("sonnet-4-6") || m.includes("claude-4-6") || m.includes("claude-5")) {
      return 1_000_000;
    }
    return 200_000;
  }
  if (m.includes("gpt-5") || m.includes("codex") || p.includes("codex")) {
    if (m.includes("gpt-5.4") || m.includes("gpt-5-4")) return 1_000_000;
    return 272_000;
  }
  if (m.includes("o3") || m.includes("o4") || m.includes("gpt-4.1")) {
    return 200_000;
  }
  return 200_000;
}

export function emptyTelemetry(): SessionTelemetry {
  return {
    source: "none",
    model: null,
    contextUsedTokens: null,
    contextMaxTokens: null,
    contextPercent: null,
    cachedInputTokens: null,
    newInputTokens: null,
    cacheHitRate: null,
    sessionCacheHitRate: null,
    totalTokens: null,
    totalInputTokens: null,
    totalCacheReadTokens: null,
    totalOutputTokens: null,
    stepCount: 0,
    lastSpeedTokPerSec: null,
    avgSpeedTokPerSec: null,
    lastTtftMs: null,
    avgTtftMs: null,
    lastTurnDurationMs: null,
    avgTurnDurationMs: null,
    breakdownExact: false,
    breakdown: [],
    updatedAtMs: Date.now(),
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
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 100_000_000) return `${Math.round(n / 1_000_000)}M`;
  if (n >= 10_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 100_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function formatWindowSize(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return Math.abs(m - 1.048576) < 0.06 ? "1.0M" : `${m.toFixed(1)}M`;
  }
  return formatTokens(n);
}

export function formatPercent(n: number | null | undefined, digits = 1): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 100) return "100%";
  if (n <= 0) return "0%";
  if (digits === 0) return `${Math.round(n)}%`;
  return `${n.toFixed(digits)}%`;
}

export function formatSpeed(tokPerSec: number | null | undefined, compact = false): string {
  if (typeof tokPerSec !== "number" || !Number.isFinite(tokPerSec) || tokPerSec <= 0) return "—";
  const unit = compact ? "t/s" : " t/s";
  if (tokPerSec >= 10) return `${Math.round(tokPerSec)}${unit}`;
  return `${tokPerSec.toFixed(1)}${unit}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const sec = ms / 1_000;
  if (sec < 10) return `${sec.toFixed(1)}s`;
  if (sec < 60) return `${Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${mins}m${rem}s` : `${mins}m`;
}

export interface PillSegmentSpec {
  slot: "primary" | "secondary";
  label: string;
  useContextRing: boolean;
  iconName: string;
}

/**
 * Packs up to 4 enabled composer pill metrics into at most 2 pills (max 2 metrics per pill),
 * keeping every label compact enough to fit inside Paseo's 160px pill cap without truncation.
 */
export function buildComposerPillSpecs(
  telemetry: SessionTelemetry | null,
  prefs: SessionStatusPreferences,
  fallbackLabel = "Status",
): PillSegmentSpec[] {
  if (!prefs.showPills) {
    return [];
  }

  if (!telemetry || telemetry.source === "none") {
    return [
      {
        slot: "primary",
        label: fallbackLabel,
        useContextRing: false,
        iconName: "Activity",
      },
    ];
  }

  const items: string[] = [];

  if (prefs.showContextSize && telemetry.contextUsedTokens !== null) {
    items.push(formatTokens(telemetry.contextUsedTokens));
  }
  if (prefs.showContextPercent && telemetry.contextPercent !== null) {
    items.push(
      formatPercent(telemetry.contextPercent, telemetry.contextPercent >= 10 ? 0 : 1),
    );
  }
  if (prefs.showSpeed && telemetry.lastSpeedTokPerSec !== null) {
    items.push(formatSpeed(telemetry.lastSpeedTokPerSec, true));
  }
  if (prefs.showResponseTime) {
    const latency =
      prefs.latencyMetric === "ttft"
        ? (telemetry.lastTtftMs ?? telemetry.lastTurnDurationMs)
        : (telemetry.lastTurnDurationMs ?? telemetry.lastTtftMs);
    if (latency !== null) {
      items.push(formatDurationMs(latency));
    }
  }
  if (prefs.showTotalTokens && telemetry.totalTokens !== null && telemetry.totalTokens > 0) {
    items.push(`Σ${formatTokens(telemetry.totalTokens)}`);
  }
  if (prefs.showCacheHit && telemetry.cacheHitRate !== null) {
    items.push(`Hit${Math.round(telemetry.cacheHitRate)}%`);
  }

  // Strictly cap at 4 items (max 2 pills x 2 items per pill)
  const capped = items.slice(0, 4);

  if (capped.length === 0) {
    return [
      {
        slot: "primary",
        label: fallbackLabel,
        useContextRing: telemetry.contextPercent !== null,
        iconName: "Activity",
      },
    ];
  }

  const pills: PillSegmentSpec[] = [
    {
      slot: "primary",
      label: capped.slice(0, 2).join(" · "),
      useContextRing: telemetry.contextPercent !== null,
      iconName: "Activity",
    },
  ];

  if (capped.length > 2) {
    pills.push({
      slot: "secondary",
      label: capped.slice(2, 4).join(" · "),
      useContextRing: false,
      iconName: "Gauge",
    });
  }

  return pills;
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
  if (
    data.projectRootPath &&
    data.projectRootPath !== data.cwd &&
    data.projectRootPath !== data.workspaceDirectory
  ) {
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
