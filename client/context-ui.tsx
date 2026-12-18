import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import type {
  LoadedExtraTool,
  LoadedInstruction,
  LoadedMcpServer,
  LoadedScope,
  LoadedSkill,
  SessionContextSnapshot,
} from "../shared/status";
import { messages } from "./i18n";

type PluginTheme = PluginHostProps["theme"];

export type ContextSectionId =
  | "instructions"
  | "memory"
  | "mcp"
  | "skills"
  | "extraTools";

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
    section: base,
    label: base - 0.5,
    value: base - 1,
    mono: base - 1,
    chip: base - 1,
  };
}

function Section({
  title,
  count,
  theme,
  highlighted = false,
  children,
}: {
  title: string;
  count: number;
  theme: PluginTheme;
  highlighted?: boolean;
  children: React.ReactNode;
}) {
  const fs = getTypeScale(theme);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.section,
            fontWeight: "600",
            color: highlighted ? "#3b82f6" : theme.colors.foreground,
          }}
        >
          {title}
        </Text>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {count}
        </Text>
      </View>
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderRadius: 9,
          borderWidth: highlighted ? 2 : 1,
          borderColor: highlighted ? "#3b82f6" : theme.colors.border,
          overflow: "hidden",
        }}
      >
        {children}
      </View>
    </View>
  );
}

function EmptyRow({ text, theme }: { text: string; theme: PluginTheme }) {
  const fs = getTypeScale(theme);
  return (
    <Text
      style={{
        padding: 10,
        fontFamily: UI_FONT,
        fontSize: fs.value,
        color: theme.colors.foregroundMuted,
      }}
    >
      {text}
    </Text>
  );
}

function StatusBadge({
  status,
  theme,
}: {
  status: LoadedMcpServer["status"];
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  const labelMap: Record<string, string> = {
    pending: t("ctxPending"),
    needs_auth: t("ctxNeedsAuth"),
    failed: t("ctxFailed"),
    loaded: t("ctxLoaded"),
  };
  const label = labelMap[status] ?? t("ctxLoaded");
  let tone = "#d29922";
  if (status === "loaded") tone = theme.colors.foregroundMuted;
  else if (status === "failed") tone = "#e5534b";
  return (
    <Text
      style={{
        fontFamily: UI_FONT,
        fontSize: fs.chip,
        color: tone,
      }}
    >
      {label}
    </Text>
  );
}

function ScopeBadge({ scope, theme }: { scope: LoadedScope; theme: PluginTheme }) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  let label = t("scopeUnknown");
  let color = theme.colors.foregroundMuted;
  if (scope === "project") {
    label = t("scopeProject");
    color = "#58a6ff";
  } else if (scope === "global") {
    label = t("scopeGlobal");
  } else if (scope === "builtin") {
    label = t("scopeBuiltin");
    color = "#a371f7";
  } else if (scope === "memory") {
    label = t("scopeMemory");
    color = "#3fb950";
  } else if (scope === "managed") {
    label = t("scopeManaged");
    color = "#3fb950";
  }
  return (
    <Text
      style={{
        fontFamily: UI_FONT,
        fontSize: fs.chip,
        fontWeight: "600",
        color,
      }}
    >
      {label}
    </Text>
  );
}

function RowShell({
  onPress,
  isLast,
  theme,
  children,
}: {
  onPress: () => void;
  isLast: boolean;
  theme: PluginTheme;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderBottomWidth: isLast ? 0 : 1,
        borderBottomColor: theme.colors.border,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        gap: 3,
      })}
    >
      {children}
    </Pressable>
  );
}

function DetailBack({
  label,
  onBack,
  theme,
}: {
  label: string;
  onBack: () => void;
  theme: PluginTheme;
}) {
  const fs = getTypeScale(theme);
  return (
    <Pressable
      onPress={onBack}
      hitSlop={8}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
      })}
    >
      <Text
        style={{
          fontFamily: UI_FONT,
          fontSize: fs.chip,
          fontWeight: "600",
          color: theme.colors.foreground,
        }}
      >
        ‹ {label}
      </Text>
    </Pressable>
  );
}

function McpServerRow({
  server,
  theme,
  onOpen,
}: {
  server: LoadedMcpServer;
  theme: PluginTheme;
  onOpen: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <RowShell onPress={onOpen} isLast={false} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            flex: 1,
            fontFamily: MONO_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
          numberOfLines={1}
        >
          {server.name}
        </Text>
        <ScopeBadge scope={server.scope} theme={theme} />
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxViewDetail")} ›
        </Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 2 }}>
        <StatusBadge status={server.status} theme={theme} />
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxTools", { count: server.tools.length })}
        </Text>
      </View>
    </RowShell>
  );
}

