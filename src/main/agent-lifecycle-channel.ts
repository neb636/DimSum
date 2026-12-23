import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { WebContents } from "electron";
import { executablePath } from "./executables";
import { DIMSUM_COMMAND, dimsumCommandScript } from "./cli/script";

/** A hook payload is a few KB; anything far larger is not one. */
const MAX_BODY_BYTES = 256 * 1024;
/** How long a finished `dimsum` call's exit status waits for the script to ask for it. */
const EXIT_KEPT_MS = 60_000;
/** `dimsum` calls one session may have going at once. */
const CALL_LIMIT = 16;

/** The agent session a channel token speaks for: what the `dimsum` command may act on. */
export interface AgentCaller {
  sessionId: string;
  viewId: string;
  /** The session's folder (real path). */
  cwd: string;
  /** The harness the session runs in. */
  providerId: string;
  /** The window that owns the session. */
  owner: WebContents;
}

/** Where a `dimsum` call writes what it prints, and whether the caller has gone (the command was stopped). */
export interface CliOutput {
  write: (text: string) => void;
  /** Aborted when the `dimsum` process stops listening (Ctrl+C, a tool's time limit). */
  signal: AbortSignal;
  /** The command's output is a terminal: colours and progress can stay. */
  tty: boolean;
}

/** A finished `dimsum` call: its exit status, and a message for its standard error. */
export interface CliResult { code: number; error?: string }

/** What answers `dimsum` for sessions. */
export interface CliHandler {
  /** One call: its arguments, after the command name. */
  call: (caller: AgentCaller, argv: string[], output: CliOutput) => Promise<CliResult>;
  /** The session ended: whatever it held goes. */
  closed: (caller: AgentCaller) => void;
}

/** What a session's CLI is told about the channel: where to send, and the token that names this session. */
export interface LifecycleEndpoint {
  /** A shell command that sends the JSON on its stdin to this session's lifecycle route, prints nothing and always succeeds. */
  forward: string;
  /** Environment the CLI must run with: the channel, its token, and `dimsum` on `PATH`. */
  env: Record<string, string>;
  close: () => void;
}

