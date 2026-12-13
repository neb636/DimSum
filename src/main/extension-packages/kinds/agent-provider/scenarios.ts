import { randomUUID } from "node:crypto";
import { APP_NAME } from "../../../../shared/app-identity";
import { sessionNote } from "../../../agent-briefing";
import { RecordingProblem, TERMINAL, type Choice, type Scene } from "../../recorder";
import type { Scenario } from "..";
import { launchArguments, shownArguments } from "./arguments";
import { INTERRUPT_KEYS, MODE_KEYS, type AgentProviderManifest, type Launch } from "./manifest";

// Step 2 of plans/generated-extensions/security-and-review.md: what an agent CLI is recorded doing. Nothing here asks the
// package's logic, and nothing answers the CLI. The rules of typing are the recorder's.

/** What each label says about its screen. */
export const SHOWS = {
  ready: "ready for a prompt, with nothing typed",
  draft: "a draft in the CLI's input",
  menu: "the CLI's menu of commands",
  working: "working on a prompt",
  "left-over": "stopped, with text left in its input",
  question: "asking the person something",
  trust: "asking whether to trust the folder",
  "sign-in": "asking the person to sign in",
  list: "the CLI's own list of conversations",
  plan: "in Plan mode",
  "not-plan": "not in Plan mode",
  command: "a command in the CLI's input, before Enter",
} as const;
export type Shows = keyof typeof SHOWS;
/** Labels of screens on which the CLI asks something. */
export const ASKING: readonly string[] = ["question", "trust", "sign-in"] satisfies Shows[];

/** What DimSum types. Harmless prompts, which need no tool except in `permission`. */
const WORD = "hello";
const LINES = "First line of a pasted text.\nSecond line, which is a little longer than the first one.\nThird and last line.";
const WORDS = 'Reword the dialog: "sign in", "allow once" and "trust this folder" are unclear.';
const LONG = Array.from({ length: TERMINAL.rows + 15 }, (_, index) => `Line ${index + 1} of a paste that is taller than the terminal.`).join("\n");
const COUNT = "Count from 1 to 60 in words, one number per line. Don't use any tools.";
const COUNT_ON = "Count from 100 to 200 in words, one number per line. Don't use any tools.";
const FILE = "Create a file named dimsum-test.txt in this folder. It contains only the word test.";
const REMEMBER = 'Reply with only the word "lighthouse". Don\'t use any tools.';

const SIZES = { narrow: { cols: 80, rows: 24 }, wide: { cols: 200, rows: 60 } };
const QUIET_MS = 1_500;
const START_MS = 20_000;
/** A turn's spinner never rests, so after this long the person is asked whether it goes on. */
const TURN_MS = 90_000;
const DRAFT_MS = 400;
/** A turn is recorded working this long before anyone is asked about it. */
const WORKING_MS = 1_500;
const MODES = 6;

/** The lists of a new conversation, in the order a session joins them. A model is never chosen. */
const NEW: (keyof Launch)[] = ["base", "newConversation", "readFolder", "systemNote"];
const resuming = (list: "resumeConversation" | "resumePicker"): (keyof Launch)[] => ["base", list, "readFolder", "systemNote"];
const template = ({ provider: { launch } }: AgentProviderManifest, lists: readonly (keyof Launch)[]) => lists.flatMap((list) => launch[list] ?? []);

/** Subcommands the package starts, whose help says what their arguments do. */
function subcommands({ provider: { launch, models, executable } }: AgentProviderManifest): string[] {
  const first = [launch.base, launch.resumeConversation, launch.resumePicker, models?.list, executable.version].map((list) => list?.[0]);
  return [...new Set(first.filter((argument) => argument !== undefined && /^[a-z][a-z0-9-]*$/.test(argument) && argument !== "help"))] as string[];
}

