import { z } from "zod";
import type { FoundProgram, PackageFinding, PackageListing, PackageState, PreparedBuild, ReviewPlan } from "./extension-packages";
import type { RecordedScene, RecordingEvent, RecordingSnapshot } from "./recordings";
import { repoInstructionsFileSchema } from "./schemas";
import { tasksFileSchema } from "./tasks";
import { keybindingsFileSchema } from "./keybindings";

/**
 * Layered configuration and extensions:
 * - user: `~/.dimsum/<name>.json` and `~/.dimsum/extensions/`, the person's own, in every workspace;
 * - workspace: `<workspace>/.dimsum/<name>.json` and `<workspace>/.dimsum/extensions/`, checked in, for everyone there;
 * - local: `<workspace>/.dimsum/<name>.local.json`, the person's own, for one workspace, never committed.
 */
export const DIMSUM_IPC = {
  configRead: "dimsum:config-read",
  configWrite: "dimsum:config-write",
  /** The person's own folder changed; workspace folders are watched through the files API. */
  userChanged: "dimsum:user-changed",
  /** A workspace was trusted, or all trust was taken back: what its layers may do (`ConfigLayers.trusted`) changed. */
  trustChanged: "dimsum:trust-changed",
  extensionsList: "dimsum:extensions-list",
  extensionsLoad: "dimsum:extensions-load",
  extensionsTrust: "dimsum:extensions-trust",
  extensionsScaffold: "dimsum:extensions-scaffold",
  extensionsStatus: "dimsum:extensions-status",
  extensionsRequestApproval: "dimsum:extensions-request-approval",
  extensionsDevelop: "dimsum:extensions-develop",
  packagesList: "dimsum:packages-list",
  packagesRequestApproval: "dimsum:packages-request-approval",
  packagesChanged: "dimsum:packages-changed",
  packagesFindProgram: "dimsum:packages-find-program",
  packagesCreate: "dimsum:packages-create",
  packagesContinue: "dimsum:packages-continue",
  packagesReveal: "dimsum:packages-reveal",
  packagesRemovable: "dimsum:packages-removable",
  packagesRemove: "dimsum:packages-remove",
  packagesRecord: "dimsum:packages-record",
  packagesRecordings: "dimsum:packages-recordings",
  packagesReviewPlan: "dimsum:packages-review-plan",
  packagesReviewStart: "dimsum:packages-review-start",
  packagesReviewStop: "dimsum:packages-review-stop",
  recordingAttach: "dimsum:recording-attach",
  recordingInput: "dimsum:recording-input",
  recordingContinue: "dimsum:recording-continue",
  recordingAnswer: "dimsum:recording-answer",
  recordingStop: "dimsum:recording-stop",
  recordingEvent: "dimsum:recording-event",
} as const;

export type ConfigScope = "user" | "workspace" | "local";

/** `settings.json`: small switches that layer like instructions do. */
export const dimsumSettingsSchema = z.object({
  version: z.literal(1),
  extensions: z.object({
    /** Extension ids (`user:<name>`, `workspace:<name>`) turned off. A layer can only add to this list. */
    disabled: z.array(z.string()).optional(),
  }).optional(),
});
export type DimsumSettings = z.infer<typeof dimsumSettingsSchema>;

/** The documents that may be read and written in layers, each with its own schema. Nothing else can be. */
export const CONFIG_DOCUMENTS = {
  instructions: repoInstructionsFileSchema,
  settings: dimsumSettingsSchema,
  /** Declared tasks: programs the app may run in the workspace (`shared/tasks.ts`). */
  tasks: tasksFileSchema,
  /** Keyboard shortcuts: which key runs which command (`shared/keybindings.ts`). */
  keybindings: keybindingsFileSchema,
} as const;
export type ConfigName = keyof typeof CONFIG_DOCUMENTS;
export const configNameSchema = z.enum(Object.keys(CONFIG_DOCUMENTS) as [ConfigName, ...ConfigName[]]);

/** One layer's file as last read: its parsed value, or why it couldn't be used. `hash` guards the next write. */
export type ConfigDocument =
  | { status: "ok"; value: unknown; hash: string; path: string }
  | { status: "invalid"; error: string; hash?: string; path: string };

