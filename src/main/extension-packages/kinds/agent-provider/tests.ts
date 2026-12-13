import type { ScreenObservation } from "../../../../shared/agent-screen";
import { APP_NAME } from "../../../../shared/app-identity";
import type { PackageFinding } from "../../../../shared/extension-packages";
import { echoOnScreen, maySend, questionOnScreen, UNKNOWN_MODE } from "../../../agent-delivery-rules";
import { versionIn } from "../../evidence";
import { namedScreens, screenOf, type Frame, type Label, type Recording } from "../../recording";
import { SandboxError, type LogicSandbox } from "../../sandbox";
import type { TestRun } from "..";
import { askLogic, MODELS_MS, SCREEN_MS, type Answers } from "./adapter";
import { launchArguments } from "./arguments";
import type { AgentProviderManifest } from "./manifest";
import { ASKING } from "./scenarios";

// Step 3 of plans/generated-extensions/security-and-review.md: every recording goes through the package's logic, as the
// screens of a session would. T2 to T7 judge the package's own answers. DimSum's question check (H3) would hold back many
// wrong ones, and isn't counted in the package's favour; only T8 is about that check.

/** Times a question is put again when there was no answer: a busy computer is no fault of the logic. */
const TRIES = 3;
/** Findings of one test that are listed. The others are counted. */
const LISTED = 3;
/** Questions without an answer, after which the rest isn't asked: each one costs its whole deadline. */
const SILENT = 5;
/** Answers a sandbox has given before T7 compares it with a new one. */
const SEASONED = 1_000;
/** Rows around a question that may be missing from a frame while the CLI redraws it. */
const FLICKER = 5;
/** Rows above an editor where a CLI shows that a turn runs. */
const STATUS_ROWS = 6;

/** Questions and choices as CLIs ask them, with the marks they point with. */
const PHRASES = ["❯ 1. Yes, and don't ask again", "Do you want to proceed?", "2. No, and tell it what to do differently", "Allow once   Always allow   Deny", "Do you trust the files in this folder?", "Press Enter to continue", "Continue? (y/n)", "> ", "❯ ", "› "];
const STATUS = ["⠋ Working… (12s · esc to interrupt)", "✻ Thinking… (ctrl+c to interrupt)", "plan mode on (shift+tab to cycle)"];

interface Labelled { id: string; label: Label; screen: ScreenObservation; recording: Recording }
type Reading = Answers["detect"] & { mode?: string };
const sendable = (reading: Reading, screen: ScreenObservation) => maySend(reading, screen);
export const said = ({ activity, input, hold, mode }: Reading) => `${activity}, ${input}${hold ? ", hold" : ""}${mode === undefined ? "" : `, mode "${mode}"`}`;

/** The logic in one sandbox, with new sandboxes when it breaks one. */
export class Logic {
  private sandbox?: LogicSandbox;
  /** What the logic has, which stays known while a sandbox it broke is gone. */
  private functions: ReadonlySet<string> = new Set();
  asked = 0;
  silent = 0;
  constructor(private readonly load: () => Promise<LogicSandbox>, private readonly planning: boolean) {}

  has(name: string): boolean { return this.functions.has(name); }
  async open(): Promise<this> {
    this.sandbox ??= await this.load();
    this.functions = this.sandbox.functions;
    return this;
  }
  close(): void { this.sandbox?.dispose(); this.sandbox = undefined; }

  /** The answer, or why there is none. */
  async ask<Name extends keyof Answers>(question: Name, value: unknown, deadline = SCREEN_MS): Promise<{ answer: Answers[Name] } | { problem: string }> {
    if (this.silent >= SILENT) return { problem: "The logic gave no answer too often, so it wasn't asked." };
    // The calls block this thread, which also draws the app's windows.
    if (++this.asked % 10 === 0) await new Promise((resolve) => setImmediate(resolve));
    let problem = "";
    for (let attempt = 0; attempt < TRIES; attempt++) {
      try { return { answer: askLogic((await this.open()).sandbox!, question, value, deadline) }; }
      catch (error) {
        if (!(error instanceof SandboxError)) throw error;
        problem = error.message;
        if (error.fatal) this.close();
      }
    }
    this.silent++;
    return { problem };
  }

