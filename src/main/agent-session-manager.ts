import path from "node:path";
import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { IDisposable, IPty } from "node-pty";
import type { AgentDeliveryResult, AgentFeedItem, AgentFeedSnapshot, AgentPromptRequest, AgentTurn, AgentTurnDiff, AgentTurnRevert, AgentProviderInfo, AgentSessionCreateOptions, AgentSessionEvent, AgentSessionSnapshot, AgentSessionStatus, AgentSessionUsage } from "../shared/models";
import { IPC } from "../shared/ipc";
import type { AgentDetection, ScreenObservation } from "../shared/agent-screen";
import type { AgentFeedReader, AgentProviderAdapter, AgentUsageReader } from "./agent-provider";
import type { AgentProviderRegistry } from "./agent-provider-registry";
import { ReviewRequest, type ReviewHost } from "./adversarial-review/session-review";
import type { AgentCaller, CliOutput, AgentLifecycleChannel, LifecycleEndpoint } from "./agent-lifecycle-channel";
import type { AgentFeeds } from "./agent-feed";
import type { AgentTurns } from "./agent-turns";
import { AgentModelCatalogue } from "./agent-model-catalogue";
import { echoOnScreen, questionOnScreen, QUESTION_STOPS, UNKNOWN_MODE } from "./agent-delivery-rules";
import { providerProgram } from "./executables";
import { spawnTerminal, type ListedSession } from "./pty-manager";
import { endProcessTree } from "./processes";
import { footer, isProtocolInput } from "./providers/cli-screen";

interface Session {
  review?: ReviewRequest;
  reviewExpiry?: ReturnType<typeof setTimeout>;
  pendingReview?: { settings: NonNullable<AgentPromptRequest["review"]>["settings"]; task: string; turn: number };
  id: string;
  viewId: string;
  cwd: string;
  owner: WebContents;
  /** The adapter it started with, for as long as it runs, whatever happens to the provider meanwhile. */
  provider: AgentProviderAdapter;
  /**
   * The provider comes from an extension: DimSum then checks every delivery itself (`agent-delivery-rules.ts`). Decided
   * by how the adapter got into the registry, never by the adapter.
   */
  guarded: boolean;
  /** Lets go of what the adapter keeps for this session. Safe to call more than once. */
  release: () => void;
  process: IPty;
  terminal: Terminal;
  serialize: SerializeAddon;
  sequence: number;
  status: AgentSessionStatus;
  interrupted: boolean;
  working: boolean;
  sending: boolean;
  disposed: boolean;
  inputWasEdited: boolean;
  /** How the input looked when it was last empty, hint included: looking so again, what was typed since is gone. */
  emptyInput?: string;
  /**
   * Enter went with a prompt whose submission wasn't seen before the deadline. If the input editor empties later, with
   * nothing typed in the terminal meanwhile, the CLI took it; typing or another send drops the claim.
   */
  unconfirmedEnter: boolean;
  lastOutputAt: number;
  settled: boolean;
  createdAt: number;
  /** The window's terminal has given its real size; until then the CLI may redraw for it. */
  resized: boolean;
  /** What the CLI reports about itself, when its adapter reads that; the window title may show it is starting up. */
  reportedState?: "idle" | "working";
  /** The prompt being delivered, from its paste until Enter. */
  pasted?: string;
  title: string;
  conversationId?: string;
  /** The footer's mode when the CLI first took prompts; leaving Plan returns to it. */
  homeMode?: string;
  settleTimer?: ReturnType<typeof setTimeout>;
  /** Output parsed but not yet sent to the window, sent in one message per frame. */
  pendingData: string;
  dataTimer?: ReturnType<typeof setTimeout>;
  detectTimer?: ReturnType<typeof setTimeout>;
  listeners: IDisposable[];
  /** Where the CLI reports its own lifecycle, when its adapter has one and the channel could open. */
  lifecycle?: LifecycleEndpoint;
  /**
   * What the CLI last reported through that channel. Unset until the first message, and again after an interrupt
   * (no message follows one) or after the person answers a question in the terminal: the screen decides meanwhile.
   */
  reported?: { activity: "ready" | "working" | "waiting-for-input"; detail?: string; waiting?: "question" | "permission"; tentative?: boolean; at: number };
  /** Prompts the CLI reported taking, and how many it had when the last Enter went. */
  submitted: number;
  submittedAtEnter: number;
  usage?: AgentSessionUsage;
  usageReader?: AgentUsageReader;
  /** Reads the CLI's own record of the conversation into the session's feed, when its adapter can. */
  feedReader?: AgentFeedReader;
  /** The feed's entry for the prompt whose Enter wasn't seen taken (see `unconfirmedEnter`). */
  unconfirmedPrompt?: string;
  /** The turn waits for the person, and the feed already says so. */
  waitingNoted: boolean;
}

// A CLI's spinner alone writes about ten chunks a second. Sending each one to the window, and reading the whole
// screen again after each, kept Electron's main thread busy: one message per frame, one status read per 100 ms.
const DATA_BATCH_MS = 16;
const DETECT_EVERY_MS = 100;
/** A first prompt needs this much quiet after the CLI's last output (adapters can ask for more). */
const FIRST_QUIET_MS = 300;
/** ...and the window's terminal at its real size, or this long since launch. */
const ATTACH_GRACE_MS = 3000;
/** A busy window title (see the adapter's startupBusy) holds the first prompt, but never longer than this. */
const TITLE_BUSY_LIMIT_MS = 15_000;
const PASTE_CHUNK_PAUSE_MS = 4;
const PASTE_SETTLE_MS = 150;
/**
 * How long a paste may take to show in the CLI's input. Usually well under a second, but a CLI still loading, or on a
 * busy computer, can stall for seconds and draw it then: giving up sooner left the prompt in its input, never sent.
 */
