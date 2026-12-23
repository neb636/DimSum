import { randomUUID } from "node:crypto";
import type { AgentTurn, AgentTurnDiff, AgentTurnRevert, CheckpointChange } from "../shared/models";

/** Snapshots of a folder, as turns need them; source control provides them (Git's checkpoints). */
export interface TurnCheckpoints {
  /** Undefined where the folder can't be snapshotted (not under source control). */
  take(root: string): Promise<string | undefined>;
  changes(root: string, from: string, to: string): Promise<CheckpointChange[]>;
  file(root: string, id: string, path: string): Promise<string | null>;
  restore(root: string, from: string, to: string, paths: string[], force: boolean): Promise<AgentTurnRevert>;
}

/** Turns kept per session, and finished turns kept for diff and undo across all sessions. */
const TURNS_KEPT = 50;
const RECORDS_KEPT = 500;
const TOOLS_KEPT = 200;
/** A delivery waits at most this long for its snapshot before Enter goes. */
const PREPARE_WAIT_MS = 3000;
/** A snapshot taken for a delivery starts the next turn only if that turn starts within this long. */
const PREPARED_FOR_MS = 15_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface TurnRecord {
  turn: AgentTurn;
  owner: unknown;
  start?: Promise<string | undefined>;
  overlapping?: boolean;
  startId?: string;
  endId?: string;
  emit: (turn: AgentTurn) => void;
}

/** Keep only the checkpoint boundaries and changed names beyond the UI's turn limit. */
interface Span { from: string; to: string; paths: string[]; overlapping?: boolean }
interface SessionTurns {
  history: Promise<Span | undefined>[];
  viewId: string;
  root: string;
  owner: unknown;
  emit: (turn: AgentTurn) => void;
  turns: AgentTurn[];
  current?: TurnRecord;
  prepared?: { at: number; snapshot: Promise<string | undefined> };
  closed: boolean;
}

/**
 * Agent turns, generic over harnesses: the session manager says when a turn starts, waits, runs a tool and ends, from
 * the CLI's status (and its lifecycle reports where it has them). The folder is snapshotted at each turn's start (just
 * before a prompt's Enter, or when the CLI starts working on one typed in its terminal) and end, so a turn knows the
 * files it changed and can put them back.
 */
export class AgentTurns {
  private readonly sessions = new Map<string, SessionTurns>();
  private readonly records = new Map<string, TurnRecord>();

  constructor(private readonly checkpoints?: TurnCheckpoints) {}

  open(sessionId: string, viewId: string, root: string, owner: unknown, emit: (turn: AgentTurn) => void): void {
    this.sessions.set(sessionId, { viewId, root, owner, emit, turns: [], history: [], closed: false });
  }

  /** The session is gone: its turns can no longer be diffed or undone. */
  close(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.closed = true;
    this.sessions.delete(sessionId);
    for (const [id, record] of this.records) if (record.turn.sessionId === sessionId) this.records.delete(id);
  }

  list(sessionId: string): AgentTurn[] {
    return [...this.sessions.get(sessionId)?.turns ?? []];
  }

