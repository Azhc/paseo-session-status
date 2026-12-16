import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_PILL_METRICS = 4;
export const MAX_METRICS_PER_PILL = 2;
export const MAX_PILLS = 2;

export const PILL_METRIC_KEYS = [
  "showContextSize",
  "showContextPercent",
  "showSpeed",
  "showResponseTime",
  "showTotalTokens",
  "showCacheHit",
] as const;

export type PillMetricKey = (typeof PILL_METRIC_KEYS)[number];

export const SessionStatusPreferencesSchema = z.object({
  showPills: z.boolean().default(true),
  latencyMetric: z.enum(["ttft", "turn"]).default("ttft"),
  showContextSize: z.boolean().default(true),
  showContextPercent: z.boolean().default(true),
  showSpeed: z.boolean().default(true),
  showResponseTime: z.boolean().default(true),
  showTotalTokens: z.boolean().default(false),
  showCacheHit: z.boolean().default(false),
});

export type SessionStatusPreferences = z.infer<typeof SessionStatusPreferencesSchema>;

export const DEFAULT_PREFERENCES: SessionStatusPreferences = {
  showPills: true,
  latencyMetric: "ttft",
  showContextSize: true,
  showContextPercent: true,
  showSpeed: true,
  showResponseTime: true,
  showTotalTokens: false,
  showCacheHit: false,
};

export const sessionStatusSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 2,
  schema: SessionStatusPreferencesSchema,
  migrate(values) {
    return enforceMetricCap(SessionStatusPreferencesSchema.parse(values ?? {}));
  },
});

export function countEnabledMetrics(prefs: SessionStatusPreferences): number {
  let count = 0;
  for (const key of PILL_METRIC_KEYS) {
    if (prefs[key]) count += 1;
  }
  return count;
}

/**
 * Enforces the hard cap of at most 4 enabled pill metrics (max 2 pills x 2 metrics).
 */
export function enforceMetricCap(prefs: SessionStatusPreferences): SessionStatusPreferences {
  const next = { ...prefs };
  let kept = 0;
  for (const key of PILL_METRIC_KEYS) {
    if (next[key]) {
      if (kept < MAX_PILL_METRICS) {
        kept += 1;
      } else {
        next[key] = false;
      }
    }
  }
  return next;
}

export function normalizePreferences(raw: unknown): SessionStatusPreferences {
  const parsed = SessionStatusPreferencesSchema.safeParse(raw ?? {});
  return parsed.success ? enforceMetricCap(parsed.data) : { ...DEFAULT_PREFERENCES };
}

/**
 * Generates a compact, self-contained SVG radial ring icon showing context window utilization.
 */
export function buildContextRingSvg(percent: number | null): string {
  const clamped =
    typeof percent === "number" && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, percent))
      : 0;
  const r = 6.2;
  const c = 2 * Math.PI * r;
  const filled = clamped > 0 ? Math.max(c * 0.06, (c * clamped) / 100) : 0;
  const strokeColor =
    clamped >= 90
      ? "#ef4444"
      : clamped >= 70
        ? "#f59e0b"
        : clamped > 0
          ? "#3b82f6"
          : "currentColor";
  const dashAttr =
    filled > 0
      ? `stroke-dasharray="${filled.toFixed(2)} ${c.toFixed(2)}"`
      : 'stroke-dasharray="0 100"';

  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none">' +
    `<circle cx="8" cy="8" r="${r}" stroke="currentColor" stroke-opacity="0.26" stroke-width="2" />` +
    (filled > 0
      ? `<circle cx="8" cy="8" r="${r}" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" ${dashAttr} transform="rotate(-90 8 8)" />`
      : "") +
    "</svg>"
  );
}
