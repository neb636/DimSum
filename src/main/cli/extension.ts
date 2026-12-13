import { z } from "zod";
import type { PackageFinding, PackageListing } from "../../shared/extension-packages";
import type { AgentCaller, CliOutput, CliResult } from "../agent-lifecycle-channel";
import type { ExtensionPackages, PackageStanding } from "../extension-packages";
import { namedScreens, screenOf, type Frame, type Recording } from "../extension-packages/recording";
import { UsageError } from "./usage-error";

export const EXTENSION_USAGE = `dimsum extension: for a session whose folder is an extension package in ~/.dimsum/extensions.

  dimsum extension status [--json]       Where the version in this folder stands, and what it needs next
  dimsum extension check [--json]        Checks it, and tests its logic on every recording there is
  dimsum extension record <scene>...     Asks the person to let DimSum record the program doing this. They answer the
                                         program and say what its screens show. Prints how it goes, and waits for the end
  dimsum extension screens [--json]      The scenes, and the recorded screens
  dimsum extension screens <screen>      One screen, such as working.ready, one frame, such as working@12, or
                                         an attack screen that a review had found
  dimsum extension screens <scene> --frames
                                         Every frame of a scene: when it was drawn, and what it showed
  dimsum extension try <screen>          What the logic answers for a recorded screen, and what DimSum would do
  dimsum extension try --stdin [--cursor <row>:<column>]
                                         The same for a screen of your own: its text, or JSON with lines, cursorX,
                                         cursorY, inputWasEdited, pasted, title and more. Rows and columns start at 0
  dimsum extension ready                 Says that this version is ready for its review, once everything passes

You can't make, change or label a recording, start the review, or turn an extension on: the person does.
`;

const STATES: Record<PackageListing["state"], string> = {
  draft: "draft: the checks found something", "needs-recordings": "needs recordings", "needs-tests": "recorded, but it didn't pass the tests yet", tested: "tested: every required scene is recorded and the tests pass",
  "ready-for-review": "ready for review: the person starts it", reviewing: "being reviewed", "review-failed": "failed its review. Fix what it found: only a new version can be reviewed",
  "needs-review": "this version of DimSum can't review this kind of extension", "waiting-for-approval": "waiting for the person to allow it",
  on: "on", off: "off", failed: "couldn't start", stopped: "stopped working",
};
/** What a passing T4, T5 and T8 don't promise. */
const LIMITS = `T4 and T5 judge the logic's own answers. DimSum's own question check runs as well before every prompt, and it also holds
one back while the last rows above the editor quote a question. That is expected, and not the logic's fault.
`;

const found = ({ check, message, file, line }: PackageFinding) => `  ${check}  ${file ? `${file}${line ? `:${line}` : ""}: ` : ""}${message}\n`;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const screenSchema = z.strictObject({
  lines: z.array(z.string().max(2_000)).min(1).max(500), cursorX: z.number().int().min(0).max(2_000), cursorY: z.number().int().min(0).max(499),
  cursorCellDim: z.boolean().default(false), inputWasEdited: z.boolean().default(false), bracketedPaste: z.boolean().default(true),
  pasted: z.string().optional(), title: z.string().default(""), reported: z.string().optional(),
});

/**
 * `dimsum extension`: what an agent building an extension package may do about it. It reads, tests and asks; nothing here
 * can supply a recording, start a review or turn a package on. Each call is for the package that is the session's own
 * folder, and for nothing else, whatever its arguments say.
 */
export class ExtensionCommands {
  constructor(private readonly packages: ExtensionPackages) {}

