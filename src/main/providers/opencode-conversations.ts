import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ConversationTitle, FolderConversation } from "../agent-provider";
import { executablePath } from "../executables";

const PAGE = 200;
// Years of sessions stop here; the newest come first.
const MAX_PAGES = 25;
const READ_TIMEOUT_MS = 10_000;
// Folders asked about together (every worktree in a list) share one read.
const FRESH_MS = 3000;

interface OpenCodeSession {
  id?: unknown;
  title?: unknown;
  parentID?: unknown;
  time?: { updated?: unknown; busy?: unknown };
  location?: { directory?: unknown };
}
interface Session { id: string; title?: string; at: number; directory: string; used: boolean }

/** OpenCode's session ids start with `ses`; DimSum's conversation ids are UUIDs, so both directions use this one form. */
export const openCodeSessionId = (id: string) => (id.startsWith("ses") ? id : `ses_${id.replaceAll("-", "")}`);

/**
 * DimSum names each OpenCode session it starts after its own conversation id (`openCodeSessionId`): that id is the one
 * its views keep, so a listed session made that way is reported under it.
 */
const conversationId = (id: string) => /^ses_[0-9a-f]{32}$/.test(id)
  ? id.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : id;

function page(executable: string, cursor?: string): Promise<{ data?: OpenCodeSession[]; cursor?: { next?: unknown } }> {
  const query = `/api/session?limit=${PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  return new Promise((resolve, reject) => execFile(executable, ["api", "GET", query], { cwd: tmpdir(), timeout: READ_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
    (error, stdout) => { if (error) reject(error); else { try { resolve(JSON.parse(stdout)); } catch (failure) { reject(failure); } } }));
}

/**
 * Every top-level session OpenCode's background service knows, in every folder: `opencode api GET /api/session` reads
 * its session list. It starts no session and sends nothing to a model.
 */
async function readSessions(executable: string): Promise<{ sessions: Session[]; complete: boolean }> {
  const sessions: Session[] = [];
  let cursor: string | undefined;
  let complete = false;
  for (let count = 0; count < MAX_PAGES; count++) {
    const result = await page(executable, cursor);
    const data = Array.isArray(result.data) ? result.data : [];
    for (const item of data) {
      const directory = item.location?.directory;
      if (typeof item.id !== "string" || typeof directory !== "string" || item.parentID) continue;
      const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : undefined;
      const at = typeof item.time?.updated === "number" ? item.time.updated : 0;
      // DimSum opens a session as it launches OpenCode; one that never ran a turn holds nothing.
      sessions.push({ id: conversationId(item.id), at, directory, used: Boolean(title || item.time?.busy), ...(title ? { title } : {}) });
    }
    cursor = typeof result.cursor?.next === "string" ? result.cursor.next : undefined;
    if (data.length < PAGE || !cursor) { complete = true; break; }
  }
  return { sessions: sessions.sort((a, b) => b.at - a.at), complete };
}

let read: { at: number; sessions: ReturnType<typeof readSessions> } | undefined;
function sessions(executable: string): ReturnType<typeof readSessions> {
  if (!read || Date.now() - read.at > FRESH_MS) read = { at: Date.now(), sessions: readSessions(executable) };
  return read.sessions;
}

/**
 * OpenCode's conversations, read through its own service. Without OpenCode there are none; each answer throws when an
 * installed OpenCode can't be asked.
 */
export function openCodeConversations(executable: () => string) {
  const used = async (folder: string, inside = false) => {
    const found = executablePath(executable());
    if (!found) return { found: [], complete: true };
    const within = folder.endsWith(path.sep) ? folder : folder + path.sep;
    const listed = await sessions(found);
    return { complete: listed.complete,
      found: listed.sessions.filter((item) => item.used && (item.directory === folder || (inside && item.directory.startsWith(within)))) };
  };
  return {
    conversationTitles: async (folder: string): Promise<ConversationTitle[]> =>
      (await used(folder)).found.flatMap(({ title, at }) => title ? [{ title, at }] : []),
    conversations: async (folder: string): Promise<FolderConversation[]> =>
      (await used(folder)).found.map(({ id, title, at }) => ({ id, at, ...(title ? { title } : {}) })),
    // A session in a folder inside it keeps the checkout too, and so does one that may be among those past the last
    // page read: only a complete list can tell there is none.
    hasConversations: async (folder: string): Promise<boolean> => {
      const { found, complete } = await used(folder, true);
      return found.length > 0 || !complete;
    },
  };
}
