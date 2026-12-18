import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, Text, View, useWindowDimensions, type ViewStyle } from "react-native";
import {
  useTranslation,
  useWorkspaceLayout,
  type PluginAgentPanelProps,
  type PluginButtonContentProps,
  type PluginHostProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import {
  formatContextSummary,
  formatHandoffMarkdown,
  formatMaskedResume,
  formatMaskedValue,
  formatStatusText,
  type SessionContextSnapshot,
  type SessionStatusData,
  type SessionTelemetry,
} from "../shared/status";
import { messages } from "./i18n";
import { SessionTelemetryView } from "./telemetry-ui";
import { SessionContextView, type ContextSectionId } from "./context-ui";
import { useSessionStatus } from "./use-session-status";

type PluginTheme = PluginHostProps["theme"];

export const STATUS_PANEL_ID = "status";

type StatusTab = "telemetry" | "status" | "context";

const UI_FONT = Platform.select({
  web: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  default: undefined,
});

const MONO_FONT = Platform.select({
  web: 'ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", Menlo, Monaco, Consolas, monospace',
  ios: "Menlo",
  default: "monospace",
});

function getTypeScale(theme: PluginTheme) {
  const base = Math.min(14, Math.max(12.5, theme.fontSize?.base ?? 13));
  return {
    title: base + 2,
    section: base,
    label: base - 0.5,
    value: base - 1,
    mono: base - 1,
    chip: base - 1,
  };
}

interface CopyRowProps {
  label: string;
  value: string | null;
  displayValue?: string;
  placeholder?: string;
  mono?: boolean;
  isLast?: boolean;
  compact?: boolean;
  theme: PluginTheme;
  copiedKey: string | null;
  rowKey: string;
  onCopy: (rowKey: string, label: string, value: string) => void;
  multiline?: boolean;
}

function CopyRow({
  label,
  value,
  displayValue,
  placeholder = "—",
  mono = false,
  isLast = false,
  compact = false,
  theme,
  copiedKey,
  rowKey,
  onCopy,
  multiline = false,
}: CopyRowProps) {
  const disabled = !value;
  const shown = value ? (displayValue ?? value) : placeholder;
  const isCopied = copiedKey === rowKey;
  const fs = getTypeScale(theme);

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={() => {
        if (value) onCopy(rowKey, label, value);
      }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: multiline ? "flex-start" : "center",
        gap: compact ? 10 : 12,
        paddingVertical: compact ? 8 : 9,
        paddingHorizontal: compact ? 11 : 12,
        backgroundColor: pressed && !disabled ? theme.colors.surface2 : "transparent",
        borderBottomWidth: isLast ? 0 : 1,
        borderBottomColor: theme.colors.border,
        opacity: disabled ? 0.55 : 1,
      })}
    >
      <Text
        style={{
          width: compact ? 68 : 74,
          flexShrink: 0,
          fontFamily: UI_FONT,
          fontSize: fs.label,
          fontWeight: "500",
          lineHeight: fs.label + 5,
          color: theme.colors.foregroundMuted,
        }}
        numberOfLines={1}
      >
        {label}
      </Text>
      <Text
        selectable
        style={{
          flex: 1,
          minWidth: 0,
          fontFamily: value && mono ? MONO_FONT : UI_FONT,
          fontSize: value && mono ? fs.mono : fs.value,
          lineHeight: (value && mono ? fs.mono : fs.value) + 5,
          fontVariant: mono ? ["tabular-nums"] : undefined,
          color: value ? theme.colors.foreground : theme.colors.foregroundMuted,
        }}
        numberOfLines={multiline ? 3 : 1}
        ellipsizeMode="middle"
      >
        {shown}
      </Text>
      {value ? (
        <View style={{ flexShrink: 0, paddingTop: multiline ? 2 : 0 }}>
          <Icon
            name={isCopied ? "Check" : "Copy"}
            size={13}
            color={isCopied ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
          />
        </View>
      ) : null}
    </Pressable>
  );
}

interface ActionChipProps {
  label?: string;
  accessibilityLabel?: string;
  icon: string;
  primary?: boolean;
  theme: PluginTheme;
  onPress: () => void;
}

