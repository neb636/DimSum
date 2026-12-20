import { randomUUID } from "node:crypto";
import type { AgentFeedItem, AgentPromptRequest, AgentStep } from "../shared/models";
import type { FeedEntry } from "./agent-provider";
import { imageType } from "./workspace-files";

/** Entries kept per session, and roughly how much text they may hold together. Prompts are the last to go. */
const ITEMS_KEPT = 1200;
const TEXT_KEPT = 2_000_000;
const LIMITS = { prompt: 20_000, composed: 60_000, reply: 12_000, target: 600, note: 300, tool: 80, plan: 300, planSteps: 50 };
/** Prompts sent from the composer that the CLI's record may still show, and for how long one is looked for. */
const AWAITED = 50;
const AWAITED_FOR_MS = 6 * 60 * 60_000;
/** Clocks agree, but a record's time is when the CLI wrote the line: a little before or after Enter went. */
const CLOCK_SLACK_MS = 5000;
const FORGOTTEN_KEPT = 5000;

const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
/** Two texts are the same prompt when they differ only in white space (a CLI may trim, or wrap a paste). */
const same = (text: string) => text.replace(/\s+/g, " ").trim();

interface SessionFeed {
  /** When the session started: what its CLI's record holds from before then is the conversation it resumed. */
  openedAt: number;
  items: Map<string, AgentFeedItem>;
  /** Insertion order, which settles entries of the same moment. */
  order: Map<string, number>;
  next: number;
  size: number;
  /** Composer prompts the CLI's record hasn't shown yet: its own copy of one is left out. */
  awaited: { id: string; text: string; at: number }[];
  /** The record's id of a prompt that was the composer's, by that id: read again, it is still left out. */
  matched: Set<string>;
  /** Entries let go: a record read again doesn't bring them back. */
  forgotten: Set<string>;
  emit: (items: AgentFeedItem[], dropped: string[]) => void;
}

const weight = (item: AgentFeedItem): number => {
  switch (item.kind) {
    case "prompt": return item.text.length + (item.composed?.length ?? 0) + 200;
    case "reply": case "note": return item.text.length + 100;
    case "step": return (item.step.target?.length ?? 0) + (item.step.note?.length ?? 0) + 150;
    case "plan": return item.steps.reduce((sum, step) => sum + step.text.length + 30, 100);
  }
};

function step(value: AgentStep): AgentStep {
  const target = value.target ? clip(value.target, LIMITS.target) : undefined;
  const count = (lines: number | undefined) => typeof lines === "number" && Number.isFinite(lines) && lines >= 0 ? Math.round(lines) : undefined;
  const added = count(value.added), removed = count(value.removed);
  // A picture the agent looked at or made can be shown; a command or a query that merely ends in ".png" can't.
  const image = target && ["read", "create", "edit"].includes(value.action) && Boolean(imageType(target));
  return {
    action: value.action, tool: clip(value.tool, LIMITS.tool), status: value.status,
    ...(target ? { target } : {}), ...(value.note ? { note: clip(value.note, LIMITS.note) } : {}),
    ...(added !== undefined ? { added } : {}), ...(removed !== undefined ? { removed } : {}), ...(image ? { image: true } : {}),
  };
}

/**
 * Each agent session's feed: what the person sent and what the agent said and did, in order. The session manager adds
 * the prompts it delivers; an adapter that reads its CLI's record of the conversation adds the rest, including the
 * CLI's own copy of those prompts, which is recognized and left out. Bounded per session; prompts are kept longest.
 */
export class AgentFeeds {
  private readonly sessions = new Map<string, SessionFeed>();

  open(sessionId: string, emit: SessionFeed["emit"]): void {
    this.sessions.set(sessionId, { openedAt: Date.now(), items: new Map(), order: new Map(), next: 0, size: 0, awaited: [], matched: new Set(), forgotten: new Set(), emit });
  }

