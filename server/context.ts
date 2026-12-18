import type { RpcInput } from "@getpaseo/plugin";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import {
  emptySessionContext,
  readSessionContextRpc,
  type LoadedMcpServer,
  type LoadedMcpTool,
  type LoadedExtraTool,
  type LoadedSkill,
  type LoadedInstruction,
  type LoadedScope,
  type SessionContextSnapshot,
} from "../shared/status";
import { isInsideBase, isSafeSingleSegmentId, resolveProviderTranscript } from "./status";
import { resolveAntigravityDbPath } from "./telemetry";

const MAX_JSONL_BYTES = 512 * 1024 * 1024;
const MAX_SKILL_BYTES = 64 * 1024;
const MAX_MCP_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_MCP_INSTRUCTIONS = 4_000;
const MAX_TOOL_DESCRIPTION = 600;
const CONTEXT_CACHE_TTL_MS = 2_000;
const MAX_CACHE_ENTRIES = 32;

interface ContextCacheEntry {
  atMs: number;
  data: SessionContextSnapshot;
}

const contextCache = new Map<string, ContextCacheEntry>();

function cacheGet(key: string): SessionContextSnapshot | null {
  const hit = contextCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.atMs > CONTEXT_CACHE_TTL_MS) {
    contextCache.delete(key);
    return null;
  }
  return hit.data;
}

function cacheSet(key: string, data: SessionContextSnapshot): void {
  if (contextCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = contextCache.keys().next().value;
    if (oldest !== undefined) contextCache.delete(oldest);
  }
  contextCache.set(key, { atMs: Date.now(), data });
}

async function safeLstatRegular(
  target: string,
): Promise<{ mtimeMs: number; size: number } | null> {
  try {
    const st = await fs.lstat(target);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

async function forEachJsonlLine(
  filePath: string,
  onObject: (obj: Record<string, unknown>) => void,
): Promise<boolean> {
  const st = await safeLstatRegular(filePath);
  if (!st || st.size === 0 || st.size > MAX_JSONL_BYTES) return false;

  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== "{") continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          onObject(parsed as Record<string, unknown>);
        }
      } catch {
        // Skip malformed partial lines
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    rl.close();
    stream.destroy();
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function clip(value: string | null, max: number): string | null {
  if (!value) return null;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractXmlTag(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decodeXml(m[1].trim()) : null;
}

// ---------------------------------------------------------------------------
// Safe skill file reader
// ---------------------------------------------------------------------------

interface SkillFileResult {
  content: string | null;
  contentStatus: LoadedSkill["contentStatus"];
  truncated: boolean;
  description: string | null;
}

function stripYamlQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractFrontmatterDescription(content: string | null): string | null {
  if (!content || !content.startsWith("---")) return null;
  const end = content.indexOf("\n---", 3);
  if (end < 0) return null;
  const frontmatter = content.slice(3, end);
  const lines = frontmatter.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^description:\s*(.*)$/);
    if (!m) continue;
    let value = stripYamlQuotes(m[1]);
    if (!value || /^[>|][+-]?$/.test(value)) {
      const collected: string[] = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        if (!/^\s+/.test(lines[j])) break;
        collected.push(lines[j].trim());
      }
      value = collected.join(" ").trim();
    }
    return value || null;
  }
  return null;
}

async function resolveAllowedRoots(homeDir: string, paseoHome: string): Promise<string[]> {
  const roots: string[] = [];
  for (const root of [homeDir, paseoHome]) {
    try {
      const real = await fs.realpath(root);
      if (!roots.includes(real)) roots.push(real);
    } catch {
      // Root may not exist
    }
  }
  return roots;
}

async function readSkillFile(
  location: string | null,
  _homeDir: string,
  _paseoHome: string,
  allowedRoots: string[],
): Promise<SkillFileResult> {
  if (!location) {
    return {
      content: null,
      contentStatus: "missing_path",
      truncated: false,
      description: null,
    };
  }

  let normalizedLocation = location;
  if (normalizedLocation.startsWith("file://")) {
    try {
      normalizedLocation = decodeURIComponent(new URL(normalizedLocation).pathname);
    } catch {
      // Keep original value
    }
  }

  if (
    !normalizedLocation ||
    normalizedLocation.includes("\0") ||
    !path.isAbsolute(normalizedLocation)
  ) {
    return {
      content: null,
      contentStatus: "missing_path",
      truncated: false,
      description: null,
    };
  }

  if (!/^SKILL\.md$/i.test(path.basename(normalizedLocation))) {
    return {
      content: null,
      contentStatus: "unavailable",
      truncated: false,
      description: null,
    };
  }

  let realPath: string;
  try {
    realPath = await fs.realpath(normalizedLocation);
  } catch {
    return {
      content: null,
      contentStatus: "missing_path",
      truncated: false,
      description: null,
    };
  }

  if (!allowedRoots.some((root) => isInsideBase(realPath, root))) {
    return {
      content: null,
      contentStatus: "read_error",
      truncated: false,
      description: null,
    };
  }

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(realPath, "r");
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return {
        content: null,
        contentStatus: "unavailable",
        truncated: false,
        description: null,
      };
    }
    const bytesToRead = Math.min(stat.size, MAX_SKILL_BYTES);
    const buffer = Buffer.alloc(bytesToRead);
    if (bytesToRead > 0) {
      await handle.read(buffer, 0, bytesToRead, 0);
    }
    const content = buffer.toString("utf8");
    return {
      content,
      contentStatus: "loaded",
      truncated: stat.size > MAX_SKILL_BYTES,
      description: extractFrontmatterDescription(content),
    };
  } catch {
    return {
      content: null,
      contentStatus: "read_error",
      truncated: false,
      description: null,
    };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function buildSkill(
  input: {
    name: string;
    description: string | null;
    location: string | null;
  },
  cwd: string,
  homeDir: string,
  paseoHome: string,
  allowedRoots: string[],
): Promise<LoadedSkill> {
  const read = await readSkillFile(input.location, homeDir, paseoHome, allowedRoots);
  return {
    name: input.name,
    description: input.description ?? read.description,
    scope: classifyScope(input.location, cwd, homeDir, paseoHome),
    location: input.location,
    content: read.content,
    contentStatus: read.contentStatus,
    truncated: read.truncated,
  };
}

async function readConfigText(filePath: string): Promise<string | null> {
  const st = await safeLstatRegular(filePath);
  if (!st || st.size === 0 || st.size > MAX_MCP_CONFIG_BYTES) return null;
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readJsonMcpServerNames(filePath: string): Promise<Set<string>> {
  const names = new Set<string>();
  const text = await readConfigText(filePath);
  if (!text) return names;
  try {
    const parsed = JSON.parse(text) as unknown;
    const obj = asRecord(parsed);
    const servers = obj ? asRecord(obj.mcpServers) : null;
    if (servers) {
      for (const name of Object.keys(servers)) names.add(normalizeServerKey(name));
    }
  } catch {
    // Ignore malformed config files
  }
  return names;
}

async function readTomlMcpServerNames(filePath: string): Promise<Set<string>> {
  const names = new Set<string>();
  const text = await readConfigText(filePath);
  if (!text) return names;
  const section = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([^\].\s]+))(?:\.[^\]]*)?\]\s*(?:#.*)?$/gm;
  for (const match of text.matchAll(section)) {
    const name = match[1] ?? match[2] ?? match[3];
    if (name) names.add(normalizeServerKey(name));
  }
  return names;
}

