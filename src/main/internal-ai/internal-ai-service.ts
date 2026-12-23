import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { AgentProviderRegistry } from "../agent-provider-registry";
import { executablePath } from "../executables";

const TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT = 256 * 1024;
const MINUTE = 60_000;
/** A strong model thinks for minutes about a long review. */
export const REVIEW_REQUEST = { timeoutMs: 10 * MINUTE };

/** The most times a request may be sent. In-flight duplicates share one send and aren't counted. */
export const IDENTICAL_REQUEST_LIMIT = { sends: 3, windowMs: 5 * MINUTE };
/** Catches a loop whose prompt differs slightly each time. */
export const OVERALL_REQUEST_LIMIT = { sends: 10, windowMs: MINUTE };

export interface OneShotCommand {
  executable: string;
  args: string[];
  cwd: string;
  prompt: string;
  timeoutMs: number;
}
export interface RunningOneShot {
  result: Promise<string>;
  cancel: (reason?: string) => void;
}
export type OneShotRunner = (command: OneShotCommand) => RunningOneShot;

export interface InternalAiRequest {
  /** What the request is for: part of its identity, and of what the guard counts. */
  purpose: string;
  /** The CLI the user chose; omitted when they haven't chosen one. */
  providerId?: string;
  /** A second CLI the person chose for quick tasks if the first can't answer. */
  fallbackProviderId?: string;
  prompt: string;
  /** What the guard compares, for a prompt with a part that is new every time. The prompt itself otherwise. */
  identity?: string;
  /**
   * "review": the CLI's review model, without any tools, in a new empty folder, with minutes to answer. Only with a CLI
   * the person chose. The quick-task model otherwise.
   */
  effort?: "review";
  /** Only session reviews select their own validated model and share a per-pass deadline. */
  sessionReview?: { model: import("../../shared/models").AgentModelSettings; timeoutMs: number; sessionId: string };
  /** Stops the request. */
  signal?: AbortSignal;
}

/** A CLI that can review, and the model it does that with. */
export interface Reviewer {
  id: string;
  label: string;
  model: string;
  effort?: string;
  /** Why it can't be used now. */
  unavailable?: string;
}

/** The selected CLI couldn't start or didn't return an answer. */
export class InternalAiProviderError extends Error {}

/**
 * The only way the app itself uses AI (agent sessions are the user's own and run elsewhere). The guard counts each
 * CLI attempt and stops a hook or loop from spending the user's tokens on repeats. The one thing that
 * can't be such a run is recording a CLI; it passes the same guard (`admitWatched`).
 */
export class InternalAiService {
  private readonly inFlight = new Map<string, Promise<string>>();
  private readonly identicalSends = new Map<string, number[]>();
  private overallSends: number[] = [];
  private readonly running = new Set<RunningOneShot>();
  private closed = false;

  constructor(
    private readonly providers: AgentProviderRegistry,
    private readonly workingDirectory: () => string,
    private readonly runner: OneShotRunner = runOneShot,
    private readonly now: () => number = Date.now,
    private readonly findExecutable: (command: string) => string | undefined = executablePath,
  ) {}

  /** Harnesses turned off in Settings › AI providers: never used for built-in AI, chosen or not. */
  private disabled = new Set<string>();

  setDisabledProviders(ids: readonly string[]): void {
    this.disabled = new Set(ids);
  }

  /** The built-in CLIs that can review, usable now or not. Sends nothing. */
  reviewers(): Reviewer[] {
    return this.providers.list().filter((provider) => this.providers.sourceOf(provider) === "builtin").flatMap((provider): Reviewer[] => {
      if (!provider.oneShot) return [];
      const unavailable = this.disabled.has(provider.id) ? "Turned off in AI providers" : this.findExecutable(provider.executable) ? undefined : "Not installed";
      return [{ id: provider.id, label: provider.label, ...provider.oneShot.review.model, ...(unavailable ? { unavailable } : {}) }];
    });
  }

