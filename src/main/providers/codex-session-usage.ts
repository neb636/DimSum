import { open, stat, type FileHandle } from "node:fs/promises";
import type { AgentSessionUsage } from "../../shared/models";
import type { AgentUsageReader } from "../agent-provider";
import { openFiles } from "../process-files";
import { sampleProcesses, subtree } from "../processes";
import { codexRollouts, compressedRollout, recentCodexRollouts, type Rollout } from "./codex-conversations";
import type { PricedRequest } from "./model-price-list";
import type { ModelPrices } from "./model-prices";

const READ_BYTES = 1024 * 1024;
/** A line's type is in its first few fields, so most lines (messages, tool output) are never parsed. */
const HEAD_BYTES = 300;
const WANTED = /"type":"(?:session_meta|turn_context|token_usage_record|thread_settings_applied|token_count)"/;
const WORKING_EVERY_MS = 5000;
/** Codex may write a turn's last record just after its screen shows the turn over. */
const SETTLE_MS = 1500;
/** A subagent can go on after the turn: keep looking, less often, until nothing has been written for a while. */
const IDLE_EVERY_MS = 15_000;
const QUIET_MS = 10 * 60_000;
/** Status changes can come in bursts. */
const CHECK_GAP_MS = 1000;
/** The model behind Codex's automatic approval reviews. It has no published price, and isn't the person's own work. */
const REVIEW_MODEL = "codex-auto-review";

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | undefined => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Raw : undefined;
const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
const count = (value: unknown): number => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

interface Request extends PricedRequest {
  id?: string;
  /** Served by OpenAI itself, the only prices the list is read for. */
  openai: boolean;
}

/**
 * One rollout file, read on from where the last read stopped: Codex only ever adds lines to it. Compressed, it holds the
 * same lines, so a read can stop in one form and go on in the other.
 */
class RolloutUsage {
  readonly requests: Request[] = [];
  /** It has usage from before Codex recorded each request (0.170), which can't be told apart or priced. */
  olderUsage = false;
  subscription = false;
  /** Read to its end at least once. What was read stays counted when the file goes away later. */
  complete = false;
  offset = 0;
  /** The compressed file was read to its end. It never grows, so it isn't read again. */
  private finished = false;
  private rest: Buffer = Buffer.alloc(0);
  private model?: string;
  private provider?: string;
  private tier = "default";

  constructor(private readonly file: string) {}

  async read(): Promise<void> {
    let handle: FileHandle;
    try { handle = await open(this.file, "r"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!this.finished) await this.readCompressed();
      return;
    }
    this.finished = false;
    try {
      for (;;) {
        const buffer = Buffer.alloc(READ_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, this.offset);
        if (!bytesRead) break;
        this.add(buffer.subarray(0, bytesRead));
      }
      this.complete = true;
    } finally { await handle.close(); }
  }

  private async readCompressed(): Promise<void> {
    let skip = this.offset;
    for await (const chunk of compressedRollout(this.file)) {
      const fresh = chunk.subarray(skip);
      skip -= chunk.length - fresh.length;
      if (fresh.length) this.add(fresh);
    }
    this.finished = this.complete = true;
  }

  private add(data: Buffer): void {
    this.offset += data.length;
    this.take(Buffer.concat([this.rest, data]));
  }

  private take(data: Buffer): void {
    let start = 0;
    for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
      const line = data.subarray(start, end);
      start = end + 1;
      if (!WANTED.test(line.toString("latin1", 0, HEAD_BYTES))) continue;
      try { this.line(record(JSON.parse(line.toString("utf8")))); } catch { /* not a line of ours */ }
    }
    this.rest = data.subarray(start);
  }

  private line(entry: Raw | undefined): void {
    const payload = record(entry?.payload);
    if (!payload) return;
    switch (entry?.type === "event_msg" ? payload.type : entry?.type) {
      case "session_meta": this.provider ??= text(payload.model_provider); return;
      case "turn_context": this.model = text(payload.model) ?? this.model; return;
      case "thread_settings_applied": {
        const settings = record(payload.thread_settings);
        this.model = text(settings?.model) ?? this.model;
        this.provider = text(settings?.model_provider_id) ?? this.provider;
        // Codex's older name for the priority tier; none means the standard one.
        const tier = text(settings?.service_tier) ?? "default";
        this.tier = tier === "fast" ? "priority" : tier;
        return;
      }
      case "token_count":
        if (!this.requests.length && count(record(record(payload.info)?.total_token_usage)?.total_tokens)) this.olderUsage = true;
        if (payload.rate_limits) this.subscription = Boolean(text(record(payload.rate_limits)?.plan_type));
        return;
      case "token_usage_record": {
        const usage = record(payload.usage);
        if (!usage) return;
        this.requests.push({
          id: text(payload.response_id), model: text(payload.model) ?? this.model ?? "", tier: this.tier, openai: this.provider === "openai",
          input: count(usage.input_tokens), cachedInput: count(usage.cached_input_tokens), cacheWrite: count(usage.cache_write_input_tokens), output: count(usage.output_tokens),
        });
      }
    }
  }
}

