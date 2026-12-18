import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useAgent,
  usePaseo,
  useRpc,
  useWorkspace,
  type PluginCommandCapabilities,
  type PluginPaseoApi,
} from "@getpaseo/plugin/client";
import {
  emptyTelemetry,
  inferContextWindowMaxTokens,
  parseAgentSession,
  readSessionContextRpc,
  readSessionTelemetryRpc,
  resolveSessionStatusRpc,
  type AgentLike,
  type ResolvedHostPaths,
  type SessionContextSnapshot,
  type SessionStatusData,
  type SessionTelemetry,
  type WorkspaceLike,
} from "../shared/status";

function buildSessionStatus(input: {
  hostId: string;
  hostLabel: string;
  hostTarget: string | null;
  agentId: string;
  workspaceId: string | null;
  agent: AgentLike | null;
  workspace: WorkspaceLike | null;
  hostPaths: ResolvedHostPaths | null;
}): SessionStatusData {
  const effectiveAgent: AgentLike = input.agent ?? { id: input.agentId, provider: "unknown" };
  const parsed = parseAgentSession(effectiveAgent);
  const wsDir = input.workspace?.workspaceDirectory ?? input.workspace?.directory ?? null;
  const cwd = effectiveAgent.cwd ?? wsDir ?? null;

  return {
    hostId: input.hostId,
    hostLabel: input.hostLabel,
    hostTarget: input.hostTarget,
    hostname: input.hostPaths?.hostname ?? null,
    platform: input.hostPaths?.platform ?? null,
    paseoId: parsed.paseoId,
    cliId: parsed.cliId,
    rawSessionId: parsed.rawSessionId,
    resumeCommand: parsed.resumeCommand,
    provider: parsed.provider,
    model: effectiveAgent.model ?? effectiveAgent.runtimeInfo?.model ?? null,
    modeId: effectiveAgent.currentModeId ?? effectiveAgent.runtimeInfo?.modeId ?? null,
    thinkingOptionId:
      effectiveAgent.thinkingOptionId ?? effectiveAgent.runtimeInfo?.thinkingOptionId ?? null,
    title: effectiveAgent.title ?? null,
    status: effectiveAgent.status ?? null,
    cwd,
    workspaceId: effectiveAgent.workspaceId ?? input.workspaceId ?? input.workspace?.id ?? null,
    workspaceDirectory: wsDir,
    projectRootPath: input.workspace?.projectRootPath ?? null,
    branch: input.workspace?.branch ?? null,
    baseBranch: input.workspace?.baseBranch ?? null,
    worktreeSlug: input.workspace?.worktreeSlug ?? null,
    transcriptPath: input.hostPaths?.transcriptPath ?? null,
    transcriptDir: input.hostPaths?.transcriptDir ?? null,
    paseoAgentRecordPath: input.hostPaths?.paseoAgentRecordPath ?? null,
    contextUsedTokens: effectiveAgent.lastUsage?.contextWindowUsedTokens ?? null,
    contextMaxTokens: effectiveAgent.lastUsage?.contextWindowMaxTokens ?? null,
    totalCostUsd: effectiveAgent.lastUsage?.totalCostUsd ?? null,
  };
}

/**
 * Merges server-side file telemetry with Paseo protocol agent.lastUsage as fallback.
 */
