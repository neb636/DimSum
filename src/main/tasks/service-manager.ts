import { randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import { serviceUrl } from "../../shared/tasks";
import { isTaskRunActive, type ServiceState, type TaskDefinitions, type TaskEvent, type TaskInfo, type TaskRequester, type TaskRun } from "../../shared/task-types";
import { isInside } from "../workspace-files";

export interface ServiceManagerHost {
  definitions: (root: string) => Promise<TaskDefinitions>;
  /** Starts the service's run through the task service: trust, approval, `confirm`, secrets and the log all apply. */
  request: (root: string, taskId: string, startedBy: TaskRequester, service: { port: number; host: string }) => Promise<TaskRun>;
  cancel: (runId: string) => Promise<void>;
  emit: (event: TaskEvent) => void;
  /** The app's own question before a service is shared on the local network. Resolves whether to go ahead. */
  confirmLan: (service: ServiceState, lanUrl: string) => Promise<boolean>;
  /** How long a service keeps running after the last lease ends: a window reload holds it again well within it. */
  graceMs: number;
}

interface Entry {
  task: TaskInfo;
  state: ServiceState;
  /** Lease id → the window (webContents id) holding it. */
  leases: Map<string, number>;
  /** 127.0.0.1, or 0.0.0.0 while it is shared on the local network. */
  host: string;
  /** Goes up with each start and stop, so a probe or a start from before knows it is out of date. */
  generation: number;
  /** The end of its output with colours left out, for an `output` readiness pattern. */
  tail: string;
  /** The app is stopping it: its run ending is a stop, not a failure. */
  stopping: boolean;
  grace?: ReturnType<typeof setTimeout>;
  /** A start or stop going on; the next waits for it. */
  busy: Promise<void>;
}

const LOOPBACK = "127.0.0.1";
const EVERYWHERE = "0.0.0.0";
const PROBE_INTERVAL_MS = 250;
const PROBE_TIMEOUT_MS = 2000;
const TAIL = 8192;
// eslint-disable-next-line no-control-regex -- terminal output: colours and cursor moves are left out before matching.
export const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/**
 * Development servers declared as `"kind": "service"` tasks, one per service and workspace folder, each on a port the
 * app picks. A service starts when something first holds a lease on it and stops `graceMs` after the last lease ends.
 * Its process is an ordinary task run, so its output, log, approval and secrets work as a task's do.
 */
export class ServiceManager {
  private readonly entries = new Map<string, Entry>();
  /** Entries being created, so two acquires at once share one. */
  private readonly creating = new Map<string, Promise<Entry>>();
  /**
   * Goes up each time a window's leases are released (a reload keeps its webContents id), so an acquire that was still
   * reading tasks.json for the page that went takes no lease.
   */
  private readonly epochs = new Map<number, number>();

  constructor(private readonly host: ServiceManagerHost) {}

  list(): ServiceState[] {
    return [...this.entries.values()].map((entry) => ({ ...entry.state }));
  }

  /** Holds the service for a window, starting it when it isn't starting or ready. */
  async acquire(root: string, serviceId: string, owner: number, startedBy: TaskRequester): Promise<{ leaseId: string; service: ServiceState }> {
    const epoch = this.epochs.get(owner) ?? 0;
    const entry = await this.entry(root, serviceId);
    if ((this.epochs.get(owner) ?? 0) !== epoch) throw new Error("The page that asked for the service has gone.");
    clearTimeout(entry.grace);
    entry.grace = undefined;
    const leaseId = randomUUID();
    entry.leases.set(leaseId, owner);
    entry.state.leases = entry.leases.size;
    this.changed(entry);
    // Decided in turn: a second acquire while the first one starts it finds it starting.
    await this.queue(entry, async () => { if (entry.state.state === "stopped" || entry.state.state === "failed") await this.start(entry, startedBy); });
    return { leaseId, service: { ...entry.state } };
  }

  release(leaseId: string, owner: number): void {
    for (const entry of this.entries.values()) {
      if (entry.leases.get(leaseId) !== owner) continue;
      entry.leases.delete(leaseId);
      this.released(entry);
    }
  }

  /** A window reloaded or closed: its leases end. */
  releaseOwner(owner: number): void {
    this.epochs.set(owner, (this.epochs.get(owner) ?? 0) + 1);
    for (const entry of this.entries.values()) {
      const before = entry.leases.size;
      for (const [leaseId, holder] of entry.leases) if (holder === owner) entry.leases.delete(leaseId);
      if (entry.leases.size !== before) this.released(entry);
    }
  }

  async restart(root: string, serviceId: string, startedBy: TaskRequester): Promise<ServiceState> {
    const entry = this.held(root, serviceId);
    await this.queue(entry, async () => { await this.stop(entry); await this.start(entry, startedBy); });
    return { ...entry.state };
  }

  /** Shares the service on the local network (after the person agrees) or stops sharing it; either restarts it. */
  async setLan(root: string, serviceId: string, on: boolean, startedBy: TaskRequester): Promise<ServiceState> {
    const entry = this.held(root, serviceId);
    if (entry.state.lan === on) return { ...entry.state };
    if (on) {
      if (!entry.task.service?.lan) throw new Error(`${entry.task.label} can't be shared on the network: its tasks.json entry doesn't say "lan": true.`);
      const address = lanAddress();
      if (!address) throw new Error("This computer isn't on a local network.");
      const preview = withHost(entry.state.url ?? serviceUrl(entry.task.service.url, entry.state.port ?? 0), address);
      if (!await this.host.confirmLan({ ...entry.state }, preview)) return { ...entry.state };
    }
    await this.queue(entry, async () => {
      await this.stop(entry);
      entry.host = on ? EVERYWHERE : LOOPBACK;
      entry.state.lan = on;
      await this.start(entry, startedBy);
    });
    return { ...entry.state };
  }

  /** Every task event goes through here: a service's run starting, printing and ending moves the service along. */
  observe(event: TaskEvent): void {
    if (event.kind === "run") {
      const entry = this.byRun(event.run.id);
      if (!entry) return;
      if (event.run.state === "running" && entry.state.state === "starting" && !("output" in entry.task.service!.ready)) void this.probe(entry, entry.generation);
      if (!isTaskRunActive(event.run)) this.ended(entry, event.run);
    } else if (event.kind === "output") {
      const entry = this.byRun(event.runId);
      const ready = entry?.task.service?.ready;
      if (!entry || entry.state.state !== "starting" || !ready || !("output" in ready)) return;
      entry.tail = (entry.tail + event.data.replace(ANSI, "")).slice(-TAIL);
      if (new RegExp(ready.output, "mu").test(entry.tail)) this.update(entry, { state: "ready" });
    }
  }

  /** The folder is about to be removed: its services stop and are forgotten. */
  async terminateIn(folder: string): Promise<void> {
    const inside = (root: string) => root === folder || isInside(root, folder);
    await Promise.allSettled([...this.entries.entries()].filter(([, entry]) => inside(entry.state.root)).map(async ([key, entry]) => {
      clearTimeout(entry.grace);
      entry.leases.clear();
      await this.queue(entry, () => this.stop(entry));
      this.entries.delete(key);
    }));
  }

  private async entry(root: string, serviceId: string): Promise<Entry> {
    const key = `${root}\0${serviceId}`;
    const existing = this.entries.get(key);
    if (existing) return existing;
    const pending = this.creating.get(key);
    if (pending) return pending;
    const creating = this.service(root, serviceId).then((task) => {
      const entry: Entry = {
        task, leases: new Map(), host: LOOPBACK, generation: 0, tail: "", stopping: false, busy: Promise.resolve(),
        state: { serviceId, label: task.label, root, state: "stopped", lan: false, lanAllowed: Boolean(task.service?.lan), leases: 0 },
      };
      this.entries.set(key, entry);
      return entry;
    }).finally(() => this.creating.delete(key));
    this.creating.set(key, creating);
    return creating;
  }

  private async service(root: string, serviceId: string): Promise<TaskInfo> {
    const task = (await this.host.definitions(root)).tasks.find((item) => item.id === serviceId);
    if (!task) throw new Error(`There is no service ${serviceId} in this workspace's tasks.json.`);
    if (task.kind !== "service") throw new Error(`${serviceId} is a task, not a service ("kind": "service").`);
    return task;
  }

  private held(root: string, serviceId: string): Entry {
    const entry = this.entries.get(`${root}\0${serviceId}`);
    if (!entry?.leases.size) throw new Error(`${serviceId} isn't in use in this folder: show it first.`);
    return entry;
  }

  private byRun(runId: string): Entry | undefined {
    for (const entry of this.entries.values()) if (entry.state.runId === runId) return entry;
    return undefined;
  }

  /** Starts and stops of one service happen one after another. */
  private queue(entry: Entry, work: () => Promise<void>): Promise<void> {
    const next = entry.busy.then(work);
    entry.busy = next.catch(() => undefined);
    return next;
  }

  private async start(entry: Entry, startedBy: TaskRequester): Promise<void> {
    const generation = ++entry.generation;
    entry.stopping = false;
    entry.tail = "";
    try {
      // Read again: tasks.json may have changed since the service was last started.
      entry.task = await this.service(entry.state.root, entry.state.serviceId);
      // tasks.json may no longer allow sharing: then it goes back to this computer only.
      if (!entry.task.service?.lan && (entry.state.lan || entry.host !== LOOPBACK)) {
        entry.host = LOOPBACK;
        entry.state.lan = false;
      }
      const port = (entry.state.port && await freePort(entry.host, entry.state.port)) || await freePort(entry.host, 0);
      if (!port) throw new Error("No free port was found.");
      const url = serviceUrl(entry.task.service!.url, port);
      const address = entry.state.lan ? lanAddress() : undefined;
      this.update(entry, {
        state: "starting", label: entry.task.label, port, url, lanAllowed: Boolean(entry.task.service?.lan),
        lanUrl: address ? withHost(url, address) : undefined, error: undefined, runId: undefined,
      });
      const run = await this.host.request(entry.state.root, entry.state.serviceId, startedBy, { port, host: entry.host });
      if (generation !== entry.generation) return;
      this.update(entry, { runId: run.id });
      // The run may have moved on before its id was known here.
      if (run.state === "running" && !("output" in entry.task.service!.ready)) void this.probe(entry, generation);
      if (!isTaskRunActive(run)) this.ended(entry, run);
    } catch (error) {
      if (generation === entry.generation) this.update(entry, { state: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async stop(entry: Entry): Promise<void> {
    entry.generation++;
    entry.stopping = true;
    const { runId } = entry.state;
    if (runId) await this.host.cancel(runId).catch(() => undefined);
    if (entry.state.state !== "stopped") this.update(entry, { state: "stopped", error: undefined, lanUrl: undefined });
  }

  private ended(entry: Entry, run: TaskRun): void {
    if (entry.state.state === "stopped" || entry.state.state === "failed") return;
    if (entry.stopping) { this.update(entry, { state: "stopped", error: undefined, lanUrl: undefined }); return; }
    const error = run.error ?? (run.exitCode !== undefined ? `It exited with code ${run.exitCode}.` : "It stopped.");
    this.update(entry, { state: "failed", error, lanUrl: undefined });
  }

  /** Asks until it answers, while this start is the current one and it is still starting. */
  private async probe(entry: Entry, generation: number): Promise<void> {
    const ready = entry.task.service!.ready;
    const url = entry.state.url ? new URL(entry.state.url) : undefined;
    if (!url || !entry.state.port) return;
    const hostname = url.hostname;
    const port = entry.state.port;
    while (generation === entry.generation && entry.state.state === "starting") {
      const answered = "http" in ready ? await answersHttp(url.protocol === "https:", hostname, port, ready.http) : await acceptsConnections(hostname, port);
      if (generation !== entry.generation || entry.state.state !== "starting") return;
      if (answered) { this.update(entry, { state: "ready" }); return; }
      await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
  }

  private released(entry: Entry): void {
    entry.state.leases = entry.leases.size;
    this.changed(entry);
    if (entry.leases.size || entry.grace) return;
    entry.grace = setTimeout(() => {
      entry.grace = undefined;
      if (entry.leases.size) return;
      void this.queue(entry, () => this.stop(entry)).finally(() => {
        const key = `${entry.state.root}\0${entry.state.serviceId}`;
        if (!entry.leases.size && this.entries.get(key) === entry) this.entries.delete(key);
      });
    }, this.host.graceMs);
  }

  private update(entry: Entry, patch: Partial<ServiceState>): void {
    const next = { ...entry.state, ...patch };
    for (const key of Object.keys(next) as (keyof ServiceState)[]) if (next[key] === undefined) delete next[key];
    entry.state = next;
    this.changed(entry);
  }

  private changed(entry: Entry): void {
    this.host.emit({ kind: "service", service: { ...entry.state } });
  }
}

/** The port when it is free on `host` (0: any free port), or undefined. */
function freePort(host: string, port: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(undefined));
    server.listen({ port, host, exclusive: true }, () => {
      const { port: found } = server.address() as AddressInfo;
      server.close(() => resolve(found));
    });
  });
}

function acceptsConnections(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: PROBE_TIMEOUT_MS });
    const done = (result: boolean) => { socket.destroy(); resolve(result); };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}

/**
 * Any answer counts, an error page included: the server is up. Over https the certificate isn't checked: a development
 * server on loopback usually has a self-signed one, and the probe sends nothing and reads nothing but that it answered.
 */
function answersHttp(secure: boolean, host: string, port: number, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    // Percent-encoded, so a path with a space or `/健康` reaches the server instead of throwing in the client.
    const target = new URL(path, "http://probe");
    const options = { host, port, path: `${target.pathname}${target.search}`, timeout: PROBE_TIMEOUT_MS, headers: { "User-Agent": "DimSum service probe" } };
    const done = (response: http.IncomingMessage) => {
      response.resume();
      resolve(true);
    };
    let request: http.ClientRequest;
    try {
      request = secure ? https.get({ ...options, rejectUnauthorized: false }, done) : http.get(options, done);
    } catch {
      resolve(false);
      return;
    }
    request.once("error", () => resolve(false));
    request.once("timeout", () => { request.destroy(); resolve(false); });
  });
}

/** This computer's address on the local network: the first IPv4 address that isn't loopback. */
function lanAddress(): string | undefined {
  return Object.values(os.networkInterfaces()).flat().find((item) => item && item.family === "IPv4" && !item.internal)?.address;
}

function withHost(url: string, host: string): string {
  const parsed = new URL(url);
  parsed.hostname = host;
  return parsed.href;
}