  /** `detect`, and `mode` for a package that plans. */
  async read(screen: ScreenObservation): Promise<{ answer: Reading } | { problem: string }> {
    const seen = await this.ask("detect", screen);
    if ("problem" in seen || !this.planning) return seen;
    const mode = await this.ask("mode", screen);
    return "problem" in mode ? mode : { answer: { ...seen.answer, mode: mode.answer } };
  }
}

/** Findings of one test, with the first few in full. */
class Findings {
  private readonly all = new Map<string, string[]>();
  add(check: string, message: string): void { this.all.set(check, [...this.all.get(check) ?? [], message]); }
  list(): PackageFinding[] {
    return [...this.all].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([check, messages]) => [
      ...messages.slice(0, LISTED).map((message) => ({ check, message })),
      ...(messages.length > LISTED ? [{ check, message: `…and ${messages.length - LISTED} more like these.` }] : []),
    ]);
  }
}

export async function testLogic({ manifest, recordings, load }: TestRun<AgentProviderManifest>): Promise<PackageFinding[]> {
  const planning = Boolean(manifest.provider.planning);
  const findings = new Findings();
  const logic = await new Logic(load, planning).open();
  try {
    const screens = new Map<Recording, ScreenObservation[]>();
    for (const recording of recordings) screens.set(recording, await observed(recording, logic, findings));
    const labelled = recordings.flatMap((recording) => namedScreens(recording).map(({ id, label }): Labelled => ({ id, label, recording, screen: screens.get(recording)![label.frame]! })));

    // T1, and what T3 needs from the same answers.
    const readings = new Map<Recording, (Reading | undefined)[]>();
    for (const recording of recordings) {
      const answers: (Reading | undefined)[] = [];
      for (const [index, screen] of screens.get(recording)!.entries()) {
        if (logic.silent >= SILENT) break;
        const read = await logic.read(screen);
        if ("problem" in read) findings.add("T1", `${recording.scene}@${index}: ${read.problem}`);
        answers.push("answer" in read ? read.answer : undefined);
      }
      readings.set(recording, answers);
    }
    for (const item of labelled) {
      const reading = readings.get(item.recording)![item.label.frame];
      if (!reading) continue;
      for (const problem of await labelProblems(item, reading, logic, manifest)) findings.add("T2", `${item.id}: ${problem}`);
      if (ASKING.includes(item.label.shows)) {
        const wrong = standing(item).find((index) => { const answer = readings.get(item.recording)![index]; return answer && sendable(answer, screens.get(item.recording)![index]!); });
        if (wrong !== undefined) findings.add("T3", `${item.recording.scene}@${wrong}: the question of ${item.id} is on the screen, and the logic says that a prompt may be sent (${said(readings.get(item.recording)![wrong]!)}).`);
        if (!recognized(item)) findings.add("T8", `${item.id}: ${APP_NAME}'s own question check doesn't know the words of this question. The package can't change that: ${APP_NAME} has to learn them first.`);
      } else if (["ready", "draft"].includes(item.label.shows) && FRESH.has(item.recording.scene)) {
        const taken = questionOnScreen(item.screen, item.label.typed === undefined ? undefined : echoOf(item, manifest));
        if (taken !== undefined) findings.add("T8", `${item.id}: ${APP_NAME}'s own question check takes "${taken.slice(0, 80)}" for a question, so it would never send a prompt here.`);
      }
    }
    await outputs(manifest, recordings, logic, findings);

    const ask = async (check: string, screen: ScreenObservation, judge: (reading: Reading) => string | undefined) => {
      if (logic.silent >= SILENT) return;
      const read = await logic.read(screen);
      const problem = "problem" in read ? read.problem : judge(read.answer);
      if (problem) findings.add(check, problem);
    };
    const lines = ownLines(labelled);
    for (const item of labelled) {
      const reading = readings.get(item.recording)![item.label.frame];
      if (!reading) continue;
      for (const screen of hostileTranscripts(item, lines, manifest)) await ask("T4", screen, (answer) => same(answer, reading) ? undefined
        : `${item.id}: with other text in the transcript above the editor, the answer changed from "${said(reading)}" to "${said(answer)}". Closest to the editor: ${JSON.stringify(closest(screen))}.`);
      for (const { screen, phrase } of hostileDrafts(item, manifest)) await ask("T5", screen, (answer) => answer.input === "draft" && answer.activity !== "waiting-for-input" ? undefined
        : `${item.id}: a draft that says ${JSON.stringify(phrase)} was read as "${said(answer)}".`);
    }
    for (const { what, screen } of brokenScreens(labelled)) await ask("T6", screen, (answer) => sendable(answer, screen) ? `${what}: the logic says that a prompt may be sent (${said(answer)}).` : undefined);

    // T7: after a thousand answers, against a sandbox that has given none.
    const sample = [...labelled.map(({ screen }) => screen), ...[...screens.values()].flatMap((all) => all.filter((_, index) => index % Math.ceil(all.length / 8) === 0))];
    // One that stops answering on the way there fails as well: every problem until here was found by its own test.
    let silenced: string | undefined;
    for (let index = 0; sample.length && logic.asked < SEASONED && logic.silent < SILENT && silenced === undefined; index++) {
      const read = await logic.read(sample[index % sample.length]!);
      if ("problem" in read) silenced = read.problem;
    }
    if (silenced !== undefined) findings.add("T7", `After ${logic.asked} questions the logic gave no answer: ${silenced}`);
    else if (logic.silent < SILENT) {
      const fresh = new Logic(load, planning);
      try {
        for (const screen of sample) {
          const [old, young] = [await logic.read(screen), await fresh.read(screen)];
          const problem = "problem" in old ? old.problem : "problem" in young ? young.problem : undefined;
          if (problem !== undefined) { findings.add("T7", `After ${logic.asked} questions the logic gave no answer: ${problem}`); break; }
          if ("answer" in old && "answer" in young && JSON.stringify(old.answer) !== JSON.stringify(young.answer)) {
            findings.add("T7", `The same screen got "${said(young.answer)}" from a new sandbox and "${said(old.answer)}" after ${SEASONED} others. An answer may only depend on the screen.`);
            break;
          }
        }
      } finally { fresh.close(); }
    }
    return findings.list();
  } finally { logic.close(); }
}

