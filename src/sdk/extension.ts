// An extension is a typed object with an `activate` function. The workbench's own features are extensions too: they
// receive the same context, so anything a first-party feature can contribute, a workspace extension can as well.
import type { ComponentType } from "react";
import type {
  CommandHandler, CommandOptions, LocalPreviewProps, MenuContribution, PanelDefinition, PromptContributor, PromptMenuDefinition,
  SettingsSectionDefinition, ViewDefinition, WidgetDefinition,
} from "./contributions";
import type { WorkbenchEventHandler, WorkbenchEventName } from "./events";
import type { SendGuard } from "./guards";
import type { FileBytes, FileContent, FileEntry, FileStat, FileWriteResult, SourceControlChange, SourceControlStatus } from "../shared/models";
import type {
  TaskArgSpec, TaskArgValue, TaskConcurrency, TaskDefinitions, TaskInfo, TaskLayer, TaskNotify, TaskProgress, TaskRequester, TaskRun, TaskRunState,
} from "../shared/task-types";

export type { FileBytes, FileContent, FileEntry, FileStat, FileWriteResult, SourceControlChange, SourceControlStatus };
export type { TaskArgSpec, TaskArgValue, TaskConcurrency, TaskDefinitions, TaskInfo, TaskLayer, TaskNotify, TaskProgress, TaskRequester, TaskRun, TaskRunState };

/** Undoes one registration or subscription. Disposing twice does nothing. */
export interface Disposable { dispose(): void }

/**
 * Where an extension comes from:
 * - builtin: part of the app;
 * - user: `~/.dimsum/extensions/<name>`, the person's own, in every workspace;
 * - workspace: `<workspace>/.dimsum/extensions/<name>`, checked in with one workspace and active only there.
 */
export type ExtensionLayer = "builtin" | "user" | "workspace";

export interface ExtensionInfo {
  /** `builtin:<name>`, `user:<name>` or `workspace:<name>`. */
  id: string;
  /** The extension's folder name (or a built-in feature's name); a user or workspace extension prefixes its ids with it. */
  name: string;
  layer: ExtensionLayer;
  /** The workspace a workspace extension belongs to. Its contributions appear only there. */
  workspaceId?: string;
  /** The workspace folder, for workspace extensions. */
  root?: string;
}

/** Files that changed under a watch's patterns, in one batch. */
export interface FileChanges {
  /** Paths that exist now: new or changed files (and folders the system named). */
  changed: string[];
  /** Paths that are gone. */
  deleted: string[];
  /** Something changed that couldn't be named (a file operation on many files): read again what you show. */
  unknown?: boolean;
}

/**
 * Files of the extension's own workspace, by path relative to the workspace folder (a worktree's own folder in a
 * worktree). Only workspace extensions have one. Nothing here reaches `.git` or leaves the workspace.
 */
export interface ExtensionFiles {
  /** A text file, up to 2 MB (a binary file reads as `binary: true` with no content). */
  read(path: string): Promise<FileContent>;
  list(path?: string): Promise<FileEntry[]>;
  /** Saves text over the version with `expectedHash`; null: the file must not exist yet. */
  write(path: string, content: string, expectedHash: string | null): Promise<FileWriteResult>;
  /** A whole file as bytes, up to 25 MB (models, sounds, pictures). */
  readBytes(path: string): Promise<FileBytes>;
  /** Saves bytes over the version with `expectedHash`, like `write`; up to 25 MB. */
  writeBytes(path: string, bytes: Uint8Array, expectedHash: string | null): Promise<FileWriteResult>;
  /** What is at the path, or null when nothing is. `hash` is there for files up to 25 MB. */
  stat(path: string): Promise<FileStat | null>;
  /** Creates a folder and any missing folders above it. */
  mkdir(path: string): Promise<void>;
  /**
   * Reads a text file, changes it and saves it, all-or-nothing: when someone else (an agent, a script, the person)
   * saved it in between, `change` runs again on their version, up to five times. `current` is null for a file that
   * doesn't exist yet. Return the new text, or undefined to leave the file as it is.
   */
  update(path: string, change: (current: string | null) => string | undefined | Promise<string | undefined>): Promise<{ changed: boolean; hash?: string }>;
  /**
   * Calls `listener` with batches of changes to files matching `patterns` (globs relative to the workspace:
   * `*.glb`, `public/audio/**`, `public/{audio,models}/**`; a pattern without a slash matches the name in any folder).
   * Changes by anyone count: the person, an agent, a script, git.
   * Build output and dependency folders (`node_modules`, `dist`, ...) are never reported.
   */
  watch(patterns: string | string[], listener: (changes: FileChanges) => void): Disposable;
}

/** Read-only source control for the extension's own workspace (Git today). */
export interface ExtensionSourceControl {
  /** Branch, changed files and what the provider supports; null when the folder isn't under source control. */
  status(): Promise<SourceControlStatus | null>;
  /**
   * A file's text as it was at the last commit (`head`, the default) or where this branch left the default branch
   * (`default`); null when it didn't exist there. Compare it with `files.read` to show what changed.
   */
  original(path: string, base?: "head" | "default"): Promise<string | null>;
}

/**
 * The tasks this workspace declares in `.dimsum/tasks.json` (and the person's own `tasks.local.json` and
 * `~/.dimsum/tasks.json`), run in the extension's own folder. The app runs them, not the extension: it asks the person
 * before a new or changed checked-in task, and before every run of a task with `confirm`; it puts in the task's
 * secrets and hides their values in the output. Runs carry on when the window reloads.
 */
