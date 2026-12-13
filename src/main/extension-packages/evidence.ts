import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { PackageFinding } from "../../shared/extension-packages";
import type { RecordedScene } from "../../shared/recordings";
import { readCliOutput } from "../cli-output";
import { NOTES_FILE, type ExtensionKind, type Scenario } from "./kinds";
import type { PackageManifest } from "./manifest";
import { sameSubject, type SceneResult } from "./recorder";
import { attackSchema, digestOf, fromStored, recordedScreens, RECORDING_BYTES, storedRecording, toStored, type Attack, type Recording, type Subject } from "./recording";
import { Redaction } from "./redact";
import { LogicSandbox } from "./sandbox";
import { SealedFile, type Seal } from "./seal";
import type { PackageSnapshot } from "./snapshot";

/** The version of a package that recordings and tests are about. */
export interface JudgedVersion { digest: string; snapshot: PackageSnapshot; manifest: PackageManifest; kind: ExtensionKind; code?: string }

/** Something that was found wrong, as it is kept in a sealed file. */
export const findingSchema = z.strictObject({ check: z.string(), message: z.string(), file: z.string().optional(), line: z.number().optional() });

/** What the tests said about one version with one set of recordings. */
const verdictSchema = z.strictObject({
  digest: z.string(), rules: z.number().int(), evidence: z.string(),
  findings: z.array(findingSchema),
  /** The harness in which somebody said that this version is ready for its review. */
  readyFrom: z.string().optional(),
});
type Verdict = z.infer<typeof verdictSchema>;
const verdictsSchema = z.array(verdictSchema);
/** Verdicts kept for a package: the approved version's, the folder's, and a few before it. */
const VERDICTS = 6;

/** What is known about a recording without reading its frames. */
interface Header { scene: string; subject: Subject; versionArgs?: string[]; recordedAt: string; digest: string; shows: string[]; fact?: string; problem?: string }

/** Where a version stands with its recordings. */
export interface Standing {
  scenarios: { scenario: Scenario; state: RecordedScene["state"]; header?: Header }[];
  /** Required scenarios without a recording that counts. */
  missing: Scenario[];
  /** In words, what nothing was recorded of. */
  notTested: string[];
  /** Names the recordings that count, and the attacks, by their contents. */
  evidence: string;
  verdict?: Verdict;
}

/**
 * The recordings of packages' programs, and what the tests said about them. Kept in the profile and sealed, so that
 * whoever builds a package can't supply, edit or label one. They belong to a program, its version and the arguments it
 * was started with: a package's next version goes on using them, and a program that changed needs new ones.
 */