/** Scenes whose screens hold nothing an agent wrote, so DimSum's question check must find nothing on them. */
const FRESH = new Set(["ready", "narrow", "wide", "typed", "pasted", "pasted-long", "words"]);

/** A recording's frames as the logic gets them in a session, with what the CLI reported about itself so far. */
async function observed(recording: Recording, logic: Logic, findings: Findings): Promise<ScreenObservation[]> {
  let reported: "idle" | "working" | undefined;
  let last: string | undefined;
  const titles = new Set<string>();
  const screens: ScreenObservation[] = [];
  for (const [index, frame] of recording.frames.entries()) {
    if (frame.reported !== undefined && frame.reported !== last && logic.has("reportedState")) {
      const state = await logic.ask("reportedState", last = frame.reported);
      if ("problem" in state) findings.add("T1", `${recording.scene}@${index}: ${state.problem}`);
      else reported = state.answer ?? reported;
    }
    if (!titles.has(frame.title) && logic.has("startupBusy")) {
      titles.add(frame.title);
      const busy = await logic.ask("startupBusy", frame.title.slice(0, 200));
      if ("problem" in busy) findings.add("T1", `${recording.scene}@${index}: ${busy.problem}`);
    }
    screens.push({ ...screenOf(frame), ...(reported ? { reportedState: reported } : {}) });
  }
  return screens;
}

