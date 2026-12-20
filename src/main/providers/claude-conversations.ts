import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ConversationTitle, FolderConversation } from "../agent-provider";
import { claudeConfigDir } from "./claude-config";

// A folder with many conversations: its newest few say what it was for.
const NEWEST_FILES = 6;
// Transcripts grow large; a title is never worth reading more than this.
const FILE_LIMIT = 32 * 1024 * 1024;
// Transcripts read at once: a folder with hundreds must not hold them all in memory together.
const READ_BATCH = 4;

const cache = new Map<string, { key: string; title?: string }>();

/** Claude Code keeps a folder's transcripts under projects/, named after the folder with every other character as "-". */
export function projectFolder(folder: string): string {
  return path.join(claudeConfigDir(), "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
}

/** The title Claude gave the conversation (`ai-title`), or the one the person chose with /rename (`custom-title`). */
function titleIn(transcript: string): string | undefined {
  for (const [type, field] of [["custom-title", "customTitle"], ["ai-title", "aiTitle"]] as const) {
    const at = transcript.lastIndexOf(`"type":"${type}"`);
    if (at < 0) continue;
    const start = transcript.lastIndexOf("\n", at) + 1;
    const end = transcript.indexOf("\n", at);
    try {
      const value = (JSON.parse(transcript.slice(start, end < 0 ? undefined : end)) as Record<string, unknown>)[field];
      if (typeof value === "string" && value.trim()) return value.trim();
    } catch { /* a line still being written */ }
  }
  return undefined;
}

/**
 * Whether Claude Code has a transcript of any conversation run in `folder` or a folder inside it. Folder names can't
 * be told apart from "-" once flattened, so a sibling like `folder-2` counts too; that only ever keeps more.
 */
export async function claudeHasConversations(folder: string): Promise<boolean> {
  const own = path.basename(projectFolder(folder));
  const projects = path.dirname(projectFolder(folder));
  const candidates = (await readdir(projects).catch(() => [] as string[])).filter((name) => name === own || name.startsWith(`${own}-`));
  for (const name of candidates) {
    if ((await readdir(path.join(projects, name)).catch(() => [] as string[])).some((file) => file.endsWith(".jsonl"))) return true;
  }
  return false;
}

/** Claude Code's transcripts of conversations run in `folder` (one per session id), newest first; at most `limit`. */
async function transcripts(folder: string, limit = Infinity) {
  const directory = projectFolder(folder);
  const names = await readdir(directory).catch(() => [] as string[]);
  const files = (await Promise.all(names.filter((name) => name.endsWith(".jsonl")).map(async (name) => {
    const file = path.join(directory, name);
    const info = await stat(file).catch(() => undefined);
    return info?.isFile() ? { file, id: name.slice(0, -".jsonl".length), at: info.mtimeMs, size: info.size } : undefined;
  }))).filter((item) => item !== undefined).sort((a, b) => b.at - a.at).slice(0, limit);
  const found: { id: string; at: number; title?: string }[] = [];
  for (let start = 0; start < files.length; start += READ_BATCH) found.push(...await Promise.all(files.slice(start, start + READ_BATCH).map(async ({ file, id, at, size }) => {
    const key = `${at}:${size}`;
    const cached = cache.get(file);
    if (cached?.key === key) return { id, at, title: cached.title };
    const title = size > FILE_LIMIT ? undefined : titleIn(await readFile(file, "utf8").catch(() => ""));
    cache.set(file, { key, title });
    return { id, at, title };
  })));
  return found;
}

/** Titles of Claude Code conversations run in `folder`, newest first. Reads only Claude's own files. */
export async function claudeConversationTitles(folder: string): Promise<ConversationTitle[]> {
  return (await transcripts(folder, NEWEST_FILES)).flatMap(({ title, at }) => title ? [{ title, at }] : []);
}

/** Every Claude Code conversation run in `folder`, newest first, by the session id `--resume` takes. */
export async function claudeConversations(folder: string): Promise<FolderConversation[]> {
  return (await transcripts(folder)).map(({ id, at, title }) => ({ id, at, ...(title ? { title } : {}) }));
}
