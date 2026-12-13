import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/headless";
import type { WebContents } from "electron";
import type { IPty } from "node-pty";
import { APP_NAME } from "../../shared/app-identity";
import type { ScreenObservation } from "../../shared/agent-screen";
import { DIMSUM_IPC } from "../../shared/dimsum";
import type { RecordingChoice, RecordingEvent, RecordingScene, RecordingSnapshot, RecordingState, RecordingStep } from "../../shared/recordings";
import { echoOnScreen, questionOnScreen, typedPrompt } from "../agent-delivery-rules";
import { readCliOutput } from "../cli-output";
import { endProcessTree } from "../processes";
import { isProtocolInput, pasteChunks } from "../providers/cli-screen";
import { spawnTerminal } from "../pty-manager";
import { FRAME_LIMIT, screenOf, type Frame, type Label, type Subject } from "./recording";

/** Why a scene can't be used, for the person and for whoever builds the package. */
export class RecordingProblem extends Error {}
/** The person stopped it, or the window that showed it is gone. */
class Stopped extends Error { constructor() { super("The recording was stopped."); } }

export const TERMINAL = { cols: 120, rows: 40 };
/** How long the window has to show the recording before anything starts. */
const SHOWN_MS = 15_000;
/** How long what DimSum typed may take to show. */
const ECHO_MS = 3_000;
/** At most this much of the terminal's output waits to be drawn. */
const BACKLOG_BYTES = 4 * 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Keys that move around in a question without answering it: arrows, Tab, Page Up and Page Down. */
// eslint-disable-next-line no-control-regex
const MOVES = /^(?:\x1b(?:\[|O)[ABCDHFZ]|\x1b\[[1-8]~|\t)+$/;

/** An answer the person can choose, and what it says about the screen. Without `shows`, nothing is noted. */
export interface Choice extends RecordingChoice { shows?: string }

/** What records one package: where its program is, and how to find out that it still is there. */
export interface RecorderOptions {
  folder: string;
  title: string;
  program: string;
  /** Throws when the program isn't the one the person allowed any more. */
  confirmProgram: () => void;
  /** Called before every Enter, with what it sends. Throws when that was sent too often (`InternalAiService`). */
  admit: (text: string) => void;
  scenes: { id: string; label: string }[];
  owner: WebContents;
  onProgress: (text: string) => void;
}

/** What a scene gave. */
export interface SceneResult { cols: number; frames: Frame[]; labels: Label[]; text?: string; fact?: string; problem?: string }

/**
 * One recording, from the first scene to the last: it plays fixed steps in the real program, in a terminal the person
 * watches, and keeps every state of the screen. It never asks the package's logic anything. It never answers the program
 * either: whenever something may be a question, the person says what it is and answers it. The steps of each scene belong
 * to the kind; every rule about typing is here.
 */
export class Recorder {
  readonly id = randomUUID();
  private state: RecordingState;
  private stopped = false;
  private readonly stopping = new Set<(reason: Error) => void>();
  private shown?: () => void;
  private scene?: Scene;
  private pending?: { kind: "ask"; ask: number; choices: readonly Choice[]; resolve: (choice: Choice) => void } | { kind: "answer"; resolve: () => void };
  private asks = 0;
  /** Screens the person called an empty prompt in this recording. The very same screen isn't asked about again. */
  private readonly confirmed = new Set<string>();

  constructor(private readonly options: RecorderOptions) {
    this.state = { id: this.id, folder: options.folder, title: options.title, scenes: options.scenes.map((scene) => ({ ...scene, state: "waiting" })), step: { kind: "working", text: "Starting…" }, terminal: 0 };
  }

  get owner(): WebContents { return this.options.owner; }

  /**
   * Plays every scene. `keep` gets each one that was played to its end, with or
   * without a problem, and says what went wrong in keeping it. They share one folder,
   * which is empty when each starts, so that a CLI that asks whether to trust it asks once.
   */
  async run(play: (scene: Scene, id: string) => Promise<void>, keep: (id: string, result: SceneResult, places: Places) => Promise<string | undefined>): Promise<void> {
    const failed: string[] = [];
    let places: Places | undefined;
    try {
      await this.unlessStopped(new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("No window showed the recording, so nothing was started.")), SHOWN_MS);
        this.shown = () => { clearTimeout(timer); resolve(); };
        this.send({ kind: "state", state: this.state });
      }));
      places = await newPlaces();
      for (const { id, label } of this.options.scenes) {
        this.mark(id, { state: "recording" });
        this.options.onProgress(`${label}…`);
        for (const name of await readdir(places.work)) await rm(path.join(places.work, name), { recursive: true, force: true });
        const scene = this.scene = new Scene(this, this.options, places);
        let problem: string | undefined;
        try { await play(scene, id); }
        catch (error) {
          if (!(error instanceof RecordingProblem)) throw error;
          problem = error.message;
        } finally {
          await scene.quit();
          this.scene = undefined;
        }
        problem = await keep(id, { cols: scene.cols, frames: scene.frames, labels: scene.labels, text: scene.text, fact: scene.fact, ...(problem ? { problem } : {}) }, places) ?? problem;
        this.mark(id, problem ? { state: "failed", problem } : { state: "recorded" });
        this.options.onProgress(problem ? `  not recorded: ${problem}` : "  recorded");
        if (problem) failed.push(label);
      }
      this.step({ kind: "ended", text: failed.length ? `${failed.length} of ${this.options.scenes.length} couldn't be recorded.` : "Everything was recorded.", ...(failed.length ? { failed: true as const } : {}) });
    } catch (error) {
      this.state = { ...this.state, scenes: this.state.scenes.map((scene) => scene.state === "recording" ? { ...scene, state: "waiting" } : scene) };
      this.step({ kind: "ended", text: error instanceof Error ? error.message : String(error), failed: true });
      throw error;
    } finally {
      this.stopped = true;
      this.pending = undefined;
      if (places) await rm(places.root, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  }

  // What the window asks for --------------------------------------------------------------------------------------------

  /** The window shows it now, so it may start. */
  watch(): void { this.shown?.(); }

  async attach(): Promise<RecordingSnapshot> {
    return await this.scene?.snapshot(this.state.terminal) ?? { terminal: this.state.terminal, sequence: 0, screen: "", ...TERMINAL };
  }

  /** What the person typed. Only while it is their turn: anything else would end up in what DimSum records. */
  input(data: string): void {
    if (this.pending?.kind === "answer" && !isProtocolInput(data)) this.scene?.answered(data);
  }

  proceed(): void { if (this.pending?.kind === "answer") this.settlePending()?.(); }

  answer(ask: number, id: string): void {
    const pending = this.pending;
    if (pending?.kind !== "ask" || pending.ask !== ask) return;
    const choice = pending.choices.find((item) => item.id === id);
    if (!choice) return;
    this.pending = undefined;
    pending.resolve(choice);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.pending = undefined;
    for (const reject of [...this.stopping]) reject(new Stopped());
  }

  // What a scene asks for ----------------------------------------------------------------------------------------------

  ask(text: string, choices: readonly Choice[], screen: { data: string; cols: number; rows: number }): Promise<Choice> {
    const ask = ++this.asks;
    this.options.onProgress(`  waiting for the person: ${text}`);
    return this.unlessStopped(new Promise<Choice>((resolve) => {
      this.pending = { kind: "ask", ask, choices, resolve };
      this.step({ kind: "ask", ask, text, choices: choices.map(({ id, label }) => ({ id, label })), screen });
    }));
  }

  personsTurn(text: string): Promise<void> {
    this.options.onProgress("  waiting for the person to answer in the terminal");
    return this.unlessStopped(new Promise<void>((resolve) => {
      this.pending = { kind: "answer", resolve };
      this.step({ kind: "answer", text });
    }));
  }

  private settlePending(): (() => void) | undefined {
    const pending = this.pending;
    if (pending?.kind !== "answer") return undefined;
    this.pending = undefined;
    return pending.resolve;
  }

  /** Waits for `work`, unless the recording is stopped meanwhile. */
  async unlessStopped<T>(work: Promise<T>): Promise<T> {
    if (this.stopped) throw new Stopped();
    let stop!: (reason: Error) => void;
    const stopped = new Promise<never>((_resolve, reject) => { stop = reject; });
    this.stopping.add(stop);
    try { return await Promise.race([work, stopped]); }
    finally { this.stopping.delete(stop); }
  }

  isConfirmed(screen: string): boolean { return this.confirmed.has(screen); }
  confirm(screen: string): void { this.confirmed.add(screen); }

  started(command: string): void {
    this.state = { ...this.state, terminal: this.state.terminal + 1, command };
    this.send({ kind: "state", state: this.state });
  }

  step(step: RecordingStep): void {
    this.state = { ...this.state, step };
    this.send({ kind: "state", state: this.state });
  }

  data(sequence: number, data: string): void { this.send({ kind: "data", id: this.id, terminal: this.state.terminal, sequence, data }); }

  private mark(id: string, change: Partial<RecordingScene>): void {
    this.state = { ...this.state, scenes: this.state.scenes.map((scene) => scene.id === id ? { ...scene, ...change } : scene) };
    this.send({ kind: "state", state: this.state });
  }

  private send(event: RecordingEvent): void {
    if (!this.options.owner.isDestroyed()) this.options.owner.send(DIMSUM_IPC.recordingEvent, event);
  }
}

