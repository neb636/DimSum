import { createWriteStream, promises as fs, type WriteStream } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { IDisposable, IPty } from "node-pty";
import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { checkTaskArgs, resolveTaskCommand } from "../../shared/tasks";
import { isTaskRunActive, type TaskArgValue, type TaskDefinitions, type TaskEvent, type TaskInfo, type TaskProgress, type TaskRequester, type TaskRun, type TaskRunSnapshot, type TaskRunState } from "../../shared/task-types";
import { outlivesProgram, parseProgramStatus } from "../../shared/program-status";
import { spawnTerminal } from "../pty-manager";
import { endProcesses, endProcessTree, sampleProcesses, subtree } from "../processes";
import { isInside } from "../workspace-files";
import type { ApprovedCommand, TaskApprovals } from "./approvals";
import { taskFiles } from "./inputs";
import { changedOutputs, snapshotOutputs, type OutputSnapshot } from "./outputs";
import { Redactor } from "./redactor";

/** One task of a run's plan: the `before` tasks first, the asked-for task last. */
export interface TaskStep {
  task: TaskInfo;
  args: Record<string, TaskArgValue>;
  command: string[];
}

/**
 * What the person is asked before a run: every step, and for each whether it is new or changed or needs confirming.
 * `files`: the files the step's approval covers, with their hashes (see `taskFiles`).
 */
export interface TaskConfirmation {
  run: TaskRun;
  steps: (TaskStep & { files: Record<string, string>; approval?: { previous?: ApprovedCommand } })[];
}

export interface TaskServiceHost {
  definitions: (root: string) => Promise<TaskDefinitions>;
  /** The repository a workspace folder belongs to; approvals and secrets are kept by it. */
  repository: (root: string) => Promise<string>;
  /** Asks the person to trust the folder's programs if they haven't; rejects when they decline. */
  authorize: (root: string) => Promise<void>;
  secrets: (repository: string, names: string[]) => Promise<Record<string, string>>;
  approvals: TaskApprovals;
  /** The shell's question before a new, changed or `confirm` task runs. Resolves whether to go ahead. */
  confirm: (request: TaskConfirmation) => Promise<boolean>;
  emit: (event: TaskEvent) => void;
  /** A run the person asked for ended (not one run first for another's `before`). */
  finished: (run: TaskRun) => void;
  logFolder: () => string;
  /** Extra environment for every run's program (`dimsum` on its `PATH`); a task's secrets go on top. */
  environment?: () => Record<string, string>;
}

interface Entry {
  run: TaskRun;
  task: TaskInfo;
  process?: IPty;
  listeners: IDisposable[];
  terminal?: Terminal;
  serialize?: SerializeAddon;
  /** The screen when the run ended; the headless terminal is let go then. */
  screen?: string;
  sequence: number;
  pending: string;
  outputTimer?: ReturnType<typeof setTimeout>;
  runTimer?: ReturnType<typeof setTimeout>;
  cancelled: boolean;
  /** Wakes whatever the run waits on (its turn, a `before` task) when it is cancelled. */
  wake: Set<() => void>;
  ended: Promise<void>;
  end: () => void;
  /** The `before` run going on for this one. */
  childId?: string;
  /** Its place among `queue` runs of the task in the folder, taken when it was asked for. */
  turn?: Turn;
  log?: WriteStream;
  logBytes: number;
}

interface Turn { ready: Promise<void>; release: () => void }

const COLS = 120;
const ROWS = 30;
const SCROLLBACK = 5000;
/** Output reaches windows in batches, not chunk by chunk: a noisy task would flood both processes. */
const OUTPUT_BATCH_MS = 30;
/** A progress bar that moves many times a second is sent at most this often. */
const RUN_EVENT_MS = 100;
const LOG_LIMIT = 50 * 1024 * 1024;
/** Finished runs remembered (with their final screen), newest kept. */
const FINISHED_LIMIT = 100;
const ACTIVE_LIMIT = 64;
/** After Ctrl+C, how long a run gets to stop before its process tree is ended. */
const INTERRUPT_GRACE_MS = 2000;

