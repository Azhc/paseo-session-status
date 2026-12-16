import { useCallback, useEffect, useMemo } from "react";
import { Platform, Text, View } from "react-native";
import {
  useSettings,
  useTranslation,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  Icon,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_PREFERENCES,
  MAX_PILL_METRICS,
  buildContextRingSvg,
  countEnabledMetrics,
  enforceMetricCap,
  normalizePreferences,
  sessionStatusSettings,
  type PillMetricKey,
  type SessionStatusPreferences,
} from "../shared/settings";
import {
  buildComposerPillSpecs,
  emptyTelemetry,
  type SessionTelemetry,
} from "../shared/status";
import { messages } from "./i18n";
import { publishPreferences } from "./preferences-bus";

const MONO_FONT = Platform.select({
  web: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
  ios: "Menlo",
  default: "monospace",
});

const SAMPLE_TELEMETRY: SessionTelemetry = {
  ...emptyTelemetry(),
  source: "antigravity-db",
  model: "gemini-4-neon",
  contextUsedTokens: 67_500,
  contextMaxTokens: 1_048_576,
  contextPercent: 6.4,
  cachedInputTokens: 65_000,
  newInputTokens: 2_500,
  cacheHitRate: 96.3,
  sessionCacheHitRate: 95.1,
  totalTokens: 1_240_000,
  totalInputTokens: 48_000,
  totalCacheReadTokens: 1_160_000,
  totalOutputTokens: 32_000,
  stepCount: 24,
  lastSpeedTokPerSec: 108,
  avgSpeedTokPerSec: 89,
  lastTtftMs: 1_400,
  avgTtftMs: 1_850,
  lastTurnDurationMs: 4_200,
  avgTurnDurationMs: 5_100,
};

export function SessionStatusSettingsScreen(props: PluginSurfaceProps) {
  const { theme } = props;
  const { t } = useTranslation(messages);
  const toast = useToast();
  const settings = useSettings(sessionStatusSettings);

  const values: SessionStatusPreferences = useMemo(() => {
    if (settings.status === "ready") return normalizePreferences(settings.values);
    return DEFAULT_PREFERENCES;
  }, [settings]);

  useEffect(() => {
    if (settings.status === "ready") {
      publishPreferences(normalizePreferences(settings.values));
    }
  }, [settings]);

  const selectedCount = useMemo(() => countEnabledMetrics(values), [values]);
  const atCap = selectedCount >= MAX_PILL_METRICS;

  const updatePatch = useCallback(
    async (patch: Partial<SessionStatusPreferences>) => {
      if (settings.status !== "ready") return;
      const next = enforceMetricCap({ ...values, ...patch });
      publishPreferences(next);
      const ok = await settings.save(next, settings.revision);
      if (!ok) {
        toast.error(t("setSaveFailed"));
      }
    },
    [settings, values, toast, t],
  );

  const toggleMetric = useCallback(
    (key: PillMetricKey, nextVal: boolean) => {
      if (nextVal && atCap && !values[key]) return;
      void updatePatch({ [key]: nextVal });
    },
    [atCap, values, updatePatch],
  );

  const handleReset = useCallback(async () => {
    publishPreferences({ ...DEFAULT_PREFERENCES });
    const ok = await settings.reset();
    if (ok) {
      toast.show(t("setSaved"), { variant: "success" });
    } else {
      toast.error(t("setSaveFailed"));
    }
  }, [settings, toast, t]);

  const previewPills = useMemo(
    () => buildComposerPillSpecs(SAMPLE_TELEMETRY, values, t("pillLabel")),
    [values, t],
  );

  const ringIcon = useMemo(
    () => ({ svg: buildContextRingSvg(SAMPLE_TELEMETRY.contextPercent) }),
    [],
  );

  const baseDisabled = settings.status !== "ready" || settings.saving;
  const metricDisabled = (key: PillMetricKey) =>
    baseDisabled || !values.showPills || (atCap && !values[key]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: 16, gap: 18, maxWidth: 760 }}
      showsVerticalScrollIndicator
    >
      <SettingsSection title={t("setSectionGeneral")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("setShowPills")}
            hint={t("setShowPillsHint")}
            value={values.showPills}
            onValueChange={(v) => void updatePatch({ showPills: v })}
            disabled={baseDisabled}
          />
          <SettingsSelect
            label={t("setLatencyMetric")}
            hint={t("setLatencyMetricHint")}
            value={values.latencyMetric}
            options={[
              { label: t("setOptTtft"), value: "ttft" },
              { label: t("setOptTurn"), value: "turn" },
            ]}
            onValueChange={(val) => void updatePatch({ latencyMetric: val })}
            disabled={baseDisabled}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("setSectionPills")}>
        <SettingsCard>
          <SettingsRow
            label={t("setPreviewLabel", { selected: String(selectedCount) })}
            hint={t("setPreviewHint")}
          >
            {previewPills.length === 0 ? (
              <Text
                style={{
                  fontSize: 12,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {t("setPreviewOff")}
              </Text>
            ) : (
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: 6,
                  justifyContent: "flex-end",
                }}
              >
                {previewPills.map((pill) => (
                  <View
                    key={pill.slot}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingVertical: 4,
                      paddingHorizontal: 9,
                      borderRadius: 999,
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      maxWidth: 160,
                    }}
                  >
                    {pill.useContextRing ? (
                      <Icon icon={ringIcon} size={13} color={theme.colors.foreground} />
                    ) : (
                      <Icon name={pill.iconName} size={13} color={theme.colors.foregroundMuted} />
                    )}
                    <Text
                      style={{
                        fontFamily: MONO_FONT,
                        fontSize: 12,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                        fontVariant: ["tabular-nums"],
                      }}
                      numberOfLines={1}
                    >
                      {pill.label}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </SettingsRow>

          <SettingsSwitch
            label={t("setShowContextSize")}
            hint={t("setShowContextSizeHint")}
            value={values.showContextSize}
            onValueChange={(v) => toggleMetric("showContextSize", v)}
            disabled={metricDisabled("showContextSize")}
          />
          <SettingsSwitch
            label={t("setShowContextPercent")}
            hint={t("setShowContextPercentHint")}
            value={values.showContextPercent}
            onValueChange={(v) => toggleMetric("showContextPercent", v)}
            disabled={metricDisabled("showContextPercent")}
          />
          <SettingsSwitch
            label={t("setShowSpeed")}
            hint={t("setShowSpeedHint")}
            value={values.showSpeed}
            onValueChange={(v) => toggleMetric("showSpeed", v)}
            disabled={metricDisabled("showSpeed")}
          />
          <SettingsSwitch
            label={t("setShowResponseTime")}
            hint={t("setShowResponseTimeHint")}
            value={values.showResponseTime}
            onValueChange={(v) => toggleMetric("showResponseTime", v)}
            disabled={metricDisabled("showResponseTime")}
          />
          <SettingsSwitch
            label={t("setShowTotalTokens")}
            hint={t("setShowTotalTokensHint")}
            value={values.showTotalTokens}
            onValueChange={(v) => toggleMetric("showTotalTokens", v)}
            disabled={metricDisabled("showTotalTokens")}
          />
          <SettingsSwitch
            label={t("setShowCacheHit")}
            hint={t("setShowCacheHitHint")}
            value={values.showCacheHit}
            onValueChange={(v) => toggleMetric("showCacheHit", v)}
            disabled={metricDisabled("showCacheHit")}
          />
          <SettingsAction
            label={t("setReset")}
            hint={t("setResetHint")}
            actionLabel={t("setResetAction")}
            onPress={() => void handleReset()}
            disabled={baseDisabled}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
