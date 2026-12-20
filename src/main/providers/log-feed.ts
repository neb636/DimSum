import { open } from "node:fs/promises";
import type { AgentFeedReader, FeedEntry } from "../agent-provider";

const READ_BYTES = 1024 * 1024;
/** A line longer than this (a picture a tool returned, as text) is skipped rather than held in memory. */
const LINE_LIMIT = 8 * 1024 * 1024;
/** Of a record that was already there (a resumed conversation), only this much of its end is read. */
const HISTORY_BYTES = 4 * 1024 * 1024;
const SOON_MS = 150;
/** A CLI may write a turn's last lines just after its screen shows the turn over. */
const SETTLE_MS = 1200;
const SETTLE_LOOKS = 2;

/** A file that only grows, read line by line from where the last read stopped. */
export class LineTail {
  private offset = -1;
  private rest: Buffer = Buffer.alloc(0);
  /** Inside a line that was too long: what follows is dropped up to its end. */
  private skipping = false;

  constructor(readonly file: string) {}

  /** Calls `line` with each whole line added since the last read. Resolves false when the file can't be read. */
  async read(line: (text: string) => void): Promise<boolean> {
    let handle;
    try { handle = await open(this.file, "r"); } catch { return false; }
    try {
      const { size } = await handle.stat();
      if (this.offset < 0) {
        // The first look at a long record starts near its end, at the line after wherever that lands.
        this.offset = Math.max(0, size - HISTORY_BYTES);
        this.skipping = this.offset > 0;
      } else if (size < this.offset) {
        // Written anew: read it from its start.
        this.offset = 0; this.rest = Buffer.alloc(0); this.skipping = false;
      }
      for (;;) {
        const buffer = Buffer.alloc(READ_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        this.take(buffer.subarray(0, bytesRead), line);
      }
      return true;
    } catch { return false; }
    finally { await handle.close().catch(() => undefined); }
  }

  private take(data: Buffer, line: (text: string) => void): void {
    let chunk = this.rest.length ? Buffer.concat([this.rest, data]) : data;
    let start = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
      if (this.skipping) this.skipping = false;
      else if (end > start) line(chunk.toString("utf8", start, end));
      start = end + 1;
    }
    chunk = chunk.subarray(start);
    if (chunk.length > LINE_LIMIT) { this.skipping = true; chunk = Buffer.alloc(0); }
    this.rest = this.skipping ? Buffer.alloc(0) : Buffer.from(chunk);
  }
}

/**
 * Reads a session's record on a schedule: soon after the session's status changes or its CLI reports something, every
 * `everyMs` while a turn runs, and a couple of times more once it is over. A subclass says where the record is and what
 * its lines mean.
 */
export abstract class LogFeedReader implements AgentFeedReader {
  private timer?: ReturnType<typeof setTimeout>;
  private reading?: Promise<void>;
  private working = false;
  private settling = 0;
  private ended = false;
  private closed = false;

  protected constructor(private readonly report: (entries: FeedEntry[]) => void, private readonly everyMs = 1000) {}

  check(working: boolean): void {
    if (this.ended) return;
    this.working = working;
    this.settling = SETTLE_LOOKS;
    this.schedule(SOON_MS);
  }

  finish(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.timer);
    void (async () => { await this.reading; await this.look(); })().finally(() => this.close());
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** What the record has gained since the last look, and entries that changed (a step that finished). */
  protected abstract read(): Promise<FeedEntry[]>;

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    if (this.closed || this.ended) return;
    this.timer = setTimeout(() => {
      // One still running reads what there was before: go again after it.
      if (this.reading) { this.schedule(SOON_MS); return; }
      const { timer } = this;
      this.reading = this.look().finally(() => {
        this.reading = undefined;
        // A check that came meanwhile has set its own timer.
        if (this.timer !== timer) return;
        if (this.working) this.schedule(this.everyMs);
        else if (this.settling-- > 0) this.schedule(SETTLE_MS);
      });
    }, ms);
  }

  private async look(): Promise<void> {
    const entries = await this.read().catch(() => [] as FeedEntry[]);
    if (!this.closed && entries.length) this.report(entries);
  }
}

type Raw = Record<string, unknown>;
export const record = (value: unknown): Raw | undefined => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Raw : undefined;
export const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** The objects in a list, leaving out whatever else it holds. */
export const records = (value: unknown): Raw[] => list(value).flatMap((item): Raw[] => { const found = record(item); return found ? [found] : []; });
/** A time as Unix ms, from a number of ms or an ISO string; `fallback` when it is neither. */
export const time = (value: unknown, fallback: number): number => {
  const at = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 0 ? at : fallback;
};
export const lines = (value: unknown): number => typeof value === "string" && value ? value.split("\n").length - (value.endsWith("\n") ? 1 : 0) : 0;
/** Lines a unified diff adds and removes. */
export function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}
/** A to-do's state in the three the feed knows, from the names CLIs use. */
export const planStatus = (value: unknown): "pending" | "active" | "done" =>
  value === "completed" || value === "done" ? "done" : value === "in_progress" || value === "in-progress" || value === "active" ? "active" : "pending";