/**
 * Runs declared tasks for the workspace folders the window names. Runs belong to the main process, not to a window:
 * they carry on through a reload, and a window that comes back finds them with `list()` and `attach()`. Quitting the
 * app ends them.
 */
export class TaskService {
  private readonly entries = new Map<string, Entry>();
  /** Per task and folder, the turn the next `queue` run waits for. */
  private readonly turns = new Map<string, Promise<void>>();
  /** Survivors of cancelled runs being ended, by the run's folder: removing the folder or quitting waits for them. */
  private readonly cleanups = new Set<{ root: string; done: Promise<void> }>();

  constructor(private readonly host: TaskServiceHost) {}

  /**
   * Checks the request, then starts it in the background: approval, its `before` tasks, its turn, the process.
   * `service` is the port and address a service's run gets (only the service manager starts services).
   */
  async request(root: string, taskId: string, given: Record<string, unknown>, startedBy: TaskRequester, service?: { port: number; host: string }): Promise<TaskRun> {
    return (await this.start(root, taskId, given, startedBy, service)).run;
  }

  /** `request`, saying whether this call made the run (`created`) or gave back a `single` task's run already going. */
  async start(root: string, taskId: string, given: Record<string, unknown>, startedBy: TaskRequester, service?: { port: number; host: string }): Promise<{ run: TaskRun; created: boolean }> {
    const { tasks } = await this.host.definitions(root);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const task = byId.get(taskId);
    if (!task) throw new Error(`There is no task ${taskId} in this workspace's tasks.json.`);
    if (task.kind === "service" && !service) throw new Error(`${taskId} is a service: it starts when a preview or an extension uses it, not as a task.`);
    // A terminal program is typed into, which only the person does: nothing else may start one on their behalf unseen.
    if (task.kind === "terminal" && (startedBy.kind === "agent" || (startedBy.kind === "extension" && startedBy.page))) throw new Error(`${taskId} is a terminal program: the person opens it and types into it.`);
    const args = checkTaskArgs(task, given);
    const steps = [...this.before(task, byId, []), task].map((step): TaskStep => {
      // A `before` task gets the arguments it declares, by name, from the asked-for task's.
      const stepArgs = step === task ? args : checkTaskArgs(step, Object.fromEntries(Object.entries(args).filter(([name]) => Object.hasOwn(step.args, name))));
      const values = step === task && service ? { ...stepArgs, port: service.port, host: service.host } : stepArgs;
      return { task: step, args: stepArgs, command: resolveTaskCommand(step.command, values) };
    });
    if (task.concurrency === "single") {
      const existing = this.going(root, task.id);
      if (existing) return { run: { ...existing.run }, created: false };
    }
    if ([...this.entries.values()].filter((entry) => isTaskRunActive(entry.run)).length >= ACTIVE_LIMIT) throw new Error("Too many tasks are running. Wait for some to finish.");
    const entry = this.create(steps.at(-1)!, root, startedBy, "awaiting-approval");
    // Queued runs go in the order they were asked for, whichever is approved first.
    if (task.concurrency === "queue") entry.turn = this.takeTurn(root, task.id);
    void this.execute(entry, steps)
      .catch((error: unknown) => this.finish(entry, "failed", { error: error instanceof Error ? error.message : String(error) }))
      .finally(() => entry.turn?.release());
    return { run: { ...entry.run }, created: true };
  }

  get(runId: string): TaskRun | undefined {
    const entry = this.entries.get(runId);
    return entry && { ...entry.run };
  }