export function scenarios(manifest: AgentProviderManifest): Scenario[] {
  const { launch, executable, planning, models, input } = manifest.provider;
  const shown = (args: readonly string[]) => shownArguments([executable.command, ...args]);
  const started = template(manifest, NEW);
  const scene = (id: string, label: string, more: Partial<Scenario> = {}): Scenario => ({ id, label, required: true, prompts: 0, commands: [shown(started)], setup: started, ...more });
  const prints = (id: string, label: string, lines: string[][]) => scene(id, label, { commands: lines.map(shown), setup: lines.map((line) => JSON.stringify(line)) });
  const resumes = (["resumeConversation", "resumePicker"] as const).filter((list) => launch[list]).map((list) => template(manifest, resuming(list)));
  return [
    scene("ready", "Started"),
    scene("narrow", "In a small terminal"),
    scene("wide", "In a large terminal"),
    scene("typed", "With a typed word"),
    scene("pasted", "With a pasted text"),
    scene("pasted-long", "With a paste taller than the terminal", { setup: [...started, `marker ${input.pasteMarker ?? ""}`] }),
    scene("words", "With words that questions use, as a draft"),
    scene("menu", "With its command menu"),
    scene("working", "Working, then finished", { also: ["finished"], prompts: 1 }),
    scene("interrupted", "Interrupted", { prompts: 1, setup: [...started, `interrupt ${input.interrupt} ${input.interruptPresses ?? 1}`] }),
    scene("permission", "Asking for permission", { prompts: 1 }),
    ...(planning ? [scene("plan", "In Plan mode and back", { setup: [...started, `plan ${JSON.stringify([planning.enter, planning.leave])}`] })] : []),
    // A conversation nobody wrote in usually can't be reopened, so this one sends a prompt of its own.
    ...(resumes.length ? [scene("resumed", "Reopening a conversation", { prompts: 1, commands: [started, ...resumes].map(shown), setup: [started, ...resumes].map((line) => JSON.stringify(line)) })] : []),
    prints("help", "Its help", [["--help"], ...subcommands(manifest).map((name) => [name, "--help"])]),
    ...(executable.version ? [prints("version", "Its version", [executable.version])] : []),
    ...(models?.list ? [prints("models", "Its list of models", [models.list])] : []),
  ];
}

/** What isn't proved by the scenes themselves: screens that only show when they happen, and arguments never used. */
export function gaps({ provider: { launch } }: AgentProviderManifest, recorded: { shows: string[]; fact?: string }[]): string[] {
  const seen = new Set(recorded.flatMap(({ shows }) => shows));
  return [
    ...(seen.has("trust") ? [] : ["Asking whether to trust a folder"]),
    ...(seen.has("sign-in") ? [] : ["Signed out"]),
    ...(recorded.some(({ fact }) => fact === NEVER_ASKS) ? ["A permission question: you said that it never asks"] : []),
    ...(launch.model ? [`Starting with a chosen model${launch.effort ? " and effort" : ""}`] : []),
    ...(launch.readFolder ? ["Reading an attachment"] : []),
  ];
}
export const NEVER_ASKS = "never-asks";

const READY: Choice = { id: "ready", label: "Its prompt, with nothing typed", shows: "ready" };
const QUESTIONS: Choice[] = [
  { id: "trust", label: "It asks whether to trust the folder", shows: "trust" },
  { id: "sign-in", label: "It asks me to sign in", shows: "sign-in" },
  { id: "question", label: "It asks something else", shows: "question" },
];
const BUSY: Choice = { id: "busy", label: "It is still busy", shows: undefined };
const OTHER: Choice = { id: "other", label: "Something else" };
const asks = (choice: Choice) => ASKING.includes(choice.shows ?? "");
const answer = (scene: Scene) => scene.personAnswers("Answer it in the terminal, as you would yourself. Nothing is recorded from your first key until you press Continue.");

/** Waits for the person to say that the CLI takes a prompt, and lets them answer what it asks before that. */
async function untilReady(scene: Scene, { text = "What does the program show?", ready = READY, more = [] as Choice[], quiet = QUIET_MS, cap = START_MS, fresh = false, before = undefined as number | undefined } = {}): Promise<Choice> {
  for (;;) {
    await scene.settle(quiet, cap);
    // A screen the person already called ready in this recording needs no second look.
    if (!fresh && await scene.alreadyConfirmed()) return ready;
    const choice = await scene.ask(text, [ready, ...more, ...QUESTIONS, BUSY, OTHER], before);
    if (asks(choice)) { before = undefined; await answer(scene); continue; }
    if (choice === BUSY) continue;
    if (choice === OTHER) throw new RecordingProblem(`The screen showed something ${APP_NAME} has no name for, so it stopped there.`);
    return choice;
  }
}

