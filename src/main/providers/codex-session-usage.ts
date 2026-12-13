import { open } from "node:fs/promises";
import type { AgentSessionUsage } from "../../shared/models";
import type { AgentUsageReader } from "../agent-provider";
import { openFiles } from "../process-files";
import { sampleProcesses, subtree } from "../processes";
import { codexRollouts, type Rollout } from "./codex-conversations";
import type { PricedRequest } from "./model-price-list";
import type { ModelPrices } from "./model-prices";

const READ_BYTES = 1024 * 1024;
/** A line's type is in its first few fields, so most lines (messages, tool output) are never parsed. */
const HEAD_BYTES = 300;
const WANTED = /"type":"(?:session_meta|turn_context|token_usage_record|thread_settings_applied|token_count)"/;
const WORKING_EVERY_MS = 5000;
/** Codex may write a turn's last record just after its screen shows the turn over. */
const SETTLE_MS = 1500;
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

/** One rollout file, read on from where the last read stopped: Codex only ever adds lines to it. */
class RolloutUsage {
  readonly requests: Request[] = [];
  /** It has usage from before Codex recorded each request (0.170), which can't be told apart or priced. */
  olderUsage = false;
  subscription = false;
  private offset = 0;
  private rest: Buffer = Buffer.alloc(0);
  private model?: string;
  private provider?: string;
  private tier = "default";

  constructor(private readonly file: string) {}

  async read(): Promise<void> {
    const handle = await open(this.file, "r");
    try {
      for (;;) {
        const buffer = Buffer.alloc(READ_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, this.offset);
        if (!bytesRead) return;
        this.offset += bytesRead;
        this.take(Buffer.concat([this.rest, buffer.subarray(0, bytesRead)]));
      }
    } finally { await handle.close(); }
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
  private reading = false;
  private closed = false;

  constructor(private readonly pid: number, private readonly prices: ModelPrices, private readonly report: (usage: AgentSessionUsage | null) => void) {}

  check(working: boolean): void {
    this.working = working;
    this.schedule(0, !working);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** `settling`: look once more afterwards. */
  private schedule(ms: number, settling = false): void {
    clearTimeout(this.timer);
    if (this.closed) return;
    this.timer = setTimeout(() => {
      // One still running reads what there was before: go again after it.
      if (this.reading) { this.schedule(100, settling); return; }
      this.reading = true;
      const { timer } = this;
      void this.read().catch(() => undefined).finally(() => {
        this.reading = false;
        // A check that came meanwhile has set its own timer.
        if (this.timer !== timer) return;
        if (this.working) this.schedule(WORKING_EVERY_MS);
        else if (settling) this.schedule(SETTLE_MS);
      });
    }, ms);
  }

  private async read(): Promise<void> {
    const rollouts = await codexRollouts();
    const conversation = await this.current(rollouts);
    if (this.closed || conversation === undefined) return;
    if (conversation !== this.conversation) {
      this.conversation = conversation ?? undefined;
      this.files.clear();
    }
    if (conversation === null) { this.report(null); return; }
    for (const [file, rollout] of rollouts) {
      if (rollout.sessionId === conversation && !this.files.has(file)) this.files.set(file, new RolloutUsage(file));
    }
    for (const usage of this.files.values()) await usage.read();
    await this.prices.load();
    this.publish();
    // Not waited for: the tokens, and prices a day old, are worth showing meanwhile.
    void this.prices.refresh().then((changed) => { if (changed && this.conversation === conversation) this.publish(); });
  }

  /** The id of the conversation the process runs: null when it has none yet, undefined when that can't be told. */
  private async current(known: ReadonlyMap<string, Rollout>): Promise<string | null | undefined> {
    // Codex may run below a wrapper. The nearest process with a conversation is the one on screen: what Codex itself
    // starts (an agent running `codex exec`) is further down.
    const pids = subtree(await sampleProcesses(), this.pid, new Set()).map((item) => item.pid);
    const files = await openFiles(pids);
    if (!files) return undefined;
    const held = new Map(pids.map((pid) => [pid, (files.get(pid) ?? []).filter((file) => /\/rollout-[^/]*\.jsonl$/.test(file))]));
    if (![...held.values()].some((names) => names.length)) return null;
    // By name: the folder may be reached through a link, which the open file's path has resolved.
    const byName = new Map([...known].map(([file, rollout]) => [file.slice(file.lastIndexOf("/") + 1), rollout]));
    for (const names of held.values()) {
      const roots = names.flatMap((name) => byName.get(name.slice(name.lastIndexOf("/") + 1)) ?? []).filter((rollout) => rollout.id && rollout.id === rollout.sessionId);
      // A conversation left a moment ago can still be open beside the new one.
      if (roots.length) return roots.reduce((latest, rollout) => rollout.at > latest.at ? rollout : latest).id!;
    }
    return undefined;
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
    if (!requests && !older) { this.report(null); return; }
    const notes = [
      ...(unpriced.size ? [`No published price is known for ${[...unpriced].join(", ")}, so there is no cost estimate.`] : []),
      ...(older ? ["Part of this conversation ran in an older Codex that didn’t record each request, so that part isn’t counted and there is no cost estimate."] : []),
      ...(reviews ? ["Codex’s automatic approval reviews aren’t counted: their model has no published price."] : []),
    ];
    this.report({
      tokens,
      ...(unpriced.size || older ? {} : { cost: { usd, basis: "estimated" as const, pricesAt: this.prices.pricesAt } }),
      ...([...this.files.values()].some((file) => file.subscription) ? { subscription: true } : {}),
      ...(notes.length ? { notes } : {}),
    });
  }
}
