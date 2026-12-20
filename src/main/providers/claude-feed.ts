import path from "node:path";
import type { AgentPlanStep, AgentStep } from "../../shared/models";
import type { AgentFeedSource, FeedEntry, FeedSession } from "../agent-provider";
import { claudeConfigDir } from "./claude-config";
import { projectFolder } from "./claude-conversations";
import { LineTail, LogFeedReader, lines, list, planStatus, record, records, text, time } from "./log-feed";

type Raw = Record<string, unknown>;
type StepEntry = Extract<FeedEntry, { kind: "step" }>;

/** Most of a transcript is bookkeeping (requests, snapshots): only messages and system notes are parsed. */
const BOOKKEEPING = /^\{"type":"(?!user"|assistant"|system")/;
/** Tools that only keep Claude Code itself going: looking up tools, polling a background command, entering a mode. */
const PLUMBING = new Set(["ToolSearch", "BashOutput", "TaskOutput", "TaskStop", "KillShell", "EnterPlanMode", "TaskList", "TaskGet"]);
/** To-dos kept from TaskCreate and TaskUpdate calls; the oldest go first when a conversation makes more. */
const TASKS_KEPT = 200;
const OPEN_STEPS = 500;

/** What the person sent, from a user message's text: a slash command reads as the command; undefined for what Claude Code wrote itself. */
function promptText(words: string, human: boolean): string | undefined {
  const command = /<command-name>\s*([^<]+?)\s*<\/command-name>/.exec(words);
  if (command) {
    const args = /<command-args>([^]*?)<\/command-args>/.exec(words)?.[1].trim();
    return `${command[1].startsWith("/") ? "" : "/"}${command[1]}${args ? ` ${args}` : ""}`;
  }
  if (human) return words || undefined;
  // Before Claude Code said who a message is from: its own start with a tag, or say a turn was interrupted.
  return !words || /^\s*<[a-z-]+[\s>]/.test(words) || words.startsWith("[Request interrupted") || words.startsWith("Caveat:") ? undefined : words;
}

function toolStep(name: string, input: Raw): AgentStep | undefined {
  const step = (action: AgentStep["action"], target?: unknown, note?: unknown): AgentStep =>
    ({ action, tool: name, status: "running", ...(text(target) ? { target: text(target) } : {}), ...(text(note) ? { note: text(note) } : {}) });
  switch (name) {
    case "Bash": return step("command", input.command, input.description);
    case "Read": case "NotebookRead": return step("read", input.file_path ?? input.notebook_path);
    case "Edit": case "MultiEdit": case "NotebookEdit": return step("edit", input.file_path ?? input.notebook_path);
    // Whether the file was there before shows in the result.
    case "Write": return step("create", input.file_path);
    case "Grep": return step("search", text(input.path) ? `${String(input.pattern)} in ${String(input.path)}` : input.pattern);
    case "Glob": return step("search", input.pattern);
    case "WebFetch": return step("web", input.url);
    case "WebSearch": return step("web", input.query);
    case "Task": case "Agent": return step("agent", input.description, input.subagent_type);
    case "Skill": return step("skill", input.skill ?? input.command);
    case "AskUserQuestion": return step("tool", record(list(input.questions)[0])?.question);
    default: {
      // mcp__server__tool, as the person knows it: the server and its tool.
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      return mcp ? { action: "tool", tool: `${mcp[1]}: ${mcp[2]}`, status: "running" } : step("tool");
    }
  }
}

/**
 * Claude Code's transcript of the conversation a session runs: a JSONL file that only grows, one line per message.
 * Which file that is comes from its hooks (every one names `transcript_path`, and names another when the person
 * clears or resumes a conversation in the CLI); until the first one, from the id the conversation was launched with.
 */
class ClaudeFeedReader extends LogFeedReader {
  private tail?: LineTail;
  /** Steps whose result hasn't been read yet, by the tool call's id. */
  private readonly open = new Map<string, StepEntry>();
  /**
   * The to-do list Claude Code keeps one task at a time (TaskCreate, TaskUpdate), by task id, in the order made. A
   * task's id comes with the result of the call that made it: until then it waits in `making`, by that call's id.
   */
  private readonly tasks = new Map<string, AgentPlanStep>();
  private readonly making = new Map<string, string>();

  constructor(session: FeedSession, report: (entries: FeedEntry[]) => void) {
    super(report);
    if (session.conversationId) this.follow(path.join(projectFolder(session.cwd), `${session.conversationId}.jsonl`));
  }

  message(payload: unknown): void {
    const file = text(record(payload)?.transcript_path);
    if (file) this.follow(file);
  }

  /** Only a transcript in Claude Code's own folder is ever read, whatever a message names. */
  private follow(file: string): void {
    const resolved = path.resolve(file);
    const projects = path.join(claudeConfigDir(), "projects") + path.sep;
    if (!resolved.startsWith(projects) || !resolved.endsWith(".jsonl") || this.tail?.file === resolved) return;
    this.tail = new LineTail(resolved);
    this.open.clear();
    this.tasks.clear();
    this.making.clear();
  }

  protected async read(): Promise<FeedEntry[]> {
    const entries: FeedEntry[] = [];
    await this.tail?.read((line) => { try { this.line(line, entries); } catch { /* a line of another shape */ } });
    return entries;
  }

