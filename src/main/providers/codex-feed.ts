import type { AgentPlanStep, AgentStep } from "../../shared/models";
import type { AgentFeedSource, FeedEntry, FeedSession } from "../agent-provider";
import { codexRollouts, recentCodexRollouts } from "./codex-conversations";
import { heldConversation, heldRollouts } from "./codex-session-usage";
import { diffCounts, LineTail, LogFeedReader, lines, list, planStatus, record, records, text, time } from "./log-feed";

type Raw = Record<string, unknown>;

/** Which conversation the process runs is asked again this often: the person can start or resume another in the CLI. */
const IDENTIFY_EVERY_MS = 5000;
/** What Codex puts in a user message itself, around what the person sent. */
const OWN_TEXT = /^\s*<(?:environment_context|user_instructions|turn_aborted|user_shell_command|subagent_notification)\b/;

/** A command Codex ran, as a step: Codex itself says when one only reads or searches. */
function commandStep(item: Raw): AgentStep {
  const parsed = records(item.parsed_cmd);
  const shown = parsed.flatMap((part) => text(part.cmd) ?? []).join(" && ") || text(list(item.command).at(-1)) || "";
  const kinds = new Set(parsed.map((part) => part.type));
  const only = (...wanted: string[]) => parsed.length > 0 && [...kinds].every((kind) => wanted.includes(String(kind)));
  const failed = item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0);
  const first: Raw = parsed[0] ?? {};
  if (only("read")) return { action: "read", tool: "shell", status: "done", target: text(first.path) ?? text(first.name) ?? shown };
  // A search that finds nothing exits with 1, which is no failure.
  if (only("search", "list_files")) {
    const where = text(first.path);
    return { action: "search", tool: "shell", status: "done", target: text(first.query) ? `${String(first.query)}${where ? ` in ${where}` : ""}` : where ?? shown };
  }
  return { action: "command", tool: "shell", status: failed ? "failed" : "done", ...(shown ? { target: shown } : {}) };
}

/**
 * The rollout of the conversation one Codex process runs: a JSONL file Codex adds to as items complete. Which one is
 * the process's comes from the files it holds open, as for its usage. Only the conversation's own thread is read: a
 * subagent's rollout says nothing the person asked for.
 */
class CodexFeedReader extends LogFeedReader {
  private tail?: LineTail;
  private conversation?: string;
  private identifiedAt = 0;

  constructor(private readonly session: FeedSession, report: (entries: FeedEntry[]) => void) { super(report); }

  protected async read(): Promise<FeedEntry[]> {
    if (!this.tail || Date.now() - this.identifiedAt >= IDENTIFY_EVERY_MS) await this.identify();
    const entries: FeedEntry[] = [];
    await this.tail?.read((line) => { try { this.line(line, entries); } catch { /* a line of another shape */ } });
    return entries;
  }

  private async identify(): Promise<void> {
    this.identifiedAt = Date.now();
    const held = await heldRollouts(this.session.pid);
    if (!held) return;
    let rollouts = await recentCodexRollouts();
    let conversation = await heldConversation(held, rollouts);
    // A resumed conversation may be from any day.
    if (!conversation && held.flat().length) { rollouts = await codexRollouts(); conversation = await heldConversation(held, rollouts); }
    if (!conversation || conversation === this.conversation) return;
    const file = [...rollouts].find(([, rollout]) => rollout.id === conversation)?.[0];
    if (!file) return;
    this.conversation = conversation;
    this.tail = new LineTail(file);
  }

  private line(raw: string, out: FeedEntry[]): void {
    if (!raw.includes('"type":"event_msg"')) return;
    const entry = record(JSON.parse(raw));
    const payload = record(entry?.payload);
    if (entry?.type !== "event_msg" || !payload) return;
    const at = time(payload.completed_at_ms, time(entry.timestamp, Date.now()));
    if (payload.type === "plan_update") {
      // A plan updated to nothing is the plan cleared, which is said too.
      if (!Array.isArray(payload.plan)) return;
      out.push({ id: `plan:${at}`, at, kind: "plan", steps: records(payload.plan).flatMap((part): AgentPlanStep[] => text(part.step) ? [{ text: String(part.step), status: planStatus(part.status) }] : []) });
      return;
    }
    const item = payload.type === "item_completed" ? record(payload.item) : undefined;
    const id = text(item?.id);
    if (!item || !id) return;
    const words = (parts: unknown) => records(parts).flatMap((part) => text(part.text) ?? []).join("\n").trim();
    const step = (value: AgentStep, suffix = "") => out.push({ id: `${id}${suffix}`, at, kind: "step", step: value });
    switch (item.type) {
      case "UserMessage": {
        const said = words(item.content);
        const images = records(item.content).filter((part) => /image/i.test(String(part.type))).length;
        if ((said && !OWN_TEXT.test(said)) || images) out.push({ id, at, kind: "prompt", text: OWN_TEXT.test(said) ? "" : said, ...(images ? { images } : {}) });
        return;
      }
      case "AgentMessage": { const said = words(item.content); if (said) out.push({ id, at, kind: "reply", text: said }); return; }
      case "CommandExecution": step(commandStep(item)); return;
      case "FileChange": {
        const failed = item.status === "failed" || item.status === "declined";
        for (const [index, [file, value]] of Object.entries(record(item.changes) ?? {}).entries()) {
          const change = record(value) ?? {};
          const counts = text(change.unified_diff) ? diffCounts(String(change.unified_diff)) : undefined;
          const action = change.type === "add" ? "create" : change.type === "delete" ? "delete" : "edit";
          step({
            action, tool: "apply_patch", status: failed ? "failed" : "done", target: file,
            ...(counts ?? (action === "create" ? { added: lines(change.content) } : action === "delete" ? { removed: lines(change.content) } : {})),
          }, `:${index}`);
        }
        return;
      }
      case "ImageView": step({ action: "read", tool: "view_image", status: "done", ...(text(item.path) ? { target: String(item.path) } : {}) }); return;
      case "WebSearch": step({ action: "web", tool: "web_search", status: "done", ...(text(item.query) ? { target: String(item.query) } : {}) }); return;
      case "McpToolCall": step({ action: "tool", tool: `${text(item.server) ?? "mcp"}: ${text(item.tool) ?? "tool"}`, status: item.status === "failed" ? "failed" : "done" }); return;
      case "SubAgentActivity": step({ action: "agent", tool: "agent", status: "done", ...(text(item.agent_path) ? { target: String(item.agent_path) } : {}), ...(text(item.kind) ? { note: String(item.kind) } : {}) }); return;
      case "ContextCompaction": out.push({ id, at, kind: "note", text: "Context compacted" }); return;
      default: return;
    }
  }
}

export const codexFeed: AgentFeedSource = { watch: (session, report) => new CodexFeedReader(session, report) };
