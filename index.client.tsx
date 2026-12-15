import type {
  PluginAgentCommandContext,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { messages } from "./client/i18n";
import {
  STATUS_PANEL_ID,
  SessionStatusPanel,
  SessionStatusPopover,
} from "./client/status-ui";
import { loadSessionStatusImperative } from "./client/use-session-status";
import { formatHandoffMarkdown, formatStatusText } from "./shared/status";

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

export default function contribute(client: PluginClientContext) {
  const pills = new Map<string, { workspaceId: string; registration: PluginButtonRegistration }>();
  const lifetime = new AbortController();

  const ensurePill = (agent: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    const existing = pills.get(agent.id);
    // Avoid churning existing pill registration on streaming agent updates
    if (existing && existing.workspaceId === agent.workspaceId) return;

    existing?.registration.remove();
    const registration = client.addComposerPill({
      id: "session-status",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      button: {
        title: messages.message("pillTitle"),
        icon: "Info",
        label: messages.message("pillLabel"),
        behavior: {
          kind: "popover",
          Content: SessionStatusPopover,
        },
      },
    });
    pills.set(agent.id, { workspaceId: agent.workspaceId, registration });
  };

  const removePill = (agentId: string) => {
    const existing = pills.get(agentId);
    if (!existing) return;
    existing.registration.remove();
    pills.delete(agentId);
  };

  const removeAllPills = () => {
    for (const entry of pills.values()) {
      entry.registration.remove();
    }
    pills.clear();
  };

  // 1. Imperative Composer Pill ("Status") per agent -> avoids <ComposerPill> React effect churn
  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          const activeIds = new Set<string>();
          for (const { agent } of entries) {
            if (agent.workspaceId) {
              activeIds.add(agent.id);
              ensurePill(agent);
            }
          }
          for (const id of [...pills.keys()]) {
            if (!activeIds.has(id)) {
              removePill(id);
            }
          }
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            ensurePill(update.agent);
          } else {
            removePill(update.agentId);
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
    // 2. Persistent Agent Panel (sidebar Explorer or Workspace tab)
    client.addAgentPanel({
      id: STATUS_PANEL_ID,
      title: messages.message("panelTitle"),
      icon: "Info",
      locations: ["explorer", "workspace"],
      minWidth: 320,
      Component: SessionStatusPanel,
    }),

    // 3. Slash command: /status (copy) | /status md | /status panel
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

    // 4. Command Center items (Cmd+K)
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
      keywords: ["status", "panel", "session", "info", "path"],
      context: "agent",
      onSelect(ctx) {
        openStatusPanelForContext(ctx);
      },
    }),
  ];

  return () => {
    lifetime.abort();
    removeAllPills();
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