function SkillRow({
  skill,
  theme,
  onOpen,
}: {
  skill: LoadedSkill;
  theme: PluginTheme;
  onOpen: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <RowShell onPress={onOpen} isLast={false} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            flex: 1,
            fontFamily: MONO_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
          numberOfLines={1}
        >
          {skill.name}
        </Text>
        <ScopeBadge scope={skill.scope} theme={theme} />
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxViewDetail")} ›
        </Text>
      </View>
      {skill.description ? (
        <Text
          numberOfLines={2}
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {skill.description}
        </Text>
      ) : null}
    </RowShell>
  );
}

function DetailSection({
  label,
  children,
  theme,
}: {
  label: string;
  children: React.ReactNode;
  theme: PluginTheme;
}) {
  const fs = getTypeScale(theme);
  return (
    <View style={{ gap: 4 }}>
      <Text
        style={{
          fontFamily: UI_FONT,
          fontSize: fs.chip,
          fontWeight: "600",
          color: theme.colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
      {children}
    </View>
  );
}

function McpDetail({
  server,
  theme,
  onBack,
}: {
  server: LoadedMcpServer;
  theme: PluginTheme;
  onBack: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <View style={{ gap: 12 }}>
      <DetailBack label={t("ctxBack")} onBack={onBack} theme={theme} />
      <View style={{ gap: 4 }}>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxMcpDetail")}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            selectable
            style={{
              flex: 1,
              fontFamily: MONO_FONT,
              fontSize: fs.value,
              fontWeight: "600",
              color: theme.colors.foreground,
            }}
          >
            {server.name}
          </Text>
          <StatusBadge status={server.status} theme={theme} />
          <ScopeBadge scope={server.scope} theme={theme} />
          <Text
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              color: theme.colors.foregroundMuted,
            }}
          >
            {t("ctxTools", { count: server.tools.length })}
          </Text>
        </View>
      </View>

      {server.source ? (
        <DetailSection label={t("ctxSource")} theme={theme}>
          <Text
            selectable
            style={{
              fontFamily: MONO_FONT,
              fontSize: fs.mono,
              color: theme.colors.foreground,
            }}
          >
            {server.source}
          </Text>
        </DetailSection>
      ) : null}

      {server.instructions ? (
        <DetailSection label={t("ctxInstructions")} theme={theme}>
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Text
              selectable
              style={{
                fontFamily: MONO_FONT,
                fontSize: fs.mono,
                lineHeight: fs.mono + 4,
                color: theme.colors.foreground,
              }}
            >
              {server.instructions}
            </Text>
          </View>
        </DetailSection>
      ) : null}

      <DetailSection label={t("ctxTools", { count: server.tools.length })} theme={theme}>
        {server.tools.length > 0 ? (
          <View
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              overflow: "hidden",
            }}
          >
            {server.tools.map((tool, toolIdx) => (
              <View
                key={`${tool.name}:${toolIdx}`}
                style={{
                  gap: 2,
                  paddingHorizontal: 9,
                  paddingVertical: 7,
                  borderBottomWidth: toolIdx === server.tools.length - 1 ? 0 : 1,
                  borderBottomColor: theme.colors.border,
                }}
              >
                <Text
                  selectable
                  style={{
                    fontFamily: MONO_FONT,
                    fontSize: fs.mono,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tool.name}
                </Text>
                {tool.description ? (
                  <Text
                    selectable
                    style={{
                      fontFamily: UI_FONT,
                      fontSize: fs.chip,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tool.description}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : (
          <Text
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              color: theme.colors.foregroundMuted,
            }}
          >
            {t("ctxToolCountNone")}
          </Text>
        )}
      </DetailSection>
    </View>
  );
}

function SkillDetail({
  skill,
  theme,
  onBack,
}: {
  skill: LoadedSkill;
  theme: PluginTheme;
  onBack: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  let unavailable = t("ctxSkillUnavailable");
  if (skill.contentStatus === "missing_path") unavailable = t("ctxSkillMissingPath");
  else if (skill.contentStatus === "not_found") unavailable = t("ctxSkillNotFound");
  else if (skill.contentStatus === "too_large") unavailable = t("ctxSkillTooLarge");
  else if (skill.contentStatus === "read_error") unavailable = t("ctxSkillReadError");

  return (
    <View style={{ gap: 12 }}>
      <DetailBack label={t("ctxBack")} onBack={onBack} theme={theme} />
      <View style={{ gap: 4 }}>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxSkillDetail")}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            selectable
            style={{
              flex: 1,
              fontFamily: MONO_FONT,
              fontSize: fs.value,
              fontWeight: "600",
              color: theme.colors.foreground,
            }}
          >
            {skill.name}
          </Text>
          <Text
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              color:
                skill.contentStatus === "loaded"
                  ? theme.colors.foregroundMuted
                  : "#d29922",
            }}
          >
            {skill.contentStatus === "loaded" ? t("ctxLoaded") : t("ctxUnavailable")}
          </Text>
          <ScopeBadge scope={skill.scope} theme={theme} />
        </View>
      </View>

      {skill.description ? (
        <DetailSection label={t("ctxInstructions")} theme={theme}>
          <Text
            selectable
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              lineHeight: fs.chip + 4,
              color: theme.colors.foreground,
            }}
          >
            {skill.description}
          </Text>
        </DetailSection>
      ) : null}

      {skill.location ? (
        <DetailSection label={t("ctxSource")} theme={theme}>
          <Text
            selectable
            style={{
              fontFamily: MONO_FONT,
              fontSize: fs.mono,
              color: theme.colors.foreground,
            }}
          >
            {skill.location}
          </Text>
        </DetailSection>
      ) : null}

      {skill.content ? (
        <View
          style={{
            padding: 9,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 6,
          }}
        >
          <Text
            selectable
            style={{
              fontFamily: MONO_FONT,
              fontSize: fs.mono,
              lineHeight: fs.mono + 4,
              color: theme.colors.foreground,
            }}
          >
            {skill.content}
          </Text>
          {skill.truncated ? (
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.chip,
                color: "#d29922",
              }}
            >
              {t("ctxTruncated")}
            </Text>
          ) : null}
        </View>
      ) : (
        <Text
          selectable
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {unavailable}
        </Text>
      )}
    </View>
  );
}