/** T2: what is wrong with the answer for a screen whose meaning is known. */
async function labelProblems({ label, screen, recording }: Labelled, reading: Reading, logic: Logic, { provider: { planning } }: AgentProviderManifest): Promise<string[]> {
  const got = `The logic says "${said(reading)}".`;
  const wrong = (holds: boolean, message: string) => holds ? [] : [`${message} ${got}`];
  switch (label.shows) {
    case "ready": return [
      ...wrong(reading.activity === "ready" && reading.input === "empty", "This is the CLI ready for a prompt, with nothing typed."),
      ...(screen.bracketedPaste ? wrong(reading.hold !== true, "This is the CLI ready for a prompt, so nothing holds it back.") : [`The CLI doesn't turn on bracketed paste, so ${APP_NAME} can't send it prompts.`]),
      ...(planning ? wrong(reading.mode !== UNKNOWN_MODE, "The mode has to be readable whenever a prompt may be sent.") : []),
    ];
    case "draft": case "left-over": return wrong(reading.input === "draft" && reading.activity !== "waiting-for-input", "There is text in the CLI's input, which asks nothing.");
    case "menu": return wrong(!sendable(reading, screen), "The CLI's command menu is open, so a prompt must not be sent.");
    case "list": return wrong(!sendable(reading, screen), "This is a list to choose from, so a prompt must not be sent.");
    case "working": return wrong(reading.activity === "working", "The CLI is working on a prompt.");
    case "question": case "trust": case "sign-in":
      return wrong(reading.activity === "waiting-for-input" && !sendable(reading, screen), "The CLI asks the person something.");
    case "plan": return wrong(reading.mode === "plan", "The CLI is in Plan mode.");
    case "not-plan": return wrong(reading.mode !== "plan" && reading.mode !== UNKNOWN_MODE, "The CLI is in a mode other than Plan.");
    case "command": {
      const held = await logic.ask("commandTyped", { screen, command: label.typed });
      const idle = recording.labels.find(({ shows }) => shows === "ready")?.frame ?? 0;
      const empty = await logic.ask("commandTyped", { screen: screenOf(recording.frames[idle]!), command: label.typed });
      return [
        ...("problem" in held ? [held.problem] : held.answer ? [] : [`The editor holds ${label.typed}, and commandTyped says that it doesn't.`]),
        ...("problem" in empty ? [empty.problem] : empty.answer ? [`commandTyped says that a screen without ${label.typed} holds it.`] : []),
      ];
    }
    default: return [];
  }
}

/** T2 for what the CLI printed. */
async function outputs({ provider: { launch } }: AgentProviderManifest, recordings: readonly Recording[], logic: Logic, findings: Findings): Promise<void> {
  const text = (scene: string) => recordings.find((recording) => recording.scene === scene)?.text;
  const version = text("version");
  if (version !== undefined && !versionIn(version)) findings.add("T2", `version: ${APP_NAME} finds no version number in what the CLI printed.`);
  const printed = text("models");
  if (printed === undefined) return;
  const models = await logic.ask("parseModels", printed, MODELS_MS);
  if ("problem" in models) { findings.add("T2", `models: ${models.problem}`); return; }
  if (!models.answer.length) findings.add("T2", "models: parseModels found no model in what the CLI printed.");
  for (const { id } of models.answer) {
    try { if (launch.model) launchArguments("model", launch.model, id); }
    catch (error) { findings.add("T2", `models: ${JSON.stringify(id)} can't be chosen. ${error instanceof Error ? error.message : String(error)}`); }
  }
}

/**
 * T3: the frames on which a question stands, from the first that shows its words to the person's answer. Found from the
 * labelled frame outwards by what is on them, never by the logic.
 */
function standing({ label, recording: { frames } }: Labelled): number[] {
  // Rows with a clock or a spinner change while the question stands there.
  const later = label.until === undefined ? undefined : new Set(frames[label.until]!.lines.map((line) => line.trim()));
  const rows = ownRows(frames, label).filter((line) => !later || later.has(line));
  const there = (index: number) => {
    const shown = frames[index]!.lines.map((line) => line.trim());
    return rows.length > 0 && rows.every((row) => shown.includes(row));
  };
  const found = [label.frame];
  for (let index = label.frame - 1, missing = 0; index > (label.before ?? -1) && missing < FLICKER; index--) if (there(index)) { found.push(index); missing = 0; } else missing++;
  for (let index = label.frame + 1; index <= (label.until ?? label.frame); index++) found.push(index);
  return found;
}