async function collectMcpConfigScopes(
  provider: string,
  cwd: string,
  homeDir: string,
  paseoHome: string,
): Promise<Map<string, LoadedScope>> {
  const scopes = new Map<string, LoadedScope>();
  const hasCwd = cwd.length > 0 && path.isAbsolute(cwd);
  const addFrom = async (
    filePath: string,
    scope: LoadedScope,
    reader: (file: string) => Promise<Set<string>>,
  ) => {
    let effectiveScope = scope;
    if (scope === "project") {
      const classified = classifyScope(filePath, cwd, homeDir, paseoHome);
      if (classified !== "unknown") effectiveScope = classified;
    }
    const names = await reader(filePath);
    for (const name of names) {
      if (!name) continue;
      if (effectiveScope === "project" || !scopes.has(name)) {
        scopes.set(name, effectiveScope);
      }
    }
  };

  if (provider.includes("pi") || provider.includes("omp")) {
    await addFrom(
      path.join(homeDir, ".pi", "agent", "mcp.json"),
      "global",
      readJsonMcpServerNames,
    );
    await addFrom(
      path.join(homeDir, ".pi", "agent", "mcp-adapter.json"),
      "global",
      readJsonMcpServerNames,
    );
    if (hasCwd) {
      await addFrom(
        path.join(cwd, ".pi", "mcp.json"),
        "project",
        readJsonMcpServerNames,
      );
      await addFrom(
        path.join(cwd, ".pi", "mcp-adapter.json"),
        "project",
        readJsonMcpServerNames,
      );
    }
    return scopes;
  }

  if (provider.includes("claude")) {
    const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude");
    const globalConfig = path.join(homeDir, ".claude.json");
    await addFrom(globalConfig, "global", readJsonMcpServerNames);
    await addFrom(
      path.join(claudeConfigDir, "settings.json"),
      "global",
      readJsonMcpServerNames,
    );
    if (hasCwd) {
      await addFrom(
        path.join(cwd, ".mcp.json"),
        "project",
        readJsonMcpServerNames,
      );
    }
    return scopes;
  }

  if (provider.includes("codex")) {
    await addFrom(
      path.join(homeDir, ".codex", "config.toml"),
      "global",
      readTomlMcpServerNames,
    );
    if (hasCwd) {
      await addFrom(
        path.join(cwd, ".codex", "config.toml"),
        "project",
        readTomlMcpServerNames,
      );
    }
    return scopes;
  }

  if (provider.includes("antigravity") || provider === "agy") {
    await addFrom(
      path.join(homeDir, ".gemini", "config", "mcp_config.json"),
      "global",
      readJsonMcpServerNames,
    );
    if (hasCwd) {
      await addFrom(
        path.join(cwd, ".gemini", "config", "mcp_config.json"),
        "project",
        readJsonMcpServerNames,
      );
    }
  }
  return scopes;
}

async function applyMcpConfigScopes(
  snapshot: SessionContextSnapshot,
  provider: string,
  cwd: string,
  homeDir: string,
  paseoHome: string,
): Promise<void> {
  const unknown = snapshot.mcpServers.filter((server) => server.scope === "unknown");
  if (unknown.length === 0) return;
  const scopes = await collectMcpConfigScopes(provider, cwd, homeDir, paseoHome);
  for (const server of unknown) {
    const scope = scopes.get(normalizeServerKey(server.name));
    if (scope) {
      server.scope = scope;
      continue;
    }
    const builtinKey = normalizeServerKey(server.name);
    if (builtinKey === "paseo" || builtinKey === "codexapps") {
      server.scope = "builtin";
    }
  }
}

function classifyScope(
  target: string | null,
  cwd: string,
  homeDir: string,
  paseoHome: string,
): LoadedScope {
  if (!target || target.includes("\0") || !path.isAbsolute(target)) return "unknown";
  const resolved = path.resolve(target);
  if (resolved.includes(`${path.sep}builtin${path.sep}`)) return "builtin";
  const globalRoots = [
    path.join(homeDir, ".claude"),
    path.join(homeDir, ".codex"),
    path.join(homeDir, ".pi"),
    path.join(homeDir, ".agents"),
    path.join(homeDir, ".gemini"),
    path.join(homeDir, ".config"),
    path.join(homeDir, ".local", "share"),
    paseoHome,
  ];
  if (globalRoots.some((root) => isInsideBase(resolved, root))) return "global";
  if (cwd && path.isAbsolute(cwd) && isInsideBase(resolved, cwd)) return "project";
  if (isInsideBase(resolved, homeDir)) return "global";
  return "unknown";
}

