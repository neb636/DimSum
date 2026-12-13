import path from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";
import type { SandboxCall, SandboxData, SandboxReply } from "./sandbox-worker";

/** The limits of plans/generated-extensions/provider-api.md. The stack's is that low for a reason: see the measurements there. */
export const SANDBOX_LIMITS = { memoryBytes: 16 * 1024 * 1024, stackBytes: 64 * 1024, loadMs: 250 };
/**
 * How long past its deadline a call may still answer before its thread is killed. QuickJS stops a loop at the deadline
 * itself; this is for its built-in functions, which don't look at the clock (`[].includes.call({ length: 2 ** 53 - 1 })`).
 */
const GRACE_MS = 200;
/** Starting the thread and the WebAssembly instance, and loading the code. */
const START_MS = 5_000;

/** The logic couldn't answer. `fatal`: its sandbox is gone, and every later call fails the same way. */
export class SandboxError extends Error {
  constructor(message: string, readonly fatal = false) { super(message); }
}

/**
 * One package's logic, in QuickJS compiled to WebAssembly, on a thread of its own. `call` is synchronous: the caller
 * waits for the answer, for at most the deadline and a short grace, whatever the logic does. The logic gets JSON and
 * returns JSON; it has no files, network, processes, clock or app API. Every answer still has to be checked by the
 * caller: the sandbox says what the logic answered, not that the answer is right.
 */
export class LogicSandbox {
  private stopped?: string;

  private constructor(private readonly worker: Worker, private readonly port: MessagePort, private readonly signal: Int32Array,
    /** The functions the package exports. */
    readonly functions: ReadonlySet<string>) {
    worker.on("error", () => this.stop("its sandbox crashed"));
    worker.on("exit", () => this.stop("its sandbox stopped"));
  }

  /** Loads bundled logic (`logic.ts`). Rejects when it doesn't load, or exports no object of functions. */
  static async load(code: string, limits = SANDBOX_LIMITS): Promise<LogicSandbox> {
    const { port1, port2 } = new MessageChannel();
    const shared = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    const workerData: SandboxData = { port: port2, signal: shared, code, ...limits };
    const worker = new Worker(path.join(__dirname, "sandbox-worker.js"), {
      workerData, transferList: [port2], env: {}, argv: [], execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const names = await new Promise<string[] | null>((resolve, reject) => {
        timer = setTimeout(() => reject(new SandboxError("The logic failed to load: it didn't finish.", true)), START_MS);
        worker.once("message", (message: { names: string[] | null } | { error: string }) => "error" in message ? reject(new SandboxError(message.error, true)) : resolve(message.names));
        worker.once("error", () => reject(new SandboxError("The logic failed to load: its sandbox crashed.", true)));
        worker.once("exit", () => reject(new SandboxError("The logic failed to load: its sandbox stopped.", true)));
      });
      if (!names) throw new SandboxError("The logic's default export isn't an object of functions.", true);
      // Neither keeps the app from quitting.
      worker.unref();
      port1.unref();
      return new LogicSandbox(worker, port1, new Int32Array(shared), new Set(names));
    } catch (error) {
      port1.close();
      void worker.terminate();
      throw error;
    } finally { clearTimeout(timer); }
  }

  /** Asks one exported function. Throws `SandboxError` when it has no answer in time. */
  call(name: string, input: unknown, deadlineMs: number): unknown {
    if (this.stopped) throw new SandboxError(`${name} can't answer: ${this.stopped}.`, true);
    if (!this.functions.has(name)) throw new SandboxError(`The logic has no function ${name}.`);
    const seen = Atomics.load(this.signal, 0);
    this.port.postMessage({ name, input: JSON.stringify(input) ?? "null", deadlineMs } satisfies SandboxCall);
    Atomics.wait(this.signal, 0, seen, deadlineMs + GRACE_MS);
    const reply = receiveMessageOnPort(this.port)?.message as SandboxReply | undefined;
    if (!reply) {
      this.stop("it stopped responding");
      throw new SandboxError(`${name} stopped responding.`, true);
    }
    if (!reply.ok) {
      if (reply.fatal) this.stop("it broke its sandbox");
      throw new SandboxError(`${name} ${reply.error}.`, reply.fatal);
    }
    const answer = JSON.parse(reply.output) as { value?: unknown } | { error: string };
    if ("error" in answer) throw new SandboxError(`${name} threw: ${String(answer.error).slice(0, 300)}`);
    return answer.value;
  }

  dispose(): void { this.stop("it was turned off"); }

  private stop(reason: string): void {
    if (this.stopped) return;
    this.stopped = reason;
    this.port.close();
    void this.worker.terminate();
  }
}
