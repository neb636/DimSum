import { access, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentPlanStep, AgentStep } from "../../shared/models";
import type { AgentFeedSource, FeedEntry, FeedSession } from "../agent-provider";
import { sampleProcesses, subtree } from "../processes";
import { LineTail, LogFeedReader, lines, planStatus, record, records, text, time } from "./log-feed";

type Raw = Record<string, unknown>;
type StepEntry = Extract<FeedEntry, { kind: "step" }>;

const LOCATE_EVERY_MS = 5000;
const OPEN_STEPS = 500;
/** Tools that only keep Copilot itself going: saying what it is about to do, polling a shell it started. */
const PLUMBING = new Set(["report_intent", "read_bash", "write_bash", "stop_bash", "list_bash"]);

/** Where Copilot keeps each session: COPILOT_HOME, else ~/.copilot. */
const sessionsFolder = () => path.join(process.env.COPILOT_HOME || path.join(homedir(), ".copilot"), "session-state");

function toolStep(name: string, input: Raw): AgentStep | undefined {
  const step = (action: AgentStep["action"], target?: unknown, more: Partial<AgentStep> = {}): AgentStep =>
    ({ action, tool: name, status: "running", ...(text(target) ? { target: text(target) } : {}), ...more });
  const note = text(input.description) ? { note: String(input.description) } : {};
  switch (name) {
    case "bash": case "shell": case "powershell": return step("command", input.command, note);
    case "view": return step("read", input.path);
    // Lines of the text it replaced and of what took its place.
    case "edit": case "str_replace": return step("edit", input.path, { added: lines(input.new_str), removed: lines(input.old_str) });
    case "create": return step("create", input.path, { added: lines(input.file_text) });
    case "grep": case "rg": case "glob": {
      const where = text(input.paths) ?? text(input.path) ?? text(input.glob);
      return step("search", text(input.pattern) && where ? `${String(input.pattern)} in ${where}` : input.pattern ?? where);
    }
    case "web_fetch": case "fetch": return step("web", input.url);
    case "web_search": return step("web", input.query);
    case "task": return step("agent", input.description ?? input.prompt, text(input.agent_type) ? { note: String(input.agent_type) } : {});
    case "skill": return step("skill", input.skill);
    case "ask_user": return step("tool", input.message);
    default: return step("tool");
  }
}

/** Copilot's to-do list is a Markdown checklist, or a list of items. */
function todoSteps(todos: unknown): AgentPlanStep[] {
  if (typeof todos === "string") return todos.split("\n").flatMap((line): AgentPlanStep[] => {
    const item = /^\s*[-*]\s*\[( |x|X)\]\s*(.+)$/.exec(line);
    return item ? [{ text: item[2].trim(), status: item[1] === " " ? "pending" : "done" }] : [];
  });
  return records(todos).flatMap((todo): AgentPlanStep[] => {
    const words = text(todo.content) ?? text(todo.title);
    return words ? [{ text: words, status: planStatus(todo.status) }] : [];
  });
}

/**
 * Copilot's record of a session: `events.jsonl` in the session's own folder, which Copilot adds an event to for each
 * message and tool call. The folder is named after the session's id, which DimSum gave it at launch. For a session
 * picked in Copilot's own list, it is the one holding this process's `inuse.<pid>.lock`.
 */
class CopilotFeedReader extends LogFeedReader {
  private tail?: LineTail;
  private locatedAt = 0;
  private readonly open = new Map<string, StepEntry>();

  constructor(private readonly session: FeedSession, report: (entries: FeedEntry[]) => void) {
    super(report);
    const id = session.conversationId;
    if (id && /^[\w-]+$/.test(id)) this.tail = new LineTail(path.join(sessionsFolder(), id, "events.jsonl"));
  }

  protected async read(): Promise<FeedEntry[]> {
    if (!this.tail && Date.now() - this.locatedAt >= LOCATE_EVERY_MS) await this.locate();
    const entries: FeedEntry[] = [];
    await this.tail?.read((line) => { try { this.line(line, entries); } catch { /* a line of another shape */ } });
    return entries;
  }

  private async locate(): Promise<void> {
    this.locatedAt = Date.now();
    const folder = sessionsFolder();
    const pids = subtree(await sampleProcesses(), this.session.pid, new Set()).map((item) => item.pid);
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      for (const pid of pids) {
        if (await access(path.join(folder, name, `inuse.${pid}.lock`)).then(() => true, () => false)) { this.tail = new LineTail(path.join(folder, name, "events.jsonl")); return; }
      }
    }
  }

  private line(raw: string, out: FeedEntry[]): void {
    const entry = record(JSON.parse(raw));
    const data = record(entry?.data);
    const id = text(entry?.id);
    if (!entry || !data || !id) return;
    const at = time(entry.timestamp, Date.now());
    switch (entry.type) {
      // Copilot adds messages of its own (what it remembers, a task's result); the person's have no source.
      case "user.message": if (data.source === undefined && text(data.content)) out.push({ id, at, kind: "prompt", text: String(data.content) }); return;
      // A subagent's messages belong to the tool call that started it.
      case "assistant.message": if (!data.parentToolCallId && text(data.content)) out.push({ id, at, kind: "reply", text: String(data.content) }); return;
      case "tool.execution_start": {
        const name = text(data.toolName) ?? "tool";
        const input = record(data.arguments) ?? {};
        const call = text(data.toolCallId) ?? id;
        // What a subagent does, its own to-do list included, belongs to the tool call that started it.
        if (data.parentToolCallId) return;
        // A list updated to nothing is the list cleared, which is said too.
        if (name === "update_todo") { if (typeof input.todos === "string" || Array.isArray(input.todos)) out.push({ id: call, at, kind: "plan", steps: todoSteps(input.todos) }); return; }
        if (PLUMBING.has(name)) return;
        const step = toolStep(name, input);
        if (!step) return;
        const started: StepEntry = { id: call, at, kind: "step", step };
        this.open.set(call, started);
        if (this.open.size > OPEN_STEPS) this.open.delete(this.open.keys().next().value!);
        out.push(started);
        return;
      }
      case "tool.execution_complete": {
        const call = text(data.toolCallId);
        const started = call ? this.open.get(call) : undefined;
        if (!started) return;
        this.open.delete(call!);
        const exit = record(data.shellExecution)?.exitCode;
        out.push({ ...started, step: { ...started.step, status: data.success === false || (typeof exit === "number" && exit !== 0) ? "failed" : "done" } });
        return;
      }
      default: return;
    }
  }
}

export const copilotFeed: AgentFeedSource = { watch: (session, report) => new CopilotFeedReader(session, report) };