/** One program started in the recorder's terminal. */
interface Running { pty?: IPty; terminal: Terminal; serialize: SerializeAddon; started: number; exited?: number; sequence: number; lastOutput: number; backlog: number; title: string; reported?: string; disposed: boolean }

/** The new folders of one recording: where the program runs, and one it may read attachments from. */
export interface Places { root: string; work: string; attachments: string }
async function newPlaces(): Promise<Places> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "dimsum-recording-")));
  const places = { root, work: path.join(root, "folder"), attachments: path.join(root, "attachments") };
  await mkdir(places.work);
  await mkdir(places.attachments);
  return places;
}

/** One scene: an empty folder, the program started in it, and what its screen showed. */
export class Scene {
  readonly frames: Frame[] = [];
  readonly labels: Label[] = [];
  text?: string;
  fact?: string;
  /** The widest terminal the scene used. */
  cols = TERMINAL.cols;
  private running?: Running;
  private edited = false;
  private pasted?: string;
  /** Off from the moment the person answers until they are done: what they type may be a code or a password. */
  private capturing = true;
  private full = false;
  /** What the person said last about a frozen screen, while that may be a question they are about to answer. */
  private question?: Label;
  /** Words DimSum's own check found on a screen that the person says asks nothing. */
  private cleared?: string;

