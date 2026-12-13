import { createReadStream } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream";
import { createZstdDecompress } from "node:zlib";
import type { ConversationTitle, FolderConversation } from "../agent-provider";

// Codex starts each rollout with its session's metadata; it fits well within this.
const FIRST_LINE_LIMIT = 64 * 1024;
const READ_BATCH = 64;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Codex compresses a rollout it hasn't written to for days, and restores it when its conversation is resumed. */
const COMPRESSED = ".zst";

/** Codex's home folder: CODEX_HOME, else ~/.codex. */
function codexHome(): string {
  return process.env.CODEX_HOME || path.join(homedir(), ".codex");
}

export interface Rollout {
  cwd?: string;
  id?: string;
  /** The conversation it belongs to: its own id, or that of the thread it was started from (a subagent, a review). */
  sessionId?: string;
  at: number;
}

/**
 * Which folder each rollout ran in, by the path it has uncompressed, so compressing one doesn't make it another. Rollouts
 * don't change folder, so each file's first line is read once.
 */
const rollouts = new Map<string, Rollout>();

/** What a compressed rollout holds. `file` is its path uncompressed. */
export function compressedRollout(file: string): AsyncIterable<Buffer> {
  // Errors, the source's too, reach whoever iterates; leaving the loop early closes both.
  return pipeline(createReadStream(file + COMPRESSED), createZstdDecompress(), () => undefined);
}

async function firstLine(file: string, compressed: boolean): Promise<string> {
  let start = Buffer.alloc(0);
  if (compressed) {
    for await (const chunk of compressedRollout(file)) {
      start = Buffer.concat([start, chunk]);
      if (chunk.includes(10) || start.length >= FIRST_LINE_LIMIT) break;
    }
  } else {
    const handle = await open(file, "r");
    try {
      const buffer = Buffer.alloc(FIRST_LINE_LIMIT);
      start = buffer.subarray(0, (await handle.read(buffer, 0, FIRST_LINE_LIMIT, 0)).bytesRead);
    } finally { await handle.close(); }
  }
  const end = start.indexOf(10);
  return start.toString("utf8", 0, end < 0 ? start.length : end);
}

/** The rollouts below `folder`, by their uncompressed path, and whether each is compressed; undefined when it can't be listed. */
async function rolloutFiles(folder: string): Promise<Map<string, boolean> | undefined> {
  const entries = await readdir(folder, { recursive: true }).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? [] : undefined);
  if (!entries) return undefined;
  const files = new Map<string, boolean>();
  for (const entry of entries) {
    if (!/rollout-[^/\\]*\.jsonl(?:\.zst)?$/.test(entry)) continue;
    const compressed = entry.endsWith(COMPRESSED);
    const file = path.join(folder, compressed ? entry.slice(0, -COMPRESSED.length) : entry);
    // While Codex swaps one for the other both exist: the plain one is the one it writes to.
    files.set(file, compressed && files.get(file) !== false);
  }
  return files;
}

let indexing: Promise<void> | undefined;

/** Reads the rollouts new since last time, and when each was last written; folders asked about together share one pass. */
function indexRollouts(): Promise<void> {
  indexing ??= readRollouts().finally(() => { indexing = undefined; });
  return indexing;
}

async function readRollouts(): Promise<void> {
  const files = await rolloutFiles(path.join(codexHome(), "sessions"));
  if (!files) return;
  for (const file of rollouts.keys()) if (!files.has(file)) rollouts.delete(file);
  await addRollouts(files);
}

async function addRollouts(files: Map<string, boolean>): Promise<void> {
  const list = [...files];
  // In batches, so years of rollouts don't open thousands of files at once.
  for (let start = 0; start < list.length; start += READ_BATCH) await Promise.all(list.slice(start, start + READ_BATCH).map(async ([file, compressed]) => {
    try {
      const info = await stat(compressed ? file + COMPRESSED : file);
      const known = rollouts.get(file);
      // A resumed conversation is written to again: its time moves, its folder and id don't.
      if (known) { known.at = info.mtimeMs; return; }
      const meta = JSON.parse(await firstLine(file, compressed)) as { type?: string; payload?: { cwd?: unknown; id?: unknown; session_id?: unknown } };
      const payload = meta.type === "session_meta" ? meta.payload : undefined;
      rollouts.set(file, {
        at: info.mtimeMs,
        ...(typeof payload?.cwd === "string" ? { cwd: payload.cwd } : {}),
        ...(typeof payload?.id === "string" ? { id: payload.id } : {}),
        ...(typeof payload?.session_id === "string" ? { sessionId: payload.session_id } : {}),
      });
    } catch { /* unreadable or still being written: tried again next time */ }
  }));
}

/** Every rollout file, as Codex left it after reading the new ones. */
export async function codexRollouts(): Promise<ReadonlyMap<string, Rollout>> {
  await indexRollouts();
  return rollouts;
}

/** The same, having looked only for rollouts started lately: cheap enough to repeat, however many there are. */
export async function recentCodexRollouts(): Promise<ReadonlyMap<string, Rollout>> {
  // Codex files each under the day it started. The days around today cover midnight and a changed time zone.
  await Promise.all([-1, 0, 1].map(async (days) => {
    const day = new Date(Date.now() + days * DAY_MS);
    const folder = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, "0"));
    const files = await rolloutFiles(path.join(codexHome(), "sessions", ...folder));
    if (files) await addRollouts(files);
  }));
  return rollouts;
}

/** Codex's names for its threads, by id; later lines rename earlier ones. */
async function threadNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const text = await readFile(path.join(codexHome(), "session_index.jsonl"), "utf8").catch(() => "");
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as { id?: unknown; thread_name?: unknown };
      if (typeof entry.id === "string" && typeof entry.thread_name === "string" && entry.thread_name.trim()) names.set(entry.id, entry.thread_name.trim());
    } catch { /* skip */ }
  }
  return names;
}

/** Whether Codex has a rollout of any thread run in `folder` or a folder inside it. */
export async function codexHasConversations(folder: string): Promise<boolean> {
  await indexRollouts();
  const wanted = path.resolve(folder);
  return [...rollouts.values()].some((item) => {
    const relative = item.cwd ? path.relative(wanted, path.resolve(item.cwd)) : undefined;
    return relative !== undefined && !relative.startsWith("..") && !path.isAbsolute(relative);
  });
}

/** Titles of Codex threads run in `folder`, newest first. Reads only Codex's own files. */
export async function codexConversationTitles(folder: string): Promise<ConversationTitle[]> {
  await indexRollouts();
  const wanted = path.resolve(folder);
  const here = [...rollouts.values()].filter((item) => item.cwd && item.id && path.resolve(item.cwd) === wanted);
  if (!here.length) return [];
  const names = await threadNames();
  return here.flatMap((item) => {
    const title = names.get(item.id!);
    return title ? [{ title, at: item.at }] : [];
  }).sort((a, b) => b.at - a.at);
}

/** Every Codex thread run in `folder`, newest first, by the id `codex resume` takes. */
export async function codexConversations(folder: string): Promise<FolderConversation[]> {
  await indexRollouts();
  const wanted = path.resolve(folder);
  const here = [...rollouts.values()].filter((item) => item.cwd && item.id && path.resolve(item.cwd) === wanted);
  if (!here.length) return [];
  const names = await threadNames();
  return here.map((item) => {
    const title = names.get(item.id!);
    return { id: item.id!, at: item.at, ...(title ? { title } : {}) };
  }).sort((a, b) => b.at - a.at);
}