export interface ConfigLayers {
  user?: ConfigDocument;
  workspace?: ConfigDocument;
  local?: ConfigDocument;
  /** The workspace layer was read from a file this app used to keep it in (`.workbench/instructions.json`). */
  legacyWorkspace?: boolean;
  /** The folder the local layer was read from when it isn't the workspace's own: a worktree's are its repository's. */
  localRoot?: string;
  /** Whether the person trusts the workspace to run its programs and extensions. What a workspace's files may only do then is decided by this. */
  trusted?: boolean;
}

export const configReadSchema = z.object({ name: configNameSchema, root: z.string().optional() });
export const configWriteSchema = z.object({
  name: configNameSchema,
  scope: z.enum(["user", "workspace", "local"]),
  root: z.string().optional(),
  value: z.unknown(),
  /** The hash last read; null: the file must not exist yet. */
  expectedHash: z.string().nullable(),
});

export type ConfigWriteResult = { ok: true; hash: string } | { ok: false; reason: "changed" };

export interface ExtensionListing {
  /** `user:<name>` or `workspace:<name>`. */
  id: string;
  name: string;
  layer: "user" | "workspace";
  /** The workspace folder, for workspace extensions. */
  root?: string;
  /** The entry file, relative to its layer folder (`extensions/<name>/index.tsx`). */
  entry: string;
  /** Workspace extensions run only in a workspace the person trusts. A user extension is approved by its contents instead, when it is loaded. */
  trusted: boolean;
  /** A user extension whose edits run without asking, until the app closes. */
  developing?: true;
}

/** A user extension the person hasn't allowed as it is now: never allowed, or changed since. */
export type ApprovalNeeded = "new" | "changed";
/** `inputs`: the files the bundle was built from, relative to the workspace (or `~/.dimsum`), with `/` separators. */
export type ExtensionLoadResult = { ok: true; url: string; inputs: string[] } | { ok: false; error: string; approval?: ApprovalNeeded };

export const extensionsListSchema = z.object({ root: z.string().optional() });
export const extensionLoadSchema = z.object({ id: z.string().regex(/^(user|workspace):[A-Za-z0-9][A-Za-z0-9._-]*$/), root: z.string().optional() });
export const userExtensionSchema = z.object({ id: z.string().regex(/^user:[A-Za-z0-9][A-Za-z0-9._-]*$/) });
export const extensionDevelopSchema = userExtensionSchema.extend({ on: z.boolean() });
export const EXTENSION_STATUSES = ["running", "failed", "waiting-for-trust", "waiting-for-approval", "disabled"] as const;
/** What an extension is doing, as written to its `.status.json` (the file adds `at`, the time of the report). */
export interface ExtensionStatusReport { status: (typeof EXTENSION_STATUSES)[number]; error?: string; stack?: string }
/** The same file in a package's folder, written by the main process: its state, and what to fix. */
export interface PackageStatusReport { status: PackageState; next?: PackageListing["next"]; findings?: PackageFinding[]; missing?: string[]; error?: string }
export const extensionStatusSchema = extensionLoadSchema.extend({
  status: z.enum(EXTENSION_STATUSES),
  error: z.string().max(10_000).optional(),
  stack: z.string().max(20_000).optional(),
});
export const extensionNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use lowercase letters, digits and dashes.");
/** A package is named by its folder. Any name the listing has may be asked about; what isn't a package is refused there. */
export const packageRequestSchema = z.object({ folder: z.string().max(255) });
/** What the person typed in Add a CLI…. The kind that builds from it checks both again (src/main/extension-packages). */
export const findProgramSchema = z.object({ command: z.string().max(200) });
export const packageCreateSchema = findProgramSchema.extend({ documentation: z.string().max(2_000).optional() });
export const reviewStartSchema = packageRequestSchema.extend({ reviewer: z.string().max(100), seen: z.string().max(100) });
export const recordingRequestSchema = z.object({ id: z.string().max(100) });
export const recordingInputSchema = recordingRequestSchema.extend({ data: z.string().max(64 * 1024) });
export const recordingAnswerSchema = recordingRequestSchema.extend({ ask: z.number().int(), choice: z.string().max(40) });
export const extensionScaffoldSchema = z.object({ root: z.string(), name: extensionNameSchema });

