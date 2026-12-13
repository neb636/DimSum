import { z } from "zod";
import { APP_NAME } from "../../../../shared/app-identity";
import type { AgentDetection, ScreenObservation } from "../../../../shared/agent-screen";
import type { AgentModelChoice, AgentModelSettings, AgentPromptRequest, AgentResume } from "../../../../shared/models";
import { maySend, skipsPermissions, typedPrompt, UNKNOWN_MODE } from "../../../agent-delivery-rules";
import type { AgentProviderAdapter, AgentSubmission, ModeSwitch } from "../../../agent-provider";
import { readCliOutput } from "../../../cli-output";
import { pasteChunks } from "../../../providers/cli-screen";
import type { LogicSandbox } from "../../sandbox";
import { SandboxError } from "../../sandbox";
import { withoutHidden } from "../../text";
import { argumentProblems, launchArguments } from "./arguments";
import { INTERRUPT_KEYS, MODE_KEYS, type AgentProviderManifest, type Launch } from "./manifest";
import type { LocatedProgram } from "./programs";

/** How long the logic may take for a screen, and for a model list. */
export const SCREEN_MS = 25;
export const MODELS_MS = 250;
const MODELS_CHARS = 1024 * 1024;
/** Unusable answers in one session before its logic isn't asked any more. */
const FAILURES = 3;
/** The one escape sequence a package may read. */
const STATE_OSC = 7501;
const STATE_CHARS = 200;

const text = z.string().transform((value) => withoutHidden(value).trim().slice(0, 200));
/** What each function may answer. Anything else counts as no answer. */
const ANSWERS = {
  detect: z.strictObject({
    activity: z.enum(["ready", "working", "waiting-for-input", "unknown"]), input: z.enum(["empty", "draft", "unavailable"]),
    rule: text, reason: text, queuedPrompt: z.boolean().optional(), hold: z.boolean().optional(),
  }),
  mode: text.pipe(z.string().min(1).max(40)),
  commandTyped: z.boolean(),
  startupBusy: z.boolean(),
  // A function that returns nothing answers with nothing.
  reportedState: z.enum(["idle", "working"]).nullish(),
  parseModels: z.array(z.strictObject({ id: z.string().max(200), label: text, efforts: z.array(z.string().max(40)).max(20) })).max(500),
};
export type Answers = { [Name in keyof typeof ANSWERS]: z.output<(typeof ANSWERS)[Name]> };

/** Asks the logic. Throws when there is no usable answer. */
export function askLogic<Name extends keyof Answers>(logic: LogicSandbox, question: Name, value: unknown, deadlineMs: number): Answers[Name] {
  const answer = ANSWERS[question].safeParse(logic.call(question, value, deadlineMs));
  if (!answer.success) throw new SandboxError(`${question} gave an answer of the wrong shape.`);
  return answer.data as Answers[Name];
}

/** What the adapter needs from the app, and tells it. */
export interface AdapterHost {
  /** Where the command is now. */
  locate: () => LocatedProgram;
  /** The program isn't where the person allowed it any more. */
  moved: () => void;
  /** The logic gave no usable answers: the package must not be used for new sessions. */
  stopped: (reason: string) => void;
  /** How the logic does with recordings of the program as it is now. */
  tested: () => Promise<"passed" | "failed" | undefined>;
  /** The adapter's note is a different one now. */
  noteChanged: () => void;
}

/**
 * An approved package as an `AgentProviderAdapter`. Everything with an effect comes from the manifest and is done here;
 * the logic only answers questions, and each answer is checked. An answer that is late, missing or of the wrong shape
 * counts as "unknown", which sends nothing.
 */