  private line(raw: string, out: FeedEntry[]): void {
    if (BOOKKEEPING.test(raw)) return;
    const entry = record(JSON.parse(raw));
    const id = text(entry?.uuid);
    // A subagent's messages say nothing the person asked for; its start and end show as a step of the main turn.
    if (!entry || !id || entry.isSidechain === true) return;
    const at = time(entry.timestamp, Date.now());
    const content = record(entry.message)?.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : records(content);
    if (entry.type === "assistant") {
      for (const [index, block] of blocks.entries()) {
        if (block.type === "text" && text(block.text)) out.push({ id: `${id}:${index}`, at, kind: "reply", text: String(block.text) });
        else if (block.type === "tool_use") this.tool(text(block.id) ?? `${id}:${index}`, at, text(block.name) ?? "tool", record(block.input) ?? {}, out);
      }
    } else if (entry.type === "user") {
      const results = blocks.filter((block) => block.type === "tool_result");
      if (results.length) {
        for (const result of results) {
          const call = text(result.tool_use_id);
          if (call && this.making.has(call)) this.made(call, at, result, record(entry.toolUseResult), out);
          else this.result(call, result.is_error === true, record(entry.toolUseResult), out);
        }
        return;
      }
      if (entry.isMeta === true || entry.isCompactSummary === true) return;
      const origin = record(entry.origin);
      if (origin && origin.kind !== "human") return;
      const images = blocks.filter((block) => block.type === "image").length;
      const words = promptText(blocks.flatMap((block) => block.type === "text" ? text(block.text) ?? [] : []).join("\n").trim(), Boolean(origin));
      if (words !== undefined || images) out.push({ id, at, kind: "prompt", text: words ?? "", ...(images ? { images } : {}) });
    } else if (entry.type === "system" && entry.subtype === "compact_boundary") {
      out.push({ id, at, kind: "note", text: "Context compacted" });
    }
  }

  private tool(id: string, at: number, name: string, input: Raw, out: FeedEntry[]): void {
    if (name === "TodoWrite") {
      // A list written empty is the list cleared, which is said too.
      if (!Array.isArray(input.todos)) return;
      out.push({ id, at, kind: "plan", steps: records(input.todos).flatMap((todo): AgentPlanStep[] => text(todo.content) ? [{ text: String(todo.content), status: planStatus(todo.status) }] : []) });
      return;
    }
    if (name === "TaskCreate") {
      if (text(input.subject)) { this.making.set(id, String(input.subject)); if (this.making.size > TASKS_KEPT) this.making.delete(this.making.keys().next().value!); }
      return;
    }
    if (name === "TaskUpdate") {
      const task = this.tasks.get(String(input.taskId));
      if (!task) return;
      if (input.status === "deleted") this.tasks.delete(String(input.taskId));
      else {
        if (text(input.subject)) task.text = String(input.subject);
        if (text(input.status)) task.status = planStatus(input.status);
      }
      this.listed(id, at, out);
      return;
    }
    // The plan Claude proposes when it leaves Plan mode is what it has to say.
    if (name === "ExitPlanMode") { if (text(input.plan)) out.push({ id, at, kind: "reply", text: String(input.plan) }); return; }
    if (PLUMBING.has(name)) return;
    const step = toolStep(name, input);
    if (!step) return;
    const entry: StepEntry = { id, at, kind: "step", step };
    this.open.set(id, entry);
    if (this.open.size > OPEN_STEPS) this.open.delete(this.open.keys().next().value!);
    out.push(entry);
  }

  /** A TaskCreate call came back: its task has an id now, in what the tool returned or in the sentence it answered with. */
  private made(call: string, at: number, block: Raw, result: Raw | undefined, out: FeedEntry[]): void {
    const subject = this.making.get(call)!;
    this.making.delete(call);
    if (block.is_error === true) return;
    const said = typeof block.content === "string" ? block.content : records(block.content).map((part) => text(part.text) ?? "").join(" ");
    const made = record(result?.task)?.id ?? result?.taskId ?? /Task #?(\w+)/.exec(said)?.[1];
    if (typeof made !== "string" && typeof made !== "number") return;
    this.tasks.set(String(made), { text: subject, status: "pending" });
    if (this.tasks.size > TASKS_KEPT) this.tasks.delete(this.tasks.keys().next().value!);
    this.listed(call, at, out);
  }

  /** The to-do list as it stands after the call `id`: empty once its last task is deleted. */
  private listed(id: string, at: number, out: FeedEntry[]): void {
    out.push({ id, at, kind: "plan", steps: [...this.tasks.values()].map((task) => ({ ...task })) });
  }

  private result(id: string | undefined, failed: boolean, result: Raw | undefined, out: FeedEntry[]): void {
    const entry = id ? this.open.get(id) : undefined;
    if (!entry) return;
    this.open.delete(id!);
    const step: AgentStep = { ...entry.step, status: failed ? "failed" : "done" };
    const changed = records(result?.structuredPatch).flatMap((hunk) => list(hunk.lines)).filter((line): line is string => typeof line === "string");
    if (changed.length) {
      step.added = changed.filter((line) => line.startsWith("+")).length;
      step.removed = changed.filter((line) => line.startsWith("-")).length;
    } else if (step.action === "create" && !failed && result?.type === "create") {
      step.added = lines(result.content);
    }
    // Write over a file that was there is an edit.
    if (step.action === "create" && result?.type === "update") step.action = "edit";
    out.push({ ...entry, step });
  }
}

export const claudeFeed: AgentFeedSource = { watch: (session, report) => new ClaudeFeedReader(session, report) };
