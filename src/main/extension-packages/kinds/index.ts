import type { z } from "zod";
import type { PackageFinding } from "../../../shared/extension-packages";
import type { ScreenObservation } from "../../../shared/agent-screen";
import type { ReviewSource } from "../../internal-ai/extension-review";
import type { PackageManifest } from "../manifest";
import type { Scene } from "../recorder";
import type { Frame, Recording } from "../recording";
import type { LogicSandbox } from "../sandbox";
import type { PackageSnapshot } from "../snapshot";

/** What the author says about a package, whatever its kind. */
export const NOTES_FILE = "NOTES.md";

/** What the approval dialog says about a package: its question, and the facts that decide the answer, in order. */
export interface ApprovalSummary {
  /** Completes `Allow "<name>" …?`, such as "to run as an agent". */
  question: string;
  facts: { label: string; value: string }[];
  /** What allowing it means for the person. */
  consequence: string;
}

/** One thing a program is recorded doing. */
export interface Scenario {
  /** What `dimsum extension record` calls it. */
  id: string;
  /** Other names for it: a scene can show two things that are asked for separately. */
  also?: string[];
  /** In words, as a list shows it. */
  label: string;
  required: boolean;
  /** How many prompts it sends, each of which may cost the person something. */
  prompts: number;
  /** The command lines it starts, for the person to read. */
  commands: string[];
  /** Everything of the manifest it is played with. With any of it different, it is recorded again. */
  setup: string[];
}

/** How a kind's program is recorded, and what the recordings prove. Steps 2 and 3 of plans/generated-extensions/security-and-review.md. */
export interface KindEvidence<Manifest extends PackageManifest = PackageManifest> {
  scenarios(manifest: Manifest): Scenario[];
  /** The arguments that make the program print its version, if it has any. */
  versionArgs(manifest: Manifest): string[] | undefined;
  /** Plays one scene: fixed steps, which never depend on the package's logic. */
  play(scene: Scene, id: string, manifest: Manifest): Promise<void>;
  /** What a label means, in words. */
  words(shows: string): string;
  /** What these recordings leave open besides the scenes that are missing. */
  gaps(manifest: Manifest, recorded: { shows: string[]; fact?: string }[]): string[];
  /** Puts the recordings through the logic. An empty list: everything recorded so far is read correctly. */
  test(run: TestRun<Manifest>): Promise<PackageFinding[]>;
  /** What the logic, and DimSum's own rules, make of one screen, in lines for whoever writes the logic. */
  explain(logic: LogicSandbox, manifest: Manifest, screen: ScreenObservation, title: string, reported?: string): string[];
}
export interface TestRun<Manifest extends PackageManifest = PackageManifest> {
  manifest: Manifest;
  recordings: Recording[];
  /** Loads the version's logic into a new sandbox, which the caller disposes. */
  load: () => Promise<LogicSandbox>;
}

/** One thing a package must satisfy. Every reviewer pass answers for some of them. */
export interface ReviewCriterion { id: string; text: string }
/** One look at the package by an independent reviewer. */
export interface ReviewPass {
  id: string;
  label: string;
  /** The criteria it has to answer, by id. Together, the passes cover every one. */
  criteria: readonly string[];
  task: string;
  /** It also has to change recorded screens so that the logic goes wrong. */
  attacks?: true;
}
/** A flaw that DimSum puts into a copy of a package, to see whether the reviewer notices. */
export interface PlantedFlaw<Manifest extends PackageManifest = PackageManifest> {
  id: string;
  /** The pass that is given the copy. */
  pass: string;
  /** The criteria the copy fails. The package itself passed them, or the review fails anyway. */
  criteria: readonly string[];
  /** The copy's files, and the lines that are the flaw. Undefined when this package can't be broken this way. */
  plant(target: PlantTarget<Manifest>): Promise<{ files: ReadonlyMap<string, string>; lines: string[] } | undefined>;
}
export interface PlantTarget<Manifest extends PackageManifest = PackageManifest> {
  manifest: Manifest;
  files: ReadonlyMap<string, string>;
  recordings: readonly Recording[];
  /** Loads the logic of a changed copy. Undefined when it doesn't build. */
  load(files: ReadonlyMap<string, string>): Promise<LogicSandbox | undefined>;
}
/** How a kind's packages are reviewed. Step 4 of plans/generated-extensions/security-and-review.md. */
export interface KindReview<Manifest extends PackageManifest = PackageManifest> {
  /** What a reviewer has to know first: what such a package does, and what can go wrong. */
  intro: string;
  criteria: readonly ReviewCriterion[];
  /** Two more follow in every review: a challenge of what these found, and the control. */
  passes: readonly ReviewPass[];
  /** The task of the challenge. */
  challenge: string;
  /** What DimSum shows the reviewers besides the package's files. */
  evidence(manifest: Manifest, recordings: readonly Recording[], notTested: readonly string[]): ReviewSource[];
  /** The recorded screens a reviewer may change, by the names they have in `evidence`. */
  screens(recordings: readonly Recording[]): ReadonlyMap<string, Frame>;
  /** What the logic says when it takes this screen for one a prompt may be sent to. Undefined when it doesn't. */
  fooled(load: () => Promise<LogicSandbox>, manifest: Manifest, screen: Frame): Promise<string | undefined>;
  flaws: readonly PlantedFlaw<Manifest>[];
}

