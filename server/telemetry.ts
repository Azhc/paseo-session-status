import type { RpcInput } from "@getpaseo/plugin";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import {
  emptyTelemetry,
  inferContextWindowMaxTokens,
  readSessionTelemetryRpc,
  type ContextCategoryItem,
  type ContextCategoryKey,
  type SessionTelemetry,
} from "../shared/status";
import {
  isInsideBase,
  isSafeSingleSegmentId,
  resolveProviderTranscript,
} from "./status";

const MAX_CACHE_ENTRIES = 64;
const MAX_JSONL_BYTES = 64 * 1024 * 1024;
const MAX_PROTO_BYTES = 16 * 1024 * 1024;

interface CacheEntry {
  fingerprint: string;
  data: SessionTelemetry;
}

const telemetryCache = new Map<string, CacheEntry>();

function getCached(key: string, fingerprint: string): SessionTelemetry | null {
  const hit = telemetryCache.get(key);
  if (!hit || hit.fingerprint !== fingerprint) return null;
  // Refresh LRU order
  telemetryCache.delete(key);
  telemetryCache.set(key, hit);
  return hit.data;
}

function setCached(key: string, fingerprint: string, data: SessionTelemetry) {
  if (telemetryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = telemetryCache.keys().next().value;
    if (oldest) telemetryCache.delete(oldest);
  }
  telemetryCache.set(key, { fingerprint, data });
}

async function safeLstatRegular(target: string): Promise<{ mtimeMs: number; size: number } | null> {
  try {
    const st = await fs.lstat(target);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

function nonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER
    ? Math.round(v)
    : null;
}

function computeSpeed(outputTokens: number | null, durationMs: number | null): number | null {
  if (
    outputTokens === null ||
    outputTokens <= 0 ||
    durationMs === null ||
    !Number.isFinite(durationMs) ||
    durationMs < 25
  ) {
    return null;
  }
  const speed = (outputTokens * 1_000) / durationMs;
  if (!Number.isFinite(speed) || speed <= 0 || (speed > 2_500 && durationMs < 1_000)) {
    return null;
  }
  return Math.round(speed * 10) / 10;
}

function allocateLargestRemainder(
  budget: number,
  weights: ReadonlyArray<readonly [ContextCategoryKey, number]>,
): Map<ContextCategoryKey, number> {
  const out = new Map<ContextCategoryKey, number>();
  const target = Math.max(0, Math.round(budget));
  const positive = weights.filter(([, w]) => Number.isFinite(w) && w > 0);
  if (target <= 0 || positive.length === 0) return out;
  const totalWeight = positive.reduce((s, [, w]) => s + w, 0);
  if (totalWeight <= 0) return out;

  const shares = positive.map(([key, weight], idx) => {
    const exact = (target * weight) / totalWeight;
    const base = Math.floor(exact);
    return { key, idx, base, rem: exact - base };
  });
  let leftover = target - shares.reduce((s, item) => s + item.base, 0);
  const sorted = [...shares].sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : a.idx - b.idx));
  for (let i = 0; i < sorted.length && leftover > 0; i += 1) {
    sorted[i].base += 1;
    leftover -= 1;
  }
  for (const item of shares) {
    if (item.base > 0) out.set(item.key, (out.get(item.key) ?? 0) + item.base);
  }
  return out;
}