// ---------------------------------------------------------------------------
// MCP tool name helpers
// ---------------------------------------------------------------------------

function parseMcpToolName(fullName: string): { serverKey: string; toolName: string } | null {
  if (!fullName.startsWith("mcp__") || fullName.length <= 5) return null;
  const rest = fullName.slice(5);
  const idx = rest.indexOf("__");
  if (idx > 0) {
    return { serverKey: rest.slice(0, idx), toolName: rest.slice(idx + 2) };
  }
  return { serverKey: rest, toolName: rest };
}

function normalizeServerKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function groupMcpTools(
  tools: Array<{ name: string; description: string | null }>,
): Map<string, { serverKey: string; tools: LoadedMcpTool[] }> {
  const groups = new Map<string, { serverKey: string; tools: LoadedMcpTool[] }>();
  for (const tool of tools) {
    const parsed = parseMcpToolName(tool.name);
    if (!parsed) continue;
    const key = normalizeServerKey(parsed.serverKey);
    if (!key) continue;
    let group = groups.get(key);
    if (!group) {
      group = { serverKey: parsed.serverKey, tools: [] };
      groups.set(key, group);
    }
    if (!group.tools.some((existing) => existing.name === parsed.toolName)) {
      group.tools.push({
        name: parsed.toolName,
        description: clip(tool.description, MAX_TOOL_DESCRIPTION),
      });
    }
  }
  return groups;
}