function InstructionRow({
  instruction,
  theme,
  onOpen,
}: {
  instruction: LoadedInstruction;
  theme: PluginTheme;
  onOpen: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <RowShell onPress={onOpen} isLast={false} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            flex: 1,
            fontFamily: MONO_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
          numberOfLines={1}
        >
          {instruction.name}
        </Text>
        <ScopeBadge scope={instruction.scope} theme={theme} />
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxViewDetail")} ›
        </Text>
      </View>
      {instruction.path ? (
        <Text
          numberOfLines={1}
          style={{
            fontFamily: MONO_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {instruction.path}
        </Text>
      ) : null}
    </RowShell>
  );
}

function InstructionDetail({
  instruction,
  theme,
  onBack,
  label,
}: {
  instruction: LoadedInstruction;
  theme: PluginTheme;
  onBack: () => void;
  label?: string;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <View style={{ gap: 12 }}>
      <DetailBack label={t("ctxBack")} onBack={onBack} theme={theme} />
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              color: theme.colors.foregroundMuted,
            }}
          >
            {label ?? t("ctxInstructionDetail")}
          </Text>
          <ScopeBadge scope={instruction.scope} theme={theme} />
        </View>
        <Text
          selectable
          style={{
            fontFamily: MONO_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
        >
          {instruction.name}
        </Text>
      </View>

      {instruction.path ? (
        <DetailSection label={t("ctxSource")} theme={theme}>
          <Text
            selectable
            style={{
              fontFamily: MONO_FONT,
              fontSize: fs.mono,
              color: theme.colors.foreground,
            }}
          >
            {instruction.path}
          </Text>
        </DetailSection>
      ) : null}

      {instruction.content ? (
        <View
          style={{
            padding: 9,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 6,
          }}
        >
          <Text
            selectable
            style={{
              fontFamily: MONO_FONT,
              fontSize: fs.mono,
              lineHeight: fs.mono + 4,
              color: theme.colors.foreground,
            }}
          >
            {instruction.content}
          </Text>
          {instruction.truncated ? (
            <Text
              style={{
                fontFamily: UI_FONT,
                fontSize: fs.chip,
                color: "#d29922",
              }}
            >
              {t("ctxTruncated")}
            </Text>
          ) : null}
        </View>
      ) : (
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxInstructionUnavailable")}
        </Text>
      )}
    </View>
  );
}

function ToolRow({
  tool,
  theme,
  onOpen,
}: {
  tool: LoadedExtraTool;
  theme: PluginTheme;
  onOpen: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <RowShell onPress={onOpen} isLast={false} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            flex: 1,
            fontFamily: MONO_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
          numberOfLines={1}
        >
          {tool.name}
        </Text>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxViewDetail")} ›
        </Text>
      </View>
      {tool.description ? (
        <Text
          numberOfLines={2}
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {tool.description}
        </Text>
      ) : null}
    </RowShell>
  );
}

function ToolDetail({
  tool,
  theme,
  onBack,
}: {
  tool: LoadedExtraTool;
  theme: PluginTheme;
  onBack: () => void;
}) {
  const { t } = useTranslation(messages);
  const fs = getTypeScale(theme);
  return (
    <View style={{ gap: 12 }}>
      <DetailBack label={t("ctxBack")} onBack={onBack} theme={theme} />
      <View style={{ gap: 4 }}>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxToolDetail")}
        </Text>
        <Text
          selectable
          style={{
            fontFamily: MONO_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
        >
          {tool.name}
        </Text>
      </View>
      <View
        style={{
          padding: 9,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <Text
          selectable
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            lineHeight: fs.chip + 4,
            color: tool.description
              ? theme.colors.foreground
              : theme.colors.foregroundMuted,
          }}
        >
          {tool.description ?? t("ctxNoDescription")}
        </Text>
      </View>
    </View>
  );
}

export function SessionContextView({
  context,
  theme,
  compact,
  onNavigate,
  focusSection = null,
  onSectionLayout,
  onClearFocus,
}: {
  context: SessionContextSnapshot | null;
  theme: PluginTheme;
  compact: boolean;
  onNavigate?: () => void;
  focusSection?: ContextSectionId | null;
  onSectionLayout?: (section: ContextSectionId, y: number) => void;
  onClearFocus?: () => void;
}) {
  const { t } = useTranslation(messages);
  const [selected, setSelected] = useState<{
    kind: "mcp" | "skill" | "instruction" | "memory" | "tool";
    index: number;
  } | null>(null);
  const fs = getTypeScale(theme);

  if (!context || context.source === "none") {
    return (
      <View style={{ gap: compact ? 12 : 16 }}>
        <View
          style={{
            padding: 12,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 4,
          }}
        >
          <Text
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.value,
              fontWeight: "600",
              color: theme.colors.foreground,
            }}
          >
            {t("contextNoData")}
          </Text>
          <Text
            style={{
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              color: theme.colors.foregroundMuted,
            }}
          >
            {context?.note ?? t("ctxNoDataHint")}
          </Text>
        </View>
      </View>
    );
  }

  const selectedServer =
    selected?.kind === "mcp" ? (context.mcpServers[selected.index] ?? null) : null;
  const selectedSkill =
    selected?.kind === "skill" ? (context.skills[selected.index] ?? null) : null;
  const selectedInstruction =
    selected?.kind === "instruction" ? (context.instructions[selected.index] ?? null) : null;
  const memories = context.memories ?? [];
  const extraTools = context.extraTools ?? [];
  const selectedMemory =
    selected?.kind === "memory" ? (memories[selected.index] ?? null) : null;
  const selectedTool =
    selected?.kind === "tool" ? (extraTools[selected.index] ?? null) : null;

  if (selectedServer) {
    return (
      <McpDetail
        server={selectedServer}
        theme={theme}
        onBack={() => {
          onNavigate?.();
          setSelected(null);
        }}
      />
    );
  }

  if (selectedSkill) {
    return (
      <SkillDetail
        skill={selectedSkill}
        theme={theme}
        onBack={() => {
          onNavigate?.();
          setSelected(null);
        }}
      />
    );
  }

  if (selectedInstruction) {
    return (
      <InstructionDetail
        instruction={selectedInstruction}
        theme={theme}
        onBack={() => {
          onNavigate?.();
          setSelected(null);
        }}
      />
    );
  }

  if (selectedMemory) {
    return (
      <InstructionDetail
        instruction={selectedMemory}
        label={t("ctxMemoryDetail")}
        theme={theme}
        onBack={() => {
          onNavigate?.();
          setSelected(null);
        }}
      />
    );
  }

  if (selectedTool) {
    return (
      <ToolDetail
        tool={selectedTool}
        theme={theme}
        onBack={() => {
          onNavigate?.();
          setSelected(null);
        }}
      />
    );
  }

  const snapshotTime = new Date(context.snapshotAtMs).toLocaleTimeString();
  const openDetail = (
    kind: "mcp" | "skill" | "instruction" | "memory" | "tool",
    index: number,
  ) => {
    onNavigate?.();
    setSelected({ kind, index });
  };

  return (
    <View style={{ gap: compact ? 12 : 16 }}>
      <View style={{ gap: 2, paddingHorizontal: 2 }}>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.value,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
        >
          {t("ctxSummary", {
            provider: context.provider,
            mcp: context.mcpServers.length,
            skills: context.skills.length,
            instructions: context.instructions.length,
          })}
        </Text>
        <Text
          style={{
            fontFamily: UI_FONT,
            fontSize: fs.chip,
            color: theme.colors.foregroundMuted,
          }}
        >
          {t("ctxSnapshotAt", { time: snapshotTime })}
        </Text>
      </View>

      {focusSection ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 9,
            paddingVertical: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "#3b82f6",
            backgroundColor: "#3b82f61A",
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: "#3b82f6",
            }}
          />
          <Text
            style={{
              flex: 1,
              fontFamily: UI_FONT,
              fontSize: fs.chip,
              color: theme.colors.foreground,
            }}
          >
            {t("ctxFocusBanner")}
          </Text>
          {onClearFocus ? (
            <Pressable
              accessibilityRole="button"
              onPress={onClearFocus}
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <Text
                style={{
                  fontFamily: UI_FONT,
                  fontSize: fs.chip,
                  fontWeight: "500",
                  color: "#3b82f6",
                }}
              >
                {t("ctxShowAll")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View onLayout={(e) => onSectionLayout?.("instructions", e.nativeEvent.layout.y)}>
        <Section
          title={t("ctxProjectInstructions")}
          count={context.instructions.length}
          theme={theme}
          highlighted={focusSection === "instructions"}
        >
          {context.instructions.length === 0 ? (
            <EmptyRow text={t("ctxNoInstructions")} theme={theme} />
          ) : (
            context.instructions.map((instruction, idx) => (
              <InstructionRow
                key={`${instruction.path ?? instruction.name}:${idx}`}
                instruction={instruction}
                theme={theme}
                onOpen={() => openDetail("instruction", idx)}
              />
            ))
          )}
        </Section>
      </View>

      <View onLayout={(e) => onSectionLayout?.("memory", e.nativeEvent.layout.y)}>
        <Section
          title={t("ctxMemories")}
          count={memories.length}
          theme={theme}
          highlighted={focusSection === "memory"}
        >
          {memories.length === 0 ? (
            <EmptyRow text={t("ctxNoMemories")} theme={theme} />
          ) : (
            memories.map((memory, idx) => (
              <InstructionRow
                key={`${memory.path ?? memory.name}:${idx}`}
                instruction={memory}
                theme={theme}
                onOpen={() => openDetail("memory", idx)}
              />
            ))
          )}
        </Section>
      </View>

      <View onLayout={(e) => onSectionLayout?.("mcp", e.nativeEvent.layout.y)}>
        <Section
          title={t("ctxMcp")}
          count={context.mcpServers.length}
          theme={theme}
          highlighted={focusSection === "mcp"}
        >
          {context.mcpServers.length === 0 ? (
            <EmptyRow text={t("ctxNoMcp")} theme={theme} />
          ) : (
            context.mcpServers.map((server, idx) => (
              <McpServerRow
                key={`${server.name}:${idx}`}
                server={server}
                theme={theme}
                onOpen={() => openDetail("mcp", idx)}
              />
            ))
          )}
        </Section>
      </View>

      <View onLayout={(e) => onSectionLayout?.("skills", e.nativeEvent.layout.y)}>
        <Section
          title={t("ctxSkills")}
          count={context.skills.length}
          theme={theme}
          highlighted={focusSection === "skills"}
        >
          {context.skills.length === 0 ? (
            <EmptyRow text={t("ctxNoSkills")} theme={theme} />
          ) : (
            context.skills.map((skill, idx) => (
              <SkillRow
                key={`${skill.name}:${idx}`}
                skill={skill}
                theme={theme}
                onOpen={() => openDetail("skill", idx)}
              />
            ))
          )}
        </Section>
      </View>

      <View onLayout={(e) => onSectionLayout?.("extraTools", e.nativeEvent.layout.y)}>
        <Section
          title={t("ctxExtraTools")}
          count={extraTools.length}
          theme={theme}
          highlighted={focusSection === "extraTools"}
        >
          {extraTools.length === 0 ? (
            <EmptyRow text={t("ctxNoExtraTools")} theme={theme} />
          ) : (
            extraTools.map((tool, idx) => (
              <ToolRow
                key={`${tool.name}:${idx}`}
                tool={tool}
                theme={theme}
                onOpen={() => openDetail("tool", idx)}
              />
            ))
          )}
        </Section>
      </View>
    </View>
  );
}
