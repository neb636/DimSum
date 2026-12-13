import type { z } from "zod";
import type { PackageFinding } from "../../../shared/extension-packages";
import type { PackageManifest } from "../manifest";
import type { LogicSandbox } from "../sandbox";
import type { PackageSnapshot } from "../snapshot";

/** What the approval dialog says about a package: its question, and the facts that decide the answer, in order. */
export interface ApprovalSummary {
  /** Completes `Allow "<name>" …?`, such as "to run as an agent". */
  question: string;
  facts: { label: string; value: string }[];
  /** What allowing it means for the person. */
  consequence: string;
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
}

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
  approval(manifest: Manifest): ApprovalSummary;
  /** Makes the package work, and returns what undoes it. */
  activate(installed: InstalledPackage<Manifest>): { dispose(): void } | Promise<{ dispose(): void }>;
}

/** The kinds this build has. None yet: the agent CLI is the first, with milestone 3 of plans/generated-extensions. */
export const EXTENSION_KINDS: readonly ExtensionKind[] = [];
