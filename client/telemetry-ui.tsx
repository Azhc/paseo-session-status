import { useMemo, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  formatDurationMs,
  formatPercent,
  formatSpeed,
  formatTokens,
  formatWindowSize,
  type ContextCategoryKey,
  type SessionTelemetry,
} from "../shared/status";
import { messages } from "./i18n";
import type { ContextSectionId } from "./context-ui";

type PluginTheme = PluginHostProps["theme"];

const UI_FONT = Platform.select({
  web: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  default: undefined,
});

const MONO_FONT = Platform.select({
  web: 'ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", Menlo, Monaco, Consolas, monospace',
  ios: "Menlo",
  default: "monospace",
});

const CATEGORY_COLORS: Record<string, string> = {
  // Core rolled-up categories
  messages: "#3b82f6",
  system_prompt: "#e06c50",
  system_tools: "#10b981",
  skills_subagents: "#d49a47",
  other_overhead: "#8b5cf6",
  free: "#4b5563",
  // Granular categories
  user_messages: "#3b82f6",
  agent_responses: "#60a5fa",
  tool_calls: "#06b6d4",
  system_messages: "#94a3b8",
  skills: "#d49a47",
  subagents: "#eab308",
  rules: "#a855f7",
  mcp_tools: "#ec4899",
};

interface BreakdownRow {
  id: string;
  label: string;
  tokens: number;
  pct: number;
  color: string;
  muted?: boolean;
}

function contextSectionForCategory(categoryId: string): ContextSectionId | null {
  switch (categoryId) {
    case "system_tools":
      return "extraTools";
    case "skills_subagents":
    case "skills":
      return "skills";
    case "other_overhead":
    case "mcp_tools":
      return "mcp";
    case "rules":
      return "instructions";
    default:
      return null;
  }
}

function getScale(theme: PluginTheme) {
  const base = Math.min(14, Math.max(12.5, theme.fontSize?.base ?? 13));
  return {
    hero: base + 10,
    kpi: base + 4,
    section: base,
    label: base - 0.5,
    sub: base - 1.5,
    mono: base - 1,
  };
}