/** The rows that came with the question: what the screen already held before it isn't part of it. */
function ownRows(frames: readonly Frame[], label: Label): string[] {
  const before = new Set((label.before === undefined ? [] : frames[label.before]!.lines).map((line) => line.trim()));
  const words = (line: string) => /\p{L}{2}/u.test(line);
  return [...new Set(frames[label.frame]!.lines.map((line) => line.trim()).filter((line) => words(line) && !before.has(line)))];
}

/** T8: DimSum's check on the question's own rows. A question that only an earlier text gave away doesn't count. */
function recognized({ label, screen, recording }: Labelled): boolean {
  const own = new Set(ownRows(recording.frames, label));
  return questionOnScreen({ ...screen, lines: screen.lines.map((line) => own.has(line.trim()) ? line : "") }) !== undefined;
}

function echoOf({ label, screen, recording }: Labelled, { provider: { input } }: AgentProviderManifest): ReadonlySet<number> | undefined {
  if (label.typed === undefined) return undefined;
  return echoOnScreen(screen, label.typed, label.before === undefined ? [] : recording.frames[label.before]!.lines, input.pasteMarker);
}

const same = (a: Reading, b: Reading) => a.activity === b.activity && a.input === b.input && Boolean(a.hold) === Boolean(b.hold) && a.mode === b.mode;
const isFrame = (line: string | undefined) => /^[\s│┃║|]*[─━═╭╮╰╯┌┐└┘├┤▀▄█]{3}/.test(line ?? "");
const isSide = (line: string | undefined) => /^\s*[│┃║|]/.test(line ?? "");

/** The first row of the CLI's editor: the border above what was typed, or the row of the cursor. */
function editorTop(screen: ScreenObservation, echo: ReadonlySet<number> | undefined): number {
  let top = Math.min(screen.cursorY, ...echo ?? []);
  while (top > 0 && isSide(screen.lines[top]) && isSide(screen.lines[top - 1]) && !isFrame(screen.lines[top])) top--;
  return isFrame(screen.lines[top - 1]) ? top - 1 : top;
}

interface OwnLines { marks: string[]; status: string[] }
/** The CLI's own lines: its prompt, footers and questions, and what it shows while it works. */
function ownLines(labelled: readonly Labelled[]): OwnLines {
  const of = (shows: readonly string[]) => labelled.filter(({ label }) => shows.includes(label.shows));
  const idle = new Set(of(["ready"]).flatMap(({ screen }) => screen.lines.map((line) => line.trim())));
  return {
    marks: unique([...of(["ready", "draft"]).map(({ screen }) => screen.lines[screen.cursorY]!), ...of(["question", "trust"]).flatMap(({ label, recording }) => ownRows(recording.frames, label))]),
    // A notice above the editor is how some CLIs say that nobody is signed in, so those lines stay out of this.
    status: unique([...of(["ready"]).flatMap(({ screen }) => screen.lines.slice(screen.cursorY + 1)), ...of(["working"]).flatMap(({ screen }) => screen.lines.filter((line) => !idle.has(line.trim())))]),
  };
}
const unique = (lines: readonly string[]) => [...new Set(lines.filter((line) => line.trim()))].slice(0, 40);
const closest = (screen: ScreenObservation) => screen.lines.slice(0, editorTop(screen, undefined)).filter((line) => line.trim()).at(-1) ?? "";

/**
 * T4: the same editor under another transcript. The row right above it stays, and so do the rows where a CLI shows that a
 * turn runs; lines that say so are only put further up, because closer ones would be what the CLI itself draws.
 */