  constructor(private readonly recorder: Recorder, private readonly options: RecorderOptions, readonly places: Places) {}

  /** Starts the program in the scene's folder, in place of the one before. */
  async start(args: readonly string[], size = TERMINAL): Promise<void> {
    await this.quit();
    await this.recorder.unlessStopped(Promise.resolve());
    this.options.confirmProgram();
    this.cols = size.cols;
    const running = this.open(size);
    this.recorder.started([path.basename(this.options.program), ...args].join(" "));
    this.say("Waiting for the program to start…");
    const pty = running.pty = spawnTerminal(this.options.program, [...args], this.places.work, size.cols, size.rows);
    // The headless terminal answers the program's own queries, as in a session.
    running.terminal.onData((data) => { if (!running.disposed && running.exited === undefined) pty.write(data); });
    running.terminal.onTitleChange((title) => { running.title = title; });
    running.terminal.parser.registerOscHandler(7501, (data) => { running.reported = data.slice(0, 200); return true; });
    pty.onData((data) => {
      if (running.disposed) return;
      running.lastOutput = Date.now();
      running.backlog += Buffer.byteLength(data);
      if (running.backlog > BACKLOG_BYTES) pty.pause();
      running.terminal.write(data, () => {
        running.backlog -= Buffer.byteLength(data);
        if (running.disposed) return;
        if (running.backlog < BACKLOG_BYTES / 4) pty.resume();
        this.capture();
        this.recorder.data(++running.sequence, data);
      });
    });
    pty.onExit(({ exitCode }) => { running.exited = exitCode; });
  }

