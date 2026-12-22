import type { AgentFeedItem, AgentStep, AgentStepAction, AgentTurn, CheckpointChange } from "../../../shared/models";

type Of<K extends AgentFeedItem["kind"]> = Extract<AgentFeedItem, { kind: K }>;
export type PromptItem = Of<"prompt">;
export type ReplyItem = Of<"reply">;
export type StepItem = Of<"step">;
export type PlanItem = Of<"plan">;

/** What follows a prompt, in order: what the agent said, each run of steps between, and each turn where it ended. */
export type FeedPart =
  | { kind: "reply"; id: string; item: ReplyItem; final: boolean }
  | { kind: "steps"; id: string; steps: StepItem[] }
  | { kind: "note"; id: string; text: string }
  | { kind: "turn"; id: string; turn: AgentTurn };

/** One stretch of the session: a prompt and everything up to the next one. */
export interface FeedGroup {
  id: string;
  at: number;
  /** Missing when the stretch began without one the feed knows: typed in the terminal of a CLI that keeps no record. */
  prompt?: PromptItem;
  parts: FeedPart[];
  /** The agent's to-do list as it last stood in this stretch. */
  plan?: PlanItem;
  /** From the conversation the session resumed, before it started. */
  earlier: boolean;
}

/** A prompt the CLI's record places just after its turn began still opens that turn. */
const LED_SLACK_MS = 10_000;

type Event = { at: number; rank: number } & ({ item: AgentFeedItem } | { start: AgentTurn } | { end: AgentTurn });

/**
 * The feed as stretches, oldest first. A prompt opens one. So does a turn that begins with no prompt since the last
 * turn ended, so the turns of a CLI that tells nothing else still read one by one. A turn shows where it ended; the
 * one still running closes the newest stretch.
 */
export function feedGroups(items: AgentFeedItem[], turns: AgentTurn[]): FeedGroup[] {
  const events: Event[] = [
    ...items.map((item): Event => ({ at: item.at, rank: item.kind === "prompt" ? 0 : 2, item })),
    ...turns.map((turn): Event => ({ at: turn.startedAt, rank: 1, start: turn })),
    ...turns.flatMap((turn): Event[] => turn.endedAt !== undefined ? [{ at: turn.endedAt, rank: 3, end: turn }] : []),
  ].sort((a, b) => a.at - b.at || a.rank - b.rank);

  const running = turns.find((turn) => !turn.outcome);
  // A step whose end the record never told (the turn was interrupted) isn't running once its turn is over.
  const liveSince = running ? running.startedAt - LED_SLACK_MS : Infinity;
  const groups: (FeedGroup & { led?: boolean })[] = [];
  let current: (typeof groups)[number] | undefined;
  let promptedSinceEnd = false;
  const open = (group: FeedGroup & { led?: boolean }) => { groups.push(group); current = group; return group; };

  for (const event of events) {
    if ("start" in event) {
      if (!current || current.earlier || !promptedSinceEnd) open({ id: `turn:${event.start.id}`, at: event.at, parts: [], earlier: false, led: true });
    } else if ("end" in event) {
      (current ?? open({ id: `turn:${event.end.id}`, at: event.at, parts: [], earlier: false })).parts.push({ kind: "turn", id: event.end.id, turn: event.end });
      promptedSinceEnd = false;
    } else {
      const item = event.item.kind === "step" && event.item.step.status === "running" && event.item.at < liveSince
        ? { ...event.item, step: { ...event.item.step, status: "done" as const } } : event.item;
      if (item.kind === "prompt") {
        if (current?.led && !current.prompt && !current.parts.length && item.at - current.at <= LED_SLACK_MS) current.prompt = item;
        else open({ id: item.id, at: item.at, prompt: item, parts: [], earlier: Boolean(item.earlier) });
        promptedSinceEnd = true;
        continue;
      }
      // A to-do list the agent cleared: the one shown for this stretch no longer stands, and there is nothing to show.
      if (item.kind === "plan" && !item.steps.length) {
        if (current && current.earlier === Boolean(item.earlier)) current.plan = undefined;
        continue;
      }
      const group = current && current.earlier === Boolean(item.earlier) ? current : open({ id: `from:${item.id}`, at: item.at, parts: [], earlier: Boolean(item.earlier) });
      const last = group.parts.at(-1);
      if (item.kind === "plan") group.plan = item;
      else if (item.kind === "note") group.parts.push({ kind: "note", id: item.id, text: item.text });
      else if (item.kind === "reply") group.parts.push({ kind: "reply", id: item.id, item, final: false });
      else if (last?.kind === "steps") last.steps.push(item);
      else group.parts.push({ kind: "steps", id: item.id, steps: [item] });
    }
  }
  if (running && current) current.parts.push({ kind: "turn", id: running.id, turn: running });
  // What the agent said last before a turn completed is its answer; the rest was said along the way.
  for (const group of groups) {
    let answered = false;
    for (let index = group.parts.length - 1; index >= 0; index--) {
      const part = group.parts[index];
      if (part.kind === "turn") answered = part.turn.outcome === "completed";
      else if (part.kind === "reply" && answered) { part.final = true; answered = false; }
    }
  }
  return groups;
}