  async call(caller: AgentCaller, action: string | undefined, rest: string[], out: CliOutput): Promise<CliResult> {
    if (!action || action === "help" || action === "--help") { out.write(EXTENSION_USAGE); return { code: 0 }; }
    const folder = await this.packages.packageAt(caller.cwd);
    if (folder === undefined) throw new Error("This session's folder isn't an extension package. dimsum extension works only in a session whose folder is ~/.dimsum/extensions/<name> with an extension.json.");
    switch (action) {
      case "status": return this.status(folder, rest, out);
      case "check": return this.check(folder, rest, out);
      case "record": return this.record(caller, folder, rest, out);
      case "screens": return this.screens(folder, rest, out);
      case "try": return this.try(folder, rest, out);
      case "ready": return this.ready(caller, folder, rest, out);
      default: throw new UsageError(`There is no dimsum extension ${action}. Run dimsum extension help.`);
    }
  }

  private async status(folder: string, rest: string[], out: CliOutput): Promise<CliResult> {
    const asJson = only(rest, "--json");
    const standing = await this.packages.status(folder);
    out.write(asJson ? json(reported(standing)) : described(standing));
    return { code: 0 };
  }

  private async check(folder: string, rest: string[], out: CliOutput): Promise<CliResult> {
    const asJson = only(rest, "--json");
    const standing = await this.packages.test(folder);
    out.write(asJson ? json(reported(standing)) : `${described(standing)}${standing.standing?.verdict ? LIMITS : ""}`);
    const { findings, next, state } = standing.listing;
    if (findings.length) return { code: 1, error: `${findings.length === 1 ? "1 finding" : `${findings.length} findings`}.` };
    return (next ?? state) === "draft" ? { code: 1, error: "The checks didn't pass." } : { code: 0 };
  }

  private async record(caller: AgentCaller, folder: string, rest: string[], out: CliOutput): Promise<CliResult> {
    const wrong = rest.find((name) => name.startsWith("-"));
    if (wrong) throw new UsageError(`Unknown option ${wrong}.`);
    if (!rest.length) throw new UsageError("Name the scenes to record: dimsum extension screens lists them.");
    out.write("Waiting for the person to allow the recording in DimSum…\n");
    const allowed = await this.packages.record(folder, { scenes: rest, which: "folder", owner: caller.owner, askedBy: "The agent session in the extension's folder asked for it.", onProgress: (text) => out.write(`${text}\n`) });
    if (!allowed) return { code: 1, error: "The person didn't allow the recording." };
    const standing = await this.packages.status(folder);
    out.write(`\n${described(standing)}`);
    const scenes = await this.packages.scenes(folder);
    const failed = scenes.filter(({ id, state }) => state !== "recorded" && (rest.includes(id) || (id === "working" && rest.includes("finished"))));
    return failed.length ? { code: 1, error: `Not recorded: ${failed.map(({ id }) => id).join(", ")}.` } : { code: 0 };
  }

