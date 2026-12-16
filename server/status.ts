import type { RpcInput } from "@getpaseo/plugin";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ResolvedHostPaths } from "../shared/status";
import { resolveSessionStatusRpc } from "../shared/status";

/**
 * Accepts only plain single-segment session/agent identifiers (no path separators,
 * NUL bytes, or parent-directory traversal segments).
 */
export function isSafeSingleSegmentId(value: string | null | undefined): value is string {
  if (!value || value.length === 0 || value.length > 200) return false;
  if (value === "." || value === "..") return false;
  if (value.includes("/") || value.includes("\\") || value.includes("\0")) return false;
  if (value.includes("..")) return false;
  return true;
}

/**
 * Checks whether a resolved path lies strictly inside one of the allowed base directories.
 */
export function isInsideBase(targetPath: string, baseDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedBase = path.resolve(baseDir);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function isFile(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function isDir(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Bounded recursive search for a file matching a predicate (prevents runaway scans).
 */
async function findFileBounded(
  rootDir: string,
  match: (fileName: string) => boolean,
  maxDepth: number,
  maxEntries = 4000,
): Promise<string | null> {
  if (!(await isDir(rootDir))) return null;
  let visited = 0;

  async function walk(dir: string, depth: number): Promise<string | null> {
    if (depth < 0 || visited >= maxEntries) return null;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    // Check files in this directory first
    for (const entry of entries) {
      visited += 1;
      if (visited > maxEntries) return null;
      if (entry.isFile() && match(entry.name)) {
        return path.join(dir, entry.name);
      }
    }

    if (depth === 0) return null;

    // Sort subdirectories descending so newer YYYY/MM/DD folders are checked first
    const subdirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a));

    for (const sub of subdirs) {
      const found = await walk(path.join(dir, sub), depth - 1);
      if (found) return found;
    }
    return null;
  }

  return walk(rootDir, maxDepth);
}

async function resolvePaseoAgentRecord(
  paseoHome: string,
  cwd: string,
  agentId: string,
): Promise<string | null> {
  if (!isSafeSingleSegmentId(agentId)) return null;
  const agentsDir = path.join(paseoHome, "agents");
  if (!(await isDir(agentsDir))) return null;

  const fileName = `${agentId}.json`;

  // Fast path: derive slug from cwd (e.g. /path/to/project -> path-to-project)
  if (cwd) {
    const slug = cwd
      .replace(/^[\\/]+/, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug && isSafeSingleSegmentId(slug)) {
      const direct = path.join(agentsDir, slug, fileName);
      if (isInsideBase(direct, agentsDir) && (await isFile(direct))) {
        return direct;
      }
    }
  }

  // Fallback: scan 1 level under ~/.paseo/agents/*/<agentId>.json
  try {
    const entries = await fs.readdir(agentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(agentsDir, entry.name, fileName);
      if (isInsideBase(candidate, agentsDir) && (await isFile(candidate))) {
        return candidate;
      }
    }
  } catch {
    // Ignore read errors
  }

  return null;
}

export async function resolveProviderTranscript(
  provider: string,
  cwd: string,
  cliId: string | null,
  rawSessionId: string | null,
  homeDir: string,
  paseoHome: string,
): Promise<{ transcriptPath: string | null; transcriptDir: string | null }> {
  const p = provider.toLowerCase();

  // Direct file path (e.g. Pi session jsonl path), restricted to homeDir / paseoHome
  for (const maybePath of [cliId, rawSessionId]) {
    if (
      maybePath &&
      !maybePath.includes("\0") &&
      (maybePath.endsWith(".jsonl") || maybePath.endsWith(".json")) &&
      path.isAbsolute(maybePath)
    ) {
      const resolved = path.resolve(maybePath);
      if (
        (isInsideBase(resolved, homeDir) || isInsideBase(resolved, paseoHome)) &&
        (await isFile(resolved))
      ) {
        return { transcriptPath: resolved, transcriptDir: path.dirname(resolved) };
      }
    }
  }

  if (!isSafeSingleSegmentId(cliId)) {
    return { transcriptPath: null, transcriptDir: null };
  }

  // 1. Antigravity (agy)
  if (p.includes("antigravity") || p === "agy") {
    const brainRoot = path.join(homeDir, ".gemini", "antigravity-cli", "brain");
    const brainDir = path.join(brainRoot, cliId);
    if (!isInsideBase(brainDir, brainRoot)) {
      return { transcriptPath: null, transcriptDir: null };
    }
    const logsDir = path.join(brainDir, ".system_generated", "logs");
    const compactLog = path.join(logsDir, "transcript.jsonl");
    const fullLog = path.join(logsDir, "transcript_full.jsonl");
    if (await isFile(compactLog)) {
      return { transcriptPath: compactLog, transcriptDir: brainDir };
    }
    if (await isFile(fullLog)) {
      return { transcriptPath: fullLog, transcriptDir: brainDir };
    }
    if (await isDir(brainDir)) {
      return { transcriptPath: null, transcriptDir: brainDir };
    }
    return { transcriptPath: null, transcriptDir: null };
  }

  // 2. Claude Code
  if (p.includes("claude")) {
    const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude");
    const projectsDir = path.join(claudeHome, "projects");
    const fileName = `${cliId}.jsonl`;

    if (cwd) {
      const encoded = cwd.replace(/[^a-zA-Z0-9]/g, "-");
      if (isSafeSingleSegmentId(encoded)) {
        const direct = path.join(projectsDir, encoded, fileName);
        if (isInsideBase(direct, projectsDir) && (await isFile(direct))) {
          return { transcriptPath: direct, transcriptDir: path.dirname(direct) };
        }
      }
    }

    const found = await findFileBounded(projectsDir, (name) => name === fileName, 2);
    if (found && isInsideBase(found, projectsDir)) {
      return { transcriptPath: found, transcriptDir: path.dirname(found) };
    }
    return { transcriptPath: null, transcriptDir: null };
  }

  // 3. Codex
  if (p.includes("codex")) {
    const codexHome = process.env.CODEX_HOME || path.join(homeDir, ".codex");
    const sessionsDir = path.join(codexHome, "sessions");
    const found = await findFileBounded(
      sessionsDir,
      (name) => name.endsWith(".jsonl") && name.includes(cliId),
      4,
    );
    if (found && isInsideBase(found, sessionsDir)) {
      return { transcriptPath: found, transcriptDir: path.dirname(found) };
    }
    return { transcriptPath: null, transcriptDir: null };
  }

  // 4. Pi
  if (p.includes("pi")) {
    const piSessionsDir = path.join(homeDir, ".pi", "agent", "sessions");
    const found = await findFileBounded(
      piSessionsDir,
      (name) => name.endsWith(".jsonl") && name.includes(cliId),
      3,
    );
    if (found && isInsideBase(found, piSessionsDir)) {
      return { transcriptPath: found, transcriptDir: path.dirname(found) };
    }
    return { transcriptPath: null, transcriptDir: null };
  }

  // 5. OpenCode
  if (p.includes("opencode")) {
    const candidates = [
      path.join(paseoHome, "opencode-home"),
      path.join(homeDir, ".local", "share", "opencode", "storage", "session"),
    ];
    for (const dir of candidates) {
      if (!(await pathExists(dir))) continue;
      const found = await findFileBounded(
        dir,
        (name) => name.includes(cliId) && (name.endsWith(".json") || name.endsWith(".jsonl")),
        3,
      );
      if (found && isInsideBase(found, dir)) {
        return { transcriptPath: found, transcriptDir: path.dirname(found) };
      }
    }
  }

  return { transcriptPath: null, transcriptDir: null };
}

export async function resolveSessionStatus(
  input: RpcInput<typeof resolveSessionStatusRpc>,
): Promise<ResolvedHostPaths> {
  const homeDir = os.homedir();
  const paseoHome = process.env.PASEO_HOME || path.join(homeDir, ".paseo");

  const [paseoAgentRecordPath, transcript] = await Promise.all([
    resolvePaseoAgentRecord(paseoHome, input.cwd, input.agentId),
    resolveProviderTranscript(
      input.provider,
      input.cwd,
      input.cliId,
      input.rawSessionId,
      homeDir,
      paseoHome,
    ),
  ]);

  return {
    hostname: os.hostname(),
    platform: os.platform(),
    homeDir,
    paseoHome,
    transcriptPath: transcript.transcriptPath,
    transcriptDir: transcript.transcriptDir,
    paseoAgentRecordPath,
  };
}