const PASTE_SHOWN_MS = 15_000;
const COMMAND_SETTLE_MS = 150;
const MODE_CYCLE_ATTEMPTS = 5;
/** How long a menu step has to show on screen. */
const MENU_STEP_MS = 2000;
const INTERRUPT_REPEAT_MS = 100;
/** How long what was typed may take to show in an extension's CLI. */
const ECHO_MS = 1500;
/** A CLI draws a question at once; still working this long after reporting one, something else answered it. */
const QUESTION_DRAWN_MS = 1000;
/** The cursor's row, where in it the cursor is, and the row below: a draft changes one of them. */
const inputLook = ({ lines, cursorLine, cursorX, cursorY }: Pick<ScreenObservation, "lines" | "cursorLine" | "cursorX" | "cursorY">) =>
  JSON.stringify([cursorX, cursorLine, lines[cursorY + 1] ?? ""]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Extra launch arguments for a new agent session of `providerId` in `cwd`; [] when it doesn't apply. */
export type LaunchArgsContributor = (providerId: string, cwd: string) => string[];

export class AgentSessionManager {
  private readonly sessions = new Map<string, Session>();
  /** Sessions already closed whose processes are still being ended; quitting waits for them too. */
  private readonly ending = new Set<Promise<void>>();
  constructor(
    private readonly providers: AgentProviderRegistry,
    private readonly spawn = spawnTerminal,
    /**
     * The folder holding a view's prompt attachments; it exists once this returns. Every view's folder sits directly in
     * one attachments folder, which the CLI is told to trust: DimSum made it, and it holds only what the person attached.
     */
    private readonly attachmentFolder?: (viewId: string) => string,
    private readonly catalogue = new AgentModelCatalogue(providers),
    /** Arguments other features add to every agent session they apply to, after the adapter's own. */
    private readonly launchArgs: LaunchArgsContributor[] = [],
    /** True when the person trusts this folder in DimSum; the CLI is then told to trust it too. */
    private readonly folderTrusted: (cwd: string) => boolean = () => false,
    private readonly lifecycleChannel?: Pick<AgentLifecycleChannel, "open">,
    /** Records each session's turns and what they changed. */
    private readonly turns?: AgentTurns,
    /** Keeps each session's feed: what the person sent, and what the agent said and did. */
    private readonly feeds?: AgentFeeds,
    private readonly reviews?: ReviewHost,
  ) {}

  discover(): AgentProviderInfo[] {
    return this.providers.list().map((provider) => {
      const { program, problem } = providerProgram(provider);
      const available = Boolean(program);
      const source = this.providers.sourceOf(provider);
      const note = provider.note?.();
      const recordAgain = provider.recordAgain?.();
      return { id: provider.id, label: provider.label, source, vendor: provider.vendor, icon: provider.icon, capabilities: provider.capabilities, available, resume: provider.resumePicker !== false,
        supportsInternalAi: Boolean(provider.oneShot), feed: Boolean(provider.feed), models: provider.modelArgs ? this.catalogue.modelsFor(provider) : undefined, ...(note ? { note } : {}), ...(recordAgain ? { recordAgain } : {}),
        reason: available ? undefined : problem ?? (source === "extension" ? `Install ${provider.label}: DimSum can't find its command, ${provider.executable}.`
          : `Install ${provider.label}, or configure its WORKBENCH executable path before starting the app.`) };
    });
  }

  create(options: AgentSessionCreateOptions, owner: WebContents): string {
    const existing = [...this.sessions.values()].find((s) => s.viewId === options.viewId && s.owner === owner);
    if (existing) return existing.id;
    if ([...this.sessions.values()].filter((s) => s.owner === owner).length >= 256) throw new Error("Close unused agent sessions before starting more.");
    const provider = this.providers.get(options.providerId);
    if (!provider) throw new Error("Unknown agent provider.");
    const { program: executable, problem } = providerProgram(provider);
    if (!executable) throw new Error(problem ?? `${provider.label} executable was not found. Install it or configure its executable path.`);
    let args = provider.args(options.resume);
    let conversationId = options.resume?.kind === "id" ? options.resume.id : undefined;
    if (!options.resume && provider.conversationArgs) {
      conversationId = randomUUID();
      args.push(...provider.conversationArgs(conversationId));
    }
    if (provider.readFolderArgs && this.attachmentFolder) {
      const folder = this.attachmentFolder(options.viewId);
      args.push(...provider.readFolderArgs(folder));
      // Trusting the shared parent once covers every view's folder, so the CLI doesn't ask about each new one.
      if (provider.trustFolder) args.push(...provider.trustFolder(path.dirname(folder)));
    }
    // Model and effort are launch arguments of a new conversation; a resumed one keeps what it was saved with.
    if (options.settings && !options.resume) {
      const { model, effort } = options.settings;
      const choice = this.catalogue.modelsFor(provider)?.find((item) => item.id === model);
      if (!provider.modelArgs || !choice || !(effort ? choice.efforts.includes(effort) : !choice.efforts.length)) {
        throw new Error(`Unsupported model or effort for ${provider.label}.`);
      }
      args.push(...provider.modelArgs(options.settings));
    }
    if (provider.trustFolder && this.folderTrusted(options.workspacePath)) args.push(...provider.trustFolder(options.workspacePath));
    for (const contribute of this.launchArgs) args.push(...contribute(provider.id, options.workspacePath));
    // Messages can only come once the CLI runs, by which time the session exists.
    const target: { session?: Session } = {};
    // Every session gets the channel, for the `dimsum` command; a CLI whose adapter reads its lifecycle reports there too.
    const report = provider.lifecycle || provider.usage?.parse ? (message: unknown) => { if (target.session) this.report(target.session, message); } : undefined;
    const sessionId = randomUUID();
    const lifecycle = this.lifecycleChannel?.open({ sessionId, viewId: options.viewId, cwd: options.workspacePath, providerId: options.providerId, owner }, report);
    if (lifecycle && provider.lifecycle) args.push(...provider.lifecycle.args(lifecycle.forward));
    // Last, because it may have to build on an argument another feature added.
    if (lifecycle && provider.usage?.launchArgs) args = provider.usage.launchArgs(args, lifecycle.forward, options.workspacePath);
    const launch = provider.mergeArgs ? provider.mergeArgs(args) : args;
    const terminal = new Terminal({ cols: options.cols, rows: options.rows, scrollback: 2000, allowProposedApi: true });
    const serialize = new SerializeAddon();
    terminal.loadAddon(serialize);
    let processInstance: IPty;
    try { processInstance = this.spawn(executable, launch, options.workspacePath, options.cols, options.rows, lifecycle?.env); }
    catch (error) { terminal.dispose(); lifecycle?.close(); throw error; }
    const held = provider.openSession?.() ?? { adapter: provider, close: () => undefined };
    const session: Session = {
      id: sessionId, viewId: options.viewId, cwd: options.workspacePath, owner, listeners: [], provider: held.adapter, guarded: this.providers.sourceOf(provider) === "extension", release: held.close, process: processInstance, terminal, serialize,
      sequence: 0, interrupted: false, working: false, sending: false, disposed: false, inputWasEdited: false, unconfirmedEnter: false,
      lastOutputAt: Date.now(), settled: false, pendingData: "", createdAt: Date.now(), resized: false, title: "", conversationId,
      status: { lifecycle: "starting", activity: "unknown", canSubmit: false, inputState: "unavailable", reason: "Starting CLI…", rule: "startup", observedAt: Date.now(), completed: 0, started: 0, confirmedDeliveries: 0 },
      lifecycle, submitted: 0, submittedAtEnter: 0, waitingNoted: false,
    };
    target.session = session;
    this.sessions.set(session.id, session);
    this.turns?.open(session.id, session.viewId, session.cwd, owner, (turn) => { if (!session.disposed) this.emit(session, { type: "turn", turn }); });
    session.usageReader = session.provider.usage?.watch?.(processInstance.pid, (usage) => this.setUsage(session, usage));
    if (this.feeds) {
      const feeds = this.feeds;
      feeds.open(session.id, (items, dropped) => { if (!session.disposed) this.emit(session, { type: "feed", items, ...(dropped.length ? { dropped } : {}) }); });
      session.feedReader = session.provider.feed?.watch({ pid: processInstance.pid, cwd: session.cwd, conversationId }, (entries) => { if (!session.disposed) feeds.read(session.id, entries); });
      // A resumed conversation already has a record: what it holds shows before the first turn.
      session.feedReader?.check(false);
    }
    const reported = session.provider.reportedState;
    if (reported) terminal.parser.registerOscHandler(reported.osc, (data) => {
      const state = reported.parse(data);
      if (state) session.reportedState = state;
      return true;
    });
    terminal.onTitleChange((title) => { session.title = title; });
    // Headless parsing owns terminal replies, including when no renderer is attached.
    terminal.onData((data) => { if (!session.disposed && session.status.lifecycle !== "exited") processInstance.write(data); });
    let queuedBytes = 0;
    session.listeners.push(processInstance.onData((data) => {
      // Output can still arrive after the session closed; its terminal is gone by then.
      if (session.disposed) return;
      session.lastOutputAt = Date.now();
      queuedBytes += Buffer.byteLength(data);
      if (queuedBytes > 4 * 1024 * 1024) processInstance.pause();
      terminal.write(data, () => {
        queuedBytes -= Buffer.byteLength(data);
        if (queuedBytes < 1024 * 1024 && !session.disposed) processInstance.resume();
        if (session.disposed) return;
        session.pendingData += data;
        session.dataTimer ??= setTimeout(() => this.emitPending(session), DATA_BATCH_MS);
        session.detectTimer ??= setTimeout(() => { session.detectTimer = undefined; this.detect(session); }, DETECT_EVERY_MS);
      });
    }), processInstance.onExit(({ exitCode }) => {
      if (session.disposed) return;
      this.emitPending(session);
      session.review?.close(true);
      if (session.working) { session.working = false; this.turns?.ended(session.id, "failed"); }
      session.lifecycle?.close();
      session.usageReader?.finish();
      session.feedReader?.finish();
      session.release();
      session.status = { ...session.status, lifecycle: exitCode === 0 ? "exited" : "failed", activity: "unknown", canSubmit: false, inputState: "unavailable",
        reason: `CLI exited with code ${exitCode}.`, rule: "process.exit", observedAt: Date.now(), exitCode };
      this.emit(session, { type: "status", status: session.status });
    }));
    return session.id;
  }

  async attach(id: string, owner: WebContents): Promise<AgentSessionSnapshot> {
    const s = this.owned(id, owner);
    await this.flush(s);
    // The snapshot below already shows this output: send it first so its sequence is one the window skips.
    this.emitPending(s);
    // And a status read that was waiting: the snapshot's status is never older than its screen.
    if (s.detectTimer) { clearTimeout(s.detectTimer); s.detectTimer = undefined; this.detect(s); }
    return { sessionId: id, sequence: s.sequence, screen: s.serialize.serialize(), cols: s.terminal.cols, rows: s.terminal.rows, status: s.status, conversationId: s.conversationId,
      turns: this.turns?.list(id) ?? [], usage: s.usage };
  }

  async sendPrompt(id: string, request: AgentPromptRequest, owner: WebContents): Promise<AgentDeliveryResult> {
    const s = this.owned(id, owner);
    if (s.sending) return { outcome: "not-sent", stage: "none", message: "A prompt is already being delivered." };
    if (request.intent === "plan" && !(s.provider.capabilities?.planning && s.provider.mode && s.provider.enterPlan)) {
      return { outcome: "not-sent", stage: "none", message: "This provider does not support planning submissions." };
    }
    let stage: AgentDeliveryResult["stage"] = "none";
    if (!s.working) this.finishReview(s);
    s.pendingReview = undefined;
    s.sending = true;
    s.unconfirmedEnter = false;
    // The folder as it is before the prompt goes: the turn it starts counts its changes from here.
    try {
      if (request.review && !this.folderTrusted(s.cwd)) await this.reviews?.authorize(s.cwd);
      const snapshot = this.turns?.prepare(s.id).catch(() => undefined);
      const submission = s.provider.submit(request);
      await this.flush(s);
      this.detect(s);
      // The person may know better than the reading of the screen that a draft isn't one, or send along with it.
      const overDraft = Boolean(request.overDraft) && s.status.lifecycle === "alive" && s.status.activity === "ready" && s.status.inputState === "draft" && s.terminal.modes.bracketedPasteMode;
      if (!(s.status.canSubmit || overDraft) || s.disposed) throw new Error(s.status.reason);
      // The composer's mode is the truth: Plan enters the CLI's Plan mode, Code leaves it. Read from the footer, never remembered.
      const plan = request.intent === "plan";
      if (request.review) {
        if (plan || overDraft || s.working || s.status.activity !== "ready" || s.status.queuedPrompt) throw new Error("Review needs an idle Code session with an empty terminal draft.");
        if (!s.lifecycle || !this.reviews) throw new Error("This session has no DimSum command channel for reviews.");
        this.reviews.validate(s.cwd, request.review.settings);
      }
      // Planning needs a ready CLI even when it is already in Plan mode: a paste into a working turn would be left behind.
      if (plan && s.status.activity !== "ready") throw new Error("Wait until the CLI is ready before sending for planning.");
      const unasked = () => { if (s.guarded && questionOnScreen(this.observe(s))) throw new Error(QUESTION_STOPS); };
      // First, because a question often hides the footer the mode is read from.
      unasked();
      const mode = s.provider.mode?.(this.observe(s));
      if (s.guarded && mode === UNKNOWN_MODE) throw new Error("The CLI's mode can't be read right now. Use the terminal.");
      if (mode !== undefined && (mode === "plan") !== plan) {
        if (s.status.activity !== "ready") throw new Error(plan ? "Wait until the CLI is ready before sending for planning." : "Wait until the CLI finishes before leaving Plan mode.");
        // Switching can take typing a command, which would join the draft.
        if (overDraft) throw new Error(`Clear the draft in the terminal first: the CLI has to ${plan ? "enter" : "leave"} Plan mode before this prompt goes.`);
        stage = "mode";
        await this.switchMode(s, plan);
      }
      // Again right before the paste: a CLI may act on pasted characters while it shows a menu.
      unasked();
      const screenBefore = this.observe(s);
      const before = screenBefore.lines;
      stage = "paste";
      // The paste is an edit: a dim pasted-text marker must read as the draft, not as a placeholder.
      s.inputWasEdited = true;
      for (const [index, chunk] of submission.paste.entries()) {
        s.process.write(chunk);
        // Pace the body; the bracketed-paste markers need no pause.
        if (index > 0 && index < submission.paste.length - 1) await sleep(PASTE_CHUNK_PAUSE_MS);
      }
      // Wait for the native input editor to acknowledge a draft, not just a delay.
      s.pasted = request.prompt;
      // What already read as a draft must also change.
      const pasted = await this.waitFor(s, () => s.status.inputState === "draft" && (!overDraft || inputLook(this.observe(s)) !== inputLook(screenBefore)), PASTE_SHOWN_MS);
      if (!pasted) throw new Error("Prompt may be pasted. Inspect the terminal before sending again.");
      // Let the editor finish taking the paste before Enter.
      await this.settle(s, PASTE_SETTLE_MS);
      this.detect(s);
      if (s.status.lifecycle !== "alive" || s.status.activity === "waiting-for-input" || s.status.inputState !== "draft") {
        throw new Error("Prompt may be pasted. Inspect the terminal before sending again.");
      }
      await snapshot;
      if (s.disposed) throw new Error("Session was closed.");
      if (s.guarded) await this.confirmTyped(s, request.prompt, before, () => s.status.inputState === "draft");
      stage = "enter";
      if (request.review) s.pendingReview = {
        settings: request.review.settings, task: request.review.includeTask ? request.written?.text.slice(0, 4000) ?? "" : "", turn: s.status.started + 1,
      };
      s.submittedAtEnter = s.submitted;
      s.process.write("\r");
      // In the feed at once, as the person wrote it; confirmed when the CLI is seen taking it.
      const entry = this.feeds?.prompted(s.id, request);
      s.pasted = undefined;
      s.inputWasEdited = false;
      s.interrupted = false;
      // A CLI that is still busy, such as finishing startup, may hold the submitted draft until it can accept it.
      const submittedDeadline = Date.now() + 2000;
      const heldDeadline = Date.now() + 30_000;
      let current: AgentSessionStatus | undefined;
      do {
        await sleep(50);
        await this.flush(s);
        current = this.sessions.get(id)?.status;
        // The CLI saying it took the prompt is enough, even if it asks a question right after (a tool needing
        // permission); otherwise its input editor emptying, with no question in the way, is.
        const reported = s.submitted > s.submittedAtEnter;
        if (current?.lifecycle === "alive" && (reported || (current.activity !== "waiting-for-input" && current.inputState === "empty"))) {
          this.feeds?.confirmed(s.id, entry);
          this.confirmReview(s);
          return { outcome: "submitted", stage, message: plan ? "Planning request handed to the CLI in its Plan mode."
            : current.queuedPrompt ? "Prompt queued by the CLI until it can take it." : "Prompt handed to the CLI." };
        }
        if (current?.lifecycle !== "alive" || current.activity === "waiting-for-input") break;
      } while (Date.now() < (current?.activity === "working" ? heldDeadline : submittedDeadline));
      // Out of time, not refused: an editor that empties later still means the CLI took it.
      if (current?.lifecycle === "alive" && current.activity !== "waiting-for-input") { s.unconfirmedEnter = true; s.unconfirmedPrompt = entry; }
      throw new Error("Enter was delivered, but submission could not be confirmed. Inspect the terminal before retrying.");
    } catch (error) {
      // A failed mode switch stops before the prompt is pasted: nothing was sent, though the CLI's mode may have moved.
      return { outcome: stage === "none" || stage === "mode" ? "not-sent" : "uncertain", stage, message: error instanceof Error ? error.message : String(error) };
    } finally { s.sending = false; s.pasted = undefined; }
  }

  /**
   * The last look before Enter in an extension's CLI: what DimSum typed shows near the cursor, nothing around it asks a
   * question, and the CLI's input holds it. Returns right after that look, so nothing is drawn in between. Throws when
   * Enter must not be pressed.
   */
  private async confirmTyped(s: Session, text: string, before: readonly string[], holds: (screen: ScreenObservation) => boolean): Promise<void> {
    const deadline = Date.now() + ECHO_MS;
    for (;;) {
      await this.flush(s);
      this.detect(s);
      const screen = this.observe(s);
      const echo = echoOnScreen(screen, text, before, s.provider.pasteMarker);
      const question = questionOnScreen(screen, echo);
      if (echo && !question && s.status.lifecycle === "alive" && s.status.activity !== "waiting-for-input" && holds(screen)) return;
      // Until the text has been drawn whole, its own words can look like a question.
      if (Date.now() >= deadline || s.status.lifecycle !== "alive") throw new Error(question
        ? "The CLI seems to be asking something, so Enter wasn't pressed. What was typed may be in its input: inspect the terminal."
        : "What was typed doesn't show in the CLI's input, so Enter wasn't pressed. Inspect the terminal before sending again.");
      await sleep(50);
    }
  }

  input(id: string, data: string, owner: WebContents): void {
    const s = this.owned(id, owner);
    if (s.sending || s.status.lifecycle === "exited" || s.status.lifecycle === "failed") return;
    if (!isProtocolInput(data)) {
      s.unconfirmedEnter = false;
      s.pendingReview = undefined;
      if (!s.working && data.includes("\r")) this.finishReview(s);
      // Answering a question in the terminal sends no message until the next step finishes (a long tool can run first).
      if (s.reported?.activity === "waiting-for-input") s.reported = undefined;
    }
    if (data === "\x1b" || data === "\x03") { s.review?.close(true); s.interrupted = true; s.reported = undefined; }
    // Mouse moves, focus and terminal replies are not typing: counting them made a dim placeholder look like a draft.
    else if (!isProtocolInput(data)) {
      s.inputWasEdited = !data.includes("\r");
      if (data.includes("\r")) s.interrupted = false;
    }
    s.process.write(data);
  }
  resize(id: string, cols: number, rows: number, owner: WebContents): void {
    const s = this.owned(id, owner);
    s.terminal.resize(cols, rows);
    s.resized = true;
    if (s.status.lifecycle === "alive" || s.status.lifecycle === "starting") s.process.resize(cols, rows);
  }
  private finishReview(s: Session) {
    clearTimeout(s.reviewExpiry);
    s.review?.close(s.interrupted);
    s.review = undefined;
  }

  private confirmReview(s: Session) {
    const pending = s.pendingReview;
    s.pendingReview = undefined;
    if (!pending || !this.reviews || s.disposed) return;
    s.review = new ReviewRequest(this.reviews, s.id, s.cwd, pending.task, pending.settings, (review) => {
      if (s.disposed) return;
      s.status = { ...s.status, review };
      this.emit(s, { type: "status", status: s.status });
      this.feeds?.note(s.id, review.message);
    });
    if (s.status.started > pending.turn || (s.status.started === pending.turn && !s.working)) this.finishReview(s);
    // A blocked prompt may clear the editor without ever starting a turn.
    else if (!s.working) s.reviewExpiry = setTimeout(() => this.finishReview(s), 15_000);
  }

  async review(caller: AgentCaller, out: CliOutput) {
    const s = this.owned(caller.sessionId, caller.owner);
    // A fast shell call can arrive before the post-Enter confirmation or first working screen.
    for (let n = 0; n < 20 && (s.sending || (s.review && !s.working)); n++) await sleep(50);
    if (!s.working || s.disposed || !s.review || out.signal.aborted) throw new Error("No review enabled for this turn.");
    await s.review.run(out);
  }

  cancelUntrustedReviews() {
    for (const s of this.sessions.values()) if (s.review && !this.folderTrusted(s.cwd)) s.review.close(true);
  }

  cancelReview(id: string, owner: WebContents) {
    this.owned(id, owner).review?.close(true);
  }

  interrupt(id: string, owner: WebContents): void {
    const s = this.owned(id, owner);
    if (s.sending) return;
    s.review?.close(true);
    s.interrupted = true;
    s.unconfirmedEnter = false;
    s.reported = undefined;
    if (s.status.lifecycle === "alive") this.pressInterrupt(s, s.provider.interruptPresses ?? 1);
  }
  /** Written together, two presses read as one key (Esc Esc as Alt+Esc): each further one goes after a pause. */
  private pressInterrupt(s: Session, presses: number): void {
    s.process.write(s.provider.interrupt);
    if (presses <= 1) return;
    setTimeout(() => void this.flush(s).then(() => {
      this.detect(s);
      if (!s.sending && s.status.lifecycle === "alive" && s.status.activity === "working") this.pressInterrupt(s, presses - 1);
    }, () => undefined), INTERRUPT_REPEAT_MS);
  }
  /** Ends the CLI and everything it started; resolves once they are gone. */
  terminate(id: string, owner?: WebContents, graceMs?: number): Promise<void> {
    const s = owner ? this.owned(id, owner) : this.sessions.get(id);
    if (!s) return Promise.resolve();
    s.disposed = true;
    clearTimeout(s.reviewExpiry);
    s.review?.close(true);
    clearTimeout(s.settleTimer);
    clearTimeout(s.dataTimer);
    clearTimeout(s.detectTimer);
    this.sessions.delete(id);
    s.listeners.forEach((listener) => listener.dispose());
    s.terminal.dispose();
    s.lifecycle?.close();
    s.usageReader?.close();
    s.feedReader?.close();
    s.release();
    this.turns?.close(id);
    this.feeds?.close(id);
    if (s.status.lifecycle === "exited" || s.status.lifecycle === "failed") return Promise.resolve();
    const ended = endProcessTree(s.process.pid, () => s.process.kill(), graceMs).finally(() => this.ending.delete(ended));
    this.ending.add(ended);
    return ended;
  }
  terminateForOwner(owner: WebContents): void { for (const s of [...this.sessions.values()]) if (s.owner === owner) void this.terminate(s.id); }
  /** Ends every session running in `folder` (or below it), and resolves once they, and any others already ending, are gone. */
  terminateIn(folder: string): Promise<void> {
    const inside = (cwd: string) => cwd === folder || cwd.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
    for (const listed of this.list()) if (inside(listed.cwd)) void this.terminate(listed.sessionId);
    return Promise.allSettled([...this.ending]).then(() => undefined);
  }

  /** Ends every session, and resolves once those already ending are gone too. */
  terminateAll(graceMs?: number): Promise<void> {
    for (const id of [...this.sessions.keys()]) void this.terminate(id, undefined, graceMs);
    return Promise.allSettled([...this.ending]).then(() => undefined);
  }
  has(id: string, owner: WebContents): boolean { return this.sessions.get(id)?.owner === owner; }
  /** The session's feed as it stands. Events with a later sequence change it from there. */
  feed(id: string, owner: WebContents): AgentFeedSnapshot {
    const s = this.owned(id, owner);
    return { sequence: s.sequence, items: this.feeds?.list(id) ?? [] };
  }
  /** Where the picture a step of the feed read or made is, when that step names one. */
  feedPicture(id: string, itemId: string, owner: WebContents): string | undefined {
    const s = this.owned(id, owner);
    const item = this.feeds?.get(id, itemId);
    return item?.kind === "step" && item.step.image && item.step.target ? path.resolve(s.cwd, item.step.target) : undefined;
  }
  turnDiff(turnId: string, file: string, owner: WebContents): Promise<AgentTurnDiff> {
    if (!this.turns) return Promise.reject(new Error("Unknown agent turn."));
    return this.turns.diff(turnId, file, owner);
  }
  revertTurn(turnId: string, force: boolean, owner: WebContents): Promise<AgentTurnRevert> {
    if (!this.turns) return Promise.reject(new Error("Unknown agent turn."));
    return this.turns.revert(turnId, force, owner);
  }
  list(): ListedSession[] {
    return [...this.sessions.values()].map((s) => ({ sessionId: s.id, kind: "agent", viewId: s.viewId, label: s.provider.label, pid: s.process.pid,
      cwd: s.cwd, exited: s.status.lifecycle === "exited" || s.status.lifecycle === "failed", owner: s.owner }));
  }

  /**
   * Into or out of the CLI's Plan mode, checked on the footer after every step. Leaving Plan returns to the mode the
   * session started in, never to a mode the adapter calls unsafe (such as skipping permissions) by accident.
   */
  private async switchMode(s: Session, plan: boolean): Promise<void> {
    const leave = s.provider.leavePlan;
    const strategy = plan ? s.provider.enterPlan : typeof leave === "function" ? leave(s.homeMode) : leave;
    const mode = () => s.provider.mode!(this.observe(s));
    const unsafe = (value: string) => s.provider.isUnsafeMode?.(value) ?? false;
    // An extension's CLI doesn't go back to an unsafe mode, not even to one it was started in.
    const home = s.guarded && s.homeMode !== undefined && unsafe(s.homeMode) ? undefined : s.homeMode;
    const arrived = () => {
      const current = mode();
      if (plan) return current === "plan";
      return current !== "plan" && (home ? current === home : !unsafe(current));
    };
    // A key that changes the mode can also answer a question ("yes, and don't ask again").
    const unasked = () => { if (s.guarded && questionOnScreen(this.observe(s))) throw new Error(QUESTION_STOPS); };
    const failed = plan ? "Plan mode could not be confirmed. The prompt was not sent; inspect the terminal before retrying."
      : "Could not leave Plan mode. The prompt was not sent; switch to Code in the terminal, or send for planning.";
    if (!strategy) throw new Error(failed);
    unasked();
    if ("command" in strategy) {
      const before = this.observe(s).lines;
      s.inputWasEdited = true;
      s.process.write(strategy.command);
      // Let the slash picker take the command, and check it is the command in the editor before Enter selects it.
      await this.settle(s, COMMAND_SETTLE_MS);
      if (s.provider.commandTyped && !s.provider.commandTyped(this.observe(s), strategy.command)) {
        throw new Error("The Plan command could not be confirmed in the native editor. Inspect the terminal before retrying.");
      }
      if (s.guarded) await this.confirmTyped(s, strategy.command, before, (screen) => Boolean(s.provider.commandTyped?.(screen, strategy.command)));
      s.process.write("\r");
      s.inputWasEdited = false;
      // The footer can redraw late: look again after a quiet moment instead of sending the command twice.
      let ok = await this.waitFor(s, arrived, 10_000);
      if (!ok) { await this.settle(s, 300); ok = await this.waitFor(s, arrived, 4000); }
      if (!ok) throw new Error(failed);
    } else if ("menu" in strategy) {
      // Each step is checked before the next: typed into the editor instead of the menu, its keys would be a prompt.
      for (const step of strategy.menu) {
        s.process.write(step.keys);
        if (!step.shows) continue;
        await this.settle(s, COMMAND_SETTLE_MS);
        if (!await this.waitFor(s, () => step.shows!(this.observe(s)), MENU_STEP_MS)) {
          if (s.status.lifecycle === "alive") s.process.write(strategy.close);
          throw new Error(failed);
        }
      }
      // A notice can stand in for the footer for a few seconds after the switch.
      if (!await this.waitFor(s, arrived, 10_000)) throw new Error(failed);
    } else {
      for (let attempt = 0; attempt < MODE_CYCLE_ATTEMPTS && !arrived(); attempt++) {
        unasked();
        const before = footer(this.observe(s));
        s.process.write(strategy.cycle);
        await this.waitFor(s, () => footer(this.observe(s)) !== before, 4000);
        await this.settle(s, COMMAND_SETTLE_MS);
        if (s.status.lifecycle !== "alive" || s.status.activity === "waiting-for-input") throw new Error(failed);
      }
      // Out of Plan in a safe mode, even if not the one it started in, is good enough to send.
      if (!arrived() && (plan || mode() === "plan" || unsafe(mode()))) {
        const current = mode();
        throw new Error(s.guarded && current !== UNKNOWN_MODE && unsafe(current) ? `The CLI is now in its "${current}" mode, which may skip its questions. The prompt was not sent; change the mode in the terminal.` : failed);
      }
    }
    await this.settle(s, COMMAND_SETTLE_MS);
    await this.flush(s);
    this.detect(s);
    if (!s.status.canSubmit) throw new Error(s.status.reason);
  }

  /** Polls the screen every 50 ms until `check` holds; false on timeout, exit, or a question the person must answer. */
  private async waitFor(s: Session, check: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      await sleep(50);
      await this.flush(s);
      this.detect(s);
      if (s.status.lifecycle !== "alive" || s.status.activity === "waiting-for-input") return false;
      if (check()) return true;
    } while (Date.now() < deadline);
    return false;
  }

  /** Waits until the CLI has written nothing for `quietMs` (counted from now and from its last output), at most `capMs`. */
  private async settle(s: Session, quietMs: number, capMs = 2000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < capMs) {
      await sleep(25);
      await this.flush(s);
      if (Date.now() - Math.max(start, s.lastOutputAt) >= quietMs) return;
    }
  }

  private flush(s: Session): Promise<void> {
    if (s.disposed) return Promise.reject(new Error("Session was closed."));
    return new Promise((resolve) => s.terminal.write("", resolve));
  }
  private owned(id: string, owner: WebContents): Session {
    const s = this.sessions.get(id);
    if (!s || s.owner !== owner) throw new Error("Unknown agent session.");
    return s;
  }
  private detect(s: Session): void {
    if (s.disposed || s.status.lifecycle === "exited" || s.status.lifecycle === "failed") return;
    let detection = this.withReport(s, s.provider.detect(this.observe(s)));
    let lifecycle: AgentSessionStatus["lifecycle"] = "alive";
    if (!s.settled && detection.canSubmit) {
      // The first prompt waits for a quiet, idle CLI at its real size: a paste that lands mid-redraw gets lost.
      const now = Date.now();
      const titleBusy = Boolean(s.provider.startupBusy?.(s.title)) && now - s.createdAt < TITLE_BUSY_LIMIT_MS;
      const wait = detection.activity !== "ready" || s.reportedState === "working" || titleBusy ? DETECT_EVERY_MS : Math.max(
        s.lastOutputAt + Math.max(s.provider.startupSettleMs ?? 0, FIRST_QUIET_MS) - now,
        s.resized ? 0 : s.createdAt + ATTACH_GRACE_MS - now);
      if (wait > 0) {
        clearTimeout(s.settleTimer);
        s.settleTimer = setTimeout(() => this.detect(s), wait);
        lifecycle = "starting";
        detection = { ...detection, canSubmit: false, rule: "startup", reason: "Waiting for the CLI to finish starting…" };
      } else {
        s.settled = true;
        const home = s.provider.mode?.(this.observe(s));
        s.homeMode = home && home !== "plan" ? home : undefined;
      }
    }
    if (detection.inputState === "empty") {
      s.emptyInput = inputLook(this.observe(s));
      // While a prompt is being pasted, the input still shows as empty until the CLI has drawn it.
      if (!s.sending) s.inputWasEdited = false;
    }
    let completed = s.status.completed;
    let started = s.status.started;
    // Startup work (a CLI may report "working" while it loads) is not a turn.
    if (detection.activity === "working" && s.settled && !s.working) {
      clearTimeout(s.reviewExpiry);
      s.working = true; started++; this.turns?.started(s.id);
    }
    if (detection.activity === "ready" && s.working) {
      if (!s.interrupted) completed++;
      s.working = false;
      this.finishReview(s);
      this.turns?.ended(s.id, s.interrupted ? "interrupted" : "completed");
    }
    if (s.working) {
      const asked = s.reported?.activity === "waiting-for-input" ? s.reported : undefined;
      const waits = detection.activity === "waiting-for-input";
      this.turns?.waiting(s.id, waits ? { kind: asked?.waiting ?? "question", ...(asked?.detail ? { detail: asked.detail } : {}) } : undefined);
      // Once each time the turn stops for the person: afterwards it is the only trace that it did.
      if (waits && !s.waitingNoted) this.feeds?.note(s.id, `Asked you: ${asked?.detail ?? (asked?.waiting === "permission" ? "permission for a tool" : "a question in the terminal")}`);
      s.waitingNoted = waits;
    } else s.waitingNoted = false;
    let confirmedDeliveries = s.status.confirmedDeliveries;
    if (s.unconfirmedEnter && !s.sending && lifecycle === "alive" && (detection.inputState === "empty" || s.submitted > s.submittedAtEnter)) {
      s.unconfirmedEnter = false; confirmedDeliveries++;
      this.feeds?.confirmed(s.id, s.unconfirmedPrompt);
    }
    const next: AgentSessionStatus = { ...detection, review: s.status.review, lifecycle, completed, started, confirmedDeliveries, observedAt: Date.now() };
    const previous = s.status;
    s.status = next;
    if (previous.activity !== next.activity || previous.canSubmit !== next.canSubmit || previous.lifecycle !== next.lifecycle || previous.rule !== next.rule
      || previous.completed !== completed || previous.started !== started || previous.confirmedDeliveries !== confirmedDeliveries
      || Boolean(previous.queuedPrompt) !== Boolean(next.queuedPrompt)) {
      this.emit(s, { type: "status", status: next });
      s.usageReader?.check(next.activity === "working");
      // A turn that waits for the person is still a turn: its record may grow as soon as they answer.
      s.feedReader?.check(s.working);
    }
    if (confirmedDeliveries !== previous.confirmedDeliveries) this.confirmReview(s);
  }
  private setUsage(s: Session, usage: AgentSessionUsage | null): void {
    if (s.disposed || JSON.stringify(usage) === JSON.stringify(s.usage ?? null)) return;
    s.usage = usage ?? undefined;
    this.emit(s, { type: "usage", usage });
  }
  /** One message from the CLI's lifecycle channel. */
  private report(s: Session, message: unknown): void {
    if (s.disposed || s.status.lifecycle === "exited" || s.status.lifecycle === "failed") return;
    // Anything the CLI reports can mean its record grew, and may say where that record is.
    s.feedReader?.message?.(message);
    s.feedReader?.check(s.working);
    const usage = s.provider.usage?.parse?.(message);
    if (usage) { this.setUsage(s, usage); return; }
    const report = s.provider.lifecycle?.parse(message);
    if (!report) return;
    if (report.submitted) s.submitted++;
    if (report.activity) s.reported = { activity: report.activity, detail: report.detail, waiting: report.waiting, tentative: report.tentative, at: Date.now() };
    // Look again once a question should be on screen, whether or not the CLI writes anything meanwhile.
    if (report.activity === "waiting-for-input") setTimeout(() => this.detect(s), QUESTION_DRAWN_MS + 50);
    this.detect(s);
    // After the status read, which starts the turn when this report is its first sign.
    if (report.tool && s.working) this.turns?.tool(s.id, report.tool);
  }

  /**
   * Activity from what the CLI reported, when it has; the screen still gives the input editor's state. A question on
   * screen wins over a report (trust and plan-approval dialogs, for example, send none).
   */
  private withReport(s: Session, screen: AgentDetection): AgentDetection {
    const reported = s.reported;
    if (!reported || screen.activity === "waiting-for-input") return screen;
    // A report something else could still overrule wins once the screen has shown it: a turn's spinner, its end.
    if (reported.tentative) {
      if (screen.activity !== reported.activity) return screen;
      reported.tentative = false;
    }
    const { activity, detail } = reported;
    // A question answered without the person (another hook approving a tool): the tool runs, and nothing reports it
    // until it ends. The screen decides until the next report.
    if (activity === "waiting-for-input" && screen.activity === "working" && Date.now() - reported.at >= QUESTION_DRAWN_MS) {
      s.reported = undefined;
      return screen;
    }
    const rule = `lifecycle.${activity}`;
    if (activity === "waiting-for-input") return { ...screen, activity, canSubmit: false, rule, reason: `${detail ? `${detail}. ` : ""}Answer the question in the terminal.` };
    // The screen agrees, or holds a queued prompt (which means a turn runs): its reasons say more.
    if (activity === screen.activity || screen.queuedPrompt) return screen;
    const empty = screen.inputState === "empty";
    if (screen.inputState === "unavailable") return { ...screen, activity, canSubmit: false, rule };
    if (activity === "working") return { ...screen, activity, canSubmit: empty, rule,
      reason: empty ? `${detail ? `${detail}. ` : ""}Submit using the CLI’s native queue or steering.` : "Clear the native draft or use the terminal input." };
    return { ...screen, activity, canSubmit: empty, rule, reason: empty ? "Ready for a prompt." : "A draft is already in the terminal. Send or clear it there first." };
  }

  private observe(s: Session): ScreenObservation {
    const buffer = s.terminal.buffer.active;
    const lines = Array.from({ length: s.terminal.rows }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "");
    const cursor = { lines, cursorLine: lines[buffer.cursorY] ?? "", cursorX: buffer.cursorX, cursorY: buffer.cursorY };
    return { ...cursor,
      cursorCellDim: Boolean(buffer.getLine(buffer.baseY + buffer.cursorY)?.getCell(buffer.cursorX)?.isDim()),
      // Deleting what was typed brings the CLI's hint back at once, with no empty row in between to notice.
      inputWasEdited: s.inputWasEdited && inputLook(cursor) !== s.emptyInput, bracketedPaste: s.terminal.modes.bracketedPasteMode, reportedState: s.reportedState, pasted: s.pasted };
  }
  private emitPending(s: Session): void {
    clearTimeout(s.dataTimer);
    s.dataTimer = undefined;
    if (!s.pendingData || s.disposed) return;
    const data = s.pendingData;
    s.pendingData = "";
    this.emit(s, { type: "data", data });
  }
  private emit(s: Session, event: { type: "data"; data: string } | { type: "status"; status: AgentSessionStatus } | { type: "turn"; turn: AgentTurn } | { type: "usage"; usage: AgentSessionUsage | null }
    | { type: "feed"; items: AgentFeedItem[]; dropped?: string[] }): void {
    const payload: AgentSessionEvent = { ...event, sessionId: s.id, sequence: ++s.sequence };
    if (!s.owner.isDestroyed()) s.owner.send(IPC.agentEvent, payload);
  }
}