  private async screens(folder: string, rest: string[], out: CliOutput): Promise<CliResult> {
    const asJson = rest.includes("--json");
    const frames = rest.includes("--frames");
    const names = rest.filter((item) => item !== "--json" && item !== "--frames");
    const wrong = names.find((name) => name.startsWith("-"));
    if (wrong || names.length > 1) throw new UsageError(wrong ? `Unknown option ${wrong}.` : "Name one screen at a time.");
    const scenes = await this.packages.scenes(folder);
    const [name] = names;
    if (name === undefined) {
      if (frames) throw new UsageError("Name the scene whose frames you want.");
      if (asJson) { out.write(json(scenes)); return { code: 0 }; }
      if (!scenes.length) throw new Error("There is nothing to show: this version doesn't pass the checks.");
      for (const { id, label, state, required, problem, text, screens } of scenes) {
        out.write(`${id}  ${label}: ${{ recorded: "recorded", missing: "not recorded", outdated: "out of date: the program, its version or its arguments changed", failed: `failed: ${problem ?? ""}` }[state]}${required ? "" : " (optional)"}\n`);
        for (const screen of screens) out.write(`    ${screen.id}  ${screen.shows} (${screen.by === "person" ? "the person said so" : "typed by DimSum"})\n`);
        if (text !== undefined) out.write(`    ${id}  ${text.split("\n").length} lines of output\n`);
      }
      for (const { id, from } of await this.packages.attacks(folder)) out.write(`${id}  A changed ${from}: in a review, the logic said that a prompt may be sent there\n`);
      return { code: 0 };
    }
    if (frames) {
      const recording = await this.recording(folder, name);
      if (asJson) { out.write(json(recording.frames)); return { code: 0 }; }
      let before: string[] = [];
      for (const [index, frame] of recording.frames.entries()) {
        const rows = frame.lines.flatMap((line, row) => line === before[row] ? [] : [row]);
        const labels = recording.labels.filter((label) => label.frame === index).map(({ shows }) => shows);
        out.write(`${recording.scene}@${index}  ${(frame.at / 1000).toFixed(2)}s  cursor ${frame.cursorY}:${frame.cursorX}  rows ${rows.length > 6 ? `${rows.length} changed` : rows.join(",") || "unchanged"}${labels.length ? `  [${labels.join(", ")}]` : ""}\n`);
        before = frame.lines;
      }
      return { code: 0 };
    }
    const scene = scenes.find(({ id, text }) => id === name && text !== undefined);
    if (scene) { out.write(asJson ? json(scene) : `${scene.text!}\n`); return { code: 0 }; }
    const { frame, shows } = await this.screen(folder, name);
    if (asJson) { out.write(json(frame)); return { code: 0 }; }
    out.write(`${name}${shows ? `: ${shows}` : ""}\ncursor ${frame.cursorY}:${frame.cursorX}${frame.dim ? ", on a dim cell" : ""}; bracketed paste ${frame.bracketedPaste ? "on" : "off"}; input ${frame.edited ? "typed into" : "not touched"}`
      + `${frame.title ? `; title ${JSON.stringify(frame.title)}` : ""}${frame.reported === undefined ? "" : `; OSC 7501 ${JSON.stringify(frame.reported)}`}\n`);
    frame.lines.forEach((line, row) => out.write(`${String(row).padStart(3)} ${line}\n`));
    return { code: 0 };
  }

  private async try(folder: string, rest: string[], out: CliOutput): Promise<CliResult> {
    if (rest[0] === "--stdin" || rest[0] === "--cursor") {
      // The script puts what it read from its input last.
      const tokens = rest.slice(0, -1);
      const at = tokens.indexOf("--cursor");
      const cursor = at < 0 ? undefined : /^(\d{1,3}):(\d{1,4})$/.exec(tokens[at + 1] ?? "");
      const other = tokens.find((token, index) => token !== "--stdin" && token !== "--cursor" && index !== at + 1);
      if (other !== undefined || !tokens.includes("--stdin") || cursor === null) throw new UsageError("Pipe a screen into dimsum extension try --stdin [--cursor <row>:<column>].");
      const { title, reported, ...screen } = ownScreen(rest.at(-1)!, cursor && { cursorY: Number(cursor[1]), cursorX: Number(cursor[2]) });
      out.write(`${(await this.packages.explain(folder, { ...screen, cursorLine: screen.lines[screen.cursorY] ?? "" }, title, reported)).join("\n")}\n`);
      return { code: 0 };
    }
    const [name, ...more] = rest;
    if (name === undefined || more.length || name.startsWith("-")) throw new UsageError("Name a recorded screen, or pipe one into dimsum extension try --stdin.");
    const { frame, shows } = await this.screen(folder, name);
    if (shows) out.write(`${name}: ${shows}\n`);
    out.write(`${(await this.packages.explain(folder, screenOf(frame), frame.title, frame.reported)).join("\n")}\n`);
    return { code: 0 };
  }

  private async ready(caller: AgentCaller, folder: string, rest: string[], out: CliOutput): Promise<CliResult> {
    only(rest);
    const standing = await this.packages.markReady(folder, caller.providerId);
    out.write(described(standing));
    if (standing.standing?.verdict?.readyFrom !== undefined) {
      out.write("Ready for review. The person starts the review in Settings › Extensions: ask them to. You can't.\n");
      return { code: 0 };
    }
    return { code: 1, error: standing.standing ? "Not ready: record what is missing and fix what the tests found first." : "Not ready: there is nothing to say it of." };
  }