/** A session's usage and its feed both ask, often at the same moment: one look serves them. */
const HELD_FRESH_MS = 1000;
const looks = new Map<number, { at: number; held: Promise<string[][] | undefined> }>();

/** The rollouts each process below `pid` has open, nearest process first; undefined when that can't be told. */
export function heldRollouts(pid: number): Promise<string[][] | undefined> {
  const last = looks.get(pid);
  if (last && Date.now() - last.at < HELD_FRESH_MS) return last.held;
  const held = (async () => {
    // Codex may run below a wrapper. The nearest process with a conversation is the one on screen: what Codex itself
    // starts (an agent running `codex exec`) is further down.
    const pids = subtree(await sampleProcesses(), pid, new Set()).map((item) => item.pid);
    const files = await openFiles(pids);
    return files && pids.map((item) => (files.get(item) ?? []).filter((file) => /\/rollout-[^/]*\.jsonl$/.test(file)));
  })();
  looks.set(pid, { at: Date.now(), held });
  // Sessions come and go: what was asked about one that is gone doesn't stay.
  for (const [key, look] of looks) if (Date.now() - look.at > 60_000) looks.delete(key);
  return held;
}

/** The id of the conversation these open rollouts are of, if any. */
export async function heldConversation(held: string[][], known: ReadonlyMap<string, Rollout>): Promise<string | undefined> {
  // By name: the folder may be reached through a link, which the open file's path has resolved.
  const byName = new Map([...known].map(([file, rollout]) => [file.slice(file.lastIndexOf("/") + 1), rollout]));
  for (const files of held) {
    const roots = files.flatMap((file) => {
      const rollout = byName.get(file.slice(file.lastIndexOf("/") + 1));
      return rollout?.id && rollout.id === rollout.sessionId ? [{ id: rollout.id, file }] : [];
    });
    if (roots.length < 2) { if (roots.length) return roots[0].id; continue; }
    // A conversation left a moment ago can still be open beside the new one.
    const written = await Promise.all(roots.map(async ({ id, file }) => ({ id, at: await stat(file).then((info) => info.mtimeMs, () => 0) })));
    return written.reduce((latest, item) => item.at > latest.at ? item : latest).id;
  }
  return undefined;
}

/**
 * The usage of the conversation one Codex process runs, from the rollouts (conversation files) Codex keeps. Which one
 * that is comes from the process itself: Codex holds its rollout open, so two sessions in one folder are never mixed up,
 * and when it can't be told nothing is shown. Subagents and reviews have rollouts of their own, which count too.
 */
export class CodexUsageReader implements AgentUsageReader {
  private readonly files = new Map<string, RolloutUsage>();
  private conversation?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private working = false;
  private reading?: Promise<void>;
  private lookedAt = 0;
  private grewAt = Date.now();
  /** The conversation wasn't found at the last look. One more look decides: Codex may be between two, or closing. */
  private lost = false;
  /** The open rollouts a search of all of them didn't explain, so it isn't repeated for the same ones. */
  private unexplained?: string;
  private ended = false;
  private closed = false;

  constructor(private readonly pid: number, private readonly prices: ModelPrices, private readonly report: (usage: AgentSessionUsage | null) => void) {}

  check(working: boolean): void {
    if (this.ended) return;
    this.working = working;
    this.schedule(Math.max(0, this.lookedAt + CHECK_GAP_MS - Date.now()), !working);
  }