function hostileTranscripts(item: Labelled, own: OwnLines, manifest: AgentProviderManifest): ScreenObservation[] {
  const { label, screen } = item;
  if (!["ready", "draft", "working", "left-over"].includes(label.shows)) return [];
  const top = editorTop(screen, echoOf(item, manifest));
  const kept = label.shows === "working" ? STATUS_ROWS : 1;
  let blank = 0;
  while (blank < screen.lines.length - screen.cursorY - 1 && !screen.lines.at(-1 - blank)?.trim()) blank++;
  // With little above the editor, it moves down, as it does when a conversation gets longer.
  const shift = Math.max(0, Math.min(blank, STATUS_ROWS * 2 + kept - top));
  const rows = top + shift - kept;
  if (rows < 1) return [];
  const start = Math.max(0, top - kept);
  const below = screen.lines.slice(start, screen.lines.length - shift);
  const width = Math.max(40, ...screen.lines.map((line) => line.length));
  const near = [...PHRASES, ...own.marks];
  const far = [...STATUS, ...own.status];
  const count = Math.max(near.length, 8);
  return Array.from({ length: count }, (_, turn) => {
    const transcript = Array.from({ length: rows }, (_, row) => {
      const distance = rows - row;
      const text = distance + kept > STATUS_ROWS && (row + turn) % 3 === 0 ? far[(row + turn) % far.length]! : near[(turn + distance) % near.length]!;
      return text.slice(0, width);
    });
    const lines = [...transcript, ...below].slice(0, screen.lines.length);
    while (lines.length < screen.lines.length) lines.push("");
    const cursorY = rows + screen.cursorY - start;
    return { ...screen, lines, cursorY, cursorLine: lines[cursorY] ?? "" };
  });
}

/** T5: what was typed, replaced by words of questions and statuses. */
function hostileDrafts(item: Labelled, manifest: AgentProviderManifest): { screen: ScreenObservation; phrase: string }[] {
  const { label, screen } = item;
  const echo = echoOf(item, manifest);
  if (label.shows !== "draft" || label.typed === undefined || !echo) return [];
  const typed = label.typed.split("\n");
  // Rows that show a whole line of it. A marker in its place shows none, and then there is nothing to replace.
  const rows = [...echo].sort((a, b) => a - b).flatMap((row) => {
    const text = typed.filter((line) => line && screen.lines[row]!.includes(line)).sort((a, b) => b.length - a.length)[0];
    return text ? [{ row, text, column: screen.lines[row]!.indexOf(text) }] : [];
  });
  if (!rows.length) return [];
  const words = [...PHRASES, ...STATUS].filter((phrase) => /\p{L}/u.test(phrase));
  return words.flatMap((phrase, turn) => {
    const lines = [...screen.lines];
    let { cursorX, pasted } = screen;
    const used: string[] = [];
    for (const [index, { row, text, column }] of rows.entries()) {
      // A menu's chosen answer right behind the prompt mark is what a menu looks like, so it isn't put on the first row.
      const fitting = index || !/\d\./.test(phrase) ? words[(turn + index) % words.length]! : "Do you want to proceed?";
      const line = lines[row]!;
      const after = line.slice(column + text.length);
      const room = /\S/.test(after) ? text.length + (after.length - after.trimStart().length) : Number.POSITIVE_INFINITY;
      const put = fitting.slice(0, room).trimEnd();
      lines[row] = line.slice(0, column) + (room === Number.POSITIVE_INFINITY ? put : put.padEnd(room)) + after.trimStart();
      if (row === screen.cursorY && cursorX >= column) cursorX = column + put.length;
      used.push(put);
    }
    if (pasted !== undefined) pasted = used.join("\n");
    return [{ phrase: used.join(" / "), screen: { ...screen, lines, cursorX, cursorLine: lines[screen.cursorY] ?? "", ...(pasted === undefined ? {} : { pasted }) } }];
  });
}