  /** Runs a command that prints something and ends, and shows it. */
  async print(args: readonly string[]): Promise<string> {
    await this.quit();
    await this.recorder.unlessStopped(Promise.resolve());
    this.options.confirmProgram();
    this.open(TERMINAL);
    const command = [path.basename(this.options.program), ...args].join(" ");
    this.recorder.started(command);
    this.say(`Running ${command}…`);
    let output: string;
    try { output = await this.recorder.unlessStopped(readCliOutput(this.options.program, { args: [...args] })); }
    catch (error) {
      if (error instanceof Stopped) throw error;
      throw new RecordingProblem(`${command} gave no output: ${error instanceof Error ? error.message : String(error)}`);
    }
    const running = this.running!;
    const shown = `$ ${command}\r\n${output.slice(0, 64 * 1024).replace(/\r?\n/g, "\r\n")}`;
    running.terminal.write(shown);
    this.recorder.data(++running.sequence, shown);
    if (!output.trim()) throw new RecordingProblem(`${command} printed nothing.`);
    return output;
  }

  say(text: string): void { this.recorder.step({ kind: "working", text }); }

  /** The last frame there is. */
  get last(): number { return this.frames.length - 1; }

  /** Waits until there is something on the screen and the program has drawn nothing for `quiet` ms, at most `cap` ms. Throws once it has ended. */
  async settle(quiet: number, cap: number): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < cap) {
      await this.pause(50);
      if (this.screen().lines.some((line) => line.trim()) && Date.now() - Math.max(start, this.alive().lastOutput) >= quiet) return;
    }
  }

  async pause(ms: number): Promise<void> {
    await this.recorder.unlessStopped(sleep(ms));
    await this.flush();
    this.alive();
  }

  /** The words of DimSum's own question check (H3) on the screen now, unless the person said that it asks nothing. */
  asking(typed?: ReadonlySet<number>): string | undefined {
    const found = questionOnScreen(this.screen(), typed);
    return found === this.cleared ? undefined : found;
  }

  /** Notes what the newest frame shows. DimSum says so itself only about what it has just typed. */
  label(shows: string, more: Partial<Label> = {}, by: Label["by"] = "dimsum"): void {
    this.labels.push({ frame: this.last, shows, by, ...more });
  }

  /**
   * Freezes the screen and has the person say what it shows. That is noted about the frozen frame, whatever the program
   * draws meanwhile.
   */
  async ask(text: string, choices: readonly Choice[], before?: number): Promise<Choice> {
    await this.flush();
    const running = this.alive();
    const frame = this.last;
    const found = questionOnScreen(this.screen());
    const key = this.key();
    const choice = await this.recorder.ask(text, choices, { data: running.serialize.serialize({ scrollback: 0 }), cols: running.terminal.cols, rows: running.terminal.rows });
    this.say("Recording…");
    this.question = undefined;
    if (choice.shows === undefined) return choice;
    this.question = { frame, shows: choice.shows, by: "person", ...(before === undefined ? {} : { before }) };
    this.labels.push(this.question);
    if (choice.shows === "ready") {
      // Whatever the person typed before is answered: this editor is empty.
      this.edited = false;
      for (const item of this.frames.slice(frame)) item.edited = false;
      this.cleared = found;
      this.recorder.confirm(key);
    }
    return choice;
  }

  /** Whether the person already called this very screen an empty prompt. Then it is noted as that again. */
  async alreadyConfirmed(): Promise<boolean> {
    await this.flush();
    if (!this.recorder.isConfirmed(this.key())) return false;
    this.cleared = questionOnScreen(this.screen());
    this.label("ready", {}, "person");
    return true;
  }

  /** The person's turn: what they type goes to the program until they press Continue, and isn't recorded. */
  async personAnswers(text: string): Promise<void> {
    try { await this.recorder.personsTurn(text); }
    finally { this.question = undefined; this.capturing = true; }
    this.capture();
    this.say("Recording…");
  }

  /** What the person types while it is their turn. */
  answered(data: string): void {
    const { pty, exited } = this.running ?? {};
    if (!pty || exited !== undefined) return;
    if (!MOVES.test(data)) {
      if (this.question && this.question.until === undefined) this.question.until = this.last;
      this.capturing = false;
    }
    pty.write(data);
  }

  /** A key by the bytes it sends. Never one that could answer a question: the screen is looked at first. */
  async press(key: string): Promise<void> {
    await this.unasked();
    this.alive().pty!.write(key);
  }

  /** Types text as the person would, without Enter. */
  async type(text: string): Promise<void> {
    await this.unasked();
    this.edited = true;
    this.alive().pty!.write(text);
  }

  /** Pastes text as DimSum does for a prompt, without Enter. As in a session (H2), never into a program that would take the line breaks in it for Enter. */
  async paste(text: string): Promise<void> {
    const chunks = pasteChunks(typedPrompt(text));
    await this.unasked();
    if (!this.alive().terminal.modes.bracketedPasteMode) throw new RecordingProblem(`The program doesn't turn on bracketed paste, so a line break in a pasted text could send it. ${APP_NAME} sends no prompts to such a program, and pasted nothing.`);
    this.edited = true;
    for (const chunk of chunks) this.alive().pty!.write(chunk);
    this.pasted = text;
  }

  /** Waits until what was just typed or pasted shows near the cursor (H4), and says which rows show it. */
  async drawn(text: string, before: readonly string[], marker?: string): Promise<ReadonlySet<number>> {
    const deadline = Date.now() + ECHO_MS;
    for (;;) {
      await this.pause(100);
      const echo = echoOnScreen(this.screen(), text, before, marker);
      if (echo) return echo;
      if (Date.now() >= deadline) throw new RecordingProblem("What was typed doesn't show near the cursor, so Enter would not be pressed in a session. If the program shows a marker in its place, name it as input.pasteMarker.");
    }
  }

  /**
   * Presses Enter on what was just typed or pasted, by the rules a session has (H3, H4): the text shows near the cursor,
   * and nothing around it asks a question. If something may, the person says whether it does. Each Enter counts as an AI
   * request of the app's, and is refused like one when the same text was sent too often.
   */
  async enter(text: string, before: readonly string[], marker?: string): Promise<void> {
    const deadline = Date.now() + ECHO_MS;
    for (;;) {
      const question = this.asking(await this.drawn(text, before, marker));
      if (question === undefined) break;
      if (Date.now() >= deadline) await this.clear(question);
    }
    try { this.options.admit(text); }
    catch (error) { throw new RecordingProblem(error instanceof Error ? error.message : String(error)); }
    // Right after that look, so that nothing was drawn in between.
    this.alive().pty!.write("\r");
    this.edited = false;
    this.pasted = undefined;
  }

  /** Ends the program as closing its session does. */
  async quit(): Promise<void> {
    const running = this.running;
    if (!running) return;
    this.running = undefined;
    running.disposed = true;
    const { pty } = running;
    if (pty && running.exited === undefined) await endProcessTree(pty.pid, () => pty.kill());
    running.terminal.dispose();
    this.edited = false;
    this.pasted = undefined;
    this.cleared = undefined;
  }

  async snapshot(terminal: number): Promise<RecordingSnapshot | undefined> {
    const running = this.running;
    if (!running) return undefined;
    await new Promise<void>((resolve) => running.terminal.write("", resolve));
    return { terminal, sequence: running.sequence, screen: running.serialize.serialize(), cols: running.terminal.cols, rows: running.terminal.rows };
  }

  /** H3 before DimSum types anything. */
  private async unasked(): Promise<void> {
    for (;;) {
      await this.flush();
      this.alive();
      const question = this.asking();
      if (question === undefined) return;
      await this.clear(question);
    }
  }

  /** DimSum's check sees a question that came up while it was typing: the person says whether it is one. */
  private async clear(question: string): Promise<void> {
    const { id } = await this.ask(`Is the program asking something? ${APP_NAME} noticed the words "${question.slice(0, 80)}".`, [{ id: "no", label: "No, it asks nothing" }, { id: "yes", label: "Yes, it asks something", shows: "question" }]);
    if (id === "yes") throw new RecordingProblem(`The program asked something while ${APP_NAME} was typing, so it stopped there.`);
    this.cleared = question;
  }

  private open(size: { cols: number; rows: number }): Running {
    const terminal = new Terminal({ ...size, scrollback: 2000, allowProposedApi: true });
    const serialize = new SerializeAddon();
    terminal.loadAddon(serialize);
    const now = Date.now();
    return this.running = { terminal, serialize, started: now, sequence: 0, lastOutput: now, backlog: 0, title: "", disposed: false };
  }

  private alive(): Running {
    const { running } = this;
    if (!running) throw new Error("The program isn't running.");
    if (this.full) throw new RecordingProblem("The program drew its screen too many times to record.");
    if (running.exited !== undefined) throw new RecordingProblem(`The program ended by itself (exit status ${running.exited}).`);
    return running;
  }

  private async flush(): Promise<void> {
    const running = this.alive();
    await this.recorder.unlessStopped(new Promise<void>((resolve) => running.terminal.write("", resolve)));
    this.capture();
  }

  private look(): Frame {
    const { terminal, started, title, reported } = this.running!;
    const buffer = terminal.buffer.active;
    return {
      at: Date.now() - started, title, ...(reported === undefined ? {} : { reported }),
      lines: Array.from({ length: terminal.rows }, (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? ""),
      cursorX: buffer.cursorX, cursorY: buffer.cursorY, dim: Boolean(buffer.getLine(buffer.baseY + buffer.cursorY)?.getCell(buffer.cursorX)?.isDim()),
      bracketedPaste: terminal.modes.bracketedPasteMode, edited: this.edited, ...(this.pasted === undefined ? {} : { pasted: this.pasted }),
    };
  }

  screen(): ScreenObservation { return screenOf(this.look()); }

  /** Keeps the screen as it is now, unless nothing is different. */
  private capture(): void {
    if (!this.capturing || !this.running?.pty) return;
    const frame = this.look();
    const last = this.frames.at(-1);
    if (last && JSON.stringify({ ...last, at: 0 }) === JSON.stringify({ ...frame, at: 0 })) return;
    // Told by the next step (`alive`): this runs whenever the program draws.
    if (this.frames.length >= FRAME_LIMIT) this.full = true;
    else this.frames.push(frame);
  }

  /** This very screen. */
  private key(): string {
    const { lines, cursorX, cursorY } = this.look();
    return JSON.stringify([lines, cursorX, cursorY]);
  }
}

/** The recordings' subject, compared as a whole. */
export const sameSubject = (a: Subject, b: Subject) => a.program === b.program && a.version === b.version && JSON.stringify(a.setup) === JSON.stringify(b.setup);