export function mergeTelemetryWithAgentUsage(
  serverTelemetry: SessionTelemetry | null,
  agent: AgentLike | null,
): SessionTelemetry {
  if (serverTelemetry && serverTelemetry.source !== "none") {
    const usage = agent?.lastUsage;
    const contextMax =
      usage?.contextWindowMaxTokens ?? serverTelemetry.contextMaxTokens;
    const contextUsed =
      serverTelemetry.contextUsedTokens ?? usage?.contextWindowUsedTokens ?? null;
    const contextPercent =
      contextUsed !== null && contextMax && contextMax > 0
        ? Math.min(100, Math.round((contextUsed / contextMax) * 1000) / 10)
        : serverTelemetry.contextPercent;

    return {
      ...serverTelemetry,
      model: serverTelemetry.model ?? agent?.model ?? agent?.runtimeInfo?.model ?? null,
      contextUsedTokens: contextUsed,
      contextMaxTokens: contextMax,
      contextPercent,
    };
  }

  const usage = agent?.lastUsage;
  if (
    usage &&
    (typeof usage.contextWindowUsedTokens === "number" ||
      typeof usage.inputTokens === "number" ||
      typeof usage.outputTokens === "number")
  ) {
    const model = agent?.model ?? agent?.runtimeInfo?.model ?? null;
    const used =
      usage.contextWindowUsedTokens ??
      ((usage.inputTokens ?? 0) + (usage.cachedInputTokens ?? 0) || null);
    const max =
      usage.contextWindowMaxTokens ??
      inferContextWindowMaxTokens(model, agent?.provider);
    const pct =
      used !== null && max > 0 ? Math.min(100, Math.round((used / max) * 1000) / 10) : null;
    const totalInput = usage.inputTokens ?? 0;
    const totalCached = usage.cachedInputTokens ?? 0;
    const totalOutput = usage.outputTokens ?? 0;
    const totalPrompt = totalInput + totalCached;
    const sessionHitRate =
      totalPrompt > 0
        ? Math.min(100, Math.max(0, Math.round((totalCached / totalPrompt) * 1000) / 10))
        : null;

    // Paseo's AgentUsage fields (inputTokens/cachedInputTokens) are cumulative session totals,
    // whereas contextWindowUsedTokens is the current single-step window. Only treat cachedInputTokens
    // as a single-step cache split when it cannot exceed the current context window.
    const isSingleStepUsage =
      used !== null && totalCached <= used && totalPrompt <= used * 1.05;
    const stepCached = isSingleStepUsage ? totalCached : null;
    const stepNewIn =
      isSingleStepUsage && used !== null ? Math.max(0, used - totalCached) : null;
    const stepHitRate =
      isSingleStepUsage && used !== null && used > 0
        ? Math.min(100, Math.max(0, Math.round((totalCached / used) * 1000) / 10))
        : sessionHitRate;

    const total = totalInput + totalCached + totalOutput;

    return {
      ...emptyTelemetry(),
      source: "paseo-usage",
      model,
      contextUsedTokens: used,
      contextMaxTokens: max,
      contextPercent: pct,
      cachedInputTokens: stepCached,
      newInputTokens: stepNewIn,
      cacheHitRate: stepHitRate,
      sessionCacheHitRate: sessionHitRate,
      totalTokens: total > 0 ? total : used,
      totalInputTokens: totalInput > 0 ? totalInput : null,
      totalCacheReadTokens: totalCached > 0 ? totalCached : null,
      totalOutputTokens: totalOutput > 0 ? totalOutput : null,
      stepCount: total > 0 ? 1 : 0,
    };
  }

  return serverTelemetry ?? emptyTelemetry();
}

/**
 * Imperative loader for slash commands and Command Center actions.
 */
export async function loadSessionStatusImperative(params: {
  paseo: PluginPaseoApi;
  rpc: PluginCommandCapabilities["rpc"];
  agentId: string;
  workspaceId: string | null;
  fallbackAgent?: AgentLike | null;
  fallbackWorkspace?: WorkspaceLike | null;
  hostId?: string;
  hostLabel?: string;
}): Promise<SessionStatusData> {
  const agentHandle = params.paseo.agents.ref(params.agentId);
  let agent: AgentLike | null = agentHandle.current() ?? params.fallbackAgent ?? null;
  try {
    const refetched = await agentHandle.refresh();
    if (refetched?.agent) {
      agent = refetched.agent as unknown as AgentLike;
    }
  } catch {
    // Keep cached/fallback snapshot
  }

  const effectiveWorkspaceId = agent?.workspaceId ?? params.workspaceId ?? null;
  let workspace: WorkspaceLike | null = params.fallbackWorkspace ?? null;
  if (effectiveWorkspaceId) {
    const wsHandle = params.paseo.workspaces.ref(effectiveWorkspaceId);
    workspace = (wsHandle.current() as unknown as WorkspaceLike | null) ?? workspace;
    try {
      const refetchedWs = await wsHandle.refresh();
      if (refetchedWs) {
        workspace = refetchedWs as unknown as WorkspaceLike;
      }
    } catch {
      // Keep cached/fallback snapshot
    }
  }

  let hostId = params.hostId ?? "";
  let hostLabel = params.hostLabel ?? "";
  let hostTarget: string | null = null;
  try {
    const dir = await params.paseo.hosts.list();
    if (!hostId) hostId = dir.self.serverId;
    if (!hostLabel) hostLabel = dir.self.label;
    const matched = dir.hosts.find((h) => h.serverId === hostId);
    if (matched) {
      if (matched.label) hostLabel = matched.label;
      hostTarget = matched.targetDescription;
    }
  } catch {
    // Host directory optional
  }

  const parsed = parseAgentSession(agent ?? { id: params.agentId, provider: "unknown" });
  const cwd = agent?.cwd ?? workspace?.workspaceDirectory ?? workspace?.directory ?? "";

  let hostPaths: ResolvedHostPaths | null = null;
  try {
    hostPaths = await params.rpc(resolveSessionStatusRpc, {
      agentId: params.agentId,
      provider: parsed.provider,
      cwd,
      cliId: parsed.cliId,
      rawSessionId: parsed.rawSessionId,
    });
  } catch {
    // Server RPC fallback: still return frontend fields
  }

  return buildSessionStatus({
    hostId,
    hostLabel,
    hostTarget,
    agentId: params.agentId,
    workspaceId: effectiveWorkspaceId,
    agent,
    workspace,
    hostPaths,
  });
}