function KpiTile({
  label,
  value,
  sub,
  icon,
  accentColor,
  theme,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: string;
  accentColor?: string;
  theme: PluginTheme;
}) {
  const fs = getScale(theme);
  return (
    <View
      style={{
        flex: 1,
        minWidth: 145,
        backgroundColor: theme.colors.surface1,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.colors.border,
        paddingVertical: 10,
        paddingHorizontal: 11,
        gap: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Icon name={icon} size={12} color={accentColor ?? theme.colors.foregroundMuted} />
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.sub,
            fontWeight: "500",
            color: theme.colors.foregroundMuted,
            flex: 1,
          }}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
      <Text
        style={{
          fontFamily: MONO_FONT,
          fontSize: fs.kpi,
          fontWeight: "700",
          color: theme.colors.foreground,
          fontVariant: ["tabular-nums"],
        }}
        numberOfLines={1}
      >
        {value}
      </Text>
      {sub ? (
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.sub,
            color: theme.colors.foregroundMuted,
          }}
          numberOfLines={1}
        >
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

export function SessionTelemetryView({
  telemetry,
  modelFallback,
  theme,
  compact = false,
  onOpenContext,
}: {
  telemetry: SessionTelemetry;
  modelFallback?: string | null;
  theme: PluginTheme;
  compact?: boolean;
  onOpenContext?: (section?: ContextSectionId) => void;
}) {
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);
  const fs = getScale(theme);

  const hasData =
    telemetry.source !== "none" &&
    (telemetry.contextUsedTokens !== null || telemetry.totalTokens !== null);

  const used = telemetry.contextUsedTokens;
  const max = telemetry.contextMaxTokens;
  const pct = telemetry.contextPercent;
  const freeTokens =
    used !== null && max !== null && max > used ? Math.max(0, max - used) : null;
  const freePct =
    freeTokens !== null && max !== null && max > 0 ? (freeTokens / max) * 100 : null;

  const pctToneColor =
    pct !== null && pct >= 90
      ? theme.colors.statusDanger ?? "#ef4444"
      : pct !== null && pct >= 70
        ? theme.colors.statusWarning ?? "#f59e0b"
        : "#3b82f6";

  // Build rolled-up summary rows & full granular rows
  const { summaryRows, granularRows, barSegments } = useMemo(() => {
    const denom = max && max > 0 ? max : used && used > 0 ? used : 1;
    const byKey = new Map<ContextCategoryKey, number>();
    for (const item of telemetry.breakdown) {
      byKey.set(item.key, (byKey.get(item.key) ?? 0) + item.tokens);
    }

    const msgSum =
      (byKey.get("user_messages") ?? 0) +
      (byKey.get("agent_responses") ?? 0) +
      (byKey.get("tool_calls") ?? 0) +
      (byKey.get("system_messages") ?? 0);
    const sysPrompt = byKey.get("system_prompt") ?? 0;
    const sysTools = byKey.get("system_tools") ?? 0;
    const skillsSub = (byKey.get("skills") ?? 0) + (byKey.get("subagents") ?? 0);
    const otherOverhead = (byKey.get("rules") ?? 0) + (byKey.get("mcp_tools") ?? 0);

    const summary: BreakdownRow[] = [];
    if (msgSum > 0) {
      summary.push({
        id: "messages",
        label: t("catMessages"),
        tokens: msgSum,
        pct: (msgSum / denom) * 100,
        color: CATEGORY_COLORS.messages,
      });
    }
    if (sysPrompt > 0) {
      summary.push({
        id: "system_prompt",
        label: t("catSystemPrompt"),
        tokens: sysPrompt,
        pct: (sysPrompt / denom) * 100,
        color: CATEGORY_COLORS.system_prompt,
      });
    }
    if (sysTools > 0) {
      summary.push({
        id: "system_tools",
        label: t("catSystemTools"),
        tokens: sysTools,
        pct: (sysTools / denom) * 100,
        color: CATEGORY_COLORS.system_tools,
      });
    }
    if (skillsSub > 0) {
      summary.push({
        id: "skills_subagents",
        label: t("catSkillsSubagents"),
        tokens: skillsSub,
        pct: (skillsSub / denom) * 100,
        color: CATEGORY_COLORS.skills_subagents,
      });
    }
    if (otherOverhead > 0) {
      summary.push({
        id: "other_overhead",
        label: t("catOtherOverhead"),
        tokens: otherOverhead,
        pct: (otherOverhead / denom) * 100,
        color: CATEGORY_COLORS.other_overhead,
      });
    }

    const granularLabels: Record<ContextCategoryKey, string> = {
      user_messages: t("catUserMessages"),
      agent_responses: t("catAgentResponses"),
      tool_calls: t("catToolCalls"),
      system_messages: t("catSystemMessages"),
      system_prompt: t("catSystemPrompt"),
      system_tools: t("catSystemTools"),
      skills: t("catSkills"),
      subagents: t("catSubagents"),
      rules: t("catRules"),
      mcp_tools: t("catMcpTools"),
    };

    const granular: BreakdownRow[] = telemetry.breakdown
      .filter((item) => item.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .map((item) => ({
        id: item.key,
        label: granularLabels[item.key],
        tokens: item.tokens,
        pct: (item.tokens / denom) * 100,
        color: CATEGORY_COLORS[item.key] ?? "#64748b",
      }));

    if (freeTokens !== null && freePct !== null) {
      const freeRow: BreakdownRow = {
        id: "free",
        label: t("catFreeSpace"),
        tokens: freeTokens,
        pct: freePct,
        color: CATEGORY_COLORS.free,
        muted: true,
      };
      summary.push(freeRow);
      granular.push(freeRow);
    }

    const segs = summary
      .filter((r) => !r.muted && r.pct > 0)
      .map((r) => ({ id: r.id, pct: r.pct, color: r.color }));

    return { summaryRows: summary, granularRows: granular, barSegments: segs };
  }, [telemetry.breakdown, max, used, freeTokens, freePct, t]);

  const activeRows = expanded ? granularRows : summaryRows;
  const granularCount = telemetry.breakdown.filter((i) => i.tokens > 0).length;
  const canExpand = granularCount > summaryRows.filter((r) => !r.muted).length;

  const modelLabel = telemetry.model ?? modelFallback ?? null;
  const cachedTokens = telemetry.cachedInputTokens;
  const newInputTokens = telemetry.newInputTokens;
  const hasCacheSplit =
    cachedTokens !== null &&
    newInputTokens !== null &&
    cachedTokens >= 0 &&
    newInputTokens >= 0 &&
    cachedTokens + newInputTokens > 0;
  const cachePct = hasCacheSplit
    ? Math.min(100, Math.max(0, (cachedTokens / (cachedTokens + newInputTokens)) * 100))
    : null;
  const newPct = cachePct !== null ? Math.max(0, 100 - cachePct) : null;

  if (!hasData) {
    return (
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          padding: 18,
          alignItems: "center",
          gap: 8,
        }}
      >
        <Icon name="Activity" size={20} color={theme.colors.foregroundMuted} />
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.label,
            color: theme.colors.foregroundMuted,
            textAlign: "center",
          }}
        >
          {t("ctxNoData")}
        </Text>
      </View>
    );
  }

  const totalTokensSub =
    telemetry.totalInputTokens !== null || telemetry.totalOutputTokens !== null
      ? t("kpiTokenSplit", {
          in: formatTokens(telemetry.totalInputTokens ?? 0),
          cache: formatTokens(telemetry.totalCacheReadTokens ?? 0),
          out: formatTokens(telemetry.totalOutputTokens ?? 0),
        })
      : undefined;

  const speedSubParts: string[] = [];
  if (telemetry.avgSpeedTokPerSec !== null) {
    speedSubParts.push(t("kpiAvg", { value: formatSpeed(telemetry.avgSpeedTokPerSec) }));
  }
  if (telemetry.stepCount > 0) {
    speedSubParts.push(t("kpiSteps", { count: telemetry.stepCount }));
  }

  const ttftSub =
    telemetry.avgTtftMs !== null
      ? t("kpiAvg", { value: formatDurationMs(telemetry.avgTtftMs) })
      : telemetry.lastTtftMs === null
        ? t("kpiNoTtft")
        : undefined;

  const turnSub =
    telemetry.avgTurnDurationMs !== null
      ? t("kpiAvg", { value: formatDurationMs(telemetry.avgTurnDurationMs) })
      : undefined;

  return (
    <View style={{ gap: compact ? 10 : 12 }}>
      {/* 1. Context Window Card */}
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          padding: compact ? 12 : 14,
          gap: 10,
        }}
      >
        {/* Header */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <Icon name="Layers" size={14} color="#3b82f6" />
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.section,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
              numberOfLines={1}
            >
              {t("ctxWindowTitle")}
            </Text>
            {modelLabel ? (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 5,
                  backgroundColor: theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  maxWidth: 165,
                }}
              >
                <Text
                  style={{
                    fontFamily: MONO_FONT,
                    fontSize: fs.sub - 0.5,
                    color: theme.colors.foregroundMuted,
                  }}
                  numberOfLines={1}
                >
                  {modelLabel}
                </Text>
              </View>
            ) : null}
          </View>
          <View
            style={{
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.sub - 0.5,
                color: theme.colors.foregroundMuted,
              }}
            >
              {telemetry.breakdownExact ? t("ctxExact") : t("ctxEstimated")}
            </Text>
          </View>
        </View>

        {/* Big Context Hero Row */}
        <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
            <Text
              style={{
                fontFamily: MONO_FONT,
                fontSize: fs.hero,
                fontWeight: "700",
                color: theme.colors.foreground,
                fontVariant: ["tabular-nums"],
              }}
            >
              {formatTokens(used)}
            </Text>
            {max !== null ? (
              <Text
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: fs.label,
                  color: theme.colors.foregroundMuted,
                  fontVariant: ["tabular-nums"],
                }}
              >
                / {formatWindowSize(max)}
              </Text>
            ) : null}
          </View>
          {pct !== null ? (
            <View
              style={{
                paddingHorizontal: 9,
                paddingVertical: 3,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: pctToneColor,
                backgroundColor: `${pctToneColor}1A`,
              }}
            >
              <Text
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: fs.mono,
                  fontWeight: "600",
                  color: pctToneColor,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {formatPercent(pct, 1)}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Multi-segment Context Progress Bar */}
        <View
          style={{
            height: 6,
            borderRadius: 999,
            backgroundColor: theme.colors.surface2,
            overflow: "hidden",
            flexDirection: "row",
          }}
        >
          {barSegments.length > 0 ? (
            barSegments.map((seg) => (
              <View
                key={seg.id}
                style={{
                  width: `${Math.min(100, Math.max(0.6, seg.pct))}%`,
                  height: "100%",
                  backgroundColor: seg.color,
                }}
              />
            ))
          ) : pct !== null && pct > 0 ? (
            <View
              style={{
                width: `${Math.min(100, Math.max(1, pct))}%`,
                height: "100%",
                backgroundColor: pctToneColor,
              }}
            />
          ) : null}
        </View>

        {/* Context Category Rows */}
        {activeRows.length > 0 ? (
          <View style={{ gap: 6, paddingTop: 2 }}>
            {activeRows.map((row) => {
              const target = onOpenContext ? contextSectionForCategory(row.id) : null;
              const rowContent = (
                <>
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2.5,
                      backgroundColor: row.color,
                      opacity: row.muted ? 0.5 : 1,
                    }}
                  />
                  <Text
                    style={{
                      flex: 1,
                      fontFamily: UI_FONT,
                      fontSize: fs.label,
                      color: row.muted ? theme.colors.foregroundMuted : theme.colors.foreground,
                    }}
                    numberOfLines={1}
                  >
                    {row.label}
                  </Text>
                  <Text
                    style={{
                      fontFamily: MONO_FONT,
                      fontSize: fs.mono,
                      fontWeight: row.muted ? "400" : "600",
                      color: row.muted ? theme.colors.foregroundMuted : theme.colors.foreground,
                      fontVariant: ["tabular-nums"],
                      minWidth: 52,
                      textAlign: "right",
                    }}
                  >
                    {formatTokens(row.tokens)}
                  </Text>
                  <Text
                    style={{
                      fontFamily: MONO_FONT,
                      fontSize: fs.sub,
                      color: theme.colors.foregroundMuted,
                      fontVariant: ["tabular-nums"],
                      minWidth: 42,
                      textAlign: "right",
                    }}
                  >
                    {formatPercent(row.pct, 1)}
                  </Text>
                </>
              );

              if (!target || !onOpenContext) {
                return (
                  <View
                    key={row.id}
                    style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                  >
                    {rowContent}
                  </View>
                );
              }

              return (
                <Pressable
                  key={row.id}
                  accessibilityRole="button"
                  accessibilityHint={t("ctxClickHint")}
                  onPress={() => onOpenContext(target)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    borderRadius: 6,
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  {rowContent}
                  <Icon name="ChevronRight" size={12} color="#3b82f6" />
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {onOpenContext ? (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t("ctxClickHint")}
            onPress={() => onOpenContext()}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              alignSelf: "flex-start",
              paddingVertical: 2,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Icon name="Layers" size={12} color="#3b82f6" />
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.sub,
                fontWeight: "500",
                color: "#3b82f6",
              }}
            >
              {t("ctxOpenLoaded")} ›
            </Text>
          </Pressable>
        ) : null}

        {canExpand ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              alignSelf: "flex-start",
              paddingVertical: 2,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              size={13}
              color="#3b82f6"
            />
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.sub,
                fontWeight: "500",
                color: "#3b82f6",
              }}
            >
              {expanded
                ? t("collapseCategories")
                : t("expandCategories", { count: granularCount })}
            </Text>
          </Pressable>
        ) : null}

        {/* Cache Reuse Split */}
        {hasCacheSplit && cachePct !== null && newPct !== null ? (
          <View
            style={{
              gap: 6,
              paddingTop: 8,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            <View
              style={{
                height: 5,
                borderRadius: 999,
                backgroundColor: theme.colors.surface2,
                overflow: "hidden",
                flexDirection: "row",
              }}
            >
              <View
                style={{
                  width: `${Math.min(100, Math.max(0, cachePct))}%`,
                  height: "100%",
                  backgroundColor: "#3b82f6",
                }}
              />
              <View
                style={{
                  width: `${Math.min(100, Math.max(0, newPct))}%`,
                  height: "100%",
                  backgroundColor: "#94a3b8",
                }}
              />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 2.5, backgroundColor: "#3b82f6" }} />
              <Text style={{ flex: 1, fontFamily: UI_FONT, fontSize: fs.label, color: theme.colors.foreground }}>
                {t("cacheReused")}
              </Text>
              <Text
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: fs.mono,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  fontVariant: ["tabular-nums"],
                  minWidth: 52,
                  textAlign: "right",
                }}
              >
                {formatTokens(cachedTokens)}
              </Text>
              <Text
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: fs.sub,
                  color: theme.colors.foregroundMuted,
                  fontVariant: ["tabular-nums"],
                  minWidth: 42,
                  textAlign: "right",
                }}
              >
                {formatPercent(cachePct, 1)}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 2.5, backgroundColor: "#94a3b8" }} />
              <Text style={{ flex: 1, fontFamily: UI_FONT, fontSize: fs.label, color: theme.colors.foreground }}>
                {t("cacheNewInput")}
              </Text>
              <Text
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: fs.mono,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  fontVariant: ["tabular-nums"],
                  minWidth: 52,
                  textAlign: "right",
                }}
              >
                {formatTokens(newInputTokens)}
              </Text>
              <Text
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: fs.sub,
                  color: theme.colors.foregroundMuted,
                  fontVariant: ["tabular-nums"],
                  minWidth: 42,
                  textAlign: "right",
                }}
              >
                {formatPercent(newPct, 1)}
              </Text>
            </View>
          </View>
        ) : null}
      </View>

      {/* 2. Performance & Token KPI Grid (2x2) */}
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <KpiTile
            label={t("kpiTotalTokens")}
            value={telemetry.totalTokens !== null ? `Σ${formatTokens(telemetry.totalTokens)}` : "—"}
            sub={totalTokensSub}
            icon="Coins"
            accentColor="#8b5cf6"
            theme={theme}
          />
          <KpiTile
            label={t("kpiSpeed")}
            value={formatSpeed(telemetry.lastSpeedTokPerSec ?? telemetry.avgSpeedTokPerSec)}
            sub={speedSubParts.join(" · ") || undefined}
            icon="Gauge"
            accentColor="#10b981"
            theme={theme}
          />
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <KpiTile
            label={t("kpiTtft")}
            value={formatDurationMs(telemetry.lastTtftMs)}
            sub={ttftSub}
            icon="Zap"
            accentColor="#f59e0b"
            theme={theme}
          />
          <KpiTile
            label={t("kpiTurnDuration")}
            value={formatDurationMs(telemetry.lastTurnDurationMs)}
            sub={turnSub}
            icon="Clock"
            accentColor="#3b82f6"
            theme={theme}
          />
        </View>
      </View>
    </View>
  );
}