  close(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** The session's entries, oldest first. */
  list(sessionId: string): AgentFeedItem[] {
    const feed = this.sessions.get(sessionId);
    return feed ? this.sorted(feed) : [];
  }

  get(sessionId: string, itemId: string): AgentFeedItem | undefined {
    return this.sessions.get(sessionId)?.items.get(itemId);
  }

  /**
   * Enter went with a prompt from the composer. It shows at once, as the person wrote it; `unconfirmed` until the CLI
   * is seen taking it. Returns the entry's id.
   */
  prompted(sessionId: string, request: AgentPromptRequest): string | undefined {
    const feed = this.sessions.get(sessionId);
    if (!feed) return undefined;
    const written = request.written;
    const text = clip(written?.text.trim() || request.prompt, LIMITS.prompt);
    const attachments = written?.attachments?.slice(0, 50);
    const item: AgentFeedItem = {
      id: randomUUID(), at: Date.now(), kind: "prompt", origin: "composer", text, unconfirmed: true,
      ...(written && same(request.prompt) !== same(text) && request.prompt.length <= LIMITS.composed ? { composed: request.prompt } : {}),
      ...(attachments?.length ? { attachments } : {}), ...(request.intent === "plan" ? { plan: true } : {}),
    };
    feed.awaited.push({ id: item.id, text: same(request.prompt), at: item.at });
    if (feed.awaited.length > AWAITED) feed.awaited.shift();
    this.put(feed, [item]);
    return item.id;
  }

  /**
   * The CLI took the prompt. `at`: when its record says it did, which is where the prompt belongs among what the
   * agent said and did (a prompt sent while the agent worked is taken later than it was sent).
   */
  confirmed(sessionId: string, itemId: string | undefined, at?: number): void {
    const feed = this.sessions.get(sessionId);
    const item = itemId ? feed?.items.get(itemId) : undefined;
    if (!feed || item?.kind !== "prompt") return;
    const moved = at !== undefined && at > item.at ? at : item.at;
    if (item.unconfirmed || moved !== item.at) this.put(feed, [{ ...item, at: moved, unconfirmed: undefined }]);
  }

  /** Something DimSum itself saw happen to the session. */
  note(sessionId: string, text: string): void {
    const feed = this.sessions.get(sessionId);
    if (feed) this.put(feed, [{ id: randomUUID(), at: Date.now(), kind: "note", text: clip(text, LIMITS.note) }]);
  }

  /** What the adapter read in the CLI's record, new or read again. */
  read(sessionId: string, entries: FeedEntry[]): void {
    const feed = this.sessions.get(sessionId);
    if (!feed) return;
    const items: AgentFeedItem[] = [];
    for (const entry of entries) {
      if (!entry.id || !Number.isFinite(entry.at) || feed.forgotten.has(entry.id) || feed.matched.has(entry.id)) continue;
      // The CLI and DimSum read the same clock, and the CLI of this session wrote nothing before the session opened.
      const base = { id: entry.id.slice(0, 300), at: entry.at, ...(entry.at < feed.openedAt ? { earlier: true } : {}) };
      if (entry.kind === "prompt") {
        const text = entry.text.trim();
        if (!text && !entry.images) continue;
        const mine = this.awaitedFor(feed, text, entry.at);
        if (mine) { feed.matched.add(entry.id); this.confirmed(sessionId, mine, entry.at); continue; }
        items.push({ ...base, kind: "prompt", origin: "terminal", text: clip(text, LIMITS.prompt), ...(entry.images ? { images: entry.images } : {}) });
      } else if (entry.kind === "reply" || entry.kind === "note") {
        const text = entry.text.trim();
        if (text) items.push({ ...base, kind: entry.kind, text: clip(text, entry.kind === "reply" ? LIMITS.reply : LIMITS.note) });
      } else if (entry.kind === "step") {
        items.push({ ...base, kind: "step", step: step(entry.step) });
      } else {
        // Kept when empty: the list was cleared, and the one before it no longer stands.
        items.push({ ...base, kind: "plan", steps: entry.steps.slice(0, LIMITS.planSteps).map((item) => ({ text: clip(item.text, LIMITS.plan), status: item.status })) });
      }
    }
    this.put(feed, items);
  }

  /** The composer's prompt this text in the record is a copy of, if it is one. */
  private awaitedFor(feed: SessionFeed, text: string, at: number): string | undefined {
    const wanted = same(text);
    const index = feed.awaited.findIndex((item) => item.at <= at + CLOCK_SLACK_MS && at - item.at < AWAITED_FOR_MS
      // A record may cut a very long prompt short: its start is then enough.
      && (item.text === wanted || (wanted.length >= 200 && item.text.startsWith(wanted))));
    return index < 0 ? undefined : feed.awaited.splice(index, 1)[0].id;
  }

  private sorted(feed: SessionFeed): AgentFeedItem[] {
    return [...feed.items.values()].sort((a, b) => a.at - b.at || feed.order.get(a.id)! - feed.order.get(b.id)!);
  }

  private put(feed: SessionFeed, items: AgentFeedItem[]): void {
    // One read can hold an entry twice (a step starting, then done): only how it stands last is told.
    const changed = new Map<string, AgentFeedItem>();
    for (const item of items) {
      const previous = feed.items.get(item.id);
      if (previous && JSON.stringify(previous) === JSON.stringify(item)) continue;
      if (!previous) feed.order.set(item.id, feed.next++);
      feed.size += weight(item) - (previous ? weight(previous) : 0);
      feed.items.set(item.id, item);
      changed.set(item.id, item);
    }
    const dropped = this.trim(feed);
    const gone = new Set(dropped);
    const kept = [...changed.values()].filter((item) => !gone.has(item.id));
    if (kept.length || dropped.length) feed.emit(kept, dropped);
  }

  /** Lets the oldest entries go when there are too many: steps, replies and notes first, prompts only when nothing else is left. */
  private trim(feed: SessionFeed): string[] {
    if (feed.items.size <= ITEMS_KEPT && feed.size <= TEXT_KEPT) return [];
    const oldest = this.sorted(feed);
    const queue = [...oldest.filter((item) => item.kind !== "prompt"), ...oldest.filter((item) => item.kind === "prompt")];
    const dropped: string[] = [];
    // Down to a little under the limit, so a long session doesn't sort its feed on every new entry.
    for (const item of queue) {
      if (feed.items.size <= ITEMS_KEPT * 0.9 && feed.size <= TEXT_KEPT * 0.9) break;
      feed.items.delete(item.id);
      feed.order.delete(item.id);
      feed.size -= weight(item);
      feed.forgotten.add(item.id);
      dropped.push(item.id);
    }
    if (feed.forgotten.size > FORGOTTEN_KEPT) feed.forgotten = new Set([...feed.forgotten].slice(-FORGOTTEN_KEPT / 2));
    return dropped;
  }
}
