import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import type { AgentPlanStep, AgentStep } from "../../shared/models";
import type { AgentFeedSource, FeedEntry, FeedSession } from "../agent-provider";
import { executablePath } from "../executables";
import { LogFeedReader, lines, list, planStatus, record, records, text, time } from "./log-feed";
import { openCodeSessionId } from "./opencode-conversations";

type Raw = Record<string, unknown>;

/** Asking OpenCode starts a process each time: less often than a file is read, and only the newest messages. */
const EVERY_MS = 4000;
const NEWEST = 12;
/** What a conversation already held when it was resumed: read once, this far back. */
const HISTORY_PAGE = 40;
const HISTORY_PAGES = 3;
const READ_TIMEOUT_MS = 10_000;

function toolStep(name: string, state: Raw): AgentStep | undefined {
  const input = record(state.input) ?? {};
  const meta = record(state.metadata) ?? {};
  const exit = meta.exit;
  const status = state.status === "error" || state.status === "failed" || (typeof exit === "number" && exit !== 0) ? "failed"
    : state.status === "completed" ? "done" : "running";
  const step = (action: AgentStep["action"], target?: unknown, more: Partial<AgentStep> = {}): AgentStep =>
    ({ action, tool: name, status, ...(text(target) ? { target: text(target) } : {}), ...more });
  switch (name) {
    case "shell": case "bash": return step("command", input.command, text(input.description) ? { note: String(input.description) } : {});
    case "read": return step("read", input.path ?? input.filePath);
    // Lines of the text it replaced and of what took its place.
    case "edit": return step("edit", input.path ?? input.filePath, { added: lines(input.newString), removed: lines(input.oldString) });
    case "write": return step("create", input.path ?? input.filePath, { added: lines(input.content) });
    case "glob": case "grep": case "list": {
      const where = text(input.path);
      return step("search", text(input.pattern) && where ? `${String(input.pattern)} in ${where}` : input.pattern ?? where);
    }
    case "webfetch": return step("web", input.url);
    case "websearch": return step("web", input.query);
    case "task": return step("agent", input.description ?? input.prompt, text(input.subagent_type) ? { note: String(input.subagent_type) } : {});
    case "skill": return step("skill", meta.name ?? input.id ?? input.name);
    case "todoread": return undefined;
    default: return step("tool");
  }
}

/**
 * OpenCode keeps a session's messages in its own store and answers for them through its background service:
 * `opencode api GET /api/session/<id>/message` lists them, newest first. It starts no session and sends nothing to a
 * model. Read every few seconds while a turn runs; an entry read again takes the place of the one before. The session
 * is the one DimSum named at launch, so a session resumed without its id has no more than the composer's prompts.
 */
class OpenCodeFeedReader extends LogFeedReader {
  private readonly id?: string;
  private caughtUp = false;

  constructor(session: FeedSession, private readonly executable: () => string, report: (entries: FeedEntry[]) => void) {
    super(report, EVERY_MS);
    const id = session.conversationId && openCodeSessionId(session.conversationId);
    if (id && /^[\w-]+$/.test(id)) this.id = id;
  }

  protected async read(): Promise<FeedEntry[]> {
    const program = this.id ? executablePath(this.executable()) : undefined;
    if (!program) return [];
    const entries: FeedEntry[] = [];
    let cursor: string | undefined;
    const pages = this.caughtUp ? 1 : HISTORY_PAGES;
    for (let count = 0; count < pages; count++) {
      const page = await this.page(program, this.caughtUp ? NEWEST : HISTORY_PAGE, cursor);
      const messages = list(page.data);
      for (const message of messages) { try { this.add(record(message), entries); } catch { /* a message of another shape */ } }
      cursor = text(record(page.cursor)?.next);
      if (messages.length < HISTORY_PAGE || !cursor) break;
    }
    this.caughtUp = true;
    return entries;
  }

  private page(program: string, limit: number, cursor?: string): Promise<Raw> {
    const query = `/api/session/${this.id}/message?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    return new Promise((resolve, reject) => execFile(program, ["api", "GET", query], { cwd: tmpdir(), timeout: READ_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => { if (error) reject(error); else { try { resolve(record(JSON.parse(stdout)) ?? {}); } catch (failure) { reject(failure); } } }));
  }

  private add(message: Raw | undefined, out: FeedEntry[]): void {
    const id = text(message?.id);
    if (!message || !id) return;
    const created = time(record(message.time)?.created, Date.now());
    if (message.type === "user") { if (text(message.text)) out.push({ id, at: created, kind: "prompt", text: String(message.text) }); return; }
    if (message.type !== "assistant") return;
    for (const [index, value] of list(message.content).entries()) {
      const part = record(value);
      if (!part) continue;
      const at = time(record(part.time)?.created, created);
      const key = text(part.id) ?? `${id}:${index}`;
      if (part.type === "text" && text(part.text)) out.push({ id: key, at, kind: "reply", text: String(part.text) });
      if (part.type !== "tool") continue;
      const name = text(part.name) ?? "tool";
      const state = record(part.state) ?? {};
      if (name === "todowrite") {
        const steps = records(record(state.input)?.todos).flatMap((todo): AgentPlanStep[] => text(todo.content) ? [{ text: String(todo.content), status: planStatus(todo.status) }] : []);
        if (steps.length) out.push({ id: key, at, kind: "plan", steps });
        continue;
      }
      const step = toolStep(name, state);
      if (step) out.push({ id: key, at, kind: "step", step });
    }
    // A turn the model's provider refused (no quota, signed out) ends without a reply: say why.
    const error = text(record(message.error)?.message);
    if (error) out.push({ id: `${id}:error`, at: created, kind: "note", text: `OpenCode stopped: ${error}` });
  }
}

/** `executable`: the OpenCode program, asked for each read. */
export const openCodeFeed = (executable: () => string): AgentFeedSource => ({ watch: (session, report) => new OpenCodeFeedReader(session, executable, report) });
