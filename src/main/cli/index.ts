import { promises as fs } from "node:fs";
import { isTaskRunActive, type ServiceState, type TaskArgSpec, type TaskDefinitions, type TaskEvent, type TaskInfo, type TaskRequester, type TaskRun } from "../../shared/task-types";
import type { AgentCaller, CliOutput, CliResult } from "../agent-lifecycle-channel";
import type { WorkspaceRoots } from "../workspace-files";
import type { ServiceManager } from "../tasks/service-manager";
import { ANSI } from "../tasks/service-manager";
import type { TaskService } from "../tasks/task-service";
import type { AgentCommandsBridge } from "./commands";
import type { ExtensionCommands } from "./extension";
import { UsageError } from "./usage-error";

export interface AgentCliHost {
  roots: WorkspaceRoots;
  review: (caller: AgentCaller, out: CliOutput) => Promise<void>;
  tasks: TaskService;
  services: ServiceManager;
  definitions: (root: string) => Promise<TaskDefinitions>;
  /** Every task and service event; returns unsubscribe. */
  onTaskEvent: (listener: (event: TaskEvent) => void) => () => void;
  commands: AgentCommandsBridge;
  extensions: ExtensionCommands;
}

const USAGE = `dimsum: DimSum's command for agent sessions. It acts only in this session's workspace folder.
Run ordinary checks (lint, tests, builds) directly in your shell instead.

  dimsum review                          Review this session's changes when enabled for this prompt
  dimsum task list [--json]              Tasks you may run ("agents": true in .dimsum/tasks.json)
  dimsum task describe <id> [--json]     A task's arguments (as JSON Schema), secrets and what it asks
  dimsum task run <id> [--<arg> <value>]... [--args '<json>'] [--no-wait] [--json]
                                         Runs it, prints its output, and exits with its exit status
  dimsum task wait <run-id>              Follows a run this session started until it ends
  dimsum task cancel <run-id>            Stops a run this session started
  dimsum task log <run-id>               Prints the output so far of a run this session started
  dimsum task progress <n>/<total>|<percent>%|done|error [label]
                                         In a task's own script: reports how far it is
  dimsum task status working|blocked|done|error|idle|clear [message]
                                         In a task's own script: says what it is doing, on its tab
  dimsum service list [--json]           Services you may use, and their state
  dimsum service start <id>              Starts one (or holds it if running) and prints its URL
  dimsum service url <id>                Prints a running service's URL
  dimsum service stop <id>               Lets go of it: it stops once nothing else shows it
  dimsum command list [--json]           Commands extensions offer to agents
  dimsum command call <id> ['<json>']    Runs one with JSON arguments and prints its JSON result

  dimsum extension help                  For a session in the folder of an extension package you are building

The person may be asked to allow a run in DimSum first; dimsum waits for their answer.
`;

/** How long a run waits on the person before the agent is told so. */
const ASKING_NOTE_MS = 1000;
const LOG_TAIL_BYTES = 256 * 1024;

const plain = (text: string) => text.replace(ANSI, "").replace(/\r\n/g, "\n");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const listed = (names: string[]) => names.length > 10 ? `${names.slice(0, 10).join(", ")} and ${names.length - 10} more` : names.join(", ");

/** A task's arguments as one JSON Schema object, so an agent knows what to pass. */
function argsSchema(task: TaskInfo): Record<string, unknown> {
  const property = (spec: TaskArgSpec): Record<string, unknown> => {
    const { pattern, ...rest } = spec as TaskArgSpec & { pattern?: string };
    delete (rest as { optional?: boolean }).optional;
    // tasks.json patterns match the whole value; JSON Schema's match anywhere.
    const items = spec.type === "array" && spec.items.pattern ? { items: { ...spec.items, pattern: `^(?:${spec.items.pattern})$` } } : {};
    return { ...rest, ...(pattern !== undefined ? { pattern: `^(?:${pattern})$` } : {}), ...items };
  };
  const required = Object.entries(task.args).filter(([, spec]) => spec.default === undefined && !spec.optional).map(([name]) => name);
  return {
    type: "object", additionalProperties: false,
    properties: Object.fromEntries(Object.entries(task.args).map(([name, spec]) => [name, property(spec)])),
    ...(required.length ? { required } : {}),
  };
}