export interface DimsumApi {
  config: {
    read: (name: ConfigName, root?: string) => Promise<ConfigLayers>;
    write: (name: ConfigName, scope: ConfigScope, root: string | undefined, value: unknown, expectedHash: string | null) => Promise<ConfigWriteResult>;
    /** Something in `~/.dimsum` changed. Returns unsubscribe. */
    onUserChanged: (listener: () => void) => () => void;
    /** A workspace was trusted, or trust was reset: `trusted` in what `read` gives may differ now. Returns unsubscribe. */
    onTrustChanged: (listener: () => void) => () => void;
  };
  extensions: {
    /** User extensions, and with `root` that workspace's too. */
    list: (root?: string) => Promise<ExtensionListing[]>;
    /** Bundles the extension and returns a script URL that defines it. */
    load: (id: string, root?: string) => Promise<ExtensionLoadResult>;
    /** Asks the person to trust the workspace's programs and extensions. Rejects when they decline. */
    trust: (root: string) => Promise<void>;
    /** Has the main process ask the person to allow a user extension as it is now. False when they decline. */
    requestApproval: (id: string) => Promise<boolean>;
    /** Lets a user extension's edits run as they are saved, until the app closes: asks the person first. Resolves with whether it is on. */
    develop: (id: string, on: boolean) => Promise<boolean>;
    /** Creates `.dimsum/extensions/<name>/` with a starter extension, its types, and the guide for agents. */
    scaffold: (root: string, name: string) => Promise<{ entry: string }>;
    /** Writes the extension's `.status.json` so an agent editing it can see whether it runs. Does nothing if its folder is gone. */
    reportStatus: (id: string, root: string | undefined, report: ExtensionStatusReport) => Promise<void>;
  };
  /** Extension packages in `~/.dimsum/extensions/`. The main process decides everything about them. */
  packages: {
    list: () => Promise<PackageListing[]>;
    /** Has the main process ask the person to allow the package as it is now. False when they decline. */
    requestApproval: (folder: string) => Promise<boolean>;
    /** Hears every change of the list. Returns unsubscribe. */
    onChanged: (listener: (packages: PackageListing[]) => void) => () => void;
    /** The program a command names, and its version, which runs it once with `--version`. Rejects, with the reason, for one no extension may use. */
    findProgram: (command: string) => Promise<FoundProgram>;
    /** Makes the folder of a new agent CLI package, with a starter that passes the checks, and opens it. */
    create: (request: { command: string; documentation?: string }) => Promise<PreparedBuild>;
    /** Opens a package's folder again, with what to ask the agent next, going by where the package stands. */
    continueBuild: (folder: string) => Promise<PreparedBuild>;
    /** Shows the package's folder in the system's file manager. */
    reveal: (folder: string) => Promise<void>;
    /** The path of the folder that `remove` would move. Rejects, with the reason, while it is being recorded or reviewed. */
    removable: (folder: string) => Promise<string>;
    /** Moves the package's folder to the Trash, which turns it off. */
    remove: (folder: string) => Promise<void>;
    /** Has the main process ask the person to record the approved package's program again. Resolves once that has ended; false when they decline. */
    record: (folder: string) => Promise<boolean>;
    /** What was recorded of a package's program, with the screens. */
    recordings: (folder: string) => Promise<RecordedScene[]>;
    /** Everything a review of the version in the folder would send, and who could do it. Sends nothing. */
    reviewPlan: (folder: string) => Promise<ReviewPlan>;
    /** Has the main process ask the person whether to send it. `seen` is the `id` of the plan they looked at. Resolves once the review goes on; false when they decline. */
    startReview: (folder: string, reviewer: string, seen: string) => Promise<boolean>;
    stopReview: (folder: string) => Promise<void>;
  };
  /** The recording going on in this window, which `onEvent` tells about. One at a time. */
  recording: {
    attach: (id: string) => Promise<RecordingSnapshot>;
    /** What the person types. It reaches the program only while it is their turn. */
    input: (id: string, data: string) => void;
    /** The person has answered the program in the terminal. */
    proceed: (id: string) => Promise<void>;
    /** What the person says the frozen screen shows. */
    answer: (id: string, ask: number, choice: string) => Promise<void>;
    stop: (id: string) => Promise<void>;
    onEvent: (listener: (event: RecordingEvent) => void) => () => void;
  };
}