  async run(request: InternalAiRequest): Promise<string> {
    if (this.closed) throw new Error("The app is closing.");
    const review = request.effort === "review";
    if (review && !this.reviewers().some(({ id, unavailable }) => id === request.providerId && !unavailable)) throw new Error("This CLI can't review now. Choose another one.");
    if (request.signal?.aborted) throw new Error("Stopped.");
    let primaryId = request.providerId;
    try {
      const primary = this.resolve(primaryId);
      primaryId = primary.provider.id;
      return await this.attempt(request, primary);
    } catch (error) {
      const fallbackId = request.fallbackProviderId;
      if (!(error instanceof InternalAiProviderError) || !fallbackId || fallbackId === primaryId || review || this.closed || request.signal?.aborted) throw error;
      try {
        return await this.attempt(request, this.resolve(fallbackId, "Fallback"));
      } catch (fallbackError) {
        if (this.closed || request.signal?.aborted) throw fallbackError;
        const detail = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        throw new InternalAiProviderError(`${error.message} Fallback attempt: ${detail}`);
      }
    }
  }

  /** Everything up to registering the attempt is synchronous, so concurrent calls share each CLI send. */
  private async attempt(request: InternalAiRequest, { provider, executable, oneShot }: ReturnType<InternalAiService["resolve"]>): Promise<string> {
    const review = request.effort === "review";
    const model = review ? request.sessionReview?.model ?? oneShot.review.model : oneShot.quickTaskModel;
    const key = createHash("sha256").update(JSON.stringify([request.purpose, provider.id, model, request.identity ?? request.prompt])).digest("hex");
    // Cancellation belongs to one session. Keep the spending guard independent of its id.
    const flight = request.sessionReview ? key + ":" + request.sessionReview.sessionId : key;
    const existing = this.inFlight.get(flight);
    if (existing) return existing;
    this.admit(key);
    // A review's folder is made for it and is empty: anything could have put instructions for the CLI in the shared one.
    const cwd = review ? path.join(this.workingDirectory(), randomUUID()) : this.workingDirectory();
    const running = this.runner({
      executable,
      args: [...oneShot.args(), ...(review ? oneShot.review.args?.() ?? [] : []), ...(provider.modelArgs?.(model) ?? [])],
      cwd,
      prompt: request.prompt,
      timeoutMs: review ? request.sessionReview?.timeoutMs ?? REVIEW_REQUEST.timeoutMs : TIMEOUT_MS,
    });
    this.running.add(running);
    const stop = () => running.cancel("Stopped.");
    request.signal?.addEventListener("abort", stop, { once: true });
    const result = running.result.then(
      (output) => {
        const answer = output.trim();
        if (!answer) throw new InternalAiProviderError(`${provider.label} returned an empty response.`);
        return answer;
      },
      (error: unknown) => { throw new InternalAiProviderError(`${provider.label}: ${error instanceof Error ? error.message : String(error)}`); },
    ).finally(() => {
      this.running.delete(running);
      this.inFlight.delete(flight);
      request.signal?.removeEventListener("abort", stop);
      if (review) void rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    });
    this.inFlight.set(flight, result);
    return result;
  }

  /**
   * Counts a prompt that the app sends by itself in a terminal the person watches, or refuses it: recording an extension
   * package's CLI. That can't be a one-shot run, and the CLI may be none that runs built-in AI, but the same limits
   * apply. Call it right before the prompt is sent. `target` is what gets it.
   */
  admitWatched(purpose: string, target: string, prompt: string): void {
    if (this.closed) throw new Error("The app is closing.");
    this.admit(createHash("sha256").update(JSON.stringify([purpose, target, prompt])).digest("hex"));
  }

  terminateAll(): void {
    this.closed = true;
    for (const running of this.running) running.cancel();
  }