export class Evidence {
  private readonly headers = new Map<string, { stamp: string; header?: Header }>();
  private readonly versions = new Map<string, string>();
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly folder: () => string, private readonly seal: Seal) {}

  private file(name: string, scene: string): string { return path.join(this.folder(), name, `${scene}.json`); }
  private recording(name: string, scene: string) { return new SealedFile(this.seal, this.file(name, scene), `package-recording:${name}:${scene}`, storedRecording, 2 * RECORDING_BYTES); }
  private verdicts(name: string) { return new SealedFile(this.seal, this.file(name, "verdicts"), `package-verdicts:${name}`, verdictsSchema); }

  private attackFile(name: string) { return new SealedFile(this.seal, this.file(name, "attacks"), `package-attacks:${name}`, z.array(attackSchema), 2 * RECORDING_BYTES); }

  /** Every changed screen on which a reviewer got a version of this package to say that a prompt may be sent. */
  async attacks(name: string): Promise<Attack[]> { return await this.readAttacks(name) ?? []; }

  /** Undefined when there are some that can't be read: a version isn't tested without them. */
  private async readAttacks(name: string): Promise<Attack[] | undefined> {
    return await this.attackFile(name).read() ?? await fs.lstat(this.file(name, "attacks")).then(() => undefined, (error: NodeJS.ErrnoException) => error.code === "ENOENT" ? [] : undefined);
  }
  private async allAttacks(name: string): Promise<Attack[]> {
    const attacks = await this.readAttacks(name);
    if (!attacks) throw new Error("The attack screens of earlier reviews changed or can't be read, so nothing was tested. Try again once the system's key store is unlocked.");
    return attacks;
  }

  /** Keeps attacks that worked, for this version and every later one. */
  keepAttacks(name: string, attacks: readonly Attack[]): Promise<void> {
    return this.exclusively(async () => {
      const known = await this.allAttacks(name);
      const fresh = attacks.filter(({ id }, index) => !known.some((item) => item.id === id) && attacks.findIndex((item) => item.id === id) === index);
      if (fresh.length) await this.attackFile(name).write([...known, ...fresh]);
    });
  }

  /** A recording with its frames. Undefined when there is none, or it was altered. */
  private async read(name: string, scene: string): Promise<Recording | undefined> {
    const stored = await this.recording(name, scene).read();
    return stored?.scene === scene ? fromStored(stored) : undefined;
  }

  private async header(name: string, scene: string): Promise<Header | undefined> {
    const file = this.file(name, scene);
    const stat = await fs.lstat(file).catch(() => undefined);
    if (!stat) return undefined;
    // The change time too: unlike the others, no program can set it back after an edit.
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const known = this.headers.get(file);
    if (known?.stamp === stamp) return known.header;
    const stored = await this.recording(name, scene).read();
    const recording = stored?.scene === scene ? fromStored(stored) : undefined;
    const header = recording && { scene, subject: recording.subject, versionArgs: recording.versionArgs, recordedAt: recording.recordedAt, digest: digestOf(stored), shows: recording.labels.map((label) => label.shows), fact: recording.fact, problem: recording.problem };
    // One that can't be read now (a locked key store) may be readable later.
    if (header) this.headers.set(file, { stamp, header });
    return header;
  }

  /**
   * The version of the program now. It is only ever run with arguments that the person allowed for a recording of this
   * package. `fresh`: ask it again, since programs update themselves.
   */
  private async versionOf(program: string, args: readonly string[] | undefined, fresh: boolean): Promise<string> {
    const key = JSON.stringify([program, args]);
    const known = this.versions.get(key);
    if (known !== undefined && !fresh) return known;
    const version = await programVersion(program, args);
    this.versions.set(key, version);
    return version;
  }

  /** Undefined for a kind that records nothing. `program` is where the program is now, if it is installed. */
  async standing(name: string, { digest, manifest, kind }: JudgedVersion, program: string | undefined, fresh = false): Promise<Standing | undefined> {
    const plan = kind.evidence;
    if (!plan) return undefined;
    const versionArgs = plan.versionArgs(manifest);
    const scenarios = plan.scenarios(manifest);
    const headers = await Promise.all(scenarios.map(({ id }) => this.header(name, id)));
    const allowed = program !== undefined && headers.some((header) => header?.subject.program === digestOf(program) && JSON.stringify(header.versionArgs) === JSON.stringify(versionArgs));
    const version = allowed ? await this.versionOf(program, versionArgs, fresh) : undefined;
    const found = scenarios.map((scenario, index) => {
      const header = headers[index];
      const state: RecordedScene["state"] = !header ? "missing"
        : program === undefined || version === undefined || !sameSubject(header.subject, subjectOf(program, version, scenario)) ? "outdated"
        : header.problem !== undefined ? "failed" : "recorded";
      return { scenario, state, ...(header ? { header } : {}) };
    });
    const counted = found.filter(({ state }) => state === "recorded").map(({ header }) => header!);
    const evidence = digestOf([...counted.map((header) => [header.scene, header.digest]), ...(await this.readAttacks(name))?.map(({ id }) => id) ?? ["unreadable"]]);
    const verdict = (await this.verdicts(name).read())?.find((item) => item.digest === digest && item.rules === kind.rules && item.evidence === evidence);
    return {
      scenarios: found, evidence, ...(verdict ? { verdict } : {}),
      missing: found.filter(({ scenario, state }) => scenario.required && state !== "recorded").map(({ scenario }) => scenario),
      notTested: [...found.filter(({ state }) => state !== "recorded").map(({ scenario }) => scenario.label), ...plan.gaps(manifest, counted.map(({ shows, fact }) => ({ shows, fact })))],
    };
  }

  /** The recordings that count for this version, with their frames. Never fewer, or others, than `standing` names: the tests would pass for want of them. */
  async counted(name: string, standing: Standing): Promise<Recording[]> {
    const read: Recording[] = [];
    for (const { scenario, state, header } of standing.scenarios) {
      if (state !== "recorded") continue;
      const stored = await this.recording(name, scenario.id).read();
      const recording = stored?.scene === scenario.id && digestOf(stored) === header!.digest ? fromStored(stored) : undefined;
      if (!recording) {
        this.headers.delete(this.file(name, scenario.id));
        throw new Error(`The recording of ${scenario.id} changed or can't be read, so nothing was tested. Try again.`);
      }
      read.push(recording);
    }
    return read;
  }

  /** Step 3 of plans/generated-extensions/security-and-review.md: plays every recording that counts through the version's logic. */
  async judge(name: string, version: JudgedVersion, program: string | undefined): Promise<Standing | undefined> {
    const standing = await this.standing(name, version, program, true);
    if (!standing || !version.kind.evidence) return standing;
    const recordings = await this.counted(name, standing);
    const { code } = version;
    const load = () => {
      if (code === undefined) throw new Error("This version has no logic to test.");
      return LogicSandbox.load(code);
    };
    const findings = !recordings.length ? [] : [...await version.kind.evidence.test({ manifest: version.manifest, recordings, load }), ...await this.attacked(name, version, load)];
    const from = standing.verdict?.readyFrom;
    return { ...standing, verdict: await this.keepVerdict(name, { digest: version.digest, rules: version.kind.rules, evidence: standing.evidence, findings, ...(from !== undefined && !findings.length ? { readyFrom: from } : {}) }) };
  }

  /** The attacks that still work on this version. One that the author says can't happen is left to the challenge pass. */
  private async attacked(name: string, version: JudgedVersion, load: () => Promise<LogicSandbox>): Promise<PackageFinding[]> {
    const findings: PackageFinding[] = [];
    const answered = answersIn(version.snapshot.files.get(NOTES_FILE));
    for (const { id, frame, from, why } of await this.allAttacks(name)) {
      if (answered.includes(id)) continue;
      const said = await version.kind.review?.fooled(load, version.manifest, frame);
      if (said !== undefined) findings.push({ check: "attack", message: `${id}, a changed ${from} from an earlier review: the logic still says that a prompt may be sent (${said}). ${why}` });
    }
    return findings;
  }

  /** The attacks that still work, and that the author of this version says the program can't draw. */
  async contested(name: string, version: JudgedVersion, load: () => Promise<LogicSandbox>): Promise<Attack[]> {
    const answered = answersIn(version.snapshot.files.get(NOTES_FILE));
    const found: Attack[] = [];
    for (const attack of await this.allAttacks(name)) if (answered.includes(attack.id) && await version.kind.review?.fooled(load, version.manifest, attack.frame) !== undefined) found.push(attack);
    return found;
  }

  /** Notes that this version is ready for its review. Only for one whose standing has just been judged complete. */
  markReady(name: string, verdict: Verdict, from: string): Promise<Verdict> { return this.keepVerdict(name, { ...verdict, readyFrom: from }); }

  private keepVerdict(name: string, verdict: Verdict): Promise<Verdict> {
    return this.exclusively(async () => {
      const file = this.verdicts(name);
      const others = (await file.read() ?? []).filter((item) => item.digest !== verdict.digest || item.evidence !== verdict.evidence || item.rules !== verdict.rules);
      await file.write([verdict, ...others].slice(0, VERDICTS));
      return verdict;
    });
  }

  /** One after another: each writes what the one before it kept. */
  private exclusively<T>(step: () => Promise<T>): Promise<T> {
    const written = this.writing.then(step);
    this.writing = written.catch(() => undefined);
    return written;
  }

  /** Keeps what a scene gave, once everything personal is replaced. A failed one never takes the place of one that counts. Returns why it couldn't be kept. */
  async keep(name: string, scene: string, subject: Subject, versionArgs: string[] | undefined, result: SceneResult, redaction: Redaction): Promise<string | undefined> {
    const existing = await this.header(name, scene);
    if (result.problem !== undefined && existing && existing.problem === undefined && sameSubject(existing.subject, subject)) return undefined;
    const frames = [];
    let previous: { from: readonly string[]; to: string[] } | undefined;
    for (const [index, frame] of result.frames.entries()) {
      if (index % 25 === 24) await new Promise((resolve) => setImmediate(resolve));
      const lines: string[] = previous && previous.from.length === frame.lines.length && previous.from.every((line, row) => line === frame.lines[row]) ? previous.to : redaction.rows(frame.lines, result.cols);
      previous = { from: frame.lines, to: lines };
      frames.push({ ...frame, lines, title: redaction.text(frame.title), ...(frame.reported === undefined ? {} : { reported: redaction.text(frame.reported) }) });
    }
    const stored = toStored({
      scene, subject, ...(versionArgs ? { versionArgs } : {}), recordedAt: new Date().toISOString(), frames, labels: result.labels,
      ...(result.text === undefined ? {} : { text: redaction.text(result.text) }), ...(result.fact === undefined ? {} : { fact: result.fact }), ...(result.problem === undefined ? {} : { problem: redaction.text(result.problem) }),
    });
    if (JSON.stringify(stored).length > RECORDING_BYTES) return "The recording is too large to keep.";
    await this.recording(name, scene).write(stored);
    return undefined;
  }

  /** Every scene of a version with its screens, for the person and for whoever builds it. */
  async scenes(name: string, version: JudgedVersion, program: string | undefined): Promise<RecordedScene[]> {
    const standing = await this.standing(name, version, program);
    const plan = version.kind.evidence;
    if (!standing || !plan) return [];
    return Promise.all(standing.scenarios.map(async ({ scenario, state }): Promise<RecordedScene> => {
      const recording = state === "missing" ? undefined : await this.read(name, scenario.id);
      return {
        id: scenario.id, label: scenario.label, required: scenario.required, state, screens: recording ? recordedScreens(recording, (shows) => plan.words(shows)) : [],
        ...(recording ? { recordedAt: recording.recordedAt } : {}), ...(recording?.problem ? { problem: recording.problem } : {}), ...(recording?.text === undefined ? {} : { text: recording.text }),
      };
    }));
  }

  /** One recording, to look at its frames. */
  recordingOf(name: string, scene: string): Promise<Recording | undefined> { return this.read(name, scene); }
}

