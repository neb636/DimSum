import type { AgentProviderIcon } from "./models";

/** Something that stops a package. `check` is its name in plans/generated-extensions/security-and-review.md, such as P2. */
export interface PackageFinding {
  check: string;
  message: string;
  file?: string;
  line?: number;
}

/**
 * Where a package stands:
 * - draft: the checks found something;
 * - needs-recordings: the checks pass, and its program still has to be recorded;
 * - needs-tests: everything required is recorded, and this version didn't pass the tests on it, or wasn't tested yet;
 * - tested: every required recording is there and the tests pass. Whoever builds it says when it is ready;
 * - ready-for-review: that was said of this version, and the person can start the review. Also after one that gave no result;
 * - reviewing: reviewers are being asked about it now;
 * - review-failed: for good. Only a new version can be reviewed;
 * - needs-review: the checks pass, and this version of the app has no review for its kind;
 * - waiting-for-approval: only the person's answer is missing;
 * - on, off: approved, and turned on or off;
 * - failed: approved and turned on, but it couldn't start;
 * - stopped: it ran, and gave no usable answers. Turning it off and on tries it again.
 */
export const PACKAGE_STATES = ["draft", "needs-recordings", "needs-tests", "tested", "ready-for-review", "reviewing", "review-failed", "needs-review", "waiting-for-approval", "on", "off", "failed", "stopped"] as const;
export type PackageState = (typeof PACKAGE_STATES)[number];

/** An extension package in `~/.dimsum/extensions/`, as the main process judges it. The window only shows it. */
export interface PackageListing {
  /** `user:<folder>`, the same id a page extension there would have, so the same setting turns it off. */
  id: string;
  /** The folder's name. */
  folder: string;
  /** What the manifest calls it, or the folder's name while there is no readable manifest. */
  title: string;
  /** What sort of extension it is, in words. Absent while the manifest doesn't name a kind this build knows. */
  kind?: string;
  icon?: AgentProviderIcon;
  state: PackageState;
  /** The approved version is kept, and the folder now holds another one: where that one stands. */
  next?: Exclude<PackageState, "on" | "off" | "failed" | "stopped">;
  /** What is wrong with the version in the folder. */
  findings: PackageFinding[];
  /** The scenes that still have to be recorded, by what `dimsum extension record` calls them. */
  missing?: string[];
  /** Its kind records its program, so there may be recordings to look at. */
  records?: true;
  /** The last review of the version in the folder, or else of the approved one. */
  review?: PackageReview;
  /** Why an approved version can't run. */
  error?: string;
}

/** A program an extension can be built for, as the main process found it. */
export interface FoundProgram {
  command: string;
  path: string;
  /** What it printed for `--version`. Absent when it printed none. */
  version?: string;
  /** The folder in `~/.dimsum/extensions/` that already holds an extension for it: that one is continued, not made again. */
  existing?: string;
}

/** A package's folder, opened for an agent to work in: the window may use that one folder as a workspace from then on. */
export interface PreparedBuild {
  folder: string;
  title: string;
  /** The folder's absolute path. */
  path: string;
  /** What to ask the agent, for the person to read and send. The main process writes it. */
  prompt: string;
}

/** A review, as the window shows it. What failed is among the listing's findings. */
export interface PackageReview {
  /** void: the reviewer missed a flaw planted to test it, so nothing counts. incomplete: some passes have no answer. */
  state: "running" | "passed" | "failed" | "void" | "incomplete";
  /** The harness and its model, in words. */
  reviewer: string;
  /** It goes on, and is about a version that the folder no longer holds. */
  outdated?: true;
  /** The same harness had built the package. */
  sameAsBuilder?: true;
  /** found: it answered, and the version failed for what it said. undone: it gave no answer that counts. */
  passes: { label: string; state: "waiting" | "running" | "done" | "found" | "undone"; problem?: string }[];
  /** Minor findings, which don't stop it. */
  notes: PackageFinding[];
}

/** What a review would send, for the person to look at before they start it. */
export interface ReviewPlan {
  folder: string;
  title: string;
  /** Names everything it shows by its contents: the review starts only with what the person saw. */
  id: string;
  reviewers: {
    id: string; label: string; model: string; effort?: string;
    /** Why it can't be used now. */
    unavailable?: string;
    /** It had built the package. */
    builder?: true;
    /** How many requests it would get, and whether they only complete a review it has begun. */
    requests: number; resumes: boolean;
  }[];
  /** The reviewer to offer first. */
  suggested?: string;
  passes: string[];
  /** About how much is sent, over all requests of a whole review. */
  characters: number;
  notTested: string[];
  /** Everything the reviewers read. `earlier`: only one of them does. */
  sources: { part: "package" | "evidence" | "earlier"; name: string; about: string; text: string }[];
}
