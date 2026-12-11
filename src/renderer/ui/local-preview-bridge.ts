import { z } from "zod";
import { validate, type Disposable, type FileChanges, type LocalPreviewBridge, type LocalPreviewConnection, type LocalPreviewFrame, type NotificationOptions } from "@dimsum/sdk";
import {
  BRIDGE_ERRORS, BRIDGE_EVENTS, BRIDGE_HOST_METHODS, BRIDGE_LIMITED_METHODS, LOCAL_PREVIEW_PROTOCOL,
} from "../../shared/local-preview";
import { isTaskRunActive, type TaskRun } from "../../shared/task-types";
import { services } from "../core/services";
import { useWorkbenchStore } from "../state/workbench-store";
import { rememberTaskRun, useTaskRuns } from "../features/tasks/task-store";
import { useServices } from "../features/tasks/service-store";

/** What a preview may reach on its extension's behalf: who the extension is and its workspace folder, when it has one. */
export interface PreviewScope {
  extensionId: string;
  root?: string;
  workspaceId?: string;
  /** The extension's file watch (workspace extensions). */
  watch?: (patterns: string[], listener: (changes: FileChanges) => void) => Disposable;
  /** A notification in the extension's name. */
  notify: (options: NotificationOptions) => void;
}

interface Message {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown; data?: unknown };
}

class BridgeFailure extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

const CALL_TIMEOUT_MS = 30_000;
const RESERVED = new Set<string>(["initialize", "events.subscribe", "events.unsubscribe", ...BRIDGE_HOST_METHODS]);

/** `*` stands for any run of characters (task ids and event names have dots in them). */
const wildcard = (pattern: string) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

/** The extension's `host` list: each allowed app method, with the task ids it is limited to (none: any). */
function hostMethods(entries: string[]): Map<string, RegExp[] | undefined> {
  const allowed = new Map<string, RegExp[] | undefined>();
  for (const entry of entries) {
    const [method, limit] = entry.split(/:(.*)/s) as [string, string | undefined];
    if (!(BRIDGE_HOST_METHODS as readonly string[]).includes(method)) { console.warn(`Page bridge: ${method} isn't one of the app's methods (${BRIDGE_HOST_METHODS.join(", ")}).`); continue; }
    if (limit !== undefined && !BRIDGE_LIMITED_METHODS.includes(method)) console.warn(`Page bridge: ${method} takes no limit; ${entry} allows it whole.`);
    const previous = allowed.get(method);
    if (allowed.has(method) && previous === undefined) continue;
    allowed.set(method, limit === undefined || !BRIDGE_LIMITED_METHODS.includes(method) ? undefined : [...(previous ?? []), wildcard(limit)]);
  }
  return allowed;
}

/** The extension's `events` list: event-name patterns, and the globs of `files.changed`. */
function eventPolicy(entries: string[]): { names: string[]; patterns: RegExp[]; files: string[] } {
  const names: string[] = [];
  const patterns: RegExp[] = [];
  const files: string[] = [];
  for (const entry of entries) {
    const [name, limit] = entry.split(/:(.*)/s) as [string, string | undefined];
    if (name === "files.changed") { files.push(limit || "**"); names.push(name); continue; }
    const pattern = wildcard(name);
    if (!BRIDGE_EVENTS.some((event) => pattern.test(event))) { console.warn(`Page bridge: ${name} names none of the events (${BRIDGE_EVENTS.join(", ")}).`); continue; }
    names.push(name);
    patterns.push(pattern);
  }
  return { names, patterns, files };
}

