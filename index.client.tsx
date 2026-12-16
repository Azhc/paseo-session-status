import { settingsRpc } from "@getpaseo/plugin";
import type {
  PluginAgentCommandContext,
  PluginButtonIcon,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { messages } from "./client/i18n";
import {
  getCachedPreferences,
  publishPreferences,
  subscribePreferences,
} from "./client/preferences-bus";
import { SessionStatusSettingsScreen } from "./client/settings-ui";
import {
  STATUS_PANEL_ID,
  SessionStatusPanel,
  SessionStatusPopover,
} from "./client/status-ui";
import {
  loadSessionStatusImperative,
  mergeTelemetryWithAgentUsage,
} from "./client/use-session-status";
import {
  buildContextRingSvg,
  normalizePreferences,
  type SessionStatusPreferences,
} from "./shared/settings";
import {
  buildComposerPillSpecs,
  formatHandoffMarkdown,
  formatStatusText,
  parseAgentSession,
  readSessionTelemetryRpc,
  type AgentLike,
  type SessionTelemetry,
} from "./shared/status";

async function copyStatusForContext(
  ctx: PluginAgentCommandContext,
  mode: "plain" | "handoff",
) {
  const data = await loadSessionStatusImperative({
    paseo: ctx.paseo,
    rpc: ctx.rpc,
    agentId: ctx.agent.id,
    workspaceId: ctx.workspace.id,
    fallbackAgent: {
      id: ctx.agent.id,
      provider: ctx.agent.provider,
      cwd: ctx.agent.cwd,
      workspaceId: ctx.agent.workspaceId,
      model: ctx.agent.model,
      title: ctx.agent.title,
      status: ctx.agent.status,
      currentModeId: ctx.agent.currentModeId,
      thinkingOptionId: ctx.agent.thinkingOptionId,
    },
    fallbackWorkspace: {
      id: ctx.workspace.id,
      name: ctx.workspace.name,
      title: ctx.workspace.title,
      branch: ctx.workspace.branch,
      directory: ctx.workspace.directory,
      workspaceDirectory: ctx.workspace.directory,
      projectRootPath: ctx.workspace.projectRootPath,
      projectDisplayName: ctx.workspace.projectDisplayName,
    },
    hostId: ctx.agent.hostId,
  });

  const text = mode === "handoff" ? formatHandoffMarkdown(data) : formatStatusText(data);
  await copyText(text);
}

function openStatusPanelForContext(ctx: PluginAgentCommandContext) {
  try {
    ctx.workspaceLayout.open(
      { panelId: STATUS_PANEL_ID, params: { agentId: ctx.agent.id } },
      { placement: { type: "explorer" } },
    );
  } catch {
    ctx.workspaceLayout.open(
      { panelId: STATUS_PANEL_ID, params: { agentId: ctx.agent.id } },
      { placement: { type: "focused" } },
    );
  }
}

type PillSlot = "primary" | "secondary";

interface AgentPillState {
  workspaceId: string;
  agent: AgentLike;
  serverTelemetry: SessionTelemetry | null;
  slots: Map<PillSlot, { registration: PluginButtonRegistration; signature: string }>;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  fetching: boolean;
}

export default function contribute(client: PluginClientContext) {
  const agents = new Map<string, AgentPillState>();
  const lifetime = new AbortController();
  const prefsRpc = settingsRpc("preferences");

  let prefs: SessionStatusPreferences = getCachedPreferences();

  const renderAgentPills = (agentId: string) => {
    if (lifetime.signal.aborted) return;
    const state = agents.get(agentId);
    if (!state || !state.workspaceId) return;

    const mergedTelemetry = mergeTelemetryWithAgentUsage(state.serverTelemetry, state.agent);
    const specs = buildComposerPillSpecs(mergedTelemetry, prefs, "Status");
    const desiredSlots = new Set<PillSlot>(specs.map((s) => s.slot));

    // Remove slots no longer needed (e.g. when user disables metrics)
    for (const [slot, entry] of [...state.slots.entries()]) {
      if (!desiredSlots.has(slot)) {
        entry.registration.remove();
        state.slots.delete(slot);
      }
    }

    const ringPct =
      mergedTelemetry.contextPercent !== null ? Math.round(mergedTelemetry.contextPercent) : null;

    for (const spec of specs) {
      const icon: PluginButtonIcon = spec.useContextRing
        ? { svg: buildContextRingSvg(mergedTelemetry.contextPercent) }
        : spec.iconName;
      const signature = `${spec.label}|${spec.useContextRing ? `ring:${ringPct}` : spec.iconName}`;
      const existing = state.slots.get(spec.slot);

      if (existing) {
        if (existing.signature !== signature) {
          existing.registration.update({ label: spec.label, icon });
          existing.signature = signature;
        }
        continue;
      }

      const registration = client.addComposerPill({
        id: `session-status-${spec.slot}`,
        workspaceId: state.workspaceId,
        agentId,
        button: {
          title: messages.message("pillTitle"),
          icon,
          label: spec.label,
          behavior: {
            kind: "popover",
            Content: SessionStatusPopover,
          },
        },
      });
      state.slots.set(spec.slot, { registration, signature });
    }
  };

  const fetchAgentTelemetry = (agentId: string) => {
    if (lifetime.signal.aborted) return;
    const state = agents.get(agentId);
    if (!state || state.fetching) return;

    const parsed = parseAgentSession(state.agent);
    const cwd = state.agent.cwd ?? "";
    const model = state.agent.model ?? state.agent.runtimeInfo?.model ?? null;

    state.fetching = true;
    void client
      .rpc(readSessionTelemetryRpc, {
        agentId,
        provider: parsed.provider,
        cwd,
        cliId: parsed.cliId,
        rawSessionId: parsed.rawSessionId,
        model,
      })
      .then((res) => {
        if (lifetime.signal.aborted) return;
        const latest = agents.get(agentId);
        if (!latest) return;
        latest.serverTelemetry = res;
        renderAgentPills(agentId);
      })
      .catch(() => {
        // Keep last known telemetry or protocol fallback
      })
      .finally(() => {
        const latest = agents.get(agentId);
        if (latest) latest.fetching = false;
      });
  };

  const scheduleTelemetryFetch = (agentId: string, delayMs = 600) => {
    const state = agents.get(agentId);
    if (!state) return;
    if (state.debounceTimer) clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => {
      const latest = agents.get(agentId);
      if (!latest) return;
      latest.debounceTimer = null;
      fetchAgentTelemetry(agentId);
    }, delayMs);
  };

  const removeAgent = (agentId: string) => {
    const state = agents.get(agentId);
    if (!state) return;
    if (state.debounceTimer) clearTimeout(state.debounceTimer);
    for (const entry of state.slots.values()) {
      entry.registration.remove();
    }
    state.slots.clear();
    agents.delete(agentId);
  };

  const upsertAgent = (rawAgent: AgentLike) => {
    if (lifetime.signal.aborted || !rawAgent.workspaceId) return;
    const existing = agents.get(rawAgent.id);
    if (existing && existing.workspaceId !== rawAgent.workspaceId) {
      removeAgent(rawAgent.id);
    }

    const current = agents.get(rawAgent.id);
    if (!current) {
      agents.set(rawAgent.id, {
        workspaceId: rawAgent.workspaceId,
        agent: rawAgent,
        serverTelemetry: null,
        slots: new Map(),
        debounceTimer: null,
        fetching: false,
      });
      renderAgentPills(rawAgent.id);
      scheduleTelemetryFetch(rawAgent.id, 150);
      return;
    }

    const prevStatus = current.agent.status;
    const prevCliId = parseAgentSession(current.agent).cliId;
    const nextCliId = parseAgentSession(rawAgent).cliId;
    current.agent = rawAgent;
    renderAgentPills(rawAgent.id);

    // Re-read telemetry when status transitions, CLI ID arrives, or session finishes a turn
    if (prevStatus !== rawAgent.status || prevCliId !== nextCliId || rawAgent.status === "idle") {
      scheduleTelemetryFetch(rawAgent.id, 400);
    }
  };

  const removeAllAgents = () => {
    for (const id of [...agents.keys()]) {
      removeAgent(id);
    }
  };

  // Load initial host preferences once
  void client
    .rpc(prefsRpc.read, {})
    .then((res) => {
      if (lifetime.signal.aborted) return;
      if (res.status === "ready") {
        const loaded = normalizePreferences(res.values);
        prefs = loaded;
        publishPreferences(loaded);
        for (const id of agents.keys()) renderAgentPills(id);
      }
    })
    .catch(() => {});

  // React instantly to local Settings screen toggles
  const unsubPrefs = subscribePreferences((next) => {
    prefs = next;
    for (const id of agents.keys()) renderAgentPills(id);
  });

  // Gentle 4s telemetry refresh loop ONLY when pills are enabled and agent is running
  const runningPollTimer = setInterval(() => {
    if (lifetime.signal.aborted || !prefs.showPills) return;
    for (const [id, state] of agents.entries()) {
      if (state.agent.status === "running") {
        fetchAgentTelemetry(id);
      }
    }
  }, 4_000);

  // 1. Imperative auto-splitting Composer Pills per agent
  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          const activeIds = new Set<string>();
          for (const { agent } of entries) {
            if (agent.workspaceId) {
              activeIds.add(agent.id);
              upsertAgent(agent as unknown as AgentLike);
            }
          }
          for (const id of [...agents.keys()]) {
            if (!activeIds.has(id)) {
              removeAgent(id);
            }
          }
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            upsertAgent(update.agent as unknown as AgentLike);
          } else {
            removeAgent(update.agentId);
          }
        },
      });
      return undefined;
    })
    .catch((error) => {
      if (!lifetime.signal.aborted) {
        console.error("[session-status] Failed to subscribe agents:", error);
      }
    });

  const cleanups = [
    // 2. Host Settings Screen (Settings → Session Status)
    client.addSettingsScreen({
      id: "preferences",
      title: messages.message("settingsTitle"),
      icon: "Gauge",
      Component: SessionStatusSettingsScreen,
    }),

    // 3. Persistent Agent Panel (sidebar Explorer or Workspace tab)
    client.addAgentPanel({
      id: STATUS_PANEL_ID,
      title: messages.message("panelTitle"),
      icon: "Activity",
      locations: ["explorer", "workspace"],
      minWidth: 320,
      Component: SessionStatusPanel,
    }),

    // 4. Slash command: /status (copy) | /status md | /status panel
    client.addSlashCommand({
      name: "status",
      description: messages.message("slashDescription"),
      argumentHint: messages.message("slashArgHint"),
      context: "agent",
      async onSubmit(ctx) {
        const arg = ctx.args.trim().toLowerCase();
        if (arg === "panel" || arg === "open") {
          openStatusPanelForContext(ctx);
          return;
        }
        if (arg === "md" || arg === "handoff") {
          await copyStatusForContext(ctx, "handoff");
          return;
        }
        await copyStatusForContext(ctx, "plain");
      },
    }),

    // 5. Command Center items (Cmd+K)
    client.addCommandCenterItem({
      id: "copy-session-status",
      title: messages.message("cmdCopyStatus"),
      icon: "Copy",
      keywords: ["status", "id", "path", "transcript", "cwd", "host", "copy"],
      context: "agent",
      async onSelect(ctx) {
        await copyStatusForContext(ctx, "plain");
      },
    }),

    client.addCommandCenterItem({
      id: "copy-session-handoff",
      title: messages.message("cmdCopyHandoff"),
      icon: "Share2",
      keywords: ["status", "handoff", "markdown", "new chat", "host"],
      context: "agent",
      async onSelect(ctx) {
        await copyStatusForContext(ctx, "handoff");
      },
    }),

    client.addCommandCenterItem({
      id: "open-session-status-panel",
      title: messages.message("cmdOpenPanel"),
      icon: "PanelRightOpen",
      keywords: ["status", "panel", "session", "info", "path", "context", "tokens"],
      context: "agent",
      onSelect(ctx) {
        openStatusPanelForContext(ctx);
      },
    }),
  ];

  return () => {
    lifetime.abort();
    clearInterval(runningPollTimer);
    unsubPrefs();
    removeAllAgents();
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