function describeTask(task: TaskInfo) {
  return {
    id: task.id, label: task.label, ...(task.description ? { description: task.description } : {}), args: argsSchema(task), secrets: task.secrets,
    ...(task.confirm ? { confirm: task.confirm.reason } : {}), before: task.before, concurrency: task.concurrency, outputs: task.outputs,
  };
}

/** `--name value`, `--name=value`, a bare `--flag` for a boolean, repeated for a list; `--args '<json>'` for the rest. */
function parseTaskArgs(task: TaskInfo, tokens: string[]): { args: Record<string, unknown>; wait: boolean; json: boolean } {
  const args: Record<string, unknown> = {};
  let wait = true;
  let asJson = false;
  const own = (name: string) => Object.hasOwn(task.args, name);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const match = /^--([A-Za-z_][\w-]*)(?:=(.*))?$/s.exec(token);
    if (!match) throw new UsageError(`Unexpected ${JSON.stringify(token)}. Pass arguments as --<name> <value>.`);
    const [, name, inline] = match as unknown as [string, string, string | undefined];
    if (!own(name) && name === "no-wait" && inline === undefined) { wait = false; continue; }
    if (!own(name) && name === "json" && inline === undefined) { asJson = true; continue; }
    if (!own(name) && name === "args") {
      const text = inline ?? tokens[++index];
      if (text === undefined) throw new UsageError("--args needs a JSON object.");
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw new UsageError("--args isn't valid JSON."); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new UsageError("--args must be a JSON object.");
      Object.assign(args, parsed);
      continue;
    }
    const spec = task.args[name];
    if (!spec) {
      const names = Object.keys(task.args);
      throw new UsageError(`${task.id} has no argument ${name}. ${names.length ? `It takes ${names.map((item) => `--${item}`).join(", ")}.` : "It takes none."}`);
    }
    if (spec.type === "boolean") {
      if (inline === undefined) { args[name] = true; continue; }
      if (inline !== "true" && inline !== "false") throw new UsageError(`--${name} is true or false.`);
      args[name] = inline === "true";
      continue;
    }
    const value = inline ?? tokens[++index];
    if (value === undefined) throw new UsageError(`--${name} needs a value.`);
    if (spec.type === "number" || spec.type === "integer") {
      const number = Number(value);
      if (value.trim() === "" || !Number.isFinite(number)) throw new UsageError(`--${name} must be a number.`);
      args[name] = number;
    } else if (spec.type === "array") args[name] = [...(Array.isArray(args[name]) ? args[name] as unknown[] : []), value];
    else args[name] = value;
  }
  return { args, wait, json: asJson };
}

function flags(tokens: string[], allowed: string[]): { positional: string[]; set: Set<string> } {
  const set = new Set<string>();
  const positional: string[] = [];
  for (const token of tokens) {
    if (token.startsWith("--")) {
      if (!allowed.includes(token)) throw new UsageError(`Unknown option ${token}. Run dimsum help.`);
      set.add(token);
    } else positional.push(token);
  }
  return { positional, set };
}

/** A run's exit status: its program's, or 1 when it failed or was cancelled without one (130 is for stopping dimsum itself). */
const exitOf = (run: TaskRun): number => run.state === "succeeded" ? 0 : run.state === "failed" && run.exitCode && run.exitCode > 0 ? run.exitCode : 1;
const outcome = (run: TaskRun): string => run.state === "succeeded" ? "finished"
  : run.state === "cancelled" ? `was cancelled${run.error && run.error !== "Cancelled." ? `: ${run.error}` : ""}`
  : `failed: ${run.error ?? (run.exitCode !== undefined ? `exit status ${run.exitCode}` : "it didn't run")}`;