function ActionChip({
  label,
  accessibilityLabel,
  icon,
  primary,
  theme,
  onPress,
}: ActionChipProps) {
  const fs = getTypeScale(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label ?? icon}
      onPress={onPress}
      style={({ pressed }) => {
        let backgroundColor = theme.colors.surface1;
        if (primary) backgroundColor = theme.colors.accent;
        else if (pressed) backgroundColor = theme.colors.surface2;
        return {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: label ? 4 : 0,
          paddingVertical: 5,
          paddingHorizontal: label ? 8 : 7,
          borderRadius: 7,
          backgroundColor,
          borderWidth: primary ? 0 : 1,
          borderColor: theme.colors.border,
          opacity: pressed ? 0.85 : 1,
        };
      }}
    >
      <Icon
        name={icon}
        size={13}
        color={primary ? theme.colors.accentForeground : theme.colors.foregroundMuted}
      />
      {label ? (
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            fontWeight: primary ? "600" : "500",
            color: primary ? theme.colors.accentForeground : theme.colors.foreground,
          }}
        >
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

function SectionCard({
  title,
  theme,
  children,
}: {
  title: string;
  theme: PluginTheme;
  children: React.ReactNode;
}) {
  const fs = getTypeScale(theme);
  return (
    <View style={{ gap: 6 }}>
      <Text
        style={{
          fontFamily: UI_FONT,
          fontSize: fs.section,
          fontWeight: "600",
          lineHeight: fs.section + 5,
          color: theme.colors.foreground,
          paddingHorizontal: 2,
        }}
      >
        {title}
      </Text>
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: theme.colors.border,
          overflow: "hidden",
        }}
      >
        {children}
      </View>
    </View>
  );
}

interface RowSpec {
  key: string;
  label: string;
  value: string | null;
  displayValue?: string;
  placeholder?: string;
  mono?: boolean;
  multiline?: boolean;
}