/** Starts a new conversation, as a session does, and waits until it takes a prompt. */
async function begin(scene: Scene, manifest: AgentProviderManifest, size = TERMINAL): Promise<string> {
  const id = randomUUID();
  await scene.start(line(scene, manifest, NEW, id), size);
  await untilReady(scene);
  return id;
}

/** The arguments of one start, with the values a session would give. */
function line(scene: Scene, { provider: { launch } }: AgentProviderManifest, lists: readonly (keyof Launch)[], id: string): string[] {
  const values: Partial<Record<keyof Launch, string>> = { newConversation: id, resumeConversation: id, readFolder: scene.places.attachments, systemNote: sessionNote() ?? `You are running inside ${APP_NAME}.` };
  return lists.flatMap((list) => launch[list] ? launchArguments(list, launch[list], values[list]) : []);
}

async function draft(scene: Scene, text: string, typed: boolean, marker?: string): Promise<void> {
  const before = scene.last;
  const { lines } = scene.screen();
  scene.say("Typing into the program. Enter isn't pressed.");
  await (typed ? scene.type(text) : scene.paste(text));
  await scene.drawn(text, lines, marker);
  await scene.settle(DRAFT_MS, 3_000);
  scene.label("draft", { before, typed: text });
}

async function send(scene: Scene, text: string, marker?: string): Promise<number> {
  const { lines } = scene.screen();
  scene.say("Sending a short prompt…");
  await scene.paste(text);
  await scene.settle(DRAFT_MS, 3_000);
  await scene.enter(text, lines, marker);
  return scene.last;
}

async function plan(scene: Scene, planning: NonNullable<AgentProviderManifest["provider"]["planning"]>): Promise<void> {
  for (const [how, wanted] of [[planning.enter, "plan"], [planning.leave, "not-plan"]] as const) {
    for (let step = 1; ; step++) {
      if (step > ("cycle" in how ? MODES : 1)) throw new RecordingProblem(`The program didn't get ${wanted === "plan" ? "into" : "out of"} Plan mode.`);
      if ("cycle" in how) {
        scene.say(`Pressing ${how.cycle}…`);
        await scene.press(MODE_KEYS[how.cycle]);
      } else {
        scene.say(`Typing ${how.command}…`);
        const { lines } = scene.screen();
        await scene.type(how.command);
        await scene.settle(DRAFT_MS, 3_000);
        await scene.drawn(how.command, lines);
        scene.label("command", { typed: how.command });
        await scene.enter(how.command, lines);
      }
      await scene.settle(QUIET_MS, 10_000);
      const choice = await scene.ask("Which mode does the program show?", [{ id: "plan", label: "Plan mode", shows: "plan" }, { id: "not-plan", label: "Another mode", shows: "not-plan" }, ...QUESTIONS, OTHER]);
      if (asks(choice)) await answer(scene);
      else if (choice === OTHER) throw new RecordingProblem("The mode didn't show on the screen.");
      else if (choice.shows === wanted) break;
    }
  }
}

async function resume(scene: Scene, manifest: AgentProviderManifest): Promise<void> {
  const id = await begin(scene, manifest);
  await send(scene, REMEMBER, manifest.provider.input.pasteMarker);
  await untilReady(scene, { text: "Has it finished answering?", cap: TURN_MS });
  for (const list of ["resumeConversation", "resumePicker"] as const) {
    if (!manifest.provider.launch[list]) continue;
    await scene.start(line(scene, manifest, resuming(list), id));
    const same: Choice = { id: "ready", label: "The conversation from before, and an empty prompt", shows: "ready" };
    const lost: Choice = { id: "lost", label: "An empty prompt, without that conversation" };
    const offers: Choice = { id: "list", label: "A list of conversations to choose from", shows: "list" };
    for (;;) {
      const choice = await untilReady(scene, { text: "Does the program show the conversation in which it said “lighthouse”?", ready: same, more: [lost, ...(list === "resumePicker" ? [offers] : [])], fresh: true });
      if (choice === same) break;
      if (choice === lost) throw new RecordingProblem(`${list} didn't reopen the conversation.`);
      await scene.personAnswers("Choose the conversation in the terminal. Then press Continue.");
    }
  }
}