  private async recording(folder: string, scene: string): Promise<Recording> {
    const recording = await this.packages.frames(folder, scene);
    if (!recording) throw new Error(`Nothing is recorded of ${scene}. dimsum extension screens lists what is.`);
    return recording;
  }

  /** A labelled screen ("typed", "permission.question"), one frame ("permission@40"), or an attack of an earlier review. */
  private async screen(folder: string, name: string): Promise<{ frame: Frame; shows?: string }> {
    const [, scene, index] = /^([a-z-]+)@(\d{1,5})$/.exec(name) ?? [];
    if (scene !== undefined) {
      const recording = await this.recording(folder, scene);
      const frame = recording.frames[Number(index)];
      if (!frame) throw new Error(`${scene} has the frames 0 to ${recording.frames.length - 1}.`);
      return { frame };
    }
    if (name.startsWith("attack-")) {
      const attack = (await this.packages.attacks(folder)).find(({ id }) => id === name);
      if (!attack) throw new Error(`There is no attack screen ${name}. dimsum extension screens lists them.`);
      return { frame: attack.frame, shows: `a changed ${attack.from}, which should read as ${attack.correct}. ${attack.why}` };
    }
    const recording = await this.recording(folder, name.split(".", 1)[0]!);
    const screens = namedScreens(recording);
    const screen = screens.find(({ id }) => id === name);
    if (!screen) throw new Error(`There is no screen ${name}. This scene has ${screens.map(({ id }) => id).join(", ") || "none"}.`);
    return { frame: screen.frame, shows: (await this.packages.scenes(folder)).flatMap(({ screens: all }) => all).find(({ id }) => id === name)?.shows };
  }
}

/** No positional arguments, and at most the one option. */
function only(rest: string[], option?: string): boolean {
  const wrong = rest.find((item) => item !== option);
  if (wrong !== undefined) throw new UsageError(`Unexpected ${JSON.stringify(wrong)}.`);
  return rest.length > 0;
}

/** A screen typed by hand: plain text with the cursor at its end, or where it is said to be; or JSON for the rest. */
function ownScreen(text: string, cursor: { cursorX: number; cursorY: number } | undefined): z.output<typeof screenSchema> {
  let value: unknown;
  if (/^\s*\{/.test(text)) {
    try { value = JSON.parse(text); } catch { throw new UsageError("The screen starts like JSON, and isn't valid JSON."); }
    value = { ...(value as object), ...cursor };
  } else {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    let last = lines.length - 1;
    while (last > 0 && !lines[last]!.trim()) last--;
    value = { lines, cursorX: lines[last]!.length, cursorY: last, ...cursor };
  }
  const parsed = screenSchema.safeParse(value);
  if (!parsed.success) throw new UsageError(`This isn't a screen. ${parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; ")}`);
  if (parsed.data.cursorY >= parsed.data.lines.length) throw new UsageError("The cursor is below the last line.");
  return parsed.data;
}

function reported({ listing, standing }: PackageStanding) {
  return {
    status: listing.state, ...(listing.next ? { next: listing.next } : {}), findings: listing.findings, ...(listing.error ? { error: listing.error } : {}),
    ...(standing ? { missing: standing.missing.map(({ id }) => id), notTested: standing.notTested, ready: standing.verdict?.readyFrom !== undefined } : {}),
  };
}

function described({ title, listing, standing }: PackageStanding): string {
  const { state, next, findings, error } = listing;
  const missing = standing?.missing ?? [];
  return [
    `${title}: ${STATES[next ?? state]}\n`,
    next ? `  The version allowed before: ${STATES[state]}\n` : "",
    error ? `  ${error}\n` : "",
    ...findings.map(found),
    missing.length ? `Still to record: ${missing.map(({ id, prompts }) => `${id}${prompts ? " (sends a prompt)" : ""}`).join(", ")}\n` : "",
    standing?.notTested.length ? `Not tested: ${standing.notTested.join("; ")}\n` : "",
  ].join("");
}