function RowGroup({
  title,
  rows,
  compact,
  theme,
  copiedKey,
  onCopy,
}: {
  title: string;
  rows: RowSpec[];
  compact: boolean;
  theme: PluginTheme;
  copiedKey: string | null;
  onCopy: (rowKey: string, label: string, value: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <SectionCard title={title} theme={theme}>
      {rows.map((row, idx) => (
        <CopyRow
          key={row.key}
          rowKey={row.key}
          label={row.label}
          value={row.value}
          displayValue={row.displayValue}
          placeholder={row.placeholder}
          mono={row.mono}
          multiline={row.multiline}
          compact={compact}
          isLast={idx === rows.length - 1}
          theme={theme}
          copiedKey={copiedKey}
          onCopy={onCopy}
        />
      ))}
    </SectionCard>
  );
}

function DualTabBar({
  activeTab,
  onChange,
  theme,
}: {
  activeTab: StatusTab;
  onChange: (tab: StatusTab) => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);

  const items: Array<{ id: StatusTab; label: string; icon: string }> = [
    { id: "telemetry", label: t("tabTelemetry"), icon: "Activity" },
    { id: "status", label: t("tabStatus"), icon: "Terminal" },
    { id: "context", label: t("tabContext"), icon: "Layers" },
  ];

  return (
    <View
      style={{
        flexDirection: "row",
        padding: 3,
        borderRadius: 9,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        gap: 4,
      }}
    >
      {items.map((item) => {
        const selected = activeTab === item.id;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(item.id)}
            style={({ pressed }) => {
              let backgroundColor = "transparent";
              if (selected) backgroundColor = theme.colors.surface2;
              else if (pressed) backgroundColor = `${theme.colors.surface2}80`;
              return {
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                paddingVertical: 6,
                paddingHorizontal: 10,
                borderRadius: 6,
                backgroundColor,
                borderWidth: selected ? 1 : 0,
                borderColor: selected ? theme.colors.border : "transparent",
              };
            }}
          >
            <Icon
              name={item.icon}
              size={13}
              color={selected ? theme.colors.foreground : theme.colors.foregroundMuted}
            />
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.chip,
                fontWeight: selected ? "600" : "500",
                color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
              }}
              numberOfLines={1}
            >
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Shared status + telemetry content used by both the quick Popover (dual-tab)
 * and the persistent Agent Panel (stacked telemetry + status).
 */
function StatusBody({
  data,
  telemetry,
  context,
  theme,
  compact,
  masked,
  activeTab,
  onChangeTab,
  onToggleMask,
  onRefresh,
  onOpenPanel,
  panelScrollRef,
}: {
  data: SessionStatusData;
  telemetry: SessionTelemetry;
  context: SessionContextSnapshot | null;
  theme: PluginTheme;
  compact: boolean;
  masked: boolean;
  activeTab?: StatusTab;
  onChangeTab?: (tab: StatusTab) => void;
  onToggleMask: () => void;
  onRefresh: () => void;
  onOpenPanel?: () => void;
  panelScrollRef?: { current: ComponentRef<typeof ScrollView> | null };
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { height: windowHeight } = useWindowDimensions();
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const handleContextNavigate = useCallback(() => {
    scrollRef.current?.scrollTo?.({ y: 0, animated: false });
  }, []);
  const effectiveTab = activeTab ?? "telemetry";
  const [contextFocus, setContextFocus] = useState<{
    section: ContextSectionId | null;
    nonce: number;
  } | null>(null);
  const contextSectionYsRef = useRef<Partial<Record<ContextSectionId, number>>>({});
  const contextTopYRef = useRef(0);
  const bodyTopYRef = useRef(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleOpenContextSection = useCallback(
    (section?: ContextSectionId) => {
      contextSectionYsRef.current = {};
      setContextFocus({ section: section ?? null, nonce: Date.now() });
      if (compact && onChangeTab) onChangeTab("context");
    },
    [compact, onChangeTab],
  );

  const handleSectionLayout = useCallback((section: ContextSectionId, y: number) => {
    contextSectionYsRef.current[section] = y;
  }, []);

  const handleClearContextFocus = useCallback(() => {
    setContextFocus(null);
  }, []);

  useEffect(() => {
    if (!contextFocus) return;
    if (compact && effectiveTab !== "context") return;
    const section = contextFocus.section;
    const scrollToTarget = (): boolean => {
      if (section && contextSectionYsRef.current[section] === undefined) return false;
      if (compact) {
        const y = section ? (contextSectionYsRef.current[section] ?? 0) : 0;
        scrollRef.current?.scrollTo?.({ y, animated: true });
        return true;
      }
      const y =
        bodyTopYRef.current +
        contextTopYRef.current +
        (section ? (contextSectionYsRef.current[section] ?? 0) : 0);
      panelScrollRef?.current?.scrollTo?.({ y, animated: true });
      return true;
    };
    if (scrollToTarget()) return;
    const timers = [setTimeout(scrollToTarget, 80), setTimeout(scrollToTarget, 260)];
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [contextFocus, compact, effectiveTab, panelScrollRef]);

  // Keep total popover height well inside Paseo's outer popover frame so the inner
  // ScrollView always owns overflow instead of getting clipped by the host container.
  const popoverScrollMaxHeight = useMemo(() => {
    const safeHeight = Number.isFinite(windowHeight) && windowHeight > 0 ? windowHeight : 800;
    const cap = safeHeight >= 960 ? 390 : 350;
    return Math.max(220, Math.min(cap, Math.floor(safeHeight - 310)));
  }, [windowHeight]);

  const popoverScrollStyle = useMemo<ViewStyle>(
    () =>
      ({
        maxHeight: popoverScrollMaxHeight,
        width: "100%",
        flexGrow: 0,
        flexShrink: 1,
        ...(Platform.OS === "web"
          ? {
              overflowY: "auto",
              overflowX: "hidden",
              overscrollBehavior: "contain",
              WebkitOverflowScrolling: "touch",
            }
          : {}),
      }) as ViewStyle,
    [popoverScrollMaxHeight],
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyItem = useCallback(
    async (rowKey: string, label: string, value: string) => {
      try {
        await copyText(value);
        setCopiedKey(rowKey);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
        toast.show(t("copiedItem", { label }), { variant: "success" });
      } catch {
        toast.error(t("copyFailed"));
      }
    },
    [toast, t],
  );

  const handleCopyAll = useCallback(async () => {
    try {
      await copyText(formatStatusText(data));
      toast.show(t("copiedAll"), { variant: "success" });
    } catch {
      toast.error(t("copyFailed"));
    }
  }, [data, toast, t]);

  const handleCopyHandoff = useCallback(async () => {
    try {
      await copyText(formatHandoffMarkdown(data));
      toast.show(t("copiedHandoff"), { variant: "success" });
    } catch {
      toast.error(t("copyFailed"));
    }
  }, [data, toast, t]);

  const hostSummary = useMemo(() => {
    const pieces = [
      data.hostLabel || null,
      data.hostname && data.hostname !== data.hostLabel ? data.hostname : null,
      data.hostTarget && data.hostTarget !== data.hostLabel ? data.hostTarget : null,
    ].filter(Boolean);
    return pieces.length > 0 ? pieces.join(" · ") : data.hostId || null;
  }, [data.hostLabel, data.hostname, data.hostTarget, data.hostId]);

  const agentSummary = useMemo(() => {
    const pieces = [
      data.provider,
      data.model,
      data.modeId ? `mode:${data.modeId}` : null,
      data.thinkingOptionId ? `think:${data.thinkingOptionId}` : null,
    ].filter(Boolean);
    return pieces.join(" · ");
  }, [data.provider, data.model, data.modeId, data.thinkingOptionId]);

  const contextSummary = useMemo(() => formatContextSummary(data), [data]);
  const multiline = !compact;

  const hostRows: RowSpec[] = useMemo(() => {
    const list: RowSpec[] = [
      { key: "host", label: t("lblHost"), value: hostSummary, mono: false },
    ];
    if (!compact && data.hostname) {
      list.push({ key: "hostname", label: t("lblHostname"), value: data.hostname, mono: true });
    }
    if (!compact && data.hostId) {
      list.push({
        key: "serverId",
        label: t("lblServerId"),
        value: data.hostId,
        displayValue: masked ? formatMaskedValue(data.hostId) : data.hostId,
        mono: true,
      });
    }
    list.push({
      key: "cwd",
      label: t("lblCwd"),
      value: data.cwd,
      mono: true,
      multiline,
    });
    if (data.workspaceDirectory && data.workspaceDirectory !== data.cwd) {
      list.push({
        key: "wsDir",
        label: t("lblWorkspaceDir"),
        value: data.workspaceDirectory,
        mono: true,
        multiline,
      });
    }
    if (
      !compact &&
      data.projectRootPath &&
      data.projectRootPath !== data.cwd &&
      data.projectRootPath !== data.workspaceDirectory
    ) {
      list.push({
        key: "projectRoot",
        label: t("lblProjectRoot"),
        value: data.projectRootPath,
        mono: true,
        multiline,
      });
    }
    if (data.branch) {
      list.push({
        key: "branch",
        label: t("lblBranch"),
        value: data.branch,
        displayValue: data.baseBranch ? `${data.branch} → ${data.baseBranch}` : data.branch,
        mono: true,
      });
    }
    return list;
  }, [compact, data, hostSummary, masked, multiline, t]);

  const idRows: RowSpec[] = useMemo(() => {
    const list: RowSpec[] = [
      {
        key: "paseoId",
        label: t("lblPaseoId"),
        value: data.paseoId,
        displayValue: masked ? formatMaskedValue(data.paseoId) : data.paseoId,
        mono: true,
      },
    ];
    if (!compact && data.workspaceId) {
      list.push({
        key: "workspaceId",
        label: t("lblWorkspaceId"),
        value: data.workspaceId,
        displayValue: masked ? formatMaskedValue(data.workspaceId) : data.workspaceId,
        mono: true,
      });
    }
    list.push({
      key: "cliId",
      label: t("lblCliId"),
      value: data.cliId,
      displayValue: masked ? formatMaskedValue(data.cliId) : (data.cliId ?? undefined),
      placeholder: t("pending"),
      mono: true,
    });
    list.push({
      key: "resume",
      label: t("lblResume"),
      value: data.resumeCommand,
      displayValue: masked
        ? formatMaskedResume(data.resumeCommand)
        : (data.resumeCommand ?? undefined),
      placeholder: t("pending"),
      mono: true,
      multiline,
    });
    return list;
  }, [compact, data, masked, multiline, t]);

  const pathRows: RowSpec[] = useMemo(() => {
    const list: RowSpec[] = [
      {
        key: "transcript",
        label: t("lblTranscript"),
        value: data.transcriptPath,
        placeholder: t("notFound"),
        mono: true,
        multiline,
      },
    ];
    if (data.transcriptDir && data.transcriptDir !== data.transcriptPath) {
      list.push({
        key: "sessionDir",
        label: t("lblSessionDir"),
        value: data.transcriptDir,
        mono: true,
        multiline,
      });
    }
    if (data.paseoAgentRecordPath) {
      list.push({
        key: "paseoRecord",
        label: t("lblPaseoRecord"),
        value: data.paseoAgentRecordPath,
        mono: true,
        multiline,
      });
    }
    return list;
  }, [data, multiline, t]);

  const runtimeRows: RowSpec[] = useMemo(() => {
    const list: RowSpec[] = [
      { key: "agent", label: t("lblAgent"), value: agentSummary, mono: false },
    ];
    if (contextSummary) {
      list.push({ key: "context", label: t("lblContext"), value: contextSummary, mono: true });
    }
    return list;
  }, [agentSummary, contextSummary, t]);

  const statusGroupsContent = (
    <View style={{ gap: compact ? 12 : 16 }}>
      <RowGroup
        title={t("secHost")}
        rows={hostRows}
        compact={compact}
        theme={theme}
        copiedKey={copiedKey}
        onCopy={handleCopyItem}
      />
      <RowGroup
        title={t("secIds")}
        rows={idRows}
        compact={compact}
        theme={theme}
        copiedKey={copiedKey}
        onCopy={handleCopyItem}
      />
      <RowGroup
        title={t("secPaths")}
        rows={pathRows}
        compact={compact}
        theme={theme}
        copiedKey={copiedKey}
        onCopy={handleCopyItem}
      />
      <RowGroup
        title={t("secRuntime")}
        rows={runtimeRows}
        compact={compact}
        theme={theme}
        copiedKey={copiedKey}
        onCopy={handleCopyItem}
      />
    </View>
  );

  const telemetryContent = (
    <SessionTelemetryView
      telemetry={telemetry}
      modelFallback={data.model}
      theme={theme}
      compact={compact}
      onOpenContext={handleOpenContextSection}
    />
  );

  const contextContent = (
    <View
      onLayout={(e) => {
        contextTopYRef.current = e.nativeEvent.layout.y;
      }}
    >
      <SessionContextView
        context={context}
        theme={theme}
        compact={compact}
        onNavigate={handleContextNavigate}
        focusSection={contextFocus?.section ?? null}
        onSectionLayout={handleSectionLayout}
        onClearFocus={handleClearContextFocus}
      />
    </View>
  );

  const maskLabel = masked ? t("showFull") : t("showMasked");
  const maskChipLabel = compact ? undefined : maskLabel;
  const popoverTabContent = () => {
    if (effectiveTab === "telemetry") return telemetryContent;
    if (effectiveTab === "context") return contextContent;
    return statusGroupsContent;
  };

  return (
    <View
      onLayout={(e) => {
        bodyTopYRef.current = e.nativeEvent.layout.y;
      }}
      style={{ gap: compact ? 10 : 14, width: "100%" }}
    >
      {/* Action Bar (pinned above scroll area in Popover) */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 7,
          paddingBottom: compact ? 8 : 4,
          borderBottomWidth: compact ? 1 : 0,
          borderBottomColor: theme.colors.border,
        }}
      >
        <ActionChip
          label={t("copyAll")}
          icon="Copy"
          primary
          theme={theme}
          onPress={handleCopyAll}
        />
        <ActionChip
          label={t("copyHandoff")}
          icon="Share2"
          theme={theme}
          onPress={handleCopyHandoff}
        />
        {onOpenPanel ? (
          <ActionChip
            label={t("openPanel")}
            icon="PanelRightOpen"
            theme={theme}
            onPress={onOpenPanel}
          />
        ) : null}
        <ActionChip
          label={maskChipLabel}
          accessibilityLabel={maskLabel}
          icon={masked ? "Eye" : "EyeOff"}
          theme={theme}
          onPress={onToggleMask}
        />
        <ActionChip
          label={compact ? undefined : t("refresh")}
          accessibilityLabel={t("refresh")}
          icon="RefreshCw"
          theme={theme}
          onPress={onRefresh}
        />
      </View>

      {/* Dual Tab Switcher in Popover mode */}
      {compact && onChangeTab ? (
        <DualTabBar activeTab={effectiveTab} onChange={onChangeTab} theme={theme} />
      ) : null}

      {compact ? (
        <ScrollView
          ref={scrollRef}
          key={effectiveTab}
          style={popoverScrollStyle}
          contentContainerStyle={{ paddingRight: 8, paddingBottom: 8, flexGrow: 0 }}
          showsVerticalScrollIndicator
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          {popoverTabContent()}
        </ScrollView>
      ) : (
        <View style={{ gap: 16 }}>
          {telemetryContent}
          {statusGroupsContent}
          {contextContent}
        </View>
      )}
    </View>
  );
}

/**
 * Quick Popover opened from any of the companion Composer Pill buttons.
 */
export function SessionStatusPopover(props: PluginButtonContentProps) {
  const agentId = props.context === "agent" ? props.agentId : "";
  const { workspaceId, host, theme, layout, close } = props;
  const workspaceLayout = useWorkspaceLayout(workspaceId);

  const [masked, setMasked] = useState(true);
  const [activeTab, setActiveTab] = useState<StatusTab>("telemetry");

  const { data, telemetry, context, refresh } = useSessionStatus({
    agentId,
    workspaceId,
    host,
  });

  const handleChangeTab = useCallback((tab: StatusTab) => {
    setActiveTab(tab);
  }, []);

  const handleOpenPanel = useCallback(() => {
    if (!agentId) return;
    try {
      workspaceLayout.open(
        { panelId: STATUS_PANEL_ID, params: { agentId } },
        { placement: { type: "explorer" } },
      );
      close();
    } catch {
      try {
        workspaceLayout.open(
          { panelId: STATUS_PANEL_ID, params: { agentId } },
          { placement: { type: "focused" } },
        );
        close();
      } catch {
        // Ignore if layout unavailable
      }
    }
  }, [workspaceLayout, agentId, close]);

  return (
    <View
      style={{
        width: layout.compact ? "100%" : 460,
        maxWidth: "100%",
        padding: 14,
      }}
    >
      <StatusBody
        data={data}
        telemetry={telemetry}
        context={context}
        theme={theme}
        compact
        masked={masked}
        activeTab={activeTab}
        onChangeTab={handleChangeTab}
        onToggleMask={() => setMasked((v) => !v)}
        onRefresh={refresh}
        onOpenPanel={handleOpenPanel}
      />
    </View>
  );
}

/**
 * Persistent Agent Panel showing both Telemetry and Status & Paths,
 * retaining the latest snapshot in tab.state safely.
 */
export function SessionStatusPanel(props: PluginAgentPanelProps) {
  const { params, workspaceId, host, theme, layout, tab } = props;
  const agentId = params.agentId;
  const { t } = useTranslation(messages);
  const [masked, setMasked] = useState(false);
  const fs = getTypeScale(theme);
  const panelScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);

  const initialCache = useMemo(() => {
    const raw = tab.state as
      | { snapshot?: SessionStatusData; telemetry?: SessionTelemetry }
      | undefined;
    const snapshot =
      raw?.snapshot && raw.snapshot.paseoId === agentId ? raw.snapshot : null;
    const telemetry = snapshot && raw?.telemetry ? raw.telemetry : null;
    return { snapshot, telemetry };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  const { data, telemetry, context, refresh } = useSessionStatus({
    agentId,
    workspaceId,
    host,
    initialData: initialCache.snapshot,
    initialTelemetry: initialCache.telemetry,
  });

  const { setState, setTitle } = tab;
  const lastSavedJsonRef = useRef<string>(
    initialCache.snapshot
      ? JSON.stringify({
          snapshot: initialCache.snapshot,
          telemetry: initialCache.telemetry
            ? { ...initialCache.telemetry, updatedAtMs: 0 }
            : null,
        })
      : "",
  );
  const lastTitleRef = useRef<string>("");

  // Persist snapshot + telemetry only when meaningful fields actually change
  useEffect(() => {
    if (!data.paseoId) return;
    const normalized = {
      snapshot: data,
      telemetry: telemetry.source === "none" ? null : { ...telemetry, updatedAtMs: 0 },
    };
    const serialized = JSON.stringify(normalized);
    if (serialized === lastSavedJsonRef.current) return;
    lastSavedJsonRef.current = serialized;
    setState(normalized as unknown as Parameters<typeof setState>[0]);
  }, [data, telemetry, setState]);

  useEffect(() => {
    const suffix = data.hostLabel ? ` · ${data.hostLabel}` : "";
    const nextTitle = `${t("panelTitle")}${suffix}`;
    if (nextTitle === lastTitleRef.current) return;
    lastTitleRef.current = nextTitle;
    setTitle(nextTitle);
  }, [data.hostLabel, setTitle, t]);

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <ScrollView
        ref={panelScrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: layout.compact ? 14 : 16,
          gap: 12,
        }}
        showsVerticalScrollIndicator
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <View style={{ flex: 1, gap: 3 }}>
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.title,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
              numberOfLines={1}
            >
              {data.title || t("panelTitle")}
            </Text>
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.label,
                color: theme.colors.foregroundMuted,
              }}
              numberOfLines={1}
            >
              {data.hostLabel || data.hostname || data.hostId} · {data.provider}
              {data.status ? ` · ${data.status}` : ""}
            </Text>
          </View>
        </View>

        <StatusBody
          data={data}
          telemetry={telemetry}
          context={context}
          theme={theme}
          compact={false}
          masked={masked}
          onToggleMask={() => setMasked((v) => !v)}
          onRefresh={refresh}
          panelScrollRef={panelScrollRef}
        />
      </ScrollView>
    </View>
  );
}