interface Registered {
  report?: (payload: unknown) => void;
  caller: AgentCaller;
  /** Exit statuses of finished calls, by the job id the script sent. */
  exits: Map<string, { result: CliResult; timer: ReturnType<typeof setTimeout> }>;
  /** Calls still going: closing the session stops them. */
  calls: Set<AbortController>;
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The channel between DimSum and the agent CLIs it starts. One HTTP server on a Unix socket in a private (0700) folder,
 * so only this user's processes can connect; each session gets its own random token, and a request is handled only for
 * the session whose token it carries.
 *
 * - `/lifecycle`: where a CLI reports its own lifecycle (Claude Code's hooks, for example), instead of DimSum reading it
 *   off the screen.
 * - `/cli`: the `dimsum` command on the session's `PATH` (a shell script beside the socket). It sends its arguments and
 *   prints what comes back; `/cli/exit` then gives its exit status. What a call may do is the handler's business.
 *
 * The client side is plain `curl`, so nothing is installed and no global configuration changes. POSIX only, and only
 * where curl exists; otherwise `open` returns undefined, status comes from the screen and sessions get no `dimsum`.
 */
export class AgentLifecycleChannel {
  private server?: Server;
  private folder?: string;
  private socket?: string;
  private failed = false;
  private readonly sessions = new Map<string, Registered>();

  constructor(private readonly cli?: CliHandler) {}

  /** `report`: the session's lifecycle messages, when its adapter reads them. */
  open(caller: AgentCaller, report?: (payload: unknown) => void): LifecycleEndpoint | undefined {
    const curl = this.curl();
    if (!curl || !this.listen(curl)) return undefined;
    const token = randomBytes(24).toString("hex");
    const registered: Registered = { report, caller, exits: new Map(), calls: new Set() };
    this.sessions.set(token, registered);
    // Hook output can become part of the conversation, and a failing hook can block it: say nothing, always succeed.
    const forward = `${quote(curl)} -s -m 2 --unix-socket "$DIMSUM_AGENT_CHANNEL" -H "Authorization: Bearer $DIMSUM_AGENT_TOKEN" `
      + `-H 'Content-Type: application/json' --data-binary @- http://dimsum/lifecycle >/dev/null 2>&1; exit 0`;
    return {
      forward,
      env: { DIMSUM_AGENT_CHANNEL: this.socket!, DIMSUM_AGENT_TOKEN: token, ...this.pathEnv() },
      close: () => {
        if (this.sessions.get(token) !== registered) return;
        this.sessions.delete(token);
        registered.calls.forEach((call) => call.abort());
        registered.exits.forEach(({ timer }) => clearTimeout(timer));
        this.cli?.closed(caller);
      },
    };
  }

  /**
   * `PATH` with the folder holding `dimsum` first, for a task run: there the command only offers what needs no session
   * (`dimsum task progress`). Empty when the channel can't open.
   */
  commandPath(): Record<string, string> {
    const curl = this.curl();
    return curl && this.listen(curl) ? this.pathEnv() : {};
  }

  dispose(): void {
    for (const registered of this.sessions.values()) registered.calls.forEach((call) => call.abort());
    this.sessions.clear();
    this.server?.close();
    if (this.folder) rmSync(this.folder, { recursive: true, force: true });
    this.server = undefined;
    this.folder = undefined;
  }

  private curl(): string | undefined {
    return process.platform === "win32" ? undefined : executablePath("curl");
  }

  private pathEnv(): Record<string, string> {
    const bin = path.join(this.folder!, "bin");
    return { PATH: process.env.PATH ? `${bin}${path.delimiter}${process.env.PATH}` : bin };
  }

  private listen(curl: string): boolean {
    if (this.server) return true;
    if (this.failed) return false;
    try {
      // A short path in the temp folder: a Unix socket path is limited to about 100 bytes.
      this.folder = mkdtempSync(path.join(tmpdir(), "dimsum-"));
      this.socket = path.join(this.folder, "lifecycle.sock");
      const bin = path.join(this.folder, "bin");
      mkdirSync(bin, { mode: 0o700 });
      const script = path.join(bin, DIMSUM_COMMAND);
      writeFileSync(script, dimsumCommandScript(curl), { mode: 0o700 });
      chmodSync(script, 0o700);
      this.server = createServer((request, response) => this.route(request, response));
      this.server.on("error", () => { this.failed = true; this.dispose(); });
      this.server.listen(this.socket);
      return true;
    } catch {
      this.failed = true;
      this.dispose();
      return false;
    }
  }

  private route(request: IncomingMessage, response: ServerResponse): void {
    const end = (status: number, body = "{}", type = "application/json") => {
      if (response.headersSent) return;
      response.writeHead(status, { "Content-Type": type });
      response.end(body);
    };
    const registered = this.sessions.get(/^Bearer ([0-9a-f]{48})$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
    const job = /^[0-9a-f]{16,64}$/.exec(String(request.headers["x-dimsum-job"] ?? ""))?.[0];
    if (!registered) { request.resume(); return end(404); }
    if (request.method === "GET" && request.url === "/cli/exit" && job) {
      request.resume();
      const exit = registered.exits.get(job);
      registered.exits.delete(job);
      clearTimeout(exit?.timer);
      // No status (DimSum lost it, or the call never arrived): the script fails.
      return end(200, exit ? `${exit.result.code}\n${exit.result.error ?? ""}` : "1\nDimSum didn't answer.", "text/plain; charset=utf-8");
    }
    const lifecycle = request.method === "POST" && request.url === "/lifecycle" && registered.report;
    const cli = request.method === "POST" && request.url === "/cli" && job && this.cli;
    if (!lifecycle && !cli) { request.resume(); return end(404); }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { end(413); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > MAX_BODY_BYTES) return;
      const body = Buffer.concat(chunks);
      if (lifecycle) {
        end(200);
        let payload: unknown;
        try { payload = JSON.parse(body.toString("utf8")); } catch { return; }
        registered.report?.(payload);
        return;
      }
      void this.call(registered, job!, body, String(request.headers["x-dimsum-tty"] ?? "") === "1", response);
    });
  }

  /** One `dimsum` call: its arguments arrive NUL-separated; what it prints streams back as it comes. */
  private async call(registered: Registered, job: string, body: Buffer, tty: boolean, response: ServerResponse): Promise<void> {
    const argv = body.toString("utf8").split("\0");
    if (argv.at(-1) === "") argv.pop();
    if (registered.calls.size >= CALL_LIMIT) {
      registered.exits.set(job, { result: { code: 1, error: "Too many dimsum commands are running in this session." }, timer: setTimeout(() => registered.exits.delete(job), EXIT_KEPT_MS) });
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      response.end();
      return;
    }
    const controller = new AbortController();
    registered.calls.add(controller);
    response.on("close", () => { if (!response.writableFinished) controller.abort(); });
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    let result: CliResult;
    try {
      result = await this.cli!.call(registered.caller, argv, {
        write: (text) => { if (!controller.signal.aborted && text) response.write(text); },
        signal: controller.signal,
        tty,
      });
    } catch (error) {
      result = { code: 1, error: error instanceof Error ? error.message : String(error) };
    } finally {
      registered.calls.delete(controller);
    }
    // Kept until the script asks, unless the session went meanwhile.
    if ([...this.sessions.values()].includes(registered)) {
      registered.exits.set(job, { result, timer: setTimeout(() => registered.exits.delete(job), EXIT_KEPT_MS) });
    }
    response.end();
  }
}