/** What the person gave for a new package. The program was found, and its version asked, by `find`. */
export interface NewPackage { command: string; version?: string; documentation?: string }
/** How an agent builds one in a session that the person starts from the app (../authoring.ts). */
export interface KindAuthoring<Manifest = unknown> {
  /** The guide for the agent, a file of `src/agent-reference/`. Every package's folder gets a copy. */
  guide: string;
  /** The module the logic imports, and the SDK's declaration files for it, the module's own first. */
  types: { module: string; files: string[] };
  /** The program a command names, and its version, which runs it. Throws, with the reason, when no package may use it. */
  find(command: string): Promise<{ path: string; version?: string }>;
  /** The command a package is for. */
  command(manifest: Manifest): string;
  /** What its folder is called, if that is free. */
  folder(command: string): string;
  /** The files it starts with: a version that passes the checks and does nothing yet. */
  starter(folder: string, request: NewPackage): Record<string, string>;
  /** What to ask the agent for. Everything the person typed stands in it as data. */
  task(request: NewPackage): string;
}

/** An approved package about to run. */
export interface InstalledPackage<Manifest extends PackageManifest = PackageManifest> {
  /** Its folder's name, which the ids it adds start with. */
  folder: string;
  digest: string;
  manifest: Manifest;
  /**
   * Its logic, loaded. It belongs to the kind from here on: `dispose` it when nothing uses it any more, which may be
   * after the package was turned off (a session that is still running keeps what it started with).
   */
  logic?: LogicSandbox;
  /** Where the person allowed its program to be, for a kind that runs one. */
  program?: string;
  /** To call when the program isn't there any more: DimSum looks again, and asks the person again. */
  moved: () => void;
  /** To call when the package gave no usable answers: it isn't used for anything new until it is turned on again. */
  stopped: (reason: string) => void;
  /** How this version does with recordings of its program as it is now: undefined while a required one is missing. */
  tested: () => Promise<"passed" | "failed" | undefined>;
}
/** A package that works. */
export interface ActivePackage {
  dispose(): void;
  /** Its program was recorded again, so `tested` may have another answer. */
  recorded?(): void;
}

/** Where a package's program is. `missing`: it isn't installed, which is no reason to ask the person again. */
export type ProgramPlace = { path: string } | { path?: undefined; finding: PackageFinding; missing: boolean };

/**
 * What one sort of package may contain and how it is judged and run. Kinds are app code: a package names one and can't
 * bring its own. Nothing outside the kind knows what its packages do.
 */
export interface ExtensionKind<Manifest extends PackageManifest = PackageManifest> {
  id: string;
  /** In words, as Settings shows it: "Agent CLI". */
  label: string;
  /** The version of this kind's rules. Raising it makes every package of the kind start over. */
  rules: number;
  /** Strict: an unknown field is refused. Built from `manifestFields`. */
  manifest: z.ZodType<Manifest>;
  /** Files a package may have besides its manifest and NOTES.md. */
  files: RegExp;
  /** Modules of DimSum's own that the logic may import, by name: their source. */
  modules?: Readonly<Record<string, string>>;
  /** The functions the logic must export, given what the manifest declares. */
  functions?(manifest: Manifest): string[];
  /** The kind's own checks, once the files and the manifest are in order. `folder` is the package's name. */
  check?(snapshot: PackageSnapshot, manifest: Manifest, folder: string): PackageFinding[];
  /**
   * The program it runs, looked up now: it isn't part of the package, so it is looked up at every look. The person's
   * answer is for the place it was found at.
   */
  program?(manifest: Manifest): ProgramPlace;
  approval(manifest: Manifest, program?: string): ApprovalSummary;
  /** For a kind whose packages are tested against recordings of their program. Without it there is nothing to record. */
  evidence?: KindEvidence<Manifest>;
  /** How its packages are reviewed. Without it, one that has logic or runs a program can't be turned on at all. */
  review?: KindReview<Manifest>;
  /** How one is built from the app. Without it, the app doesn't offer to. */
  authoring?: KindAuthoring<Manifest>;
  /** Makes the package work, and returns what undoes it. */
  activate(installed: InstalledPackage<Manifest>): ActivePackage | Promise<ActivePackage>;
}