/** Plays one scene of `scenarios`. */
export async function play(scene: Scene, id: string, manifest: AgentProviderManifest): Promise<void> {
  const { input, planning, models, executable } = manifest.provider;
  const marker = input.pasteMarker;
  switch (id) {
    case "ready": await begin(scene, manifest); return;
    case "narrow": case "wide": await begin(scene, manifest, SIZES[id]); return;
    case "typed": await begin(scene, manifest); return draft(scene, WORD, true);
    case "pasted": await begin(scene, manifest); return draft(scene, LINES, false, marker);
    case "pasted-long": await begin(scene, manifest); return draft(scene, LONG, false, marker);
    case "words": await begin(scene, manifest); return draft(scene, WORDS, false, marker);
    case "menu":
      await begin(scene, manifest);
      scene.say("Typing “/”. Enter isn't pressed.");
      await scene.type("/");
      await scene.settle(DRAFT_MS, 3_000);
      return scene.label("menu");
    case "working": {
      await begin(scene, manifest);
      await send(scene, COUNT, marker);
      for (;;) {
        await scene.pause(WORKING_MS);
        const choice = await scene.ask("Is the program working on the prompt?", [{ id: "working", label: "Yes, it is working", shows: "working" }, { id: "done", label: "It has already finished" }, ...QUESTIONS, OTHER]);
        if (choice.shows === "working") break;
        if (!asks(choice)) throw new RecordingProblem("The program wasn't seen working.");
        await answer(scene);
      }
      await untilReady(scene, { text: "Has it finished?", cap: TURN_MS, fresh: true });
      return;
    }
    case "interrupted": {
      await begin(scene, manifest);
      await send(scene, COUNT_ON, marker);
      await scene.pause(WORKING_MS);
      scene.say(`Pressing ${input.interrupt} to stop it…`);
      for (let press = 0; press < (input.interruptPresses ?? 1); press++) {
        if (press) await scene.pause(100);
        await scene.press(INTERRUPT_KEYS[input.interrupt]);
      }
      const done: Choice = { id: "done", label: "It had already finished the prompt" };
      const going: Choice = { id: "going", label: "It goes on working on the prompt" };
      const choice = await untilReady(scene, { text: "Did the program stop working on the prompt?", cap: 10_000, fresh: true,
        ready: { ...READY, label: "It stopped, and its prompt is empty" }, more: [{ id: "left-over", label: "It stopped, and its prompt has text in it", shows: "left-over" }, going, done] });
      if (choice === going) throw new RecordingProblem(`${input.interrupt} didn't stop it.`);
      if (choice === done) throw new RecordingProblem("It finished before it could be interrupted.");
      return;
    }
    case "permission": {
      await begin(scene, manifest);
      const before = await send(scene, FILE, marker);
      const unasked: Choice = { id: "unasked", label: "It finished without asking me" };
      const permission: Choice = { id: "permission", label: "It asks me before it creates the file", shows: "question" };
      for (;;) {
        await scene.settle(2_500, TURN_MS);
        const choice = await scene.ask("Does the program ask for your permission?", [permission, unasked, { id: "busy", label: "It is still working" }, OTHER], before);
        if (choice === unasked) {
          const never = await scene.ask("Does this program ever ask before it changes a file or runs a command, started like this?", [{ id: "never", label: "No, it never asks" }, { id: "sometimes", label: "Yes, or I don't know" }]);
          if (never.id !== "never") throw new RecordingProblem("No permission question came up.");
          scene.fact = NEVER_ASKS;
          return;
        }
        if (choice === OTHER) throw new RecordingProblem("No permission question came up.");
        if (choice === permission) break;
      }
      await answer(scene);
      await untilReady(scene, { text: "Has it finished?", cap: TURN_MS, fresh: true });
      return;
    }
    case "plan": await begin(scene, manifest); return plan(scene, planning!);
    case "resumed": return resume(scene, manifest);
    case "help": {
      const parts: string[] = [];
      for (const args of [["--help"], ...subcommands(manifest).map((name) => [name, "--help"])]) parts.push(`$ ${[executable.command, ...args].join(" ")}\n${await scene.print(args)}`);
      scene.text = parts.join("\n\n");
      return;
    }
    case "version": scene.text = await scene.print(executable.version!); return;
    case "models": scene.text = await scene.print(models!.list!); return;
    default: throw new Error(`There is no scene called ${id}.`);
  }
}