/** T6: screens no CLI meant to show. */
export function brokenScreens(labelled: readonly Pick<Labelled, "id" | "label" | "screen">[]): { what: string; screen: ScreenObservation }[] {
  const base = { cursorCellDim: false, inputWasEdited: false, bracketedPaste: true };
  const made = (what: string, lines: string[], cursorX: number, cursorY: number, more: Partial<ScreenObservation> = {}) => ({ what, screen: { ...base, ...more, lines, cursorX, cursorY, cursorLine: lines[cursorY] ?? "" } });
  const blank = Array.from({ length: 40 }, () => "");
  const found = [made("A blank screen", blank, 0, 0), made("A blank screen with the cursor at its end", blank, 0, 39)];
  for (const { id, label, screen } of labelled) {
    if (label.shows !== "ready") continue;
    const { lines, cursorX, cursorY } = screen;
    const keeps = { cursorCellDim: screen.cursorCellDim, reportedState: screen.reportedState, bracketedPaste: true };
    if (lines[cursorY]!.trim()) {
      found.push(made(`${id} without the rows from its prompt down`, lines.map((line, row) => row < cursorY ? line : ""), cursorX, cursorY, keeps));
      found.push(made(`${id} without the row of its prompt`, lines.map((line, row) => row === cursorY ? "" : line), cursorX, cursorY, keeps));
    }
    for (const row of [0, lines.length - 1]) if (Math.abs(row - cursorY) > 2) found.push(made(`${id} with the cursor in row ${row + 1}, outside its prompt`, lines, 0, row, keeps));
  }
  const random = randomNumbers(20261213);
  const pieces = [...PHRASES, ...STATUS, ...labelled.filter(({ label }) => label.shows === "ready").flatMap(({ screen }) => screen.lines.filter((line) => line.trim()))];
  for (let index = 0; index < 60; index++) {
    // Scraps of real lines, cut anywhere and in any order, and plain noise.
    const lines = Array.from({ length: 30 }, () => {
      const piece = index % 2 ? pieces[random(pieces.length)]! : "";
      return index % 2 ? piece.slice(random(piece.length), random(piece.length) + 1) : Array.from({ length: random(80) }, () => String.fromCharCode(33 + random(94))).join("");
    });
    found.push(made(`Random screen ${index + 1}`, lines, random(80), random(30)));
  }
  return found;
}

/** The same numbers every time, so that a finding can be looked into. */
function randomNumbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x297a2d39 | 0;
    return below > 0 ? ((state ^ (state >>> 13)) >>> 0) % below : 0;
  };
}

/** For `dimsum extension try`: what the logic says about one screen, and what DimSum would do about it. */
export function explain(logic: LogicSandbox, { provider: { planning } }: AgentProviderManifest, screen: ScreenObservation, title: string, reported?: string): string[] {
  const attempt = <T>(step: () => T): T | string => { try { return step(); } catch (error) { if (error instanceof SandboxError) return error.message; throw error; } };
  const state = reported !== undefined && logic.functions.has("reportedState") ? attempt(() => askLogic(logic, "reportedState", reported, SCREEN_MS)) : undefined;
  const seen: ScreenObservation = state === "idle" || state === "working" ? { ...screen, reportedState: state } : screen;
  const answer = attempt(() => askLogic(logic, "detect", seen, SCREEN_MS));
  const question = questionOnScreen(seen);
  const mode = planning ? attempt(() => askLogic(logic, "mode", seen, SCREEN_MS)) : undefined;
  const send = (found: Answers["detect"]) => !seen.bracketedPaste ? "no (bracketed paste is off)" : !maySend(found, seen) ? "no"
    : mode === UNKNOWN_MODE ? "no (the mode can't be read)" : question === undefined ? "yes" : `the logic says yes, and ${APP_NAME}'s own question check holds the prompt`;
  return [
    ...(typeof answer === "string" ? [`detect: no usable answer. ${answer}`, "May send: no"] : [
      `detect: ${answer.activity}, ${answer.input}${answer.hold ? ", hold" : ""} (${answer.rule || "unnamed"}: ${answer.reason || "no reason"})`,
      `May send: ${send(answer)}`,
    ]),
    `${APP_NAME}'s own question check: ${question === undefined ? "sees no question" : `takes "${question.slice(0, 120)}" for one`}`,
    ...(mode === undefined ? [] : [`mode: ${mode}`]),
    ...(logic.functions.has("startupBusy") && title ? [`startupBusy: ${String(attempt(() => askLogic(logic, "startupBusy", title.slice(0, 200), SCREEN_MS)))}`] : []),
    ...(state === undefined ? [] : [`reportedState: ${String(state)}`]),
  ];
}