const taskParams = z.object({ taskId: z.string().min(1).max(64), args: z.record(z.string(), z.unknown()).optional() }).strict();
const runParams = z.object({ runId: z.string().min(1).max(64) }).strict();
const clipboardParams = z.object({ text: z.string().max(1024 * 1024) }).strict();
const saveParams = z.object({ name: z.string().min(1).max(255), data: z.union([z.string().max(25 * 1024 * 1024), z.instanceof(Uint8Array)]) }).strict();
const notifyParams = z.object({ title: z.string().min(1).max(200), body: z.string().max(2000).optional(), tone: z.enum(["info", "success", "warning", "error"]).optional() }).strict();
const subscribeParams = z.object({ names: z.array(z.string().min(1).max(200)).min(1).max(32) }).strict();
const draftParams = z.object({ text: z.string().max(500_000), mode: z.enum(["replace", "append"]).optional() }).strict();
const contextParams = z.object({ key: z.string().min(1).max(100), label: z.string().min(1).max(80).optional(), text: z.string().max(100_000).optional() }).strict();
const attachParams = z.union([
  z.object({ name: z.string().min(1).max(255), data: z.union([z.string().max(25 * 1024 * 1024), z.instanceof(Uint8Array)]) }).strict(),
  z.object({ capture: z.literal(true), name: z.string().min(1).max(255).optional() }).strict(),
]);

