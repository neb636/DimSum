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
 * - needs-review: the checks pass, and the review that must follow doesn't exist in this build yet;
 * - waiting-for-approval: only the person's answer is missing;
 * - on, off: approved, and turned on or off;
 * - failed: approved and turned on, but it couldn't start;
 * - stopped: it ran, and gave no usable answers. Turning it off and on tries it again.
 */
export const PACKAGE_STATES = ["draft", "needs-review", "waiting-for-approval", "on", "off", "failed", "stopped"] as const;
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
  next?: "draft" | "needs-review" | "waiting-for-approval";
  /** What is wrong with the version in the folder. */
  findings: PackageFinding[];
  /** Why an approved version can't run. */
  error?: string;
}