  list(): TaskRun[] {
    return [...this.entries.values()].map((entry) => ({ ...entry.run })).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** The screen so far; output events with a higher sequence come after it. */
  attach(runId: string): Promise<TaskRunSnapshot> {
    const entry = this.entries.get(runId);
    if (!entry) return Promise.reject(new Error("That run is no longer known."));
    const { terminal, serialize } = entry;
    if (!terminal || !serialize) return Promise.resolve({ runId, sequence: entry.sequence, screen: entry.screen ?? "", cols: COLS, rows: ROWS });
    return new Promise((resolve) => terminal.write("", () => {
      this.emitOutput(entry);
      resolve({ runId, sequence: entry.sequence, screen: entry.terminal ? serialize.serialize() : entry.screen ?? "", cols: terminal.cols, rows: terminal.rows });
    }));
  }

  /** What the person typed into a terminal program's tab. Any other run takes no input. */
  input(runId: string, data: string): void {
    const entry = this.entries.get(runId);
    if (entry?.task.kind !== "terminal" || !entry.process) return;
    try { entry.process.write(data); } catch { /* Exited meanwhile. */ }
  }

  resize(runId: string, cols: number, rows: number): void {
    const entry = this.entries.get(runId);
    if (!entry?.terminal || !entry.process) return;
    entry.terminal.resize(cols, rows);
    try { entry.process.resize(cols, rows); } catch { /* Exited meanwhile. */ }
  }

  logPath(runId: string): string | undefined {
    return this.entries.has(runId) ? path.join(this.host.logFolder(), `${runId}.log`) : undefined;
  }

  /** Stops a run: before it starts, nothing runs; once running, Ctrl+C, then its whole process tree. */
  async cancel(runId: string): Promise<void> {
    const entry = this.entries.get(runId);
    if (!entry || !isTaskRunActive(entry.run)) return;
    entry.cancelled = true;
    entry.wake.forEach((wake) => wake());
    if (entry.childId) await this.cancel(entry.childId);
    if (!entry.process) { this.finish(entry, "cancelled", { error: "Cancelled." }); return; }
    const { pid } = entry.process;
    // Taken first: a worker that left the task's process group misses Ctrl+C, and once the task exits it can't be
    // found from it any more.
    const tree = process.platform === "win32" ? [] : subtree(await sampleProcesses(), pid, new Set()).map((item) => item.pid);
    try { process.kill(process.platform === "win32" ? pid : -pid, "SIGINT"); } catch { /* Already gone. */ }
    const stopped = await Promise.race([entry.ended.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), INTERRUPT_GRACE_MS))]);
    if (!stopped && entry.process) await endProcessTree(pid, () => entry.process?.kill());
    await entry.ended;
    const cleanup = { root: entry.run.root, done: endProcesses(tree.filter((item) => item !== pid)) };
    this.cleanups.add(cleanup);
    try { await cleanup.done; } finally { this.cleanups.delete(cleanup); }
  }

  /** Ends every run in `folder` (or below it), and resolves once they are gone: the folder is about to be removed. */
  async terminateIn(folder: string): Promise<void> {
    const inside = (root: string) => root === folder || isInside(root, folder);
    await Promise.allSettled([...this.entries.values()].filter((entry) => isTaskRunActive(entry.run) && inside(entry.run.root)).map((entry) => this.cancel(entry.run.id)));
    // A run cancelled earlier may have ended while processes it left are still being ended.
    await Promise.allSettled([...this.cleanups].filter((cleanup) => inside(cleanup.root)).map((cleanup) => cleanup.done));
  }

  /** At quit: every run ends, with a short grace for its processes. */
  async terminateAll(graceMs?: number): Promise<void> {
    await Promise.allSettled([...this.entries.values()].filter((entry) => isTaskRunActive(entry.run)).map(async (entry) => {
      entry.cancelled = true;
      entry.wake.forEach((wake) => wake());
      if (entry.process) await endProcessTree(entry.process.pid, () => entry.process?.kill(), graceMs);
      else this.finish(entry, "cancelled", { error: "The app quit." });
    }));
    await Promise.allSettled([...this.cleanups].map((cleanup) => cleanup.done));
  }

  /** The tasks `before` names, depth first, each once; a cycle is an error. */
  private before(task: TaskInfo, byId: Map<string, TaskInfo>, path: string[]): TaskInfo[] {
    if (path.includes(task.id)) throw new Error(`The tasks' before lists go round in a circle: ${[...path, task.id].join(" → ")}.`);
    if (path.length > 8) throw new Error("The tasks' before lists are nested too deeply.");
    const found: TaskInfo[] = [];
    for (const id of task.before) {
      const step = byId.get(id);
      if (!step) throw new Error(`${task.id} runs ${id} first, but there is no task ${id}.`);
      if (step.kind !== "task") throw new Error(`${task.id} runs ${id} first, but ${id} is a ${step.kind === "service" ? "service" : "terminal program"}, which doesn't end by itself.`);
      for (const item of [...this.before(step, byId, [...path, task.id]), step]) if (!found.includes(item)) found.push(item);
    }
    return found;
  }

  private create(step: TaskStep, root: string, startedBy: TaskRequester, state: TaskRunState, parentRunId?: string): Entry {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const run: TaskRun = {
      id: randomUUID(), taskId: step.task.id, label: step.task.label, root, args: step.args, command: step.command, secrets: step.task.secrets,
      state, startedBy, notify: step.task.notify, createdAt: Date.now(), ...(parentRunId ? { parentRunId } : {}),
      ...(step.task.kind === "service" ? { service: true } : {}), ...(step.task.kind === "terminal" ? { interactive: true } : {}),
    };
    const entry: Entry = { run, task: step.task, listeners: [], sequence: 0, pending: "", cancelled: false, wake: new Set(), ended, end, logBytes: 0 };
    this.entries.set(run.id, entry);
    this.prune();
    this.changed(entry, true);
    return entry;
  }

  private async execute(entry: Entry, steps: TaskStep[]): Promise<void> {
    const { root } = entry.run;
    await this.host.authorize(root);
    if (entry.cancelled) return;
    const repository = await this.host.repository(root);
    const reviewed = await Promise.all(steps.map(async (step) => {
      const files = await taskFiles(root, step.task);
      return { ...step, files, approval: await this.host.approvals.pending(repository, { task: step.task, files }) };
    }));
    if (reviewed.some((step) => step.approval || step.task.confirm)) {
      const allowed = await this.host.confirm({ run: { ...entry.run }, steps: reviewed });
      if (entry.cancelled) return;
      if (!allowed) { this.finish(entry, "cancelled", { error: "Not allowed to run." }); return; }
      await this.host.approvals.approve(repository, reviewed.filter((step) => step.approval));
    }
    const names = [...new Set(steps.flatMap((step) => step.task.secrets))];
    const values = await this.host.secrets(repository, names);
    const missing = names.filter((name) => values[name] === undefined);
    if (missing.length) {
      this.finish(entry, "failed", { error: `${missing.join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} set. Set ${missing.length === 1 ? "it" : "them"} in Settings ▸ Secrets for this repository.` });
      return;
    }
    if (entry.cancelled) return;
    this.setState(entry, "queued");
    // A `queue` run waits for its turn before anything else, so its baseline and changed files leave out earlier runs'.
    // The turn is let go when `execute` ends (see `request`).
    if (entry.turn) await this.awaitTurn(entry, entry.turn);
    if (entry.cancelled) return;
    const baseline = await snapshotOutputs(root, entry.task.outputs);
    for (const step of steps.slice(0, -1)) {
      // Cancelled meanwhile: `cancel` has finished this run, so nothing more starts for it.
      if (entry.cancelled) return;
      const succeeded = await this.prerequisite(entry, step, values, repository);
      if (entry.cancelled) return;
      if (!succeeded) {
        this.finish(entry, "failed", { error: `${step.task.label} failed, so this didn't run.` });
        return;
      }
    }
    if (entry.cancelled) return;
    await this.spawn(entry, values, repository, baseline);
  }

  /** The active run of a task in a folder, whether asked for or run first for another: what `single` allows one of. */
  private going(root: string, taskId: string): Entry | undefined {
    return [...this.entries.values()].find((entry) => entry.run.taskId === taskId && entry.run.root === root && isTaskRunActive(entry.run));
  }

  /**
   * Runs a `before` task for `entry` under its own concurrency: with `single`, a run of it already going in the folder
   * is waited for instead of starting another; with `queue`, it takes its turn. True when it succeeded.
   */
  private async prerequisite(entry: Entry, step: TaskStep, values: Record<string, string>, repository: string): Promise<boolean> {
    const { root } = entry.run;
    const existing = step.task.concurrency === "single" ? this.going(root, step.task.id) : undefined;
    if (existing) {
      // Someone else's run: cancelling this one stops waiting for it, not the run itself.
      await new Promise<void>((resolve) => { entry.wake.add(resolve); void existing.ended.then(resolve); });
      return existing.run.state === "succeeded";
    }
    const child = this.create(step, root, entry.run.startedBy, "queued", entry.run.id);
    entry.childId = child.run.id;
    const turn = step.task.concurrency === "queue" ? this.takeTurn(root, step.task.id) : undefined;
    try {
      if (turn) await this.awaitTurn(child, turn);
      await this.spawn(child, values, repository);
    } catch (error) {
      this.finish(child, "failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      turn?.release();
      entry.childId = undefined;
    }
    return child.run.state === "succeeded";
  }

  /** Takes the next place after earlier `queue` runs of a task in a folder: `ready` once they are done, `release` lets the next go. */
  private takeTurn(root: string, taskId: string): Turn {
    const key = `${root}\0${taskId}`;
    const previous = this.turns.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const turn = previous.then(() => mine);
    this.turns.set(key, turn);
    void turn.then(() => { if (this.turns.get(key) === turn) this.turns.delete(key); });
    return { ready: previous, release };
  }

  /** Waits for the turn, or until the run is cancelled. */
  private async awaitTurn(entry: Entry, turn: Turn): Promise<void> {
    if (entry.cancelled) return;
    await new Promise<void>((resolve) => {
      entry.wake.add(resolve);
      void turn.ready.then(resolve);
    });
  }

  /**
   * Starts the task's program in a PTY and resolves when it has exited and the run is finished. The files its
   * approval covers are read again first: one changed since the person was asked (during an earlier step, say) stops it.
   */
  private async spawn(entry: Entry, secrets: Record<string, string>, repository: string, baseline?: OutputSnapshot): Promise<void> {
    if (entry.cancelled) { this.finish(entry, "cancelled", { error: "Cancelled." }); return; }
    const { run, task } = entry;
    const before = baseline ?? await snapshotOutputs(run.root, task.outputs);
    const cwd = task.cwd ? await this.folder(run.root, task.cwd) : await fs.realpath(run.root);
    const files = await taskFiles(run.root, task);
    if (await this.host.approvals.pending(repository, { task, files })) {
      this.finish(entry, "failed", { error: "A file this task runs changed after it was allowed. Run it again to review the change." });
      return;
    }
    // Cancelled while the folder was being looked at: nothing starts.
    if (entry.cancelled || !isTaskRunActive(run)) { this.finish(entry, "cancelled", { error: "Cancelled." }); return; }
    const env = Object.fromEntries(task.secrets.flatMap((name) => secrets[name] === undefined ? [] : [[name, secrets[name]!]]));
    const redactor = new Redactor(env);
    const terminal = new Terminal({ cols: COLS, rows: ROWS, scrollback: SCROLLBACK, allowProposedApi: true });
    const serialize = new SerializeAddon();
    terminal.loadAddon(serialize);
    entry.terminal = terminal;
    entry.serialize = serialize;
    // Progress: OSC 9;4 (state; percent), the sequence terminals draw as a progress bar; the window title is its label.
    terminal.parser.registerOscHandler(9, (data) => {
      const [kind, state, percent] = data.split(";");
      if (kind === "4") this.progress(entry, state, percent);
      return true;
    });
    // Program status: OSC 7501, what the program says it is doing (see shared/program-status.ts). Untrusted, so it is
    // only ever a label on the run, and it goes out no faster than progress does.
    terminal.parser.registerOscHandler(7501, (data) => {
      const status = parseProgramStatus(data);
      if (status !== undefined) this.setStatus(entry, status ?? undefined);
      return true;
    });
    terminal.onTitleChange((title) => {
      const label = title.trim().slice(0, 200);
      if (label || run.progress) this.setProgress(entry, { ...(run.progress ?? { state: "indeterminate" }), label: label || undefined });
    });
    await fs.mkdir(this.host.logFolder(), { recursive: true, mode: 0o700 });
    if (entry.cancelled || !isTaskRunActive(run)) { this.finish(entry, "cancelled", { error: "Cancelled." }); return; }
    entry.log = createWriteStream(path.join(this.host.logFolder(), `${run.id}.log`), { mode: 0o600 });
    entry.log.on("error", () => undefined);
    let child: IPty;
    try { child = spawnTerminal(run.command[0]!, run.command.slice(1), cwd, COLS, ROWS, { ...this.host.environment?.(), ...env, DIMSUM_TASK_RUN: run.id }); }
    catch (error) {
      this.finish(entry, "failed", { error: `Couldn't start ${run.command[0]}: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    entry.process = child;
    run.startedAt = Date.now();
    this.setState(entry, "running");
    let queued = 0;
    // Written in order, and only once parsed, so a snapshot's sequence covers exactly what its screen shows.
    const write = (text: string, done?: () => void) => {
      if (!text) { terminal.write("", done); return; }
      this.writeLog(entry, text);
      queued += Buffer.byteLength(text);
      if (queued > 4 * 1024 * 1024) child.pause();
      terminal.write(text, () => {
        queued -= Buffer.byteLength(text);
        if (queued < 1024 * 1024) child.resume();
        entry.pending += text;
        entry.outputTimer ??= setTimeout(() => this.emitOutput(entry), OUTPUT_BATCH_MS);
        done?.();
      });
    };
    await new Promise<void>((resolve) => {
      entry.listeners.push(
        child.onData((data) => write(redactor.push(data))),
        child.onExit(({ exitCode }) => write(redactor.flush(), () => {
          this.emitOutput(entry);
          entry.process = undefined;
          void snapshotOutputs(run.root, task.outputs).then((after) => changedOutputs(before, after), () => [] as string[]).then((changedFiles) => {
            const state: TaskRunState = entry.cancelled ? "cancelled" : exitCode === 0 ? "succeeded" : "failed";
            this.finish(entry, state, { exitCode, ...(task.outputs.length ? { changedFiles } : {}) });
            resolve();
          });
        })),
      );
    });
  }

  /** A task's `cwd`, which must be a folder inside the workspace (no link leading out of it). */
  private async folder(root: string, relative: string): Promise<string> {
    const base = await fs.realpath(root);
    const folder = await fs.realpath(path.join(base, relative)).catch(() => { throw new Error(`The task's folder ${relative} doesn't exist.`); });
    if ((folder !== base && !isInside(folder, base)) || !(await fs.stat(folder)).isDirectory()) throw new Error(`The task's folder ${relative} isn't a folder inside the workspace.`);
    return folder;
  }

  private progress(entry: Entry, state: string | undefined, percent: string | undefined): void {
    const value = Math.min(100, Math.max(0, Number(percent) || 0)) / 100;
    const label = entry.run.progress?.label;
    switch (state) {
      case "0": this.setProgress(entry, label ? { state: "indeterminate", label } : undefined); break;
      case "1": this.setProgress(entry, { state: "normal", value, label }); break;
      case "2": this.setProgress(entry, { state: "error", value, label }); break;
      case "3": this.setProgress(entry, { state: "indeterminate", label }); break;
      case "4": this.setProgress(entry, { state: "paused", value, label }); break;
    }
  }

  private setProgress(entry: Entry, progress: TaskProgress | undefined): void {
    if (JSON.stringify(progress) === JSON.stringify(entry.run.progress)) return;
    if (progress) entry.run.progress = Object.fromEntries(Object.entries(progress).filter(([, value]) => value !== undefined)) as unknown as TaskProgress;
    else delete entry.run.progress;
    this.changed(entry, false);
  }

  private setStatus(entry: Entry, status: TaskRun["status"]): void {
    if (JSON.stringify(status) === JSON.stringify(entry.run.status)) return;
    if (status) entry.run.status = status; else delete entry.run.status;
    this.changed(entry, false);
  }

  private setState(entry: Entry, state: TaskRunState): void {
    entry.run.state = state;
    this.changed(entry, true);
  }

  private finish(entry: Entry, state: TaskRunState, details: Pick<TaskRun, "error" | "exitCode" | "changedFiles">): void {
    if (!isTaskRunActive(entry.run)) return;
    Object.assign(entry.run, Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)), { state, endedAt: Date.now() });
    if (entry.run.progress?.state === "normal" && state === "succeeded") entry.run.progress = { ...entry.run.progress, value: 1 };
    // "Working" and "waiting for you" end with the program; what it finished with stays.
    if (entry.run.status && !outlivesProgram(entry.run.status)) delete entry.run.status;
    if (entry.terminal && entry.serialize) {
      this.emitOutput(entry);
      entry.screen = entry.serialize.serialize();
      entry.terminal.dispose();
    }
    entry.terminal = undefined;
    entry.serialize = undefined;
    entry.listeners.forEach((listener) => listener.dispose());
    entry.listeners = [];
    entry.log?.end();
    entry.log = undefined;
    entry.wake.clear();
    this.changed(entry, true);
    entry.end();
    if (!entry.run.parentRunId) this.host.finished({ ...entry.run });
    this.prune();
  }

  private writeLog(entry: Entry, text: string): void {
    if (!entry.log || entry.logBytes >= LOG_LIMIT) return;
    entry.logBytes += Buffer.byteLength(text);
    entry.log.write(entry.logBytes >= LOG_LIMIT ? `${text}\n[The log stops here: it reached 50 MB.]\n` : text);
  }

  private emitOutput(entry: Entry): void {
    clearTimeout(entry.outputTimer);
    entry.outputTimer = undefined;
    if (!entry.pending) return;
    const data = entry.pending;
    entry.pending = "";
    this.host.emit({ kind: "output", runId: entry.run.id, root: entry.run.root, sequence: ++entry.sequence, data });
  }

  /** State changes go out at once; progress at most every 100 ms. */
  private changed(entry: Entry, now: boolean): void {
    if (now) {
      clearTimeout(entry.runTimer);
      entry.runTimer = undefined;
      this.host.emit({ kind: "run", run: { ...entry.run } });
      return;
    }
    entry.runTimer ??= setTimeout(() => { entry.runTimer = undefined; this.host.emit({ kind: "run", run: { ...entry.run } }); }, RUN_EVENT_MS);
  }

  /** Keeps the newest finished runs; older ones (and their screens) are forgotten. Their logs stay until the next start. */
  private prune(): void {
    const finished = [...this.entries.values()].filter((entry) => !isTaskRunActive(entry.run)).sort((a, b) => a.run.createdAt - b.run.createdAt);
    for (const entry of finished.slice(0, Math.max(0, finished.length - FINISHED_LIMIT))) this.entries.delete(entry.run.id);
  }
}

/** Removes old run logs, keeping the newest. Called once at startup, when no run is going. */
export async function pruneTaskLogs(folder: string, keep = 200): Promise<void> {
  const names = (await fs.readdir(folder).catch(() => [] as string[])).filter((name) => name.endsWith(".log"));
  const dated = await Promise.all(names.map(async (name) => ({ name, time: (await fs.stat(path.join(folder, name)).catch(() => undefined))?.mtimeMs ?? 0 })));
  for (const { name } of dated.sort((a, b) => b.time - a.time).slice(keep)) await fs.rm(path.join(folder, name), { force: true }).catch(() => undefined);
}