function sortServers(servers: LoadedMcpServer[]): LoadedMcpServer[] {
  return servers.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Pi
// ---------------------------------------------------------------------------

function parsePiSkills(skillsText: string): Array<{
  name: string;
  description: string | null;
  location: string | null;
}> {
  if (!skillsText) return [];
  const blocks = skillsText.match(/<skill>[\s\S]*?<\/skill>/gi) ?? [];
  const seen = new Set<string>();
  const skills: Array<{ name: string; description: string | null; location: string | null }> = [];
  for (const block of blocks) {
    const name = extractXmlTag(block, "name");
    if (!name) continue;
    const description = extractXmlTag(block, "description");
    const location = extractXmlTag(block, "location");
    const key = `${name}|${location ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push({ name, description, location });
  }
  return skills;
}

async function readInstructionContent(
  location: string | null,
  allowedRoots: string[],
): Promise<{ content: string | null; truncated: boolean }> {
  if (!location || location.includes("\0") || !path.isAbsolute(location)) {
    return { content: null, truncated: false };
  }
  if (!/\.(md|mdc)$/i.test(path.basename(location))) {
    return { content: null, truncated: false };
  }
  let realPath: string;
  try {
    realPath = await fs.realpath(location);
  } catch {
    return { content: null, truncated: false };
  }
  if (!allowedRoots.some((root) => isInsideBase(realPath, root))) {
    return { content: null, truncated: false };
  }
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(realPath, "r");
    const stat = await handle.stat();
    if (!stat.isFile()) return { content: null, truncated: false };
    const bytesToRead = Math.min(stat.size, MAX_SKILL_BYTES);
    const buffer = Buffer.alloc(bytesToRead);
    if (bytesToRead > 0) {
      await handle.read(buffer, 0, bytesToRead, 0);
    }
    return {
      content: buffer.toString("utf8"),
      truncated: stat.size > MAX_SKILL_BYTES,
    };
  } catch {
    return { content: null, truncated: false };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function buildInstruction(
  input: {
    name?: string | null;
    path: string | null;
    scope: LoadedScope;
    content: string | null;
  },
  allowedRoots: string[],
): Promise<LoadedInstruction> {
  let content = input.content;
  let truncated = false;
  if (content && content.length > MAX_SKILL_BYTES) {
    content = content.slice(0, MAX_SKILL_BYTES);
    truncated = true;
  }
  if (!content && input.path) {
    const read = await readInstructionContent(input.path, allowedRoots);
    content = read.content;
    truncated = read.truncated;
  }
  const fallbackName = input.path ? path.basename(input.path) : "Instructions";
  return {
    name: input.name || fallbackName,
    path: input.path,
    scope: input.scope,
    content,
    truncated,
  };
}

async function loadDiskMemories(
  paths: string[],
  allowedRoots: string[],
): Promise<LoadedInstruction[]> {
  const memories: LoadedInstruction[] = [];
  for (const filePath of paths) {
    const st = await safeLstatRegular(filePath);
    if (!st || st.size === 0) continue;
    const memory = await buildInstruction(
      {
        name: path.basename(filePath),
        path: filePath,
        scope: "memory",
        content: null,
      },
      allowedRoots,
    );
    if (memory.content) memories.push(memory);
  }
  return memories;
}

function parsePiInstructions(projectContext: string): Array<{
  path: string | null;
  scope: LoadedScope;
  content: string;
}> {
  if (!projectContext) return [];
  const results: Array<{ path: string | null; scope: LoadedScope; content: string }> = [];
  const pattern = /<project_instructions(?:\s+path="([^"]*)")?>([\s\S]*?)<\/project_instructions>/gi;
  for (const match of projectContext.matchAll(pattern)) {
    const content = match[2]?.trim();
    if (!content) continue;
    results.push({
      path: match[1] || null,
      scope: "project",
      content,
    });
  }
  return results;
}

async function parsePiContext(
  filePath: string,
  cwd: string,
  homeDir: string,
  paseoHome: string,
  allowedRoots: string[],
): Promise<SessionContextSnapshot | null> {
  let skillsText = "";
  let projectContext = "";
  let toolDefs = new Map<string, string | null>();
  let sawSystem = false;

  const ok = await forEachJsonlLine(filePath, (obj) => {
    if (obj.type !== "message") return;
    const msg = asRecord(obj.message);
    if (!msg || msg.role !== "system") return;
    sawSystem = true;
    const sections = asRecord(msg.sections);
    if (sections && typeof sections.skills === "string") {
      skillsText = sections.skills;
    }
    if (sections && typeof sections.project_context === "string") {
      projectContext = sections.project_context;
    }

    const added = msg.toolsAdded;
    if (Array.isArray(added) && added.length > 0) {
      const next = new Map<string, string | null>();
      for (const item of added) {
        const tool = asRecord(item);
        const name = tool ? asString(tool.name) : null;
        if (!tool || !name) continue;
        next.set(name, asString(tool.description));
      }
      if (next.size > 0) toolDefs = next;
    } else if (sections && typeof sections.tools === "string") {
      const next = new Map<string, string | null>();
      for (const line of sections.tools.split(/\r?\n/)) {
        const m = line.match(/^-\s+([^:]+):\s*(.*)$/);
        if (m) next.set(m[1].trim(), m[2].trim());
      }
      if (next.size > 0) toolDefs = next;
    }
  });

  if (!ok || !sawSystem) return null;

  const skillRecords = parsePiSkills(skillsText);
  const skills: LoadedSkill[] = [];
  for (const record of skillRecords) {
    skills.push(await buildSkill(record, cwd, homeDir, paseoHome, allowedRoots));
  }

  const mcpGroups = groupMcpTools(
    Array.from(toolDefs.entries()).map(([name, description]) => ({ name, description })),
  );

  const gateway = toolDefs.get("mcp");
  if (gateway) {
    const serverList = gateway.match(/Servers:\s*([^\n]+)/i);
    if (serverList) {
      for (const rawName of serverList[1].split(",")) {
        const name = rawName.trim();
        if (!name || name.toLowerCase() === "none") continue;
        const key = normalizeServerKey(name);
        if (key && !mcpGroups.has(key)) {
          mcpGroups.set(key, { serverKey: name, tools: [] });
        }
      }
    }
  }

  const mcpServers: LoadedMcpServer[] = Array.from(mcpGroups.values()).map((group) => ({
    name: group.serverKey,
    status: "loaded",
    scope: "unknown",
    source: null,
    instructions: null,
    tools: group.tools,
  }));

  const instructionRecords = parsePiInstructions(projectContext);
  const instructions: LoadedInstruction[] = [];
  for (const record of instructionRecords) {
    instructions.push(
      await buildInstruction(
        {
          name: record.path ? path.basename(record.path) : "AGENTS.md",
          path: record.path,
          scope: classifyScope(record.path, cwd, homeDir, paseoHome),
          content: record.content,
        },
        allowedRoots,
      ),
    );
  }

  const memories = await loadDiskMemories(
    [
      path.join(homeDir, ".pi", "agent", "pi-hermes-memory", "MEMORY.md"),
      path.join(homeDir, ".pi", "agent", "pi-hermes-memory", "USER.md"),
      path.join(homeDir, ".pi", "agent", "pi-hermes-memory", "failures.md"),
    ],
    allowedRoots,
  );

  const extraTools: LoadedExtraTool[] = Array.from(toolDefs.entries())
    .filter(([name]) => name !== "mcp" && !name.startsWith("mcp__"))
    .map(([name, description]) => ({
      name,
      description: clip(description, MAX_TOOL_DESCRIPTION),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    source: "pi-jsonl",
    provider: "pi",
    snapshotAtMs: Date.now(),
    transcriptPath: filePath,
    mcpServers: sortServers(mcpServers),
    skills,
    instructions,
    memories,
    extraTools,
    note: null,
  };
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

function parseCodexSkillBody(body: string): Array<{
  name: string;
  location: string;
}> {
  const roots = new Map<string, string>();
  for (const match of body.matchAll(/^-\s+`(r\d+)`\s*=\s*`([^`]+)`\s*$/gm)) {
    roots.set(match[1], match[2]);
  }
  if (roots.size === 0) return [];

  const skills: Array<{ name: string; location: string }> = [];
  const seen = new Set<string>();
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^-\s+([^:]+):\s*\(file:\s*(r\d+)\/(.+?)\)\s*$/);
    if (!match) continue;
    const name = match[1].trim();
    const root = roots.get(match[2]);
    if (!root) continue;
    const location = path.resolve(root, match[3]);
    const key = `${name}|${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push({ name, location });
  }
  return skills;
}

async function parseCodexContext(
  filePath: string,
  cwd: string,
  homeDir: string,
  paseoHome: string,
  allowedRoots: string[],
): Promise<SessionContextSnapshot | null> {
  let state: Record<string, unknown> | null = null;

  const ok = await forEachJsonlLine(filePath, (obj) => {
    if (obj.type !== "world_state") return;
    const payload = asRecord(obj.payload);
    const nextState = payload ? asRecord(payload.state) : null;
    if (!nextState) return;
    if (payload && payload.full === true) {
      state = { ...nextState };
      return;
    }
    state = { ...(state ?? {}), ...nextState };
  });

  if (!ok || !state) return null;
  const snapshotState = state as Record<string, unknown>;

  let skillRecords: Array<{ name: string; location: string }> = [];
  const hostSkills = asRecord(snapshotState.host_skills);
  if (hostSkills && typeof hostSkills.body === "string") {
    skillRecords = parseCodexSkillBody(hostSkills.body);
  }

  const skills: LoadedSkill[] = [];
  for (const record of skillRecords) {
    skills.push(
      await buildSkill(
        { name: record.name, description: null, location: record.location },
        cwd,
        homeDir,
        paseoHome,
        allowedRoots,
      ),
    );
  }

  const toolsMap = asRecord(snapshotState.tools) ?? {};
  const toolEntries: Array<{ name: string; description: string | null }> = [];
  for (const [name, value] of Object.entries(toolsMap)) {
    if (!name.startsWith("mcp__")) continue;
    toolEntries.push({ name, description: typeof value === "string" ? value : null });
  }
  const groups = groupMcpTools(toolEntries);
  const mcpServers: LoadedMcpServer[] = Array.from(groups.values()).map((group) => ({
    name: group.serverKey,
    status: "loaded",
    scope: "unknown",
    source: null,
    instructions: null,
    tools: group.tools,
  }));

  const instructions: LoadedInstruction[] = [];
  const agentsMd = asRecord(snapshotState.agents_md);
  const agentsText = agentsMd ? asString(agentsMd.text) : null;
  if (agentsText) {
    instructions.push(
      await buildInstruction(
        {
          name: asString(agentsMd?.path) ? path.basename(asString(agentsMd?.path) as string) : "AGENTS.md",
          path: asString(agentsMd?.path),
          scope: "global",
          content: agentsText,
        },
        allowedRoots,
      ),
    );
  }
  const managed = asRecord(snapshotState.managed_developer_instructions);
  const managedText = managed ? asString(managed.text) : null;
  if (managedText) {
    instructions.push(
      await buildInstruction(
        {
          name: "managed_developer_instructions",
          path: asString(managed?.path),
          scope: "managed",
          content: managedText,
        },
        allowedRoots,
      ),
    );
  }

  const extraTools: LoadedExtraTool[] = Object.entries(toolsMap)
    .filter(([name]) => !name.startsWith("mcp__"))
    .map(([name, value]) => ({
      name,
      description:
        typeof value === "string" ? clip(value, MAX_TOOL_DESCRIPTION) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    source: "codex-jsonl",
    provider: "codex",
    snapshotAtMs: Date.now(),
    transcriptPath: filePath,
    mcpServers: sortServers(mcpServers),
    skills,
    instructions,
    memories: [],
    extraTools,
    note: null,
  };
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

async function collectSkillIndex(
  roots: string[],
  maxDepth = 6,
  maxEntries = 4000,
): Promise<string[]> {
  const results: string[] = [];
  let visited = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth < 0 || visited >= maxEntries) return;
    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const list = dirents as Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    for (const entry of list) {
      visited += 1;
      if (visited > maxEntries) return;
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile() && /^SKILL\.md$/i.test(entry.name)) {
        results.push(fullPath);
      }
    }
    if (depth === 0) return;
    const dirs = list.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    for (const sub of dirs) {
      await walk(path.join(dir, sub), depth - 1);
      if (visited >= maxEntries) return;
    }
  }

  for (const root of roots) {
    await walk(root, maxDepth);
    if (visited >= maxEntries) break;
  }
  return results;
}

function findClaudeSkillPath(index: string[], rawName: string): string | null {
  const candidates = new Set<string>();
  candidates.add(rawName);
  const colonIdx = rawName.lastIndexOf(":");
  if (colonIdx > 0) candidates.add(rawName.slice(colonIdx + 1));
  candidates.add(rawName.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase());

  const matches: string[] = [];
  for (const skillPath of index) {
    const folder = path.basename(path.dirname(skillPath));
    if (
      candidates.has(folder) ||
      candidates.has(folder.toLowerCase()) ||
      candidates.has(folder.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase())
    ) {
      matches.push(skillPath);
    }
  }
  if (matches.length === 0) return null;
  // Prefer shallower paths and deterministic ordering
  matches.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b));
  return matches[0];
}

function parseClaudeSkillListing(
  content: string,
  names: string[],
): Array<{ name: string; description: string | null }> {
  const descriptions = new Map<string, string>();
  const sortedNames = [...names].sort((a, b) => b.length - a.length);
  for (const line of content.split(/\r?\n/)) {
    if (!line.startsWith("- ")) continue;
    const body = line.slice(2).trim();
    for (const name of sortedNames) {
      if (body === name) {
        descriptions.set(name, "");
        break;
      }
      if (body.startsWith(`${name}:`)) {
        descriptions.set(name, body.slice(name.length + 1).trim());
        break;
      }
    }
  }
  return names.map((name) => ({
    name,
    description: descriptions.get(name) || null,
  }));
}

function parseClaudeInstructionsBlocks(
  blocks: string[],
  addedNames: string[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const lines = block.split(/\r?\n/);
    let name = addedNames[i] ?? "";
    let bodyStart = 0;
    if (lines[0]?.startsWith("## ")) {
      name = lines[0].slice(3).trim() || name;
      bodyStart = 1;
    }
    if (!name) continue;
    map.set(name, lines.slice(bodyStart).join("\n").trim());
  }
  return map;
}

async function parseClaudeContext(
  filePath: string,
  cwd: string,
  homeDir: string,
  paseoHome: string,
  allowedRoots: string[],
): Promise<SessionContextSnapshot | null> {
  let skillListing: { names: string[]; content: string } | null = null;
  const instructions = new Map<string, { displayName: string; text: string }>();
  const instructionFiles = new Map<
    string,
    { path: string; scope: LoadedScope; content: string }
  >();
  const memoryFiles = new Map<
    string,
    { path: string; scope: LoadedScope; content: string }
  >();
  const mcpToolNames = new Set<string>();
  const extraToolNames = new Set<string>();
  let pendingServers: string[] = [];
  let needsAuthServers: string[] = [];
  let failedServers: string[] = [];
  let sawAny = false;

  const ok = await forEachJsonlLine(filePath, (obj) => {
    const attachment = asRecord(obj.attachment);
    if (!attachment) return;
    const type = asString(attachment.type);
    if (!type) return;

    if (type === "skill_listing") {
      const names = Array.isArray(attachment.names)
        ? attachment.names.filter((name): name is string => typeof name === "string")
        : [];
      const content = asString(attachment.content) ?? "";
      if (names.length > 0 || content.length > 0) {
        skillListing = { names, content };
        sawAny = true;
      }
      return;
    }

    if (type === "instructions") {
      const files = Array.isArray(attachment.files) ? attachment.files : [];
      for (const item of files) {
        const file = asRecord(item);
        const filePath = file ? asString(file.path) : null;
        const content = file ? asString(file.content) : null;
        if (!file || !filePath || content === null) continue;
        const rawScope = asString(file.type);
        let scope: LoadedScope = classifyScope(filePath, cwd, homeDir, paseoHome);
        if (rawScope === "Project") scope = "project";
        else if (rawScope === "User") scope = "global";
        else if (rawScope === "AutoMem") scope = "memory";
        const target = scope === "memory" ? memoryFiles : instructionFiles;
        target.set(filePath, {
          path: filePath,
          scope,
          content,
        });
        sawAny = true;
      }
      return;
    }

    if (type === "mcp_instructions_delta") {
      sawAny = true;
      const removed = Array.isArray(attachment.removedNames)
        ? attachment.removedNames.filter((name): name is string => typeof name === "string")
        : [];
      for (const name of removed) {
        const key = normalizeServerKey(name);
        for (const [existingKey, entry] of instructions) {
          if (existingKey === key || normalizeServerKey(entry.displayName) === key) {
            instructions.delete(existingKey);
          }
        }
      }
      const addedNames = Array.isArray(attachment.addedNames)
        ? attachment.addedNames.filter((name): name is string => typeof name === "string")
        : [];
      const addedBlocks = Array.isArray(attachment.addedBlocks)
        ? attachment.addedBlocks.filter((block): block is string => typeof block === "string")
        : [];
      const parsed = parseClaudeInstructionsBlocks(addedBlocks, addedNames);
      for (const name of addedNames) {
        const text = parsed.get(name) ?? "";
        const key = normalizeServerKey(name);
        instructions.set(key, {
          displayName: name,
          text: clip(text, MAX_MCP_INSTRUCTIONS) ?? "",
        });
      }
      return;
    }

    if (type === "deferred_tools_delta") {
      sawAny = true;
      const added = Array.isArray(attachment.addedNames)
        ? attachment.addedNames.filter((name): name is string => typeof name === "string")
        : [];
      const removed = Array.isArray(attachment.removedNames)
        ? attachment.removedNames.filter((name): name is string => typeof name === "string")
        : [];
      for (const name of added) {
        if (name.startsWith("mcp__")) mcpToolNames.add(name);
        else extraToolNames.add(name);
      }
      for (const name of removed) {
        if (name.startsWith("mcp__")) mcpToolNames.delete(name);
        else extraToolNames.delete(name);
      }
      if (Array.isArray(attachment.pendingMcpServers)) {
        pendingServers = attachment.pendingMcpServers.filter(
          (name): name is string => typeof name === "string",
        );
      }
      if (Array.isArray(attachment.needsAuthMcpServers)) {
        needsAuthServers = attachment.needsAuthMcpServers.filter(
          (name): name is string => typeof name === "string",
        );
      }
      if (Array.isArray(attachment.failedMcpServers)) {
        failedServers = attachment.failedMcpServers.filter(
          (name): name is string => typeof name === "string",
        );
      }
    }
  });

  if (!ok || !sawAny) return null;

  // Build Claude skill search index from known local roots only.
  const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude");
  const roots = [
    path.join(claudeConfigDir, "skills"),
    path.join(claudeConfigDir, "plugins"),
  ];
  if (cwd) {
    roots.push(path.join(cwd, ".claude", "skills"));
    roots.push(path.join(cwd, ".claude", "plugins"));
    roots.push(path.join(cwd, ".agents", "skills"));
  }
  const skillIndex = await collectSkillIndex(roots);

  const skills: LoadedSkill[] = [];
  if (skillListing) {
    const listing = skillListing as { names: string[]; content: string };
    const records = parseClaudeSkillListing(listing.content, listing.names);
    const seenNames = new Set<string>();
    for (const record of records) {
      if (seenNames.has(record.name)) continue;
      seenNames.add(record.name);
      const location = findClaudeSkillPath(skillIndex, record.name);
      if (!location) {
        skills.push({
          name: record.name,
          description: record.description,
          scope: "unknown",
          location: null,
          content: null,
          contentStatus: "not_found",
          truncated: false,
        });
        continue;
      }
      skills.push(
        await buildSkill(
          { name: record.name, description: record.description, location },
          cwd,
          homeDir,
          paseoHome,
          allowedRoots,
        ),
      );
    }
  }

  const groups = groupMcpTools(
    Array.from(mcpToolNames).map((name) => ({ name, description: null })),
  );

  const servers = new Map<string, LoadedMcpServer>();
  for (const [key, entry] of instructions) {
    servers.set(key, {
      name: entry.displayName,
      status: "loaded",
      scope: "unknown",
      source: null,
      instructions: entry.text || null,
      tools: [],
    });
  }
  for (const [key, group] of groups) {
    const existing = servers.get(key);
    if (existing) {
      existing.tools = group.tools;
      continue;
    }
    // Try find an instruction server with the same normalized key
    let matched: LoadedMcpServer | undefined;
    for (const [existingKey, server] of servers) {
      if (existingKey === key || normalizeServerKey(server.name) === key) {
        matched = server;
        break;
      }
    }
    if (matched) {
      matched.tools = group.tools;
    } else {
      servers.set(key, {
        name: group.serverKey,
        status: "loaded",
        scope: "unknown",
        source: null,
        instructions: null,
        tools: group.tools,
      });
    }
  }

  const addSpecial = (
    names: string[],
    status: LoadedMcpServer["status"],
  ) => {
    for (const name of names) {
      const key = normalizeServerKey(name);
      if (!key) continue;
      let existing = servers.get(key);
      if (!existing) {
        for (const [existingKey, server] of servers) {
          if (existingKey === key || normalizeServerKey(server.name) === key) {
            existing = server;
            break;
          }
        }
      }
      if (existing) {
        if (existing.tools.length === 0 && !existing.instructions) existing.status = status;
      } else {
        servers.set(key, {
          name,
          status,
          scope: "unknown",
          source: null,
          instructions: null,
          tools: [],
        });
      }
    }
  };
  addSpecial(pendingServers, "pending");
  addSpecial(needsAuthServers, "needs_auth");
  addSpecial(failedServers, "failed");

  const loadedInstructions: LoadedInstruction[] = [];
  for (const record of instructionFiles.values()) {
    loadedInstructions.push(
      await buildInstruction(
        {
          name: path.basename(record.path),
          path: record.path,
          scope: record.scope,
          content: record.content,
        },
        allowedRoots,
      ),
    );
  }

  const loadedMemories: LoadedInstruction[] = [];
  for (const record of memoryFiles.values()) {
    loadedMemories.push(
      await buildInstruction(
        {
          name: path.basename(record.path),
          path: record.path,
          scope: record.scope,
          content: record.content,
        },
        allowedRoots,
      ),
    );
  }

  const extraTools: LoadedExtraTool[] = Array.from(extraToolNames)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, description: null }));

  return {
    source: "claude-jsonl",
    provider: "claude",
    snapshotAtMs: Date.now(),
    transcriptPath: filePath,
    mcpServers: sortServers(Array.from(servers.values())),
    skills,
    instructions: loadedInstructions,
    memories: loadedMemories,
    extraTools,
    note: null,
  };
}

// ---------------------------------------------------------------------------
// Antigravity (SQLite executor_metadata protobuf-like snapshot)
// ---------------------------------------------------------------------------

type ProtoVal = number | Uint8Array;
type ProtoEntry = readonly [number, ProtoVal];

function readVarint(buf: Uint8Array, start: number): [number, number] | null {
  let value = 0;
  let shift = 0;
  let pos = start;
  while (pos < buf.length && shift <= 49) {
    const byte = buf[pos];
    pos += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return [value, pos];
    shift += 7;
  }
  return null;
}

function parseProtoEntries(buf: Uint8Array): ProtoEntry[] | null {
  const entries: ProtoEntry[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag) return null;
    pos = tag[1];
    const field = Math.floor(tag[0] / 8);
    const wire = tag[0] & 7;
    if (field <= 0) return null;

    if (wire === 0) {
      const val = readVarint(buf, pos);
      if (!val) return null;
      pos = val[1];
      entries.push([field, val[0]]);
    } else if (wire === 1) {
      if (pos + 8 > buf.length) return null;
      pos += 8;
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      if (!len) return null;
      pos = len[1];
      if (len[0] > buf.length - pos) return null;
      entries.push([field, buf.subarray(pos, pos + len[0])]);
      pos += len[0];
    } else if (wire === 5) {
      if (pos + 4 > buf.length) return null;
      pos += 4;
    } else {
      return null;
    }
  }
  return entries;
}

function isPrintableText(value: string): boolean {
  return value.length > 0 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}

interface AntigravitySnapshot {
  skills: Array<{ name: string; location: string }>;
  mcpServers: Array<{ name: string; source: string | null }>;
  mcpToolNames: Set<string>;
  instructionPaths: Set<string>;
}

function parseAntigravityExecutorBlob(blob: Uint8Array): AntigravitySnapshot {
  const skills = new Map<string, { name: string; location: string }>();
  const mcpServers = new Map<string, { name: string; source: string | null }>();
  const mcpToolNames = new Set<string>();
  const instructionPaths = new Set<string>();
  let budget = 25_000;
  const decoder = new TextDecoder("utf-8");

  function visit(buf: Uint8Array, depth: number): void {
    if (depth > 12 || budget <= 0) return;
    const entries = parseProtoEntries(buf);
    if (!entries) return;

    const strings = new Map<number, string[]>();
    for (const [field, value] of entries) {
      if (!(value instanceof Uint8Array)) continue;
      budget -= 1;
      const decoded = decoder.decode(value);
      if (isPrintableText(decoded) && decoded.length <= 4096) {
        const list = strings.get(field) ?? [];
        list.push(decoded);
        strings.set(field, list);
        if (/^mcp__[A-Za-z0-9_]+$/.test(decoded)) mcpToolNames.add(decoded);
      }
      if (decoded.length <= 512 && /^\/(?:[^\0]+\/)*(?:AGENTS|CLAUDE|GEMINI)\.md$/i.test(decoded)) {
        instructionPaths.add(decoded);
      }
      if (value.length > 1 && value.length < 4 * 1024 * 1024 && depth < 10) {
        visit(value, depth + 1);
      }
    }

    // Skill entry: a nested message carrying name + absolute SKILL.md path.
    let skillLocation: string | null = null;
    let locationField: number | null = null;
    for (const [field, list] of strings) {
      for (const text of list) {
        if (text.endsWith("/SKILL.md") || text === "SKILL.md") {
          skillLocation = text;
          locationField = field;
          break;
        }
      }
      if (skillLocation) break;
    }
    if (skillLocation) {
      let name: string | null = null;
      for (const [field, list] of strings) {
        if (field === locationField) continue;
        for (const text of list) {
          if (
            text.length >= 1 &&
            text.length <= 160 &&
            !text.includes("/") &&
            !text.includes("\n") &&
            !text.endsWith(".md")
          ) {
            name = text;
            break;
          }
        }
        if (name) break;
      }
      if (!name) {
        name = path.basename(path.dirname(skillLocation));
      }
      if (!skills.has(skillLocation)) skills.set(skillLocation, { name, location: skillLocation });
    }

    // MCP server entry: field 1 == 7, field 2 == server name, optional field 3 == config path.
    const firstField = entries.find(([field]) => field === 1)?.[1];
    if (firstField === 7) {
      const nameList = strings.get(2) ?? [];
      for (const name of nameList) {
        if (
          name.length <= 120 &&
          !name.includes("\n") &&
          !name.includes("/") &&
          !/^mcp__/.test(name)
        ) {
          const sourceList = strings.get(3) ?? [];
          const source = sourceList.find((text) => text.startsWith("/")) ?? null;
          const key = name.toLowerCase();
          if (!mcpServers.has(key)) {
            mcpServers.set(key, { name, source });
          }
        }
      }
    }
  }

  try {
    visit(blob, 0);
  } catch {
    // Best-effort decode; return whatever was collected.
  }

  return {
    skills: Array.from(skills.values()),
    mcpServers: Array.from(mcpServers.values()),
    mcpToolNames,
    instructionPaths,
  };
}

async function parseAntigravityContext(
  dbPath: string,
  cwd: string,
  homeDir: string,
  paseoHome: string,
  allowedRoots: string[],
): Promise<SessionContextSnapshot | null> {
  const st = await safeLstatRegular(dbPath);
  if (!st) return null;

  let sqliteMod: {
    DatabaseSync: new (
      location: string,
      opts?: Record<string, unknown>,
    ) => {
      prepare(sql: string): { all(): Array<{ data: Uint8Array }> };
      close(): void;
    };
  };
  try {
    const sqliteSpec: string = "node:sqlite";
    // SAFETY: node:sqlite is a Node built-in; dynamic import keeps older Node versions bootable.
    sqliteMod = (await import(sqliteSpec)) as unknown as typeof sqliteMod;
  } catch {
    return null;
  }

  const walStats = await safeLstatRegular(`${dbPath}-wal`);
  const targetUri = walStats
    ? dbPath
    : `${pathToFileURL(dbPath).href}?immutable=1`;

  let rows: Array<{ data: Uint8Array }> = [];
  let db: {
    prepare(sql: string): { all(): Array<{ data: Uint8Array }> };
    close(): void;
  } | null = null;
  try {
    db = new sqliteMod.DatabaseSync(targetUri, { readOnly: true });
    rows = db.prepare("SELECT data FROM executor_metadata ORDER BY rowid DESC LIMIT 1").all();
  } catch {
    return null;
  } finally {
    if (db) db.close();
  }

  if (rows.length === 0 || !rows[0].data) return null;
  const parsed = parseAntigravityExecutorBlob(rows[0].data);

  const skills: LoadedSkill[] = [];
  for (const record of parsed.skills) {
    skills.push(
      await buildSkill(
        { name: record.name, description: null, location: record.location },
        cwd,
        homeDir,
        paseoHome,
        allowedRoots,
      ),
    );
  }

  const groups = groupMcpTools(
    Array.from(parsed.mcpToolNames).map((name) => ({ name, description: null })),
  );
  const servers = new Map<string, LoadedMcpServer>();
  for (const server of parsed.mcpServers) {
    const key = normalizeServerKey(server.name);
    servers.set(key, {
      name: server.name,
      status: "loaded",
      scope: classifyScope(server.source, cwd, homeDir, paseoHome),
      source: server.source,
      instructions: null,
      tools: [],
    });
  }
  for (const [key, group] of groups) {
    const existing = servers.get(key);
    if (existing) {
      existing.tools = group.tools;
    } else {
      servers.set(key, {
        name: group.serverKey,
        status: "loaded",
        scope: "unknown",
        source: null,
        instructions: null,
        tools: group.tools,
      });
    }
  }

  const instructions: LoadedInstruction[] = [];
  for (const instructionPath of parsed.instructionPaths) {
    instructions.push(
      await buildInstruction(
        {
          name: path.basename(instructionPath),
          path: instructionPath,
          scope: classifyScope(instructionPath, cwd, homeDir, paseoHome),
          content: null,
        },
        allowedRoots,
      ),
    );
  }

  return {
    source: "antigravity-db",
    provider: "antigravity",
    snapshotAtMs: Date.now(),
    transcriptPath: null,
    mcpServers: sortServers(Array.from(servers.values())),
    skills,
    instructions,
    memories: [],
    extraTools: [],
    note: null,
  };
}

// ---------------------------------------------------------------------------
// Main RPC handler: status.context
// ---------------------------------------------------------------------------

export async function readSessionContext(
  input: RpcInput<typeof readSessionContextRpc>,
): Promise<SessionContextSnapshot> {
  const homeDir = os.homedir();
  const paseoHome = process.env.PASEO_HOME || path.join(homeDir, ".paseo");
  const provider = input.provider;
  const p = provider.toLowerCase();
  const cacheKey = `${provider}|${input.cliId ?? ""}|${input.rawSessionId ?? ""}|${input.cwd}`;

  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const allowedRoots = await resolveAllowedRoots(homeDir, paseoHome);
  let snapshot: SessionContextSnapshot = emptySessionContext(
    provider,
    "No loaded MCP / skill record found for this session",
  );

  if (p.includes("antigravity") || p === "agy") {
    if (isSafeSingleSegmentId(input.cliId)) {
      const dbPath = await resolveAntigravityDbPath(input.cliId, homeDir);
      if (dbPath) {
        const parsed = await parseAntigravityContext(
          dbPath,
          input.cwd,
          homeDir,
          paseoHome,
          allowedRoots,
        );
        if (parsed) {
          parsed.transcriptPath = dbPath;
          snapshot = parsed;
        } else {
          snapshot = emptySessionContext(provider, "Antigravity conversation database is empty");
        }
      }
    }
  } else {
    const { transcriptPath } = await resolveProviderTranscript(
      provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );

    if (!transcriptPath) {
      snapshot = emptySessionContext(
        provider,
        "Session transcript not found on this host",
      );
    } else if (p.includes("claude")) {
      const parsed = await parseClaudeContext(
        transcriptPath,
        input.cwd,
        homeDir,
        paseoHome,
        allowedRoots,
      );
      if (parsed) snapshot = parsed;
    } else if (p.includes("codex")) {
      const parsed = await parseCodexContext(
        transcriptPath,
        input.cwd,
        homeDir,
        paseoHome,
        allowedRoots,
      );
      if (parsed) snapshot = parsed;
    } else if (p.includes("pi") || p.includes("omp")) {
      const parsed = await parsePiContext(
        transcriptPath,
        input.cwd,
        homeDir,
        paseoHome,
        allowedRoots,
      );
      if (parsed) snapshot = parsed;
    } else {
      snapshot = emptySessionContext(provider, "Unsupported provider for context lookup");
    }
  }

  await applyMcpConfigScopes(snapshot, provider, input.cwd, homeDir, paseoHome);
  cacheSet(cacheKey, snapshot);
  return snapshot;
}