  /**
   * A prompt is about to be delivered: the folder is snapshotted first, so the turn it starts counts its changes from
   * here. Waits for the snapshot a few seconds at most.
   */
  async prepare(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.current || !this.checkpoints) return;
    const snapshot = this.take(session.root);
    session.prepared = { at: Date.now(), snapshot };
    await Promise.race([snapshot, sleep(PREPARE_WAIT_MS)]);
  }

  started(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (session.current) this.ended(sessionId, "completed");
    const prepared = session.prepared && Date.now() - session.prepared.at < PREPARED_FOR_MS ? session.prepared.snapshot : undefined;
    session.prepared = undefined;
    const turn: AgentTurn = {
      id: randomUUID(), viewId: session.viewId, sessionId, root: session.root, index: (session.turns.at(-1)?.index ?? 0) + 1,
      startedAt: Date.now(), tools: [],
    };
    const record: TurnRecord = { turn, owner: session.owner, emit: session.emit, start: prepared ?? this.take(session.root) };
    for (const other of this.sessions.values()) {
      if (other.root === session.root && other.current) other.current.overlapping = record.overlapping = true;
    }
    session.current = record;
    session.turns.push(turn);
    if (session.turns.length > TURNS_KEPT) session.turns.splice(0, session.turns.length - TURNS_KEPT);
    this.remember(record);
    this.publish(record);
  }

  tool(sessionId: string, tool: { name: string; paths?: string[] }): void {
    const record = this.sessions.get(sessionId)?.current;
    if (!record || record.turn.tools.length >= TOOLS_KEPT) return;
    record.turn.tools.push(tool);
    this.publish(record);
  }

  waiting(sessionId: string, waiting: AgentTurn["waiting"]): void {
    const record = this.sessions.get(sessionId)?.current;
    if (!record || JSON.stringify(record.turn.waiting) === JSON.stringify(waiting)) return;
    if (waiting) record.turn.waiting = waiting; else delete record.turn.waiting;
    this.publish(record);
  }

  /** The turn is over: it is published once more, when what it changed is known. */
  ended(sessionId: string, outcome: NonNullable<AgentTurn["outcome"]>): void {
    const session = this.sessions.get(sessionId);
    const record = session?.current;
    if (!session || !record) return;
    session.current = undefined;
    const endedAt = Date.now();
    const end = this.take(session.root);
    const finished = (async () => {
      const [startId, endId] = await Promise.all([record.start, end]);
      record.startId = startId;
      record.endId = endId;
      if (startId && endId && this.checkpoints) record.turn.changedFiles = await this.checkpoints.changes(session.root, startId, endId).catch(() => undefined);
    })().catch(() => undefined).finally(() => {
      // Finished only now, with what it changed: a snapshot read meanwhile (a reloaded window) still sees it running.
      record.turn.endedAt = endedAt;
      record.turn.outcome = outcome;
      delete record.turn.waiting;
      this.publish(record);
    });
    session.history.push(finished.then(() => {
      const { startId, endId, turn } = record;
      return startId && endId && turn.changedFiles ? { from: startId, to: endId, overlapping: record.overlapping, paths: turn.changedFiles.map((file) => file.path) } : undefined;
    }));
    if (session.history.length > RECORDS_KEPT) session.history.splice(0, 2, Promise.resolve(undefined));
  }

  /** Net changes up to a checkpoint inside the running turn. A change between turns breaks
   * continuity for that file. Drop that history instead of sending someone else's edits. */
  async reviewScope(sessionId: string, to: string, signal: AbortSignal) {
    const session = this.sessions.get(sessionId);
    const current = session?.current;
    const checkpoints = this.checkpoints;
    const from = await current?.start;
    if (!session || !checkpoints || !from || !current || current !== session.current) throw new Error("No starting checkpoint for this turn.");
    const history = await Promise.all(session.history);
    const changes = await checkpoints.changes(session.root, from, to);
    history.push({ from, to, overlapping: current.overlapping, paths: changes.map((file) => file.path) });
    const bases = new Map<string, string>();
    let previous: string | undefined;
    let partial = false;
    for (const span of history) {
      signal.throwIfAborted();
      if (!span) { bases.clear(); previous = undefined; partial = true; continue; }
      if (!span.paths.length && span.to !== to) continue;
      if (span.overlapping) partial = true;
      if (previous && bases.size && previous !== span.from) {
        const gap = await checkpoints.changes(session.root, previous, span.from).catch(() => undefined);
        if (!gap) { bases.clear(); partial = true; }
        else for (const file of gap) if (bases.delete(file.path)) partial = true;
      }
      for (const file of span.paths) if (!bases.has(file)) bases.set(file, span.from);
      previous = span.to;
    }
    return { bases, partial };
  }

  async diff(turnId: string, file: string, owner: unknown): Promise<AgentTurnDiff> {
    const record = this.owned(turnId, owner);
    if (!record.turn.changedFiles?.some((change) => change.path === file)) throw new Error("That turn didn't change that file.");
    const { startId, endId } = record;
    if (!startId || !endId || !this.checkpoints) throw new Error("That turn's snapshots are gone.");
    const [before, after] = await Promise.all([this.checkpoints.file(record.turn.root, startId, file), this.checkpoints.file(record.turn.root, endId, file)]);
    return { path: file, before, after };
  }

  async revert(turnId: string, force: boolean, owner: unknown): Promise<AgentTurnRevert> {
    const record = this.owned(turnId, owner);
    const { startId, endId, turn } = record;
    if (!turn.changedFiles || !startId || !endId || !this.checkpoints) throw new Error("What that turn changed isn't known, so it can't be undone.");
    if (turn.reverted) throw new Error("That turn was already undone.");
    const result = await this.checkpoints.restore(turn.root, startId, endId, turn.changedFiles.map((change) => change.path), force);
    if (result.restored.length) {
      turn.reverted = true;
      this.publish(record);
    }
    return result;
  }

  private take(root: string): Promise<string | undefined> {
    return this.checkpoints ? this.checkpoints.take(root).catch(() => undefined) : Promise.resolve(undefined);
  }

  private owned(turnId: string, owner: unknown): TurnRecord {
    const record = this.records.get(turnId);
    if (!record || record.owner !== owner) throw new Error("Unknown agent turn.");
    if (!record.turn.outcome) throw new Error("That turn is still running.");
    return record;
  }

  private remember(record: TurnRecord): void {
    this.records.set(record.turn.id, record);
    for (const id of this.records.keys()) {
      if (this.records.size <= RECORDS_KEPT) break;
      this.records.delete(id);
    }
  }

  private publish(record: TurnRecord): void {
    if (this.sessions.get(record.turn.sessionId)?.closed === false) record.emit({ ...record.turn, tools: [...record.turn.tools] });
  }
}