export function useSessionStatus(options: {
  agentId: string;
  workspaceId: string | null;
  host: { id: string; label: string };
  initialData?: SessionStatusData | null;
  initialTelemetry?: SessionTelemetry | null;
}) {
  const { agentId, workspaceId, host, initialData, initialTelemetry } = options;
  const hostId = host.id;
  const hostLabel = host.label;
  const initialDataRef = useRef<SessionStatusData | null>(initialData ?? null);
  const initialTelemetryRef = useRef<SessionTelemetry | null>(initialTelemetry ?? null);

  const paseo = usePaseo();
  const resolveHostPaths = useRpc(resolveSessionStatusRpc);
  const resolveHostPathsRef = useRef(resolveHostPaths);
  resolveHostPathsRef.current = resolveHostPaths;

  const readTelemetry = useRpc(readSessionTelemetryRpc);
  const readTelemetryRef = useRef(readTelemetry);
  readTelemetryRef.current = readTelemetry;

  const readContext = useRpc(readSessionContextRpc);
  const readContextRef = useRef(readContext);
  readContextRef.current = readContext;

  const agentSnap = useAgent(agentId);
  const effectiveWorkspaceId = agentSnap?.workspaceId ?? workspaceId;
  const wsSnap = useWorkspace(effectiveWorkspaceId ?? "__none__");

  const [fullAgent, setFullAgent] = useState<AgentLike | null>(null);
  const [fullWorkspace, setFullWorkspace] = useState<WorkspaceLike | null>(null);
  const [hostTarget, setHostTarget] = useState<string | null>(
    initialDataRef.current?.hostTarget ?? null,
  );
  const [hostPaths, setHostPaths] = useState<ResolvedHostPaths | null>(null);
  const [serverTelemetry, setServerTelemetry] = useState<SessionTelemetry | null>(
    initialTelemetryRef.current,
  );
  const [sessionContext, setSessionContext] = useState<SessionContextSnapshot | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [telemetryTick, setTelemetryTick] = useState(0);

  const agentHandle = useMemo(() => (agentId ? paseo.agents.ref(agentId) : null), [paseo, agentId]);
  const wsHandle = useMemo(
    () => (effectiveWorkspaceId ? paseo.workspaces.ref(effectiveWorkspaceId) : null),
    [paseo, effectiveWorkspaceId],
  );

  // Load & subscribe full protocol agent snapshot
  useEffect(() => {
    if (!agentHandle || !agentId) return;
    let active = true;
    const cached = agentHandle.current();
    if (cached) setFullAgent(cached as unknown as AgentLike);

    agentHandle
      .refresh()
      .then((res) => {
        if (active && res?.agent) {
          setFullAgent(res.agent as unknown as AgentLike);
        }
      })
      .catch(() => {});

    const unsub = agentHandle.subscribe((update) => {
      if (active && update.kind === "upsert" && update.agent.id === agentId) {
        setFullAgent(update.agent as unknown as AgentLike);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [agentHandle, agentId, refreshTick]);

  // Load & subscribe full protocol workspace snapshot
  useEffect(() => {
    if (!wsHandle || !effectiveWorkspaceId) return;
    let active = true;
    const cached = wsHandle.current();
    if (cached) setFullWorkspace(cached as unknown as WorkspaceLike);

    wsHandle
      .refresh()
      .then((ws) => {
        if (active && ws) setFullWorkspace(ws as unknown as WorkspaceLike);
      })
      .catch(() => {});

    const unsub = wsHandle.subscribe((update) => {
      if (active && update.kind === "upsert" && update.workspace.id === effectiveWorkspaceId) {
        setFullWorkspace(update.workspace as unknown as WorkspaceLike);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [wsHandle, effectiveWorkspaceId, refreshTick]);

  // Fetch host targetDescription from hosts.list()
  useEffect(() => {
    let active = true;
    paseo.hosts
      .list()
      .then((dir) => {
        if (!active) return;
        const matched = dir.hosts.find((h) => h.serverId === hostId);
        setHostTarget(matched?.targetDescription ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [paseo, hostId, refreshTick]);

  const mergedAgent: AgentLike | null = useMemo(() => {
    if (fullAgent) return fullAgent;
    if (agentSnap) {
      return {
        id: agentSnap.id,
        provider: agentSnap.provider,
        cwd: agentSnap.cwd,
        workspaceId: agentSnap.workspaceId,
        model: agentSnap.model,
        title: agentSnap.title,
        status: agentSnap.status,
        currentModeId: agentSnap.currentModeId,
        thinkingOptionId: agentSnap.thinkingOptionId,
      };
    }
    return null;
  }, [fullAgent, agentSnap]);

  const mergedWorkspace: WorkspaceLike | null = useMemo(() => {
    if (fullWorkspace) return fullWorkspace;
    if (wsSnap) {
      return {
        id: wsSnap.id,
        name: wsSnap.name,
        title: wsSnap.title,
        branch: wsSnap.branch,
        directory: wsSnap.directory,
        workspaceDirectory: wsSnap.directory,
        projectRootPath: wsSnap.projectRootPath,
        projectDisplayName: wsSnap.projectDisplayName,
      };
    }
    return null;
  }, [fullWorkspace, wsSnap]);

  const parsedIds = useMemo(
    () => parseAgentSession(mergedAgent ?? { id: agentId, provider: "unknown" }),
    [mergedAgent, agentId],
  );
  const resolvedCwd = mergedAgent?.cwd ?? mergedWorkspace?.workspaceDirectory ?? "";
  const resolvedModel = mergedAgent?.model ?? mergedAgent?.runtimeInfo?.model ?? null;
  const agentStatus = mergedAgent?.status ?? null;

  // Resolve real hostname & transcript paths on the target host daemon
  useEffect(() => {
    if (!agentId) return;
    let active = true;
    resolveHostPathsRef
      .current({
        agentId,
        provider: parsedIds.provider,
        cwd: resolvedCwd,
        cliId: parsedIds.cliId,
        rawSessionId: parsedIds.rawSessionId,
      })
      .then((res) => {
        if (active) setHostPaths(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    agentId,
    parsedIds.provider,
    parsedIds.cliId,
    parsedIds.rawSessionId,
    resolvedCwd,
    refreshTick,
  ]);

  // Read live telemetry from host daemon (server-cached by mtime+size)
  useEffect(() => {
    if (!agentId) return;
    let active = true;
    readTelemetryRef
      .current({
        agentId,
        provider: parsedIds.provider,
        cwd: resolvedCwd,
        cliId: parsedIds.cliId,
        rawSessionId: parsedIds.rawSessionId,
        model: resolvedModel,
      })
      .then((res) => {
        if (active) setServerTelemetry(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    agentId,
    parsedIds.provider,
    parsedIds.cliId,
    parsedIds.rawSessionId,
    resolvedCwd,
    resolvedModel,
    agentStatus,
    refreshTick,
    telemetryTick,
  ]);

  // Read loaded MCP / skill snapshot for the current session from the host daemon
  useEffect(() => {
    if (!agentId) return;
    let active = true;
    readContextRef
      .current({
        agentId,
        provider: parsedIds.provider,
        cwd: resolvedCwd,
        cliId: parsedIds.cliId,
        rawSessionId: parsedIds.rawSessionId,
      })
      .then((res) => {
        if (active) setSessionContext(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    agentId,
    parsedIds.provider,
    parsedIds.cliId,
    parsedIds.rawSessionId,
    resolvedCwd,
    agentStatus,
    refreshTick,
    telemetryTick,
  ]);

  // Gently poll telemetry every 4s only while the agent is actively running
  useEffect(() => {
    if (agentStatus !== "running") return;
    const timer = setInterval(() => {
      setTelemetryTick((n) => n + 1);
    }, 4000);
    return () => clearInterval(timer);
  }, [agentStatus]);

  const data: SessionStatusData = useMemo(() => {
    if (!mergedAgent && initialDataRef.current && initialDataRef.current.paseoId === agentId) {
      return initialDataRef.current;
    }
    return buildSessionStatus({
      hostId,
      hostLabel,
      hostTarget,
      agentId,
      workspaceId: effectiveWorkspaceId ?? null,
      agent: mergedAgent,
      workspace: mergedWorkspace,
      hostPaths,
    });
  }, [
    hostId,
    hostLabel,
    hostTarget,
    agentId,
    effectiveWorkspaceId,
    mergedAgent,
    mergedWorkspace,
    hostPaths,
  ]);

  const telemetry: SessionTelemetry = useMemo(
    () => mergeTelemetryWithAgentUsage(serverTelemetry, mergedAgent),
    [serverTelemetry, mergedAgent],
  );

  const refresh = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  return { data, telemetry, context: sessionContext, refresh };
}