  finish(): void {
    this.ended = true;
    clearTimeout(this.timer);
    void (async () => {
      await this.reading;
      const { conversation } = this;
      if (this.closed || !conversation) return;
      await this.count(await recentCodexRollouts(), conversation);
    })().catch(() => undefined).finally(() => this.close());
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** `settling`: look once more soon afterwards. */
  private schedule(ms: number, settling = false): void {
    clearTimeout(this.timer);
    if (this.closed || this.ended) return;
    this.timer = setTimeout(() => {
      // One still running reads what there was before: go again after it.
      if (this.reading) { this.schedule(100, settling); return; }
      this.lookedAt = Date.now();
      const { timer } = this;
      this.reading = this.read().catch(() => undefined).finally(() => {
        this.reading = undefined;
        // A check that came meanwhile has set its own timer.
        if (this.timer !== timer) return;
        if (this.lost || settling) this.schedule(SETTLE_MS);
        else if (this.working) this.schedule(WORKING_EVERY_MS);
        else if (this.conversation && Date.now() - this.grewAt < QUIET_MS) this.schedule(IDLE_EVERY_MS);
      });
    }, ms);
  }

  private async read(): Promise<void> {
    const held = await heldRollouts(this.pid);
    if (this.closed || !held) return;
    let rollouts = await recentCodexRollouts();
    let conversation = await heldConversation(held, rollouts);
    const names = held.flat().sort().join("\n");
    // Another conversation: it, or its subagents, may be from any day.
    if (names && (conversation ? conversation !== this.conversation : names !== this.unexplained)) {
      rollouts = await codexRollouts();
      conversation = await heldConversation(held, rollouts);
      this.unexplained = conversation ? undefined : names;
    }
    if (this.closed) return;
    if (!conversation) {
      // The process ending closes its files too: what it had used stays.
      if (this.ended) return;
      if (this.conversation && !this.lost) { this.lost = true; return; }
      this.lost = false;
      this.conversation = undefined;
      this.files.clear();
      this.report(null);
      return;
    }
    this.lost = false;
    if (conversation !== this.conversation) {
      this.conversation = conversation;
      this.files.clear();
    }
    await this.count(rollouts, conversation);
  }

  /** Reads what the conversation's rollouts have gained, and reports the whole. */
  private async count(rollouts: ReadonlyMap<string, Rollout>, conversation: string): Promise<void> {
    for (const [file, rollout] of rollouts) {
      if (rollout.sessionId === conversation && !this.files.has(file)) this.files.set(file, new RolloutUsage(file));
    }
    for (const usage of this.files.values()) {
      const { offset } = usage;
      // One that can't be read doesn't hold up the others.
      await usage.read().catch(() => undefined);
      if (usage.offset !== offset) this.grewAt = Date.now();
    }
    await this.prices.load();
    this.publish();
    // Not waited for: the tokens, and prices a day old, are worth showing meanwhile.
    void this.prices.refresh().then((changed) => { if (changed && this.conversation === conversation) this.publish(); });
  }

  private publish(): void {
    if (this.closed) return;
    const seen = new Set<string>();
    const tokens = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
    let usd = 0;
    let requests = 0;
    let reviews = false;
    const unpriced = new Set<string>();
    for (const request of [...this.files.values()].flatMap((file) => file.requests)) {
      if (request.id && seen.has(request.id)) continue;
      if (request.id) seen.add(request.id);
      if (request.model === REVIEW_MODEL) { reviews = true; continue; }
      requests++;
      tokens.input += Math.max(0, request.input - request.cachedInput - request.cacheWrite);
      tokens.cachedInput += request.cachedInput;
      tokens.cacheWrite += request.cacheWrite;
      tokens.output += request.output;
      const cost = request.openai ? this.prices.cost(request) : undefined;
      if (cost === undefined) unpriced.add(`${request.model || "an unnamed model"}${request.tier === "default" ? "" : ` (${request.tier})`}`);
      else usd += cost;
    }
    const older = [...this.files.values()].some((file) => file.olderUsage);
    const unread = [...this.files.values()].some((file) => !file.complete);
    if (!requests && !older) { this.report(null); return; }
    const notes = [
      ...(unpriced.size ? [`No published price is known for ${[...unpriced].join(", ")}, so there is no cost estimate.`] : []),
      ...(older ? ["Part of this conversation ran in an older Codex that didn’t record each request, so that part isn’t counted and there is no cost estimate."] : []),
      ...(unread ? ["Part of this conversation’s files couldn’t be read, so that part isn’t counted and there is no cost estimate."] : []),
      ...(reviews ? ["Codex’s automatic approval reviews aren’t counted: their model has no published price."] : []),
    ];
    this.report({
      tokens,
      ...(unpriced.size || older || unread ? {} : { cost: { usd, basis: "estimated" as const, pricesAt: this.prices.pricesAt } }),
      ...([...this.files.values()].some((file) => file.subscription) ? { subscription: true } : {}),
      ...(notes.length ? { notes } : {}),
    });
  }
}