interface SessionState {
  /** The number the service manager knows this session's leases by (windows use positive webContents ids). */
  owner: number;
  /** Service leases this session holds, by `<root>\0<service id>`. */
  leases: Map<string, string>;
  /** Leases being taken, by the same key: a second `service start` meanwhile waits for the first's. */
  acquiring: Map<string, Promise<void>>;
}

/**
 * `dimsum` for agent sessions: declared tasks marked `"agents": true`, services likewise, and commands extensions offer
 * to agents. Everything is scoped to the workspace folder holding the session's folder, goes through the same gates as
 * a run anyone else asks for (trust, approval, `confirm`, secrets), and is attributed to the session's view.
 */
export class AgentCli {
  private readonly sessions = new WeakMap<AgentCaller, SessionState>();
  private nextOwner = -1;

  constructor(private readonly host: AgentCliHost) {}

  async call(caller: AgentCaller, argv: string[], out: CliOutput): Promise<CliResult> {
    try {
      return await this.dispatch(caller, argv, out);
    } catch (error) {
      return { code: error instanceof UsageError ? 2 : 1, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The session ended: the services it held are let go. */
  closed(caller: AgentCaller): void {
    const state = this.sessions.get(caller);
    if (!state) return;
    this.sessions.delete(caller);
    this.host.services.releaseOwner(state.owner);
  }

  private async dispatch(caller: AgentCaller, argv: string[], out: CliOutput): Promise<CliResult> {
    const [group, action, ...rest] = argv;
    if (group === "review") {
      if (action !== undefined) throw new UsageError("dimsum review takes no arguments.");
      if (!await this.host.roots.rootOf(caller.cwd)) throw new Error("Workspace closed.");
      await this.host.review(caller, out);
      return { code: 0 };
    }
    const help = !group || ["help", "--help", "-h"].includes(group);
    if (help || !["task", "service", "command", "extension"].includes(group)) {
      out.write(USAGE);
      return help ? { code: 0 } : { code: 2, error: `Unknown command ${group}.` };
    }
    // A package's folder is its own place, whether or not a workspace holds it.
    if (group === "extension") return this.host.extensions.call(caller, action, rest, out);
    if (!action || action === "help" || action === "--help") { out.write(USAGE); return { code: 0 }; }
    const root = await this.host.roots.rootOf(caller.cwd);
    if (!root) throw new Error("This session's folder isn't in a workspace DimSum has open.");
    if (group === "task") return this.task(caller, root, action, rest, out);
    if (group === "service") return this.service(caller, root, action, rest, out);
    return this.command(caller, action, rest, out);
  }

  // Tasks ----------------------------------------------------------------------------------------------------------

  private async agentTasks(root: string): Promise<{ tasks: TaskInfo[]; all: TaskInfo[]; errors: TaskDefinitions["errors"] }> {
    const { tasks, errors } = await this.host.definitions(root);
    return { tasks: tasks.filter((task) => task.agents), all: tasks, errors };
  }

  private async agentTask(root: string, id: string | undefined, kind: TaskInfo["kind"]): Promise<TaskInfo> {
    const what = kind === "service" ? "service" : "task";
    if (!id) throw new UsageError(`Name the ${what}: dimsum ${what} list shows them.`);
    const { all, errors } = await this.agentTasks(root);
    const task = all.find((item) => item.id === id);
    if (!task) {
      const broken = errors.length ? ` (${errors.map((error) => error.path).join(", ")} couldn't be read: ${errors[0]!.error})` : "";
      throw new Error(`There is no ${what} ${id} in this workspace's tasks.json${broken}.`);
    }
    if (task.kind === "terminal") throw new Error(`${id} is a terminal program: the person opens it in a tab and types into it. Ask them to.`);
    if (task.kind !== kind) throw new Error(kind === "service" ? `${id} is a task: run it with dimsum task run ${id}.` : `${id} is a service: start it with dimsum service start ${id}.`);
    if (!task.agents) throw new Error(`${id} isn't offered to agents. The person can add "agents": true to it in tasks.json; ask them rather than editing it yourself.`);
    return task;
  }

  private async task(caller: AgentCaller, root: string, action: string, rest: string[], out: CliOutput): Promise<CliResult> {
    switch (action) {
      case "list": {
        const { set } = flags(rest, ["--json"]);
        const { tasks, all, errors } = await this.agentTasks(root);
        const runnable = tasks.filter((task) => task.kind === "task");
        if (set.has("--json")) { out.write(json(runnable.map(describeTask))); return { code: 0 }; }
        for (const task of runnable) {
          const notes = [task.confirm ? `asks every time: ${task.confirm.reason}` : "", task.secrets.length ? `secrets: ${task.secrets.join(", ")}` : ""].filter(Boolean);
          out.write(`${task.id}  ${task.label}${task.description ? ` - ${task.description}` : ""}${notes.length ? ` [${notes.join("; ")}]` : ""}\n`);
        }
        const hidden = all.filter((task) => task.kind === "task" && !task.agents).length;
        if (!runnable.length) out.write("No tasks are offered to agents here.\n");
        if (hidden) out.write(`${hidden} other task${hidden === 1 ? " isn't" : "s aren't"} offered to agents.\n`);
        for (const error of errors) out.write(`${error.path} couldn't be read: ${error.error}\n`);
        return { code: 0 };
      }
      case "describe": {
        const { positional, set } = flags(rest, ["--json"]);
        const task = await this.agentTask(root, positional[0], "task");
        const described = describeTask(task);
        if (set.has("--json")) { out.write(json(described)); return { code: 0 }; }
        out.write([
          `${task.id}: ${task.label}`, task.description ?? "",
          `Arguments (JSON Schema): ${JSON.stringify(described.args)}`,
          task.secrets.length ? `Gets the secrets ${task.secrets.join(", ")} (you never see their values).` : "",
          task.confirm ? `The person is asked before every run: ${task.confirm.reason}` : "",
          task.before.length ? `Runs first: ${task.before.join(", ")}.` : "",
          task.outputs.length ? `Reports changes to: ${task.outputs.join(", ")}.` : "",
          `Concurrency: ${task.concurrency}.`,
        ].filter(Boolean).join("\n") + "\n");
        return { code: 0 };
      }
      case "run": {
        const [id, ...tokens] = rest;
        const task = await this.agentTask(root, id, "task");
        const parsed = parseTaskArgs(task, tokens);
        return this.run(caller, root, task, parsed.args, parsed.wait, parsed.json, out);
      }
      case "wait": case "cancel": case "log": {
        const { positional, set } = flags(rest, action === "wait" ? ["--json"] : []);
        const run = this.ownRun(caller, root, positional[0]);
        if (action === "cancel") {
          await this.host.tasks.cancel(run.id);
          out.write(`${run.label}: ${isTaskRunActive(run) ? "cancelled" : `already ${run.state}`}.\n`);
          return { code: 0 };
        }
        if (action === "log") return this.log(run, out);
        return this.follow(run.id, false, set.has("--json"), out);
      }
      case "progress":
      case "status":
        // The script handles these itself, in a task run; reaching here means it was run elsewhere.
        return { code: 0 };
      default:
        throw new UsageError(`Unknown task command ${action}. Run dimsum help.`);
    }
  }

  private ownRun(caller: AgentCaller, root: string, runId: string | undefined): TaskRun {
    if (!runId) throw new UsageError("Name the run: dimsum task run --no-wait prints its id.");
    const run = this.host.tasks.get(runId);
    const mine = run?.root === root && run.startedBy.kind === "agent" && run.startedBy.viewId === caller.viewId;
    if (!run || !mine) throw new Error(`This session started no run ${runId} that DimSum still remembers.`);
    return run;
  }

  private async run(caller: AgentCaller, root: string, task: TaskInfo, args: Record<string, unknown>, wait: boolean, asJson: boolean, out: CliOutput): Promise<CliResult> {
    const startedBy: TaskRequester = { kind: "agent", viewId: caller.viewId };
    // Listening before asking, so nothing the run prints is missed.
    const buffered: TaskEvent[] = [];
    const stop = this.host.onTaskEvent((event) => buffered.push(event));
    let run: TaskRun;
    let created: boolean;
    try { ({ run, created } = await this.host.tasks.start(root, task.id, args, startedBy)); }
    catch (error) { stop(); throw error; }
    // A `single` task already going gives back that run, which isn't this call's to cancel.
    const existing = !created;
    if (!wait) {
      stop();
      out.write(asJson ? json(run) : `${run.label}: run ${run.id} ${isTaskRunActive(run) ? "started" : run.state}. dimsum task wait ${run.id} follows it.\n`);
      return { code: 0 };
    }
    if (existing && !asJson) out.write(`${run.label} is already running (only one runs at a time); following that run.\n`);
    return this.follow(run.id, !existing, asJson, out, buffered, stop);
  }

  /**
   * Prints a run's output until it ends, then how it went; the exit status is the run's. `cancelOnStop`: stopping the
   * command (Ctrl+C, a time limit) cancels the run, which this call started.
   */
  private follow(runId: string, cancelOnStop: boolean, asJson: boolean, out: CliOutput, buffered: TaskEvent[] = [], stopBuffering?: () => void): Promise<CliResult> {
    return new Promise<CliResult>((resolve) => {
      const runs = new Set([runId]);
      let current = this.host.tasks.get(runId);
      let asking: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const finish = (result: CliResult) => {
        if (done) return;
        done = true;
        clearTimeout(asking);
        unsubscribe();
        out.signal.removeEventListener("abort", aborted);
        resolve(result);
      };
      const ended = (run: TaskRun) => {
        if (asJson) out.write(json(run));
        else if (run.state === "succeeded") out.write(`\n${run.label} finished.${run.changedFiles?.length ? ` Changed: ${listed(run.changedFiles)}.` : ""}\n`);
        finish({ code: exitOf(run), ...(run.state === "succeeded" ? {} : { error: `${run.label} ${outcome(run)}` }) });
      };
      const handle = (event: TaskEvent) => {
        if (done) return;
        if (event.kind === "run") {
          if (event.run.parentRunId && runs.has(event.run.parentRunId)) runs.add(event.run.id);
          if (event.run.id !== runId) return;
          current = event.run;
          if (event.run.state !== "awaiting-approval") clearTimeout(asking);
          if (!isTaskRunActive(event.run)) ended(event.run);
        } else if (event.kind === "output" && runs.has(event.runId) && !asJson) out.write(out.tty ? event.data : plain(event.data));
      };
      const aborted = () => {
        if (cancelOnStop && current && isTaskRunActive(current)) void this.host.tasks.cancel(runId);
        finish({ code: 130 });
      };
      const unsubscribe = this.host.onTaskEvent(handle);
      stopBuffering?.();
      out.signal.addEventListener("abort", aborted, { once: true });
      // Stopped while the run was being asked for: no abort event comes now.
      if (out.signal.aborted) { aborted(); return; }
      for (const event of buffered) handle(event);
      if (done) return;
      if (!current) { finish({ code: 1, error: "DimSum no longer knows that run." }); return; }
      if (!isTaskRunActive(current)) { ended(current); return; }
      if (current.state === "awaiting-approval" && !asJson) {
        asking = setTimeout(() => {
          if (!done && current?.state === "awaiting-approval") out.write("Waiting for the person to allow this run in DimSum...\n");
        }, ASKING_NOTE_MS);
      }
    });
  }

  private async log(run: TaskRun, out: CliOutput): Promise<CliResult> {
    const file = this.host.tasks.logPath(run.id);
    if (!file) throw new Error("That run's log is gone.");
    const handle = await fs.open(file, "r").catch(() => undefined);
    if (!handle) { out.write(`${run.label} hasn't printed anything.\n`); return { code: 0 }; }
    try {
      const { size } = await handle.stat();
      const start = Math.max(0, size - LOG_TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      const text = buffer.toString("utf8");
      if (start) out.write(`[The last ${LOG_TAIL_BYTES / 1024} KB of ${Math.round(size / 1024)} KB]\n`);
      out.write(out.tty ? text : plain(text));
      if (text && !text.endsWith("\n")) out.write("\n");
    } finally { await handle.close(); }
    return { code: 0 };
  }

  // Services -------------------------------------------------------------------------------------------------------

  private state(caller: AgentCaller): SessionState {
    let state = this.sessions.get(caller);
    if (!state) { state = { owner: this.nextOwner--, leases: new Map(), acquiring: new Map() }; this.sessions.set(caller, state); }
    return state;
  }

  private running(root: string, serviceId: string): ServiceState | undefined {
    return this.host.services.list().find((service) => service.root === root && service.serviceId === serviceId);
  }

  private async service(caller: AgentCaller, root: string, action: string, rest: string[], out: CliOutput): Promise<CliResult> {
    if (action === "list") {
      const { set } = flags(rest, ["--json"]);
      const services = (await this.agentTasks(root)).tasks.filter((task) => task.kind === "service").map((task) => {
        const state = this.running(root, task.id);
        return { id: task.id, label: task.label, state: state?.state ?? "stopped", ...(state?.state === "ready" && state.url ? { url: state.url } : {}) };
      });
      if (set.has("--json")) out.write(json(services));
      else if (!services.length) out.write("No services are offered to agents here.\n");
      else for (const service of services) out.write(`${service.id}  ${service.label}: ${service.state}${service.url ? ` at ${service.url}` : ""}\n`);
      return { code: 0 };
    }
    const { positional } = flags(rest, []);
    const task = await this.agentTask(root, positional[0], "service");
    const key = `${root}\0${task.id}`;
    const session = this.state(caller);
    if (action === "url") {
      const state = this.running(root, task.id);
      if (state?.state !== "ready" || !state.url) throw new Error(`${task.label} isn't running${state?.state === "starting" ? " yet (it is starting)" : ""}. dimsum service start ${task.id} starts it.`);
      out.write(`${state.url}\n`);
      return { code: 0 };
    }
    if (action === "stop") {
      // A start still taking the lease finishes first, so the lease it takes is the one let go.
      await session.acquiring.get(key)?.catch(() => undefined);
      const leaseId = session.leases.get(key);
      session.leases.delete(key);
      if (leaseId) this.host.services.release(leaseId, session.owner);
      out.write(leaseId ? `Let go of ${task.label}. It stops shortly unless something else shows it.\n` : `This session wasn't holding ${task.label}.\n`);
      return { code: 0 };
    }
    if (action !== "start") throw new UsageError(`Unknown service command ${action}. Run dimsum help.`);
    return this.startService(caller, session, key, root, task, out);
  }

  private startService(caller: AgentCaller, session: SessionState, key: string, root: string, task: TaskInfo, out: CliOutput): Promise<CliResult> {
    return new Promise<CliResult>((resolve) => {
      let done = false;
      // Events count once this session holds the service: before that, a "ready" could precede the lease.
      let leased = session.leases.has(key);
      const settle = (state: ServiceState | undefined) => {
        if (done || !state || !leased) return;
        if (state.state === "ready") { out.write(`${state.url}\n`); finish({ code: 0 }); }
        else if (state.state === "failed" || state.state === "stopped") {
          // A lease on a service that failed keeps nothing running: let it go, so the next start tries again.
          const leaseId = session.leases.get(key);
          session.leases.delete(key);
          if (leaseId) this.host.services.release(leaseId, session.owner);
          finish({ code: 1, error: `${task.label} ${state.state === "failed" ? `failed to start${state.error ? `: ${state.error}` : ""}` : `stopped${state.error ? `: ${state.error}` : ""}`}` });
        }
      };
      const unsubscribe = this.host.onTaskEvent((event) => {
        if (event.kind === "service" && event.service.root === root && event.service.serviceId === task.id) settle(event.service);
        else if (event.kind === "run" && event.run.state !== "awaiting-approval") clearTimeout(asking);
      });
      const finish = (result: CliResult) => {
        if (done) return;
        done = true;
        clearTimeout(asking);
        unsubscribe();
        out.signal.removeEventListener("abort", aborted);
        resolve(result);
      };
      const aborted = () => finish({ code: 130 });
      // Set before anything can finish, since finishing clears it.
      const asking = setTimeout(() => { if (!done) out.write(`Starting ${task.label} (the person may be asked to allow it in DimSum)...\n`); }, ASKING_NOTE_MS);
      out.signal.addEventListener("abort", aborted, { once: true });
      if (out.signal.aborted) { aborted(); return; }
      // A lease whose service is gone (its folder was removed) is forgotten, and the service asked for again.
      if (session.leases.has(key) && !this.running(root, task.id)) { session.leases.delete(key); leased = false; }
      // One lease per session and service: a start while another is taking it waits for that one. Once taken, the
      // lease stays the session's (even if this call was stopped) until `service stop` or the session ends.
      let acquiring = leased ? Promise.resolve() : session.acquiring.get(key);
      if (!acquiring) {
        const taking = this.host.services.acquire(root, task.id, session.owner, { kind: "agent", viewId: caller.viewId }).then(({ leaseId }) => {
          if (!this.sessions.has(caller)) {
            this.host.services.release(leaseId, session.owner);
            throw new Error("The session ended.");
          }
          session.leases.set(key, leaseId);
        }).finally(() => { if (session.acquiring.get(key) === taking) session.acquiring.delete(key); });
        session.acquiring.set(key, taking);
        acquiring = taking;
      }
      acquiring.then(() => {
        if (done) return;
        leased = true;
        const state = this.running(root, task.id);
        if (state) settle(state);
        else finish({ code: 1, error: `${task.label} is no longer known in this folder.` });
      }, (error: unknown) => finish({ code: 1, error: error instanceof Error ? error.message : String(error) }));
    });
  }

  // Commands -------------------------------------------------------------------------------------------------------

  private async command(caller: AgentCaller, action: string, rest: string[], out: CliOutput): Promise<CliResult> {
    if (action === "list") {
      const { set } = flags(rest, ["--json"]);
      const text = await this.host.commands.ask(caller.owner, caller.viewId, { action: "list" }, out.signal);
      const commands = JSON.parse(text ?? "[]") as { id: string; title?: string; description?: string; args?: unknown }[];
      if (set.has("--json")) out.write(json(commands));
      else if (!commands.length) out.write("No extension offers commands to agents here.\n");
      else for (const command of commands) {
        out.write(`${command.id}${command.title ? `  ${command.title}` : ""}${command.description ? ` - ${command.description}` : ""}\n`);
        if (command.args) out.write(`  Arguments (JSON Schema): ${JSON.stringify(command.args)}\n`);
      }
      return { code: 0 };
    }
    if (action !== "call") throw new UsageError(`Unknown command action ${action}. Run dimsum help.`);
    const [id, text, extra] = rest;
    if (!id) throw new UsageError("Name the command: dimsum command list shows them.");
    if (extra !== undefined) throw new UsageError("Pass the arguments as one JSON value, quoted.");
    let args: unknown;
    if (text !== undefined) {
      try { args = JSON.parse(text); } catch { throw new UsageError("The arguments aren't valid JSON."); }
    }
    const result = await this.host.commands.ask(caller.owner, caller.viewId, { action: "call", id, ...(args === undefined ? {} : { args }) }, out.signal);
    if (result !== undefined) out.write(`${result}\n`);
    return { code: 0 };
  }
}