function parse<T>(schema: z.ZodType<T>, params: unknown): T {
  const result = schema.safeParse(params ?? {});
  if (result.success) return result.data;
  throw new BridgeFailure(BRIDGE_ERRORS.invalidParams, `Invalid params: ${result.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "params"}: ${issue.message}`).join("; ")}`);
}

/**
 * The app's end of one page connection on protocol 1: JSON-RPC 2.0 over the transferred port. The page is untrusted:
 * it reaches only the extension's methods and the app's methods and events the extension listed, each call checked,
 * and nothing is sent to it before its `initialize` has been answered.
 */
export class BridgeHost {
  readonly connection: LocalPreviewConnection;
  private initialized = false;
  private closed = false;
  /** What the extension sent before `initialize`: sent once it is answered. */
  private readonly waiting: Record<string, unknown>[] = [];
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  /** The page's subscriptions, by the name it asked for: the events each covers. */
  private readonly subscriptions = new Map<string, string[]>();
  /**
   * One forwarder per event, however many subscriptions cover it (`task.*` and `task.finished`), so the page hears each
   * event once; it goes when the last of them is dropped.
   */
  private readonly forwarders = new Map<string, { count: number; forwarder: Disposable }>();
  private next = 0;
  private seq = 0;
  private readonly theme = matchMedia("(prefers-color-scheme: dark)");
  private readonly onTheme = () => { void this.context().then((context) => this.send({ method: "host.contextChanged", params: { context } })); };

  constructor(
    private readonly port: MessagePort,
    private readonly definition: () => LocalPreviewBridge | undefined,
    private readonly scope: PreviewScope,
    private readonly frame: () => LocalPreviewFrame | undefined,
  ) {
    port.onmessage = (event) => { void this.receive(event.data as Message); };
    this.connection = {
      protocol: LOCAL_PREVIEW_PROTOCOL,
      post: () => { throw new Error("This page uses the bridge: use call or notify."); },
      call: <T>(method: string, params?: unknown) => new Promise<T>((resolve, reject) => {
        if (this.closed) { reject(new Error("The page has gone.")); return; }
        const id = `h${++this.next}`;
        const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`The page didn't answer ${method}.`)); }, CALL_TIMEOUT_MS);
        this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
        this.send({ id, method, ...(params === undefined ? {} : { params }) });
      }),
      notify: (method, params) => this.send({ method, ...(params === undefined ? {} : { params }) }),
    };
    this.theme.addEventListener("change", this.onTheme);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.theme.removeEventListener("change", this.onTheme);
    this.port.close();
    for (const { forwarder } of this.forwarders.values()) forwarder.dispose();
    this.forwarders.clear();
    this.subscriptions.clear();
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(new Error("The page has gone.")); }
    this.pending.clear();
  }

  /** Sends to the page; before `initialize` is answered, only that answer goes and the rest waits. */
  private send(message: Record<string, unknown>, now = false): void {
    if (this.closed) return;
    if (!this.initialized && !now) { this.waiting.push(message); return; }
    try { this.port.postMessage({ jsonrpc: "2.0", ...message }); }
    catch (error) { console.warn(`Page bridge: couldn't send to the page:`, error); }
  }

  private async receive(data: Message): Promise<void> {
    if (!data || typeof data !== "object" || data.jsonrpc !== "2.0") return;
    const id = typeof data.id === "string" || typeof data.id === "number" ? data.id : undefined;
    // An answer to the extension's call.
    if (data.method === undefined && id !== undefined) {
      const waiting = this.pending.get(String(id));
      if (!waiting) return;
      this.pending.delete(String(id));
      clearTimeout(waiting.timer);
      if (data.error) waiting.reject(new Error(typeof data.error.message === "string" ? data.error.message : "The page's call failed."));
      else waiting.resolve(data.result);
      return;
    }
    if (typeof data.method !== "string") {
      if (id !== undefined) this.send({ id, error: { code: BRIDGE_ERRORS.invalidRequest, message: "Not a JSON-RPC request." } }, true);
      return;
    }
    const method = data.method;
    try {
      const result = await this.dispatch(method, data.params);
      if (id === undefined) return;
      this.send({ id, result: result ?? null }, method === "initialize");
      if (method === "initialize") this.opened();
    } catch (error) {
      if (id === undefined) { console.warn(`Page bridge: the page's ${method} failed:`, error); return; }
      const code = error instanceof BridgeFailure ? error.code : BRIDGE_ERRORS.failed;
      this.send({ id, error: { code, message: error instanceof Error ? error.message : String(error) } }, !this.initialized);
    }
  }

  private opened(): void {
    this.initialized = true;
    for (const message of this.waiting.splice(0)) this.send(message);
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    if (method === "initialize") return this.initialize();
    if (!this.initialized) throw new BridgeFailure(BRIDGE_ERRORS.notInitialized, "Call initialize first.");
    const bridge = this.definition() ?? {};
    if (method === "events.subscribe") return this.subscribe(parse(subscribeParams, params).names, bridge);
    if (method === "events.unsubscribe") {
      for (const name of parse(subscribeParams, params).names) {
        for (const event of this.subscriptions.get(name) ?? []) {
          const entry = this.forwarders.get(event);
          if (entry && --entry.count === 0) { entry.forwarder.dispose(); this.forwarders.delete(event); }
        }
        this.subscriptions.delete(name);
      }
      return { names: [] };
    }
    const own = !RESERVED.has(method) ? bridge.methods?.[method] : undefined;
    if (own) {
      const checked = own.params ? await validate(own.params, params, `params for ${method}`).catch((error: unknown) => {
        throw new BridgeFailure(BRIDGE_ERRORS.invalidParams, error instanceof Error ? error.message : String(error));
      }) : params;
      return own.handler(checked);
    }
    const allowed = hostMethods(bridge.host ?? []);
    if (!allowed.has(method)) throw new BridgeFailure(BRIDGE_ERRORS.methodNotFound, `${method} isn't available to this page.`);
    return this.host(method, params, allowed.get(method));
  }

  private async context(): Promise<Record<string, unknown>> {
    const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === this.scope.workspaceId);
    const branch = this.scope.root ? await window.workbench.sourceControl.status(this.scope.root).then((status) => status?.branch, () => undefined) : undefined;
    let extension: unknown;
    try { extension = this.definition()?.context?.(); } catch (error) { console.warn(`Page bridge: ${this.scope.extensionId}'s context failed:`, error); }
    return {
      app: "dimsum",
      workspace: { name: workspace?.name ?? "", ...(branch ? { branch } : {}), worktree: Boolean(workspace?.parentId) },
      theme: this.theme.matches ? "dark" : "light",
      ...(extension === undefined ? {} : { extension }),
    };
  }

  private async initialize(): Promise<unknown> {
    const bridge = this.definition() ?? {};
    const own = Object.keys(bridge.methods ?? {}).filter((name) => {
      if (RESERVED.has(name)) console.warn(`Page bridge: ${name} is the app's; the extension's method of that name isn't offered.`);
      return !RESERVED.has(name);
    });
    return {
      protocol: LOCAL_PREVIEW_PROTOCOL,
      methods: [...own, ...hostMethods(bridge.host ?? []).keys()],
      events: eventPolicy(bridge.events ?? []).names,
      context: await this.context(),
    };
  }

  /** Starts forwarding each allowed event name; a state stream sends what it is now first. */
  private subscribe(names: string[], bridge: LocalPreviewBridge): { names: string[] } {
    const policy = eventPolicy(bridge.events ?? []);
    const accepted: string[] = [];
    for (const name of names) {
      const pattern = wildcard(name);
      const events = BRIDGE_EVENTS.filter((event) => pattern.test(event) && (event === "files.changed" ? policy.files.length > 0 : policy.patterns.some((allowed) => allowed.test(event))));
      if (!events.length) throw new BridgeFailure(BRIDGE_ERRORS.methodNotFound, `${name} isn't an event this page may hear.`);
      if (this.subscriptions.has(name)) { accepted.push(name); continue; }
      for (const event of events) {
        const entry = this.forwarders.get(event);
        if (entry) entry.count++;
        else this.forwarders.set(event, { count: 1, forwarder: this.forward(event, policy.files) });
      }
      this.subscriptions.set(name, events);
      // A state stream sends what it is now for each new subscription, so its listeners start from the current value.
      for (const event of events) this.snapshot(event);
      accepted.push(name);
    }
    return { names: accepted };
  }

  private event(name: string, data: unknown): void {
    this.send({ method: "event", params: { name, seq: ++this.seq, data } });
  }

  private forward(event: (typeof BRIDGE_EVENTS)[number], globs: string[]): Disposable {
    const { root } = this.scope;
    if (event === "files.changed") {
      if (!this.scope.watch) throw new BridgeFailure(BRIDGE_ERRORS.failed, "Only a workspace extension's page can hear about files.");
      return this.scope.watch(globs, (changes) => this.event(event, changes));
    }
    if (event === "agent.turn.started" || event === "agent.turn.waiting" || event === "agent.turn.finished") {
      // The bridge's agent is read for each event, so it follows the extension changing it.
      return services.events.on(event, ({ turn }) => { if (turn.viewId === this.agentTarget(false)?.viewId) this.event(event, turn); });
    }
    if (!root) return { dispose: () => undefined };
    if (event === "service.state") return services.events.on(event, ({ service }) => { if (service.root === root) this.event(event, service); });
    if (event === "task.output") return services.events.on(event, (output) => { if (output.root === root) this.event(event, output); });
    return services.events.on(event as "task.started" | "task.progress" | "task.finished", ({ run }) => { if (run.root === root) this.event(event, run); });
  }

  /** After the answer to the subscription: each of this folder's services, or its runs going, as they are now. */
  private snapshot(event: string): void {
    const { root } = this.scope;
    if (!root) return;
    if (event === "service.state") {
      setTimeout(() => { for (const service of Object.values(useServices.getState().services)) if (service.root === root) this.event(event, service); }, 0);
    } else if (event === "task.progress") {
      setTimeout(() => { for (const run of Object.values(useTaskRuns.getState().runs)) if (run.root === root && run.state === "running") this.event(event, run); }, 0);
    }
  }

  /** The agent session the extension named for this page (`bridge.agent`): an agent view of its own workspace. */
  private agentTarget(required: true): { workspaceId: string; viewId: string };
  private agentTarget(required: false): { workspaceId: string; viewId: string } | undefined;
  private agentTarget(required: boolean): { workspaceId: string; viewId: string } | undefined {
    const viewId = this.definition()?.agent;
    const owner = viewId ? useWorkbenchStore.getState().workspaces.find((workspace) => workspace.views.some((view) => view.id === viewId && view.type === "agent")) : undefined;
    const allowed = owner && (!this.scope.workspaceId || owner.id === this.scope.workspaceId);
    if (!allowed || !viewId) {
      if (required) throw new BridgeFailure(BRIDGE_ERRORS.failed, "This page has no agent session to work with.");
      return undefined;
    }
    return { workspaceId: owner.id, viewId };
  }

  private async host(method: string, params: unknown, limits: RegExp[] | undefined): Promise<unknown> {
    const { root, extensionId } = this.scope;
    const withinLimits = (taskId: string) => !limits || limits.some((limit) => limit.test(taskId));
    const ownRun = (runId: string): TaskRun => {
      const run = useTaskRuns.getState().runs[runId];
      if (!run || run.root !== root) throw new BridgeFailure(BRIDGE_ERRORS.failed, "That run isn't one of this workspace's.");
      return run;
    };
    switch (method) {
      case "tasks.run": {
        const { taskId, args } = parse(taskParams, params);
        if (!root) throw new BridgeFailure(BRIDGE_ERRORS.failed, "Only a workspace extension's page can run tasks.");
        if (!withinLimits(taskId)) throw new BridgeFailure(BRIDGE_ERRORS.methodNotFound, `This page may not run ${taskId}.`);
        const run = await window.workbench.tasks.run(root, taskId, args ?? {}, { kind: "extension", id: extensionId, page: true });
        rememberTaskRun(run);
        return run;
      }
      case "tasks.get": {
        const run = useTaskRuns.getState().runs[parse(runParams, params).runId];
        return run && root && run.root === root ? run : null;
      }
      case "tasks.cancel": {
        const run = ownRun(parse(runParams, params).runId);
        if (!withinLimits(run.taskId)) throw new BridgeFailure(BRIDGE_ERRORS.methodNotFound, `This page may not cancel ${run.taskId}.`);
        if (isTaskRunActive(run)) await window.workbench.tasks.cancel(run.id);
        return null;
      }
      case "clipboard.writeText": await window.workbench.previews.writeClipboard(parse(clipboardParams, params).text); return null;
      case "files.saveAs": {
        const { name, data } = parse(saveParams, params);
        return { saved: await window.workbench.previews.saveAs(name, typeof data === "string" ? new TextEncoder().encode(data) : data) };
      }
      case "notify": this.scope.notify(parse(notifyParams, params)); return null;
      case "preview.capture": {
        const frame = this.frame();
        if (!frame) throw new BridgeFailure(BRIDGE_ERRORS.failed, "The preview isn't showing.");
        return { png: await frame.capture() };
      }
      // The page fills in the agent's composer; only the person (or the extension) sends it.
      case "composer.setDraft": await services.commands.execute("agent.composer.setDraft", { ...this.agentTarget(true), ...parse(draftParams, params) }); return null;
      case "composer.setContext": await services.commands.execute("agent.composer.setContext", { ...this.agentTarget(true), ...parse(contextParams, params) }); return null;
      case "composer.focus": await services.commands.execute("agent.composer.focus", this.agentTarget(true)); return null;
      case "composer.attach": {
        const attach = parse(attachParams, params);
        const target = this.agentTarget(true);
        let name: string;
        let bytes: Uint8Array;
        if ("capture" in attach) {
          const frame = this.frame();
          if (!frame) throw new BridgeFailure(BRIDGE_ERRORS.failed, "The preview isn't showing.");
          bytes = await frame.capture();
          name = attach.name ?? "preview.png";
        } else {
          name = attach.name;
          bytes = typeof attach.data === "string" ? new TextEncoder().encode(attach.data) : attach.data;
        }
        await services.commands.execute("agent.composer.attachBytes", { ...target, name, bytes });
        return null;
      }
      default: throw new BridgeFailure(BRIDGE_ERRORS.methodNotFound, `${method} isn't available to this page.`);
    }
  }
}