/** What an earlier stretch reads as: its answers and turns, with what led to each answer put away as one part. */
export type FoldedPart = FeedPart | { kind: "work"; id: string; parts: FeedPart[] };

export function foldWork(parts: FeedPart[]): FoldedPart[] {
  const folded: FoldedPart[] = [];
  let work: FeedPart[] = [];
  for (const part of parts) {
    if (part.kind !== "turn" && !(part.kind === "reply" && part.final)) { work.push(part); continue; }
    // A turn that ended without an answer keeps what it did in view: that is all there is to tell.
    if (part.kind === "reply" && work.length > 1) folded.push({ kind: "work", id: work[0].id, parts: work });
    else folded.push(...work);
    folded.push(part);
    work = [];
  }
  return [...folded, ...work];
}

/** Every file the turns changed, once, latest first, with the lines of each turn added up. A turn that was undone doesn't count. */
export function sessionChanges(turns: AgentTurn[]): CheckpointChange[] {
  const files = new Map<string, CheckpointChange>();
  for (const change of turns.flatMap((turn) => turn.outcome && !turn.reverted ? turn.changedFiles ?? [] : [])) {
    const before = files.get(change.path);
    files.delete(change.path);
    // Made and deleted again within the session: nothing is left of it.
    if (before?.kind === "added" && change.kind === "deleted") continue;
    const kind = !before || change.kind === "deleted" ? change.kind : before.kind === "added" ? "added" : "modified";
    const sum = (key: "additions" | "deletions") => before?.[key] === undefined && change[key] === undefined ? undefined : (before?.[key] ?? 0) + (change[key] ?? 0);
    files.set(change.path, { ...change, kind, additions: sum("additions"), deletions: sum("deletions") });
  }
  return [...files.values()].reverse();
}

const baseName = (target: string) => target.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || target;
const firstLine = (text: string, limit: number) => {
  const line = text.trim().split("\n")[0].trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
};
const isAddress = (target: string | undefined) => /^https?:\/\//i.test(target ?? "");
function host(address: string): string {
  try { return new URL(address).host; } catch { return firstLine(address, 30); }
}

/** A step's verb while it runs and once it has, and what it acted on, as a row shows them. */
export function stepLabel(step: AgentStep): { verb: string; target: string; path: boolean } {
  const done = step.status !== "running";
  const target = step.target ?? "";
  switch (step.action) {
    case "command": return { verb: done ? "Ran" : "Running", target, path: false };
    case "read": return { verb: done ? "Read" : "Reading", target, path: true };
    case "edit": return { verb: done ? "Edited" : "Editing", target, path: true };
    case "create": return { verb: done ? "Created" : "Creating", target, path: true };
    case "delete": return { verb: done ? "Deleted" : "Deleting", target, path: true };
    case "search": return { verb: done ? "Searched" : "Searching", target, path: false };
    case "web": return { verb: isAddress(target) ? (done ? "Fetched" : "Fetching") : done ? "Searched the web" : "Searching the web", target, path: false };
    case "agent": return { verb: done ? "Subagent" : "Subagent working", target, path: false };
    case "skill": return { verb: done ? "Used skill" : "Using skill", target, path: false };
    case "tool": return { verb: step.tool, target, path: false };
  }
}