  /** Resolve an explicit choice, or use the first installed built-in CLI when there is no choice. */
  private resolve(providerId: string | undefined, role = "Default") {
    const capable = this.providers.list().filter((provider) => provider.oneShot);
    const candidates = capable.filter((provider) => !this.disabled.has(provider.id));
    if (providerId && this.disabled.has(providerId)) throw new InternalAiProviderError(`The ${role} CLI is turned off in AI providers. Choose another in Settings.`);
    if (!candidates.length) throw new InternalAiProviderError("Every CLI that runs built-in AI actions is turned off. Turn one on in Settings › AI providers.");
    if (providerId) {
      const provider = candidates.find((item) => item.id === providerId);
      if (!provider?.oneShot) throw new InternalAiProviderError(`The ${role} CLI can't run built-in AI actions. Choose another in Settings.`);
      const executable = this.findExecutable(provider.executable);
      if (!executable) throw new InternalAiProviderError(`${provider.label} isn't installed. Choose another ${role} CLI in Settings.`);
      return { provider, executable, oneShot: provider.oneShot };
    }
    // Nobody chose, so only a built-in CLI may be picked: an extension's gets a prompt when the person names it.
    const automatic = candidates.filter((provider) => this.providers.sourceOf(provider) === "builtin");
    for (const provider of automatic) {
      const executable = this.findExecutable(provider.executable);
      if (executable && provider.oneShot) return { provider, executable, oneShot: provider.oneShot };
    }
    if (!automatic.length) throw new InternalAiProviderError("Choose a Default CLI in Settings to use built-in AI actions.");
    throw new InternalAiProviderError(`Install ${automatic.map((provider) => provider.label).join(" or ")} to use built-in AI actions.`);
  }

  /** Counts a send, or refuses it. Failed runs count too: a loop retrying a failure still spends tokens. */
  private admit(key: string): void {
    const at = this.now();
    const inWindow = (times: number[], windowMs: number) => times.filter((time) => at - time < windowMs);
    this.overallSends = inWindow(this.overallSends, OVERALL_REQUEST_LIMIT.windowMs);
    for (const [other, times] of this.identicalSends) {
      const recent = inWindow(times, IDENTICAL_REQUEST_LIMIT.windowMs);
      if (recent.length) this.identicalSends.set(other, recent); else this.identicalSends.delete(other);
    }
    const identical = this.identicalSends.get(key) ?? [];
    const retry = (oldest: number, windowMs: number) => `Try again in ${describeWait(oldest + windowMs - at)}.`;
    if (identical.length >= IDENTICAL_REQUEST_LIMIT.sends) {
      throw new Error(`This same AI request was already sent ${identical.length} times in the last ${IDENTICAL_REQUEST_LIMIT.windowMs / MINUTE} minutes, so it wasn't sent again. ${retry(identical[0], IDENTICAL_REQUEST_LIMIT.windowMs)}`);
    }
    if (this.overallSends.length >= OVERALL_REQUEST_LIMIT.sends) {
      throw new Error(`Too many AI requests were sent in the last minute, so this one wasn't sent. ${retry(this.overallSends[0], OVERALL_REQUEST_LIMIT.windowMs)}`);
    }
    this.identicalSends.set(key, [...identical, at]);
    this.overallSends.push(at);
  }
}

function describeWait(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** Runs in its own process group: a CLI can be a wrapper around the real binary, and both must stop together. */
export function runOneShot(command: OneShotCommand): RunningOneShot {
  let child: ChildProcess | undefined;
  let stop: ((reason: Error) => void) | undefined;
  let cancelled: string | undefined;
  const killGroup = () => {
    if (!child?.pid) return;
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  };
  const start = async () => {
    await mkdir(command.cwd, { recursive: true });
    if (cancelled) throw new Error(cancelled);
    return new Promise<string>((resolve, reject) => {
      const stdout: Buffer[] = [];
      let stdoutBytes = 0;
      let stderr = "";
      const timer = setTimeout(() => stop?.(new Error(`No answer after ${command.timeoutMs / 1000} seconds.`)), command.timeoutMs);
      stop = (reason) => { clearTimeout(timer); killGroup(); reject(reason); };
      child = spawn(command.executable, command.args, { cwd: command.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"] });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      // A CLI that exits before reading its prompt must not crash the app with EPIPE; its exit code reports the failure.
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(command.prompt);
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout.push(chunk);
        stdoutBytes += chunk.length;
        if (stdoutBytes > OUTPUT_LIMIT) stop?.(new Error("The answer was too long."));
      });
      child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-4096); });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        const output = Buffer.concat(stdout).toString("utf8");
        if (code === 0) resolve(output);
        else reject(new Error((stderr.trim() || output.trim() || `Stopped by ${signal ?? "an unknown signal"}.`).slice(-500)));
      });
    });
  };
  return {
    result: start(),
    cancel: (reason = "Stopped because the app is closing.") => { cancelled = reason; stop?.(new Error(reason)); },
  };
}