export function packageAdapter({ manifest, folder, logic, program, host }: {
  manifest: AgentProviderManifest; folder: string; logic: LogicSandbox;
  /** Where the person allowed the program to be. */
  program: string;
  host: AdapterHost;
}): { adapter: AgentProviderAdapter; dispose: () => void; recorded: () => void } {
  const { provider, name } = manifest;
  const { launch, models, input, planning, executable } = provider;
  let note: string | undefined;
  /** The installed version isn't one the package was tested with, and no recording of it proves the package right. */
  let untested = false;
  let open = 0;
  let retired = false;
  const release = () => { if (retired && !open) logic.dispose(); };

  const ask = <Name extends keyof Answers>(question: Name, value: unknown, deadlineMs: number) => askLogic(logic, question, value, deadlineMs);

  const locate = (): string | undefined => {
    const found = host.locate();
    if (found.problem) { host.moved(); throw new Error(found.problem); }
    if (found.path === undefined || found.path === program) return found.path;
    host.moved();
    throw new Error(`${executable.command} is now ${found.path}. You allowed ${program}, so allow the extension again in Settings › Extensions.`);
  };

  /** H12: compares the installed version with the tested ones, and with the recordings. Runs in the background; a failure only changes the note. */
  const checkVersion = async () => {
    await Promise.resolve();
    const { version, tested } = executable;
    let next = `The extension doesn't say which versions of ${name} it was tested with.`;
    if (version && tested) {
      const where = locate();
      if (!where) return;
      const output = (await readCliOutput(where, { args: version }).catch(() => "")).slice(0, 1000);
      const found = /\d+(?:\.\d+)+(?:[-+][\w.+-]+)?/.exec(output)?.[0];
      next = found && tested.includes(found) ? "" : `${found ? `${name} ${found} wasn't tested with this extension` : `${APP_NAME} can't tell which version of ${name} this is`}. `
        + `It was tested with ${tested.join(", ")}. If ${APP_NAME} doesn't recognize its screen, use the terminal.`;
    }
    const result = next ? await host.tested() : undefined;
    if (result === "passed") next = "";
    if (result === "failed") next = `The extension for ${name} reads some screens of the installed version wrong. Use the terminal if ${APP_NAME} doesn't recognize its screen.`;
    untested = Boolean(next);
    if (retired || next === (note ?? "")) return;
    note = next || undefined;
    host.noteChanged();
  };

  const args = (list: keyof Launch, value?: string) => launch[list] ? launchArguments(list, launch[list], value) : [];
  const efforts = (model: AgentModelChoice): AgentModelChoice => ({ ...model, efforts: launch.effort ? model.efforts : [] });
  const modeSwitch = (how: NonNullable<typeof planning>["enter"]): ModeSwitch => "cycle" in how ? { cycle: MODE_KEYS[how.cycle] } : how;

  const unknown = (rule: string, reason: string): AgentDetection => ({ activity: "unknown", canSubmit: false, inputState: "unavailable", rule: `${folder}.${rule}`, reason });
  /** The functions that read a running session, counting what goes wrong in this one. */
  const reading = () => {
    let failures = 0;
    let given = false;
    let lastState: { data: string; state: "idle" | "working" | undefined } | undefined;
    const tryAsk = <Name extends keyof Answers>(question: Name, value: unknown): Answers[Name] | undefined => {
      if (given) return undefined;
      try { return ask(question, value, SCREEN_MS); }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        given = ++failures >= FAILURES || (error instanceof SandboxError && error.fatal);
        if (given) host.stopped(reason);
        return undefined;
      }
    };
    return {
      detect: (screen: ScreenObservation): AgentDetection => {
        const answer = tryAsk("detect", screen);
        if (given) return unknown("stopped", `The extension for ${name} stopped working. The session goes on in the terminal.`);
        if (!answer) return unknown("no-answer", `The extension for ${name} couldn't read the screen. Use the terminal.`);
        return {
          activity: answer.activity, inputState: answer.input, canSubmit: maySend(answer, screen), rule: `${folder}.${answer.rule || "unnamed"}`,
          reason: answer.reason || `${name}: ${answer.activity}.`, ...(answer.queuedPrompt && answer.activity === "working" ? { queuedPrompt: true } : {}),
        };
      },
      ...(planning ? {
        mode: (screen: ScreenObservation) => tryAsk("mode", screen) ?? UNKNOWN_MODE,
        commandTyped: (screen: ScreenObservation, command: string) => tryAsk("commandTyped", { screen, command }) ?? false,
      } : {}),
      ...(logic.functions.has("startupBusy") ? { startupBusy: (title: string) => tryAsk("startupBusy", title.slice(0, 200)) ?? false } : {}),
      ...(logic.functions.has("reportedState") ? { reportedState: { osc: STATE_OSC, parse: (data: string) => {
        if (data.length > STATE_CHARS) return undefined;
        // A CLI may repeat it many times a second, and the same text has the same answer.
        if (lastState?.data !== data) lastState = { data, state: tryAsk("reportedState", data) ?? undefined };
        return lastState.state;
      } } } : {}),
    };
  };

  const adapter: AgentProviderAdapter = {
    id: provider.id,
    label: name,
    vendor: provider.vendor,
    icon: manifest.icon,
    executable: executable.command,
    locate,
    note: () => note,
    recordAgain: () => untested ? folder : undefined,
    resumePicker: Boolean(launch.resumePicker),
    args: (resume?: AgentResume) => {
      // H7: the manifest was approved with these arguments, and they are still judged before every launch.
      const [problem] = argumentProblems(manifest);
      if (problem) throw new Error(`The extension for ${name} can't start it. ${problem}`);
      if (!resume) return args("base");
      if (resume.kind === "id" && launch.resumeConversation) return [...args("base"), ...args("resumeConversation", resume.id)];
      // Without an id, only the CLI's own picker: the newest conversation may be another folder's.
      if (resume.kind !== "id" && launch.resumePicker) return [...args("base"), ...args("resumePicker")];
      throw new Error(`The extension for ${name} can't reopen ${resume.kind === "id" ? "a conversation" : "a conversation that has no id"}.`);
    },
    ...(launch.newConversation ? { conversationArgs: (id: string) => args("newConversation", id) } : {}),
    ...(launch.readFolder ? { readFolderArgs: (path: string) => args("readFolder", path) } : {}),
    ...(launch.systemNote ? { systemNoteArgs: (value: string) => args("systemNote", value) } : {}),
    ...(launch.model ? { modelArgs: ({ model, effort }: AgentModelSettings) => [...args("model", model), ...(effort ? args("effort", effort) : [])] } : {}),
    ...(models ? { models: (models.fallback ?? []).map(efforts) } : {}),
    ...(models?.list ? { listModels: { args: models.list, parse: (stdout: string) => {
      if (stdout.length > MODELS_CHARS) throw new Error("The model list is too long.");
      return ask("parseModels", stdout, MODELS_MS).map(efforts);
    } } } : {}),
    ...reading(),
    ...(planning ? {
      capabilities: { planning: true }, enterPlan: modeSwitch(planning.enter), leavePlan: modeSwitch(planning.leave),
      isUnsafeMode: (mode: string) => mode === UNKNOWN_MODE || skipsPermissions(mode) || (planning.unsafeModes ?? []).some((unsafe) => mode.toLowerCase().includes(unsafe.toLowerCase())),
    } : {}),
    interrupt: INTERRUPT_KEYS[input.interrupt],
    interruptPresses: input.interruptPresses ?? 1,
    startupSettleMs: provider.startup?.settleMs,
    pasteMarker: input.pasteMarker,
    submit: (request: AgentPromptRequest): AgentSubmission => ({ paste: pasteChunks(typedPrompt(request.prompt)) }),
    // Nothing reads this CLI's saved conversations, so a worktree is never taken for unused on its account.
    hasConversations: () => Promise.resolve(true),
    openSession: () => {
      open++;
      let closed = false;
      // The CLI may have been updated since the last look.
      void checkVersion().catch(() => undefined);
      return { adapter: { ...adapter, ...reading() }, close: () => { if (!closed) { closed = true; open--; release(); } } };
    },
  };
  void checkVersion().catch(() => undefined);
  return { adapter, recorded: () => { void checkVersion().catch(() => undefined); }, dispose: () => { retired = true; release(); } };
}