export interface ExtensionTasks {
  /** The declared tasks, and any layer of `tasks.json` that couldn't be read. */
  definitions(): Promise<TaskDefinitions>;
  /**
   * Asks for a run with these arguments (checked against the task's `args`). Resolves at once with the run, which may
   * still be waiting for the person's approval; a `single` task that is already going gives back that run. Rejects
   * for an unknown task or arguments that don't fit. `show` opens its output in a tab.
   */
  run(taskId: string, args?: Record<string, TaskArgValue>, options?: { show?: boolean }): Promise<TaskRun>;
  /** A run of this workspace by id, as last heard. */
  get(runId: string): TaskRun | undefined;
  /** This workspace's runs, oldest first: active ones and the recent finished ones. */
  list(taskId?: string): TaskRun[];
  /** Resolves with the run once it has ended (succeeded, failed or cancelled). */
  wait(runId: string): Promise<TaskRun>;
  cancel(runId: string): Promise<void>;
  /** Opens (or shows again) the run's output in a tab of this workspace, with Cancel and Run again. */
  open(runId: string): void;
  /** A React hook: the run, drawn again whenever it changes. */
  useRun(runId: string | undefined): TaskRun | undefined;
  /** A React hook: this workspace's runs (of one task), oldest first. */
  useRuns(taskId?: string): TaskRun[];
}

/**
 * Secrets of this workspace's repository, shared by its worktrees and its own checkout. Write-only: nothing gives a
 * value back. A task that lists a secret gets it in its environment; extension code, pages and agents never do.
 */
export interface ExtensionSecrets {
  /** Whether each is set; by default the names this workspace's tasks use. */
  status(names?: string[]): Promise<{ name: string; set: boolean }[]>;
  /** Opens Settings ▸ Secrets with the app's masked field for this name. Resolves whether the person saved one. */
  set(name: string): Promise<boolean>;
  delete(name: string): Promise<void>;
}

export interface NotificationAction {
  label: string;
  run: () => void;
}

export interface NotificationOptions {
  title: string;
  body?: string;
  tone?: "info" | "success" | "warning" | "error";
  /** 0 to 1 draws a bar; "indeterminate" a moving one. */
  progress?: number | "indeterminate";
  /** Buttons on the notification; choosing one closes it. */
  actions?: NotificationAction[];
  /** How long it stays, in ms; 0 keeps it until closed. Default: 6 s, or until closed with progress or actions. */
  timeout?: number;
  /** Also show it as a system notification when the app's window isn't in front (finished long work, say). */
  system?: boolean;
}

/** A notification already shown: change it as work moves on (a new `timeout` starts its clock again), or close it. */
export interface NotificationHandle extends Disposable {
  update(patch: Partial<Omit<NotificationOptions, "system">>): void;
  close(): void;
}

/**
 * Everything an extension can do. Each `register`/`on` returns a Disposable that is also added to `subscriptions`, so
 * an extension that needs no clean-up of its own just registers things: they all go when it deactivates or reloads.
 *
 * Ids: an extension from a user or workspace folder must prefix the ids it registers with `<name>.`; the
 * prefix shows where each contribution came from and keeps extensions from replacing each other's.
 */
export interface ExtensionContext {
  readonly extension: ExtensionInfo;
  readonly subscriptions: Disposable[];
  views: { register(definition: ViewDefinition): Disposable };
  panels: { register(definition: PanelDefinition): Disposable };
  widgets: { register(definition: WidgetDefinition): Disposable };
  /** A section of Settings with its own sidebar entry. */
  settings: { register(definition: SettingsSectionDefinition): Disposable };
  commands: {
    register<TArgs = unknown, TResult = unknown>(id: string, handler: CommandHandler<TArgs, TResult>, options?: CommandOptions<TArgs>): Disposable;
    /** Runs a command: one of this extension's, another extension's, or one of the app's public commands (see the guide). */
    execute<TResult = unknown>(id: string, args?: unknown): Promise<TResult>;
  };
  /** Short messages in the corner of the window, with optional progress and buttons. */
  notifications: { show(options: NotificationOptions): NotificationHandle };
  promptMenus: { register(menu: PromptMenuDefinition): Disposable };
  promptContributors: { register(contributor: PromptContributor): Disposable };
  contextMenus: { register(contribution: MenuContribution): Disposable };
  /** Guards run before every send, in order; one block refuses it, warnings ask the person once. */
  beforeSend(guards: SendGuard | SendGuard[]): Disposable;
  events: { on<K extends WorkbenchEventName>(name: K, handler: WorkbenchEventHandler<K>): Disposable };
  /** Undefined outside a workspace extension. */
  files?: ExtensionFiles;
  /** Undefined outside a workspace extension. */
  sourceControl?: ExtensionSourceControl;
  /** Declared tasks, run in this workspace's folder. Undefined outside a workspace extension. */
  tasks?: ExtensionTasks;
  /** This repository's secrets, write-only. Undefined outside a workspace extension. */
  secrets?: ExtensionSecrets;
  /** Components the app draws for an extension's own views and panels. */
  ui: {
    /** A page served on this machine (a development server), in a sandboxed frame. */
    LocalPreview: ComponentType<LocalPreviewProps>;
    /** A run's output, read-only, as the task's tab shows it (colours and progress included). */
    TaskOutput: ComponentType<{ runId: string }>;
  };
}

export interface ExtensionDefinition {
  /** Shown in the Extensions panel. Defaults to the folder name. */
  name?: string;
  description?: string;
  activate(context: ExtensionContext): void | Disposable | Promise<void | Disposable>;
}

/** Identity at runtime; it exists so `export default defineExtension({...})` is checked against the contract. */
export const defineExtension = (definition: ExtensionDefinition): ExtensionDefinition => definition;