/** In a line, what a running step is doing: "Running npm test". */
export function stepInProgress(step: AgentStep): string {
  const { verb, target, path } = stepLabel({ ...step, status: "running" });
  if (step.action === "tool") return `Using ${step.tool}`;
  const what = path ? baseName(target) : isAddress(target) ? host(target) : firstLine(target, 60);
  return what ? `${verb} ${what}` : verb;
}

/** One clause of a run's summary; `added`/`removed` are the lines its edits changed, when the CLI told. */
export interface StepPhrase { text: string; added?: number; removed?: number }

function phrase(action: AgentStepAction, steps: AgentStep[]): StepPhrase {
  const count = steps.length;
  const first = steps[0];
  const targets = new Set(steps.flatMap((step) => step.target ? [step.target] : []));
  // The same file edited three times is one file.
  const files = (verb: string): string => targets.size === 1 ? `${verb} ${baseName([...targets][0])}` : `${verb} ${targets.size || count} files`;
  switch (action) {
    case "command": return { text: count === 1 ? (first.target ? `ran ${firstLine(first.target, 40)}` : "ran a command") : `ran ${count} commands` };
    case "read": return { text: files("read") };
    case "create": return { text: files("created") };
    case "delete": return { text: files("deleted") };
    case "edit": {
      const told = steps.some((step) => step.added !== undefined || step.removed !== undefined);
      const sum = (key: "added" | "removed") => steps.reduce((total, step) => total + (step[key] ?? 0), 0);
      return { text: files("edited"), ...(told ? { added: sum("added"), removed: sum("removed") } : {}) };
    }
    case "search": return { text: count === 1 ? (first.target ? `searched for ${firstLine(first.target, 30)}` : "searched") : `searched ${count} times` };
    case "web": return { text: count > 1 ? `used the web ${count} times` : isAddress(first.target) ? `fetched ${host(first.target!)}` : "searched the web" };
    case "agent": return { text: count === 1 ? "ran a subagent" : `ran ${count} subagents` };
    case "skill": return { text: count === 1 ? (first.target ? `used the ${firstLine(first.target, 30)} skill` : "used a skill") : `used ${count} skills` };
    case "tool": {
      const names = new Set(steps.map((step) => step.tool));
      return { text: names.size > 1 ? `used ${names.size} tools` : count === 1 ? `used ${first.tool}` : `used ${first.tool} ${count} times` };
    }
  }
}

/** A run of steps in a line: "Ran 3 commands, read r6.jpg, edited tiger.ts +2 −1". */
export function summarizeSteps(steps: AgentStep[]): StepPhrase[] {
  const byAction = new Map<AgentStepAction, AgentStep[]>();
  for (const step of steps) byAction.set(step.action, [...(byAction.get(step.action) ?? []), step]);
  const phrases = [...byAction].map(([action, group]) => phrase(action, group));
  const failed = steps.filter((step) => step.status === "failed").length;
  if (failed) phrases.push({ text: `${failed} failed` });
  if (phrases[0]) phrases[0] = { ...phrases[0], text: phrases[0].text.charAt(0).toUpperCase() + phrases[0].text.slice(1) };
  return phrases;
}

/**
 * A step's file as a path inside the session's folder, which a tab can open; undefined for one outside it. CLIs name
 * files both ways: relative to the folder, and in full.
 */
export function pathInFolder(root: string, target: string): string | undefined {
  if (!target || target.startsWith("~")) return undefined;
  if (!/^([/\\]|[A-Za-z]:[/\\])/.test(target)) {
    const relative = target.replace(/^\.[/\\]/, "");
    return relative.split(/[/\\]/).includes("..") ? undefined : relative;
  }
  const folder = root.replace(/[\\/]+$/, "");
  return target.length > folder.length + 1 && target.startsWith(folder) && /[\\/]/.test(target[folder.length]) ? target.slice(folder.length + 1) : undefined;
}

/** A path as its name and the folder it is in, so the name stays readable when the line is cut. */
export function nameAndFolder(path: string): [string, string] {
  const name = baseName(path);
  return [name, path.slice(0, Math.max(0, path.replace(/[\\/]+$/, "").length - name.length)).replace(/[\\/]+$/, "")];
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
export const lineTotals = (changes: CheckpointChange[]) => changes.some((change) => change.additions !== undefined)
  ? { added: changes.reduce((sum, change) => sum + (change.additions ?? 0), 0), removed: changes.reduce((sum, change) => sum + (change.deletions ?? 0), 0) }
  : undefined;