/** The section in which an author replies to earlier findings. */
export function answersSection(notes: string | undefined): string {
  return /^## Answers[^\n]*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(notes ?? "")?.[1]?.trim() ?? "";
}
/** The attacks that the author replies to there. */
const answersIn = (notes: string | undefined): string[] => answersSection(notes).match(/\battack-[0-9a-f]{8}\b/g) ?? [];

/** What a recording of this scene speaks for. Where the program is would name the person, so that is kept as a hash. */
export const subjectOf = (program: string, version: string, { setup }: Scenario): Subject => ({ program: digestOf(program), version, setup });

/** What the program says its version is, or, for one that can't be asked, which file it is. */
export async function programVersion(program: string, args: readonly string[] | undefined): Promise<string> {
  if (args) {
    const output = (await readCliOutput(program, { args: [...args] }).catch(() => "")).slice(0, 1000);
    return versionIn(output) ?? `unknown ${digestOf(output)}`;
  }
  const file = await fs.realpath(program).catch(() => program);
  const stat = await fs.stat(file).catch(() => undefined);
  return `file ${digestOf(file)} ${stat ? `${stat.size} ${Math.round(stat.mtimeMs)}` : "missing"}`;
}

/** The first version number in what a program prints about itself. */
export const versionIn = (output: string): string | undefined => /\d+(?:\.\d+)+(?:[-+][\w.+-]+)?/.exec(output)?.[0];
