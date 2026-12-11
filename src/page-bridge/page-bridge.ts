// DimSum page bridge client, protocol 1. Copy this file into the page's own source and check it in: it has no
// dependencies and does nothing outside DimSum, so the same build works deployed, on a phone and inside the app.
//
//   const bridge = await connect();            // undefined when the page isn't shown by DimSum
//   if (bridge) {
//     showAppControls();
//     await bridge.call("lab.saveKnobs", { jump: 1.2 });
//     bridge.on("files.changed", (changes) => reload(changes));
//   }
//
// The protocol is JSON-RPC 2.0 over a MessagePort the app hands over; see "Showing a local page" in the DimSum guide.

/** What the app tells the page when it connects, and again in `onContextChanged`. */
export interface BridgeContext {
  app: "dimsum";
  workspace: { name: string; branch?: string; worktree: boolean };
  theme: "light" | "dark";
  /** Whatever the extension showing the page passes along. */
  extension?: unknown;
}

export interface Bridge {
  /** The methods the page may call: the extension's own and the app's it allows. */
  readonly methods: string[];
  /** The events the page may subscribe to (patterns such as `task.*`). */
  readonly events: string[];
  readonly context: BridgeContext;
  call<TResult = unknown>(method: string, params?: unknown): Promise<TResult>;
  notify(method: string, params?: unknown): void;
  /** Subscribes to an event; a state (`service.state`, `task.progress`) arrives at once with its current value. Returns unsubscribe. */
  on(event: string, listener: (data: unknown) => void): () => void;
  /** Answers the extension's `connection.call(method)` (and `notify`). Returns a function that stops answering. */
  handle(method: string, handler: (params: unknown) => unknown): () => void;
  onContextChanged(listener: (context: BridgeContext) => void): () => void;
  close(): void;
}

/** A failed call: `code` is the JSON-RPC error code (-32601: not allowed or unknown, -32602: bad params). */
export class BridgeError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
    this.name = "BridgeError";
  }
}

interface Message {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * Connects to DimSum when the page is shown inside it, or resolves undefined after `timeout` ms (300 by default) when it
 * isn't: the page then keeps its usual behaviour.
 */
export function connect(options: { timeout?: number; client?: { name: string; version?: string } } = {}): Promise<Bridge | undefined> {
  if (typeof window === "undefined" || window.parent === window) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (bridge: Bridge | undefined) => { if (!settled) { settled = true; window.removeEventListener("message", onConnect); resolve(bridge); } };
    const onConnect = (event: MessageEvent) => {
      const data = event.data as { dimsum?: unknown; protocol?: unknown } | null;
      if (event.source !== window.parent || data?.dimsum !== "local-preview.connect" || data.protocol !== 1 || !event.ports[0]) return;
      clearTimeout(timer);
      void open(event.ports[0], options.client).then(finish, () => finish(undefined));
    };
    window.addEventListener("message", onConnect);
    const timer = setTimeout(() => finish(undefined), options.timeout ?? 300);
    // The hello carries nothing, so it may go to any parent.
    window.parent.postMessage({ dimsum: "local-preview.hello", protocol: 1 }, "*");
  });
}

const matches = (pattern: string, name: string) =>
  pattern === name || (pattern.includes("*") && new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name));

async function open(port: MessagePort, client?: { name: string; version?: string }): Promise<Bridge> {
  let next = 0;
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const handlers = new Map<string, (params: unknown) => unknown>();
  const contextListeners = new Set<(context: BridgeContext) => void>();
  let closed = false;
  const send = (message: Message) => { if (!closed) port.postMessage({ jsonrpc: "2.0", ...message }); };
  const call = <T>(method: string, params?: unknown) => new Promise<T>((resolve, reject) => {
    if (closed) { reject(new BridgeError(-32603, "The bridge is closed.")); return; }
    const id = `p${++next}`;
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    send({ id, method, ...(params === undefined ? {} : { params }) });
  });
  let context!: BridgeContext;
  port.onmessage = async ({ data }: MessageEvent<Message>) => {
    if (!data || typeof data !== "object" || data.jsonrpc !== "2.0") return;
    if (data.method === undefined && data.id !== undefined) {
      const waiting = pending.get(String(data.id));
      pending.delete(String(data.id));
      if (data.error) waiting?.reject(new BridgeError(data.error.code, data.error.message, data.error.data));
      else waiting?.resolve(data.result);
      return;
    }
    if (data.method === "event" && data.id === undefined) {
      const { name, data: payload } = (data.params ?? {}) as { name?: string; data?: unknown };
      // A subscription to `task.*` hears `task.started`, `task.finished`, ...
      if (name) for (const [pattern, set] of listeners) if (matches(pattern, name)) set.forEach((listener) => listener(payload));
      return;
    }
    if (data.method === "host.contextChanged" && data.id === undefined) {
      context = { ...context, ...(data.params as { context: BridgeContext }).context };
      contextListeners.forEach((listener) => listener(context));
      return;
    }
    if (typeof data.method !== "string") return;
    const handler = handlers.get(data.method);
    if (data.id === undefined) { try { await handler?.(data.params); } catch { /* A notification has no answer. */ } return; }
    if (!handler) { send({ id: data.id, error: { code: -32601, message: `The page doesn't handle ${data.method}.` } }); return; }
    try { send({ id: data.id, result: (await handler(data.params)) ?? null }); }
    catch (error) { send({ id: data.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }); }
  };
  const ready = await call<{ protocol: number; methods: string[]; events: string[]; context: BridgeContext }>("initialize", { protocol: 1, ...(client ? { client } : {}) });
  context = ready.context;
  return {
    methods: ready.methods,
    events: ready.events,
    get context() { return context; },
    call,
    notify: (method, params) => send({ method, ...(params === undefined ? {} : { params }) }),
    on: (event, listener) => {
      let set = listeners.get(event);
      if (!set) {
        listeners.set(event, set = new Set());
        void call("events.subscribe", { names: [event] }).catch((error: unknown) => console.warn(`DimSum bridge: can't subscribe to ${event}:`, error));
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size || listeners.get(event) !== set) return;
        listeners.delete(event);
        void call("events.unsubscribe", { names: [event] }).catch(() => undefined);
      };
    },
    handle: (method, handler) => { handlers.set(method, handler); return () => { if (handlers.get(method) === handler) handlers.delete(method); }; },
    onContextChanged: (listener) => { contextListeners.add(listener); return () => { contextListeners.delete(listener); }; },
    close: () => {
      closed = true;
      port.close();
      for (const waiting of pending.values()) waiting.reject(new BridgeError(-32603, "The bridge is closed."));
      pending.clear();
    },
  };
}