function breakdownMapToArray(map: Map<ContextCategoryKey, number>): ContextCategoryItem[] {
  const items: ContextCategoryItem[] = [];
  for (const [key, tokens] of map.entries()) {
    if (tokens > 0) items.push({ key, tokens: Math.round(tokens) });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Minimal Protobuf Wire Decoder (for Antigravity read-only gen_metadata blobs)
// ---------------------------------------------------------------------------

type ProtoVal = number | Uint8Array;
type ProtoEntry = readonly [number, ProtoVal];

function parseProtoEntries(blob: unknown, maxBytes = MAX_PROTO_BYTES): ProtoEntry[] {
  if (!(blob instanceof Uint8Array) || blob.length === 0 || blob.length > maxBytes) return [];
  const entries: ProtoEntry[] = [];
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let offset = 0;

  const readVarint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 70 && offset < blob.length; shift += 7) {
      const byte = blob[offset++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new RangeError("invalid varint");
  };

  try {
    while (offset < blob.length) {
      const tag = readVarint();
      const field = Math.floor(tag / 8);
      if (!Number.isSafeInteger(tag) || field < 1 || field > 0x1fffffff) return [];
      switch (tag % 8) {
        case 0:
          entries.push([field, readVarint()]);
          break;
        case 1:
          if (offset + 8 > blob.length) return [];
          entries.push([field, view.getFloat64(offset, true)]);
          offset += 8;
          break;
        case 2: {
          const len = readVarint();
          if (!Number.isSafeInteger(len) || len < 0 || len > blob.length - offset) return [];
          entries.push([field, blob.subarray(offset, offset + len)]);
          offset += len;
          break;
        }
        case 5:
          if (offset + 4 > blob.length) return [];
          entries.push([field, view.getFloat32(offset, true)]);
          offset += 4;
          break;
        default:
          return [];
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function parseProtoMap(blob: unknown, maxBytes = MAX_PROTO_BYTES): Map<number, ProtoVal> {
  const map = new Map<number, ProtoVal>();
  for (const [k, v] of parseProtoEntries(blob, maxBytes)) map.set(k, v);
  return map;
}

function decodeProtoDurationMs(val: ProtoVal | undefined): number | null {
  if (val instanceof Uint8Array) {
    if (val.length === 0) return 0;
    const d = parseProtoMap(val, 4096);
    if (!d.has(1) && !d.has(2)) return null;
    const sec = nonNegInt(d.get(1) ?? 0);
    const nanos = nonNegInt(d.get(2) ?? 0);
    if (sec === null || nanos === null || sec > 86_400 * 30 || nanos >= 1e9) return null;
    return sec * 1_000 + nanos / 1e6;
  }
  return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : null;
}

function decodeProtoModel(val: ProtoVal | undefined): string | null {
  if (val instanceof Uint8Array) {
    const s = Buffer.from(val).toString("utf8").trim();
    return /^[a-z0-9][a-z0-9._/ ()-]{0,127}$/i.test(s) ? s : null;
  }
  return null;
}

function xmlTagBytes(xml: string, tag: string): number {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, "gi");
  let total = 0;
  for (const m of xml.matchAll(re)) {
    total += Buffer.byteLength(m[0], "utf8");
  }
  return total;
}

interface AntigravityGenRow {
  model: string | null;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  hasUsage: boolean;
  ttftMs: number | null;
  streamMs: number | null;
  durationMs: number | null;
}

function decodeAntigravityGenSummary(blob: unknown): AntigravityGenRow | null {
  const outer = parseProtoMap(blob, MAX_PROTO_BYTES);
  const innerRaw = outer.get(1);
  if (!(innerRaw instanceof Uint8Array)) return null;
  const inner = parseProtoMap(innerRaw, MAX_PROTO_BYTES);
  if (inner.size === 0) return null;

  const model = decodeProtoModel(inner.get(19));
  const ttftMs = decodeProtoDurationMs(inner.get(11));
  const streamMs = decodeProtoDurationMs(inner.get(12));

  const f4Raw = inner.get(4);
  let hasUsage = false;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  if (f4Raw instanceof Uint8Array) {
    const f4 = parseProtoMap(f4Raw, 64 * 1024);
    inputTokens = nonNegInt(f4.get(2)) ?? 0;
    outputTokens = nonNegInt(f4.get(3)) ?? 0;
    cacheReadTokens = nonNegInt(f4.get(5)) ?? 0;
    hasUsage = inputTokens > 0 || cacheReadTokens > 0 || outputTokens > 0;
  }

  let durationMs: number | null = null;
  if (hasUsage) {
    if (ttftMs !== null && streamMs !== null) durationMs = ttftMs + streamMs;
    else durationMs = streamMs ?? ttftMs;
  } else if (streamMs !== null && streamMs <= 250 && ttftMs !== null) {
    durationMs = ttftMs + streamMs;
  } else {
    durationMs = streamMs;
  }

  return {
    model,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    hasUsage,
    ttftMs,
    streamMs,
    durationMs,
  };
}

function decodeAntigravityLatestBreakdown(
  blob: unknown,
  contextUsedTokens: number | null,
): { exact: boolean; items: ContextCategoryItem[] } {
  const outer = parseProtoMap(blob, MAX_PROTO_BYTES);
  const innerRaw = outer.get(1);
  if (!(innerRaw instanceof Uint8Array)) return { exact: false, items: [] };
  const innerEntries = parseProtoEntries(innerRaw, MAX_PROTO_BYTES);
  if (innerEntries.length === 0) return { exact: false, items: [] };

  let systemXml = "";
  let mcpToolBytes = 0;
  let systemToolBytes = 0;
  const msgTokens: Record<
    "user_messages" | "agent_responses" | "tool_calls" | "system_messages",
    number
  > = {
    user_messages: 0,
    agent_responses: 0,
    tool_calls: 0,
    system_messages: 0,
  };
  let hasMessages = false;

  for (const [fn, val] of innerEntries) {
    if (fn === 1 && val instanceof Uint8Array) {
      systemXml = Buffer.from(val).toString("utf8");
    } else if (fn === 8 && val instanceof Uint8Array) {
      const toolFields = parseProtoMap(val, 256 * 1024);
      const nameRaw = toolFields.get(1);
      const name =
        nameRaw instanceof Uint8Array ? Buffer.from(nameRaw).toString("utf8").toLowerCase() : "";
      if (name.startsWith("mcp_") || name.includes(":")) mcpToolBytes += val.length;
      else systemToolBytes += val.length;
    } else if (fn === 2 && val instanceof Uint8Array) {
      hasMessages = true;
      const msgEntries = parseProtoEntries(val, 4 * 1024 * 1024);
      let role = 0;
      let tokens = 0;
      let hasToolCall = false;
      let textPrefix = "";
      for (const [mfn, mval] of msgEntries) {
        if (mfn === 2 && typeof mval === "number") role = mval;
        else if (mfn === 4 && typeof mval === "number" && Number.isFinite(mval) && mval >= 0) {
          tokens = mval;
        } else if (mfn === 6) {
          hasToolCall = true;
        } else if (mfn === 3 && mval instanceof Uint8Array && !textPrefix) {
          textPrefix = Buffer.from(mval.subarray(0, Math.min(160, mval.length))).toString("utf8");
        }
      }
      if (tokens <= 0) continue;
      if (role === 4 || hasToolCall) {
        msgTokens.tool_calls += tokens;
      } else if (role === 2) {
        msgTokens.agent_responses += tokens;
      } else if (role === 1) {
        if (
          textPrefix.includes("<SYSTEM_MESSAGE>") ||
          textPrefix.includes("<EPHEMERAL_MESSAGE>")
        ) {
          msgTokens.system_messages += tokens;
        } else {
          msgTokens.user_messages += tokens;
        }
      }
    }
  }

  const map = new Map<ContextCategoryKey, number>();
  for (const [k, v] of Object.entries(msgTokens) as Array<[ContextCategoryKey, number]>) {
    if (v > 0) map.set(k, v);
  }

  const msgSum =
    msgTokens.user_messages +
    msgTokens.agent_responses +
    msgTokens.tool_calls +
    msgTokens.system_messages;

  const rulesBytes = xmlTagBytes(systemXml, "user_rules");
  const skillsBytes = xmlTagBytes(systemXml, "skills");
  const subagentsBytes = xmlTagBytes(systemXml, "subagents");
  const mcpPromptBytes = xmlTagBytes(systemXml, "mcp_servers");
  const systemXmlBytes = Buffer.byteLength(systemXml, "utf8");
  const coreSystemBytes = Math.max(
    0,
    systemXmlBytes - rulesBytes - skillsBytes - subagentsBytes - mcpPromptBytes,
  );

  const overheadWeights: Array<readonly [ContextCategoryKey, number]> = [
    ["system_prompt", coreSystemBytes],
    ["system_tools", systemToolBytes],
    ["rules", rulesBytes],
    ["skills", skillsBytes],
    ["subagents", subagentsBytes],
    ["mcp_tools", mcpPromptBytes + mcpToolBytes],
  ];
  const overheadWeightSum = overheadWeights.reduce((s, [, w]) => s + w, 0);

  const overheadTokens =
    contextUsedTokens !== null
      ? Math.max(0, contextUsedTokens - msgSum)
      : overheadWeightSum > 0
        ? Math.round(overheadWeightSum / 3.5)
        : 0;

  let apportioned = false;
  if (overheadTokens > 0 && overheadWeightSum > 0) {
    const shares = allocateLargestRemainder(overheadTokens, overheadWeights);
    for (const [k, v] of shares) {
      map.set(k, (map.get(k) ?? 0) + v);
      apportioned = true;
    }
  }

  return {
    exact: hasMessages && contextUsedTokens !== null && !apportioned && msgSum === contextUsedTokens,
    items: breakdownMapToArray(map),
  };
}

async function resolveAntigravityDbPath(
  cliId: string,
  homeDir: string,
): Promise<string | null> {
  if (!isSafeSingleSegmentId(cliId)) return null;
  const candidateRoots = [
    process.env.ANTIGRAVITY_DATA_DIR,
    process.env.ANTIGRAVITY_CLI_DIR,
    path.join(homeDir, ".gemini", "antigravity-cli"),
    path.join(homeDir, ".gemini", "antigravity"),
  ].filter((x): x is string => Boolean(x));

  for (const root of candidateRoots) {
    const convDir = path.join(root, "conversations");
    const dbPath = path.join(convDir, `${cliId}.db`);
    if (!isInsideBase(dbPath, convDir)) continue;
    if (await safeLstatRegular(dbPath)) return dbPath;
  }
  return null;
}

async function parseAntigravityDb(
  dbPath: string,
  fallbackModel: string | null,
): Promise<SessionTelemetry | null> {
  const st = await safeLstatRegular(dbPath);
  if (!st) return null;
  const walSt = await safeLstatRegular(`${dbPath}-wal`);
  const fingerprint = `${st.mtimeMs}:${st.size}:${walSt?.mtimeMs ?? 0}:${walSt?.size ?? 0}`;
  const cacheKey = `agy-db:${dbPath}`;
  const cached = getCached(cacheKey, fingerprint);
  if (cached) return cached;

  let sqliteMod: { DatabaseSync: new (location: string, opts?: Record<string, unknown>) => {
    prepare(sql: string): { all(): Array<{ idx: number; data: Uint8Array }> };
    close(): void;
  } };
  try {
    const sqliteSpec: string = "node:sqlite";
    sqliteMod = (await import(sqliteSpec)) as unknown as typeof sqliteMod;
  } catch {
    return null;
  }

  const targetUri = walSt
    ? dbPath
    : `${pathToFileURL(dbPath).href}?immutable=1`;

  let rows: Array<{ idx: number; data: Uint8Array }> = [];
  let db: ReturnType<typeof Object> & {
    prepare(sql: string): { all(): Array<{ idx: number; data: Uint8Array }> };
    close(): void;
  };
  try {
    db = new sqliteMod.DatabaseSync(targetUri, { readOnly: true });
    try {
      rows = db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx ASC").all();
    } finally {
      db.close();
    }
  } catch {
    return null;
  }

  if (rows.length === 0) return null;

  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let stepCount = 0;

  let latestModel: string | null = fallbackModel;
  let latestUsed: number | null = null;
  let latestCacheRead: number | null = null;
  let latestNewInput: number | null = null;
  let latestBlob: Uint8Array | null = null;

  let lastSpeed: number | null = null;
  let speedOutputSum = 0;
  let speedDurationSum = 0;

  let lastTtft: number | null = null;
  let ttftSum = 0;
  let ttftCount = 0;

  let lastTurnMs: number | null = null;
  let turnSum = 0;
  let turnCount = 0;

  for (const row of rows) {
    const gen = decodeAntigravityGenSummary(row.data);
    if (!gen) continue;
    if (gen.model) latestModel = gen.model;

    if (gen.hasUsage) {
      stepCount += 1;
      totalInput += gen.inputTokens;
      totalCacheRead += gen.cacheReadTokens;
      totalOutput += gen.outputTokens;

      const stepCtx = gen.inputTokens + gen.cacheReadTokens;
      if (stepCtx > 0) {
        latestUsed = stepCtx;
        latestCacheRead = gen.cacheReadTokens;
        latestNewInput = gen.inputTokens;
        latestBlob = row.data;
      }

      if (gen.ttftMs !== null && gen.ttftMs >= 0 && gen.ttftMs < 600_000) {
        lastTtft = Math.round(gen.ttftMs);
        ttftSum += gen.ttftMs;
        ttftCount += 1;
      }

      if (gen.durationMs !== null && gen.durationMs >= 25 && gen.durationMs < 3_600_000) {
        lastTurnMs = Math.round(gen.durationMs);
        turnSum += gen.durationMs;
        turnCount += 1;

        const spd = computeSpeed(gen.outputTokens, gen.durationMs);
        if (spd !== null) {
          lastSpeed = spd;
          speedOutputSum += gen.outputTokens;
          speedDurationSum += gen.durationMs;
        }
      }
    }
  }

  if (stepCount === 0 && latestUsed === null) return null;

  const contextMax = inferContextWindowMaxTokens(latestModel, "antigravity");
  const contextPercent =
    latestUsed !== null && contextMax > 0
      ? Math.min(100, Math.round((latestUsed / contextMax) * 1000) / 10)
      : null;

  const cacheHitRate =
    latestUsed !== null && latestUsed > 0 && latestCacheRead !== null
      ? Math.round((latestCacheRead / latestUsed) * 1000) / 10
      : null;

  const totalPrompt = totalInput + totalCacheRead;
  const sessionCacheHitRate =
    totalPrompt > 0 ? Math.round((totalCacheRead / totalPrompt) * 1000) / 10 : null;

  const breakdown = latestBlob
    ? decodeAntigravityLatestBreakdown(latestBlob, latestUsed)
    : { exact: false, items: [] };

  const result: SessionTelemetry = {
    source: "antigravity-db",
    model: latestModel,
    contextUsedTokens: latestUsed,
    contextMaxTokens: contextMax,
    contextPercent,
    cachedInputTokens: latestCacheRead,
    newInputTokens: latestNewInput,
    cacheHitRate,
    sessionCacheHitRate,
    totalTokens: totalInput + totalCacheRead + totalOutput,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    stepCount,
    lastSpeedTokPerSec: lastSpeed,
    avgSpeedTokPerSec: computeSpeed(speedOutputSum, speedDurationSum),
    lastTtftMs: lastTtft,
    avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
    lastTurnDurationMs: lastTurnMs,
    avgTurnDurationMs: turnCount > 0 ? Math.round(turnSum / turnCount) : null,
    breakdownExact: breakdown.exact,
    breakdown: breakdown.items,
    updatedAtMs: Date.now(),
  };

  setCached(cacheKey, fingerprint, result);
  return result;
}

// ---------------------------------------------------------------------------
// Streaming JSONL Parsers (Antigravity fallback, Claude Code, Codex)
// ---------------------------------------------------------------------------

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

function parseTimestampMs(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val > 1e12 ? val : val * 1_000;
  }
  if (typeof val === "string" && val.length > 0) {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

async function parseAntigravityJsonl(
  filePath: string,
  fallbackModel: string | null,
): Promise<SessionTelemetry | null> {
  const st = await safeLstatRegular(filePath);
  if (!st) return null;
  const fingerprint = `${st.mtimeMs}:${st.size}`;
  const cacheKey = `agy-jsonl:${filePath}`;
  const cached = getCached(cacheKey, fingerprint);
  if (cached) return cached;

  let totalInput = 0;
  let totalCache = 0;
  let totalOutput = 0;
  let stepCount = 0;
  let latestModel: string | null = fallbackModel;
  let latestUsed: number | null = null;
  let latestCache: number | null = null;
  let latestNew: number | null = null;

  let pendingPlannerStartMs: number | null = null;
  let pendingPlannerOut = 0;
  let lastTurnMs: number | null = null;
  let turnSum = 0;
  let turnCount = 0;
  let lastSpeed: number | null = null;
  let speedOutSum = 0;
  let speedDurSum = 0;

  const weights: Record<"user_messages" | "agent_responses" | "tool_calls" | "system_messages", number> = {
    user_messages: 0,
    agent_responses: 0,
    tool_calls: 0,
    system_messages: 0,
  };

  const ok = await forEachJsonlLine(filePath, (obj) => {
    const atMs = parseTimestampMs(obj.created_at);
    const type = typeof obj.type === "string" ? obj.type : "";

    if (pendingPlannerStartMs !== null && atMs !== null && atMs > pendingPlannerStartMs) {
      const dur = atMs - pendingPlannerStartMs;
      if (dur >= 100 && dur < 600_000) {
        lastTurnMs = Math.round(dur);
        turnSum += dur;
        turnCount += 1;
        const spd = computeSpeed(pendingPlannerOut, dur);
        if (spd !== null) {
          lastSpeed = spd;
          speedOutSum += pendingPlannerOut;
          speedDurSum += dur;
        }
      }
      pendingPlannerStartMs = null;
      pendingPlannerOut = 0;
    }

    if (type === "USER_INPUT") {
      if (typeof obj.content === "string") weights.user_messages += obj.content.length;
    } else if (type === "SYSTEM_MESSAGE") {
      if (typeof obj.content === "string") weights.system_messages += obj.content.length;
    } else if (type === "GENERIC") {
      if (typeof obj.content === "string") weights.tool_calls += obj.content.length;
    } else if (type === "PLANNER_RESPONSE") {
      if (typeof obj.model === "string" && obj.model) latestModel = obj.model;
      const inp = nonNegInt(obj.input_tokens) ?? 0;
      const cache = nonNegInt(obj.cache_read_tokens) ?? 0;
      const out = nonNegInt(obj.output_tokens) ?? 0;
      if (typeof obj.response === "string") weights.agent_responses += obj.response.length;
      if (typeof obj.thinking === "string") weights.agent_responses += obj.thinking.length;
      if (Array.isArray(obj.tool_calls)) weights.tool_calls += JSON.stringify(obj.tool_calls).length;

      if (inp > 0 || cache > 0 || out > 0) {
        stepCount += 1;
        totalInput += inp;
        totalCache += cache;
        totalOutput += out;
        if (inp + cache > 0) {
          latestUsed = inp + cache;
          latestCache = cache;
          latestNew = inp;
        }
        pendingPlannerStartMs = atMs;
        pendingPlannerOut = out;
      }
    }
  });

  if (!ok || (stepCount === 0 && latestUsed === null)) return null;

  const contextMax = inferContextWindowMaxTokens(latestModel, "antigravity");
  const contextPercent =
    latestUsed !== null && contextMax > 0
      ? Math.min(100, Math.round((latestUsed / contextMax) * 1000) / 10)
      : null;
  const cacheHitRate =
    latestUsed !== null && latestUsed > 0 && latestCache !== null
      ? Math.round((latestCache / latestUsed) * 1000) / 10
      : null;
  const totalPrompt = totalInput + totalCache;
  const sessionCacheHitRate =
    totalPrompt > 0 ? Math.round((totalCache / totalPrompt) * 1000) / 10 : null;

  const breakdownMap =
    latestUsed !== null
      ? allocateLargestRemainder(latestUsed, [
          ["user_messages", weights.user_messages],
          ["agent_responses", weights.agent_responses],
          ["tool_calls", weights.tool_calls],
          ["system_messages", weights.system_messages],
        ])
      : new Map<ContextCategoryKey, number>();

  const result: SessionTelemetry = {
    source: "antigravity-jsonl",
    model: latestModel,
    contextUsedTokens: latestUsed,
    contextMaxTokens: contextMax,
    contextPercent,
    cachedInputTokens: latestCache,
    newInputTokens: latestNew,
    cacheHitRate,
    sessionCacheHitRate,
    totalTokens: totalInput + totalCache + totalOutput,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCache,
    totalOutputTokens: totalOutput,
    stepCount,
    lastSpeedTokPerSec: lastSpeed,
    avgSpeedTokPerSec: computeSpeed(speedOutSum, speedDurSum),
    lastTtftMs: null,
    avgTtftMs: null,
    lastTurnDurationMs: lastTurnMs,
    avgTurnDurationMs: turnCount > 0 ? Math.round(turnSum / turnCount) : null,
    breakdownExact: false,
    breakdown: breakdownMapToArray(breakdownMap),
    updatedAtMs: Date.now(),
  };

  setCached(cacheKey, fingerprint, result);
  return result;
}

async function parseClaudeJsonl(
  filePath: string,
  fallbackModel: string | null,
): Promise<SessionTelemetry | null> {
  const st = await safeLstatRegular(filePath);
  if (!st) return null;
  const fingerprint = `${st.mtimeMs}:${st.size}`;
  const cacheKey = `claude-jsonl:${filePath}`;
  const cached = getCached(cacheKey, fingerprint);
  if (cached) return cached;

  interface ClaudeMsgAgg {
    model: string | null;
    input: number;
    cacheCreate: number;
    cacheRead: number;
    output: number;
    firstAtMs: number | null;
    lastAtMs: number | null;
    userOriginMs: number | null;
  }

  const byMsgId = new Map<string, ClaudeMsgAgg>();
  let anonIdx = 0;
  let lastUserAtMs: number | null = null;
  let lastTurnDurationMs: number | null = null;
  let turnDurSum = 0;
  let turnDurCount = 0;
  let latestModel: string | null = fallbackModel;

  const weights: Record<
    "user_messages" | "agent_responses" | "tool_calls" | "system_prompt" | "skills",
    number
  > = {
    user_messages: 0,
    agent_responses: 0,
    tool_calls: 0,
    system_prompt: 0,
    skills: 0,
  };

  const ok = await forEachJsonlLine(filePath, (obj) => {
    const atMs = parseTimestampMs(obj.timestamp);
    const type = typeof obj.type === "string" ? obj.type : "";
    const subtype = typeof obj.subtype === "string" ? obj.subtype : "";

    if (subtype === "turn_duration") {
      const dur = nonNegInt(obj.durationMs);
      if (dur !== null && dur >= 25 && dur < 3_600_000) {
        lastTurnDurationMs = dur;
        turnDurSum += dur;
        turnDurCount += 1;
      }
      return;
    }

    if (type === "user") {
      if (atMs !== null) lastUserAtMs = atMs;
      const msg = obj.message as Record<string, unknown> | undefined;
      const content = msg?.content;
      if (typeof content === "string") {
        if (content.includes("<system-reminder>") || content.includes("SKILL.md")) {
          weights.skills += content.length;
        } else {
          weights.user_messages += content.length;
        }
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          const len = JSON.stringify(b).length;
          if (b.type === "tool_result") weights.tool_calls += len;
          else weights.user_messages += len;
        }
      }
      return;
    }

    if (type === "system") {
      const content = (obj.message as Record<string, unknown> | undefined)?.content ?? obj.content;
      if (content) weights.system_prompt += JSON.stringify(content).length;
      return;
    }

    if (type === "assistant") {
      const msg = obj.message as Record<string, unknown> | undefined;
      if (!msg) return;
      if (typeof msg.model === "string" && msg.model) latestModel = msg.model;

      const content = msg.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          const len = JSON.stringify(b).length;
          if (b.type === "tool_use") weights.tool_calls += len;
          else weights.agent_responses += len;
        }
      }

      const usage = msg.usage as Record<string, unknown> | undefined;
      if (!usage) return;

      const msgId = typeof msg.id === "string" && msg.id ? msg.id : `anon-${++anonIdx}`;
      const existing = byMsgId.get(msgId);
      const input = nonNegInt(usage.input_tokens) ?? 0;
      const cacheCreate = nonNegInt(usage.cache_creation_input_tokens) ?? 0;
      const cacheRead = nonNegInt(usage.cache_read_input_tokens) ?? 0;
      const output = nonNegInt(usage.output_tokens) ?? 0;

      if (!existing) {
        byMsgId.set(msgId, {
          model: typeof msg.model === "string" ? msg.model : latestModel,
          input,
          cacheCreate,
          cacheRead,
          output,
          firstAtMs: atMs,
          lastAtMs: atMs,
          userOriginMs: lastUserAtMs,
        });
      } else {
        existing.input = Math.max(existing.input, input);
        existing.cacheCreate = Math.max(existing.cacheCreate, cacheCreate);
        existing.cacheRead = Math.max(existing.cacheRead, cacheRead);
        existing.output = Math.max(existing.output, output);
        if (atMs !== null) {
          if (existing.firstAtMs === null || atMs < existing.firstAtMs) existing.firstAtMs = atMs;
          if (existing.lastAtMs === null || atMs > existing.lastAtMs) existing.lastAtMs = atMs;
        }
      }
    }
  });

  if (!ok || byMsgId.size === 0) return null;

  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let latestUsed: number | null = null;
  let latestCache: number | null = null;
  let latestNew: number | null = null;

  let lastSpeed: number | null = null;
  let speedOutSum = 0;
  let speedDurSum = 0;

  let lastTtft: number | null = null;
  let ttftSum = 0;
  let ttftCount = 0;

  let derivedLastTurn: number | null = null;
  let derivedTurnSum = 0;
  let derivedTurnCount = 0;

  for (const m of byMsgId.values()) {
    const newIn = m.input + m.cacheCreate;
    totalInput += newIn;
    totalCacheRead += m.cacheRead;
    totalOutput += m.output;
    const ctx = newIn + m.cacheRead;
    if (ctx > 0) {
      latestUsed = ctx;
      latestCache = m.cacheRead;
      latestNew = newIn;
    }

    if (m.userOriginMs !== null && m.firstAtMs !== null && m.firstAtMs > m.userOriginMs) {
      const ttft = m.firstAtMs - m.userOriginMs;
      if (ttft >= 50 && ttft < 300_000) {
        lastTtft = Math.round(ttft);
        ttftSum += ttft;
        ttftCount += 1;
      }
    }

    let dur: number | null = null;
    if (m.firstAtMs !== null && m.lastAtMs !== null && m.lastAtMs > m.firstAtMs) {
      dur = m.lastAtMs - m.firstAtMs;
    } else if (m.userOriginMs !== null && m.lastAtMs !== null && m.lastAtMs > m.userOriginMs) {
      dur = m.lastAtMs - m.userOriginMs;
    }
    if (dur !== null && dur >= 50 && dur < 600_000) {
      derivedLastTurn = Math.round(dur);
      derivedTurnSum += dur;
      derivedTurnCount += 1;
      const spd = computeSpeed(m.output, dur);
      if (spd !== null) {
        lastSpeed = spd;
        speedOutSum += m.output;
        speedDurSum += dur;
      }
    }
  }

  const contextMax = inferContextWindowMaxTokens(latestModel, "claude");
  const contextPercent =
    latestUsed !== null && contextMax > 0
      ? Math.min(100, Math.round((latestUsed / contextMax) * 1000) / 10)
      : null;
  const cacheHitRate =
    latestUsed !== null && latestUsed > 0 && latestCache !== null
      ? Math.round((latestCache / latestUsed) * 1000) / 10
      : null;
  const totalPrompt = totalInput + totalCacheRead;
  const sessionCacheHitRate =
    totalPrompt > 0 ? Math.round((totalCacheRead / totalPrompt) * 1000) / 10 : null;

  const breakdownMap =
    latestUsed !== null
      ? allocateLargestRemainder(latestUsed, [
          ["user_messages", weights.user_messages],
          ["agent_responses", weights.agent_responses],
          ["tool_calls", weights.tool_calls],
          ["system_prompt", Math.max(weights.system_prompt, 4_000)],
          ["skills", weights.skills],
        ])
      : new Map<ContextCategoryKey, number>();

  const result: SessionTelemetry = {
    source: "claude-jsonl",
    model: latestModel,
    contextUsedTokens: latestUsed,
    contextMaxTokens: contextMax,
    contextPercent,
    cachedInputTokens: latestCache,
    newInputTokens: latestNew,
    cacheHitRate,
    sessionCacheHitRate,
    totalTokens: totalInput + totalCacheRead + totalOutput,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    stepCount: byMsgId.size,
    lastSpeedTokPerSec: lastSpeed,
    avgSpeedTokPerSec: computeSpeed(speedOutSum, speedDurSum),
    lastTtftMs: lastTtft,
    avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
    lastTurnDurationMs: lastTurnDurationMs ?? derivedLastTurn,
    avgTurnDurationMs:
      turnDurCount > 0
        ? Math.round(turnDurSum / turnDurCount)
        : derivedTurnCount > 0
          ? Math.round(derivedTurnSum / derivedTurnCount)
          : null,
    breakdownExact: false,
    breakdown: breakdownMapToArray(breakdownMap),
    updatedAtMs: Date.now(),
  };

  setCached(cacheKey, fingerprint, result);
  return result;
}

async function parseCodexJsonl(
  filePath: string,
  fallbackModel: string | null,
): Promise<SessionTelemetry | null> {
  const st = await safeLstatRegular(filePath);
  if (!st) return null;
  const fingerprint = `${st.mtimeMs}:${st.size}`;
  const cacheKey = `codex-jsonl:${filePath}`;
  const cached = getCached(cacheKey, fingerprint);
  if (cached) return cached;

  let latestModel: string | null = fallbackModel;
  let contextMax: number | null = null;
  let latestUsed: number | null = null;
  let latestCache: number | null = null;
  let latestNew: number | null = null;

  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalTokens = 0;
  let stepCount = 0;

  let turnOriginMs: number | null = null;
  let lastTtft: number | null = null;
  let ttftSum = 0;
  let ttftCount = 0;
  let lastTurnMs: number | null = null;
  let turnSum = 0;
  let turnCount = 0;
  let lastSpeed: number | null = null;
  let speedOutSum = 0;
  let speedDurSum = 0;

  const weights: Record<
    "user_messages" | "agent_responses" | "tool_calls" | "system_prompt",
    number
  > = {
    user_messages: 0,
    agent_responses: 0,
    tool_calls: 0,
    system_prompt: 0,
  };

  const ok = await forEachJsonlLine(filePath, (obj) => {
    const atMs = parseTimestampMs(obj.timestamp);
    const type = typeof obj.type === "string" ? obj.type : "";
    const payload = (obj.payload ?? {}) as Record<string, unknown>;

    if (type === "turn_context") {
      if (typeof payload.model === "string" && payload.model) latestModel = payload.model;
      if (atMs !== null) turnOriginMs = atMs;
      return;
    }

    if (type === "response_item") {
      const role = typeof payload.role === "string" ? payload.role : "";
      const pType = typeof payload.type === "string" ? payload.type : "";
      const len = JSON.stringify(payload).length;
      if (pType.includes("tool") || pType.includes("function_call")) {
        weights.tool_calls += len;
      } else if (role === "user") {
        weights.user_messages += len;
        if (atMs !== null) turnOriginMs = atMs;
      } else if (role === "assistant") {
        weights.agent_responses += len;
      } else if (role === "developer" || role === "system") {
        weights.system_prompt += len;
      }
      return;
    }

    if (type === "event_msg") {
      const pType = typeof payload.type === "string" ? payload.type : "";
      const explicitTtft = nonNegInt(payload.time_to_first_token_ms);
      if (explicitTtft !== null && explicitTtft < 300_000) {
        lastTtft = explicitTtft;
        ttftSum += explicitTtft;
        ttftCount += 1;
      }
      const explicitDur = nonNegInt(payload.duration_ms);
      if (explicitDur !== null && explicitDur >= 25 && explicitDur < 3_600_000) {
        lastTurnMs = explicitDur;
        turnSum += explicitDur;
        turnCount += 1;
      }

      if (pType === "token_count") {
        const info = payload.info as Record<string, unknown> | undefined;
        if (!info) return;
        const win = nonNegInt(info.model_context_window);
        if (win && win > 0) contextMax = win;

        const tot = info.total_token_usage as Record<string, unknown> | undefined;
        if (tot) {
          const ti = nonNegInt(tot.input_tokens) ?? 0;
          const tc = nonNegInt(tot.cached_input_tokens) ?? 0;
          const to = nonNegInt(tot.output_tokens) ?? 0;
          const tt = nonNegInt(tot.total_tokens) ?? ti + to;
          // In Codex, input_tokens typically includes cached_input_tokens
          totalCacheRead = tc;
          totalInput = Math.max(0, ti - tc);
          totalOutput = to;
          totalTokens = tt;
        }

        const last = info.last_token_usage as Record<string, unknown> | undefined;
        if (last) {
          stepCount += 1;
          const li = nonNegInt(last.input_tokens) ?? 0;
          const lc = nonNegInt(last.cached_input_tokens) ?? 0;
          const lo = nonNegInt(last.output_tokens) ?? 0;
          if (li > 0) {
            latestUsed = li;
            latestCache = Math.min(lc, li);
            latestNew = Math.max(0, li - latestCache);
          }

          if (turnOriginMs !== null && atMs !== null && atMs > turnOriginMs) {
            const dur = atMs - turnOriginMs;
            if (dur >= 50 && dur < 600_000) {
              if (explicitDur === null) {
                lastTurnMs = Math.round(dur);
                turnSum += dur;
                turnCount += 1;
              }
              const spd = computeSpeed(lo, dur);
              if (spd !== null) {
                lastSpeed = spd;
                speedOutSum += lo;
                speedDurSum += dur;
              }
            }
            turnOriginMs = atMs;
          }
        }
      }
    }
  });

  if (!ok || (stepCount === 0 && latestUsed === null && totalTokens === 0)) return null;

  const effectiveMax = contextMax ?? inferContextWindowMaxTokens(latestModel, "codex");
  const contextPercent =
    latestUsed !== null && effectiveMax > 0
      ? Math.min(100, Math.round((latestUsed / effectiveMax) * 1000) / 10)
      : null;
  const cacheHitRate =
    latestUsed !== null && latestUsed > 0 && latestCache !== null
      ? Math.round((latestCache / latestUsed) * 1000) / 10
      : null;
  const totalPrompt = totalInput + totalCacheRead;
  const sessionCacheHitRate =
    totalPrompt > 0 ? Math.round((totalCacheRead / totalPrompt) * 1000) / 10 : null;

  const breakdownMap =
    latestUsed !== null
      ? allocateLargestRemainder(latestUsed, [
          ["user_messages", weights.user_messages],
          ["agent_responses", weights.agent_responses],
          ["tool_calls", weights.tool_calls],
          ["system_prompt", Math.max(weights.system_prompt, 3_000)],
        ])
      : new Map<ContextCategoryKey, number>();

  const result: SessionTelemetry = {
    source: "codex-jsonl",
    model: latestModel,
    contextUsedTokens: latestUsed,
    contextMaxTokens: effectiveMax,
    contextPercent,
    cachedInputTokens: latestCache,
    newInputTokens: latestNew,
    cacheHitRate,
    sessionCacheHitRate,
    totalTokens: totalTokens || totalInput + totalCacheRead + totalOutput,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    stepCount,
    lastSpeedTokPerSec: lastSpeed,
    avgSpeedTokPerSec: computeSpeed(speedOutSum, speedDurSum),
    lastTtftMs: lastTtft,
    avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
    lastTurnDurationMs: lastTurnMs,
    avgTurnDurationMs: turnCount > 0 ? Math.round(turnSum / turnCount) : null,
    breakdownExact: false,
    breakdown: breakdownMapToArray(breakdownMap),
    updatedAtMs: Date.now(),
  };

  setCached(cacheKey, fingerprint, result);
  return result;
}

async function parsePiJsonl(
  filePath: string,
  fallbackModel: string | null,
): Promise<SessionTelemetry | null> {
  const st = await safeLstatRegular(filePath);
  if (!st) return null;
  const fingerprint = `${st.mtimeMs}:${st.size}`;
  const cacheKey = `pi-jsonl:${filePath}`;
  const cached = getCached(cacheKey, fingerprint);
  if (cached) return cached;

  let latestModel: string | null = fallbackModel;
  let latestUsed: number | null = null;
  let latestCache: number | null = null;
  let latestNew: number | null = null;

  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let stepCount = 0;

  let lastOriginMs: number | null = null;
  let lastTurnMs: number | null = null;
  let turnSum = 0;
  let turnCount = 0;
  let lastSpeed: number | null = null;
  let speedOutSum = 0;
  let speedDurSum = 0;

  let weights = {
    user_messages: 0,
    agent_responses: 0,
    tool_calls: 0,
    system_prompt: 0,
  };

  const ok = await forEachJsonlLine(filePath, (obj) => {
    const type = typeof obj.type === "string" ? obj.type : "";
    const atMs = parseTimestampMs(obj.timestamp);

    if (type === "model_change") {
      if (typeof obj.modelId === "string" && obj.modelId) {
        latestModel = obj.modelId;
      }
      return;
    }

    if (type === "compaction") {
      // Reset approximate content weights after compaction
      weights = { user_messages: 0, agent_responses: 0, tool_calls: 0, system_prompt: 4_000 };
      return;
    }

    if (type !== "message") return;
    const msg = obj.message as Record<string, unknown> | undefined;
    if (!msg) return;

    const role = typeof msg.role === "string" ? msg.role : "";
    const msgAtMs = parseTimestampMs(msg.timestamp) ?? atMs;

    if (role === "user") {
      if (msgAtMs !== null) lastOriginMs = msgAtMs;
      const content = msg.content;
      if (typeof content === "string") weights.user_messages += content.length;
      else if (Array.isArray(content)) weights.user_messages += JSON.stringify(content).length;
      return;
    }

    if (role === "toolResult") {
      if (msgAtMs !== null) lastOriginMs = msgAtMs;
      const content = msg.content;
      if (content) weights.tool_calls += JSON.stringify(content).length;
      return;
    }

    if (role === "assistant") {
      if (typeof msg.model === "string" && msg.model) latestModel = msg.model;
      else if (typeof msg.responseModel === "string" && msg.responseModel) {
        latestModel = msg.responseModel;
      }

      const content = msg.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          const len = JSON.stringify(b).length;
          if (b.type === "toolCall" || b.type === "tool_use") weights.tool_calls += len;
          else weights.agent_responses += len;
        }
      }

      const usage = msg.usage as Record<string, unknown> | undefined;
      if (!usage) return;

      const inp = nonNegInt(usage.input) ?? 0;
      const cacheRead = nonNegInt(usage.cacheRead) ?? 0;
      const cacheWrite = nonNegInt(usage.cacheWrite) ?? 0;
      const out = nonNegInt(usage.output) ?? 0;
      const stepNew = inp + cacheWrite;
      const stepPrompt = stepNew + cacheRead;

      if (stepPrompt > 0 || out > 0) {
        stepCount += 1;
        totalInput += stepNew;
        totalCacheRead += cacheRead;
        totalOutput += out;

        if (stepPrompt > 0) {
          latestUsed = stepPrompt;
          latestCache = cacheRead;
          latestNew = stepNew;
        }

        let dur = nonNegInt(msg.durationMs);
        if (dur === null && lastOriginMs !== null && msgAtMs !== null && msgAtMs > lastOriginMs) {
          const delta = msgAtMs - lastOriginMs;
          if (delta >= 25 && delta < 600_000) dur = Math.round(delta);
        }
        if (dur !== null && dur >= 25 && dur < 3_600_000) {
          lastTurnMs = dur;
          turnSum += dur;
          turnCount += 1;
          const spd = computeSpeed(out, dur);
          if (spd !== null) {
            lastSpeed = spd;
            speedOutSum += out;
            speedDurSum += dur;
          }
        }
        if (msgAtMs !== null) lastOriginMs = msgAtMs;
      }
    }
  });

  if (!ok || (stepCount === 0 && latestUsed === null)) return null;

  const contextMax = inferContextWindowMaxTokens(latestModel, "pi");
  const contextPercent =
    latestUsed !== null && contextMax > 0
      ? Math.min(100, Math.round((latestUsed / contextMax) * 1000) / 10)
      : null;
  const cacheHitRate =
    latestUsed !== null && latestUsed > 0 && latestCache !== null
      ? Math.min(100, Math.max(0, Math.round((latestCache / latestUsed) * 1000) / 10))
      : null;
  const totalPrompt = totalInput + totalCacheRead;
  const sessionCacheHitRate =
    totalPrompt > 0
      ? Math.min(100, Math.max(0, Math.round((totalCacheRead / totalPrompt) * 1000) / 10))
      : null;

  const breakdownMap =
    latestUsed !== null
      ? allocateLargestRemainder(latestUsed, [
          ["user_messages", weights.user_messages],
          ["agent_responses", weights.agent_responses],
          ["tool_calls", weights.tool_calls],
          ["system_prompt", Math.max(weights.system_prompt, 4_000)],
        ])
      : new Map<ContextCategoryKey, number>();

  const result: SessionTelemetry = {
    source: "pi-jsonl",
    model: latestModel,
    contextUsedTokens: latestUsed,
    contextMaxTokens: contextMax,
    contextPercent,
    cachedInputTokens: latestCache,
    newInputTokens: latestNew,
    cacheHitRate,
    sessionCacheHitRate,
    totalTokens: totalInput + totalCacheRead + totalOutput,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    stepCount,
    lastSpeedTokPerSec: lastSpeed,
    avgSpeedTokPerSec: computeSpeed(speedOutSum, speedDurSum),
    lastTtftMs: null,
    avgTtftMs: null,
    lastTurnDurationMs: lastTurnMs,
    avgTurnDurationMs: turnCount > 0 ? Math.round(turnSum / turnCount) : null,
    breakdownExact: false,
    breakdown: breakdownMapToArray(breakdownMap),
    updatedAtMs: Date.now(),
  };

  setCached(cacheKey, fingerprint, result);
  return result;
}

// ---------------------------------------------------------------------------
// Main RPC Handler: status.telemetry
// ---------------------------------------------------------------------------

export async function readSessionTelemetry(
  input: RpcInput<typeof readSessionTelemetryRpc>,
): Promise<SessionTelemetry> {
  const homeDir = os.homedir();
  const paseoHome = process.env.PASEO_HOME || path.join(homeDir, ".paseo");
  const provider = input.provider.toLowerCase();
  const fallbackModel = input.model ?? null;

  // 1. Antigravity: prefer read-only SQLite gen_metadata (exact TTFT, duration, breakdown), fallback to transcript.jsonl
  if (provider.includes("antigravity") || provider === "agy") {
    if (isSafeSingleSegmentId(input.cliId)) {
      const dbPath = await resolveAntigravityDbPath(input.cliId, homeDir);
      if (dbPath) {
        const dbResult = await parseAntigravityDb(dbPath, fallbackModel);
        if (dbResult) return dbResult;
      }
    }
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const jsonlResult = await parseAntigravityJsonl(transcriptPath, fallbackModel);
      if (jsonlResult) return jsonlResult;
    }
    // 4. Pi / OMP
  if (provider.includes("pi") || provider.includes("omp")) {
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const res = await parsePiJsonl(transcriptPath, fallbackModel);
      if (res) return res;
    }
    return emptyTelemetry();
  }

  return emptyTelemetry();
  }

  // 2. Claude Code
  if (provider.includes("claude")) {
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const res = await parseClaudeJsonl(transcriptPath, fallbackModel);
      if (res) return res;
    }
    // 4. Pi / OMP
  if (provider.includes("pi") || provider.includes("omp")) {
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const res = await parsePiJsonl(transcriptPath, fallbackModel);
      if (res) return res;
    }
    return emptyTelemetry();
  }

  return emptyTelemetry();
  }

  // 3. Codex
  if (provider.includes("codex")) {
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const res = await parseCodexJsonl(transcriptPath, fallbackModel);
      if (res) return res;
    }
    // 4. Pi / OMP
  if (provider.includes("pi") || provider.includes("omp")) {
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const res = await parsePiJsonl(transcriptPath, fallbackModel);
      if (res) return res;
    }
    return emptyTelemetry();
  }

  return emptyTelemetry();
  }

  // 4. Pi / OMP
  if (provider.includes("pi") || provider.includes("omp")) {
    const { transcriptPath } = await resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    );
    if (transcriptPath) {
      const res = await parsePiJsonl(transcriptPath, fallbackModel);
      if (res) return res;
    }
    return emptyTelemetry();
  }

  return emptyTelemetry();
}
