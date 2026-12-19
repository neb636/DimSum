// An extension is a typed object with an `activate` function. The workbench's own features are extensions too: they
// receive the same context, so anything a first-party feature can contribute, a workspace extension can as well.
import type { ComponentType } from "react";
import type {
  CommandHandler, CommandOptions, EmbeddedViewProps, FileViewerDefinition, KeybindingDefinition, LocalPreviewProps, MenuContribution, PanelDefinition,
  PromptContributor, PromptInputOptions, PromptMenuDefinition, PromptPickItem, PromptPickOptions, SettingsSectionDefinition, SplitProps, ViewDefinition, WidgetDefinition,
} from "./contributions";
import type { WorkbenchEventHandler, WorkbenchEventName } from "./events";
import type { SendGuard } from "./guards";
import type {
  AgentTurn, AgentTurnDiff, CheckpointChange, FileBytes, FileContent, FileEntry, FileStat, FileWriteResult, SourceControlChange, SourceControlStatus,
} from "../shared/models";
import type {
  ServiceInfo, ServiceReady, ServiceState, ServiceStateName, TaskArgSpec, TaskArgValue, TaskConcurrency, TaskDefinitions, TaskInfo, TaskKind, TaskLayer,
  TaskNotify, TaskProgress, TaskRequester, TaskRun, TaskRunState,
} from "../shared/task-types";
import type { ProgramState, ProgramStatus } from "../shared/program-status";

export type { ProgramState, ProgramStatus };

export type { AgentTurn, AgentTurnDiff, CheckpointChange, FileBytes, FileContent, FileEntry, FileStat, FileWriteResult, SourceControlChange, SourceControlStatus };
export type {
  ServiceInfo, ServiceReady, ServiceState, ServiceStateName, TaskArgSpec, TaskArgValue, TaskConcurrency, TaskDefinitions, TaskInfo, TaskKind, TaskLayer,
  TaskNotify, TaskProgress, TaskRequester, TaskRun, TaskRunState,
};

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

/** A hold on a service: it keeps running (or starts) until every hold is disposed, then stops after a short grace. */
export interface ServiceLease extends Disposable {
  /** The service as it was when the hold was taken; follow it with `get`, `use` or the `service.state` event. */
  readonly service: ServiceState;
}

/**
 * The services this workspace declares (`"kind": "service"` in tasks.json): development servers the app starts in the
 * extension's own folder, on a port it picks, so each worktree runs its own. A service runs while something holds it
 * (a lease, a `use`, a `LocalPreview` with `service`) and stops a little after the last lets go. Starting one asks the
 * person as a task does: once for a new or changed command, every time with `confirm`.
 */
export interface ExtensionServices {
  /** Holds the service until the lease is disposed (or the extension stops), starting it if it isn't running. */
  acquire(serviceId: string): Promise<ServiceLease>;
  /** A React hook: holds the service while the component is mounted and draws again when it changes. */
  use(serviceId: string | undefined): ServiceState | undefined;
  /** The service as last heard, if anything holds it. */
  get(serviceId: string): ServiceState | undefined;
  /** This workspace's services that something holds. */
  list(): ServiceState[];
  /** Stops it and starts it again. Only a service something holds. */
  restart(serviceId: string): Promise<ServiceState>;
  /**
   * Shares it on the local network, so a phone or a tablet can open `lanUrl`, or stops sharing it; it restarts either
   * way. Sharing asks the person first in the app's own dialog, and needs `"lan": true` in tasks.json.
   */
  setLan(serviceId: string, on: boolean): Promise<ServiceState>;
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

/** What an agent session is doing, as its status shows it. */
export type AgentActivity = "none" | "starting" | "ready" | "working" | "waiting" | "stopped";

/**
 * One agent session, as an integration that hands sessions on (to another machine, a queue, a report) needs it: where
 * it runs, which harness runs it, and the conversation its CLI can pick up again.
 */
export interface AgentSessionInfo {
  /** The session's view. */
  viewId: string;
  workspaceId: string;
  title: string;
  /** The harness chosen for it ("claude", "codex", ...), once one is. */
  providerId?: string;
  /** The folder its CLI runs in: the workspace's, or its own worktree's. */
  folder: string;
  activity: AgentActivity;
  /** The CLI's own name for the conversation, once it has one: what that CLI resumes it by. */
  conversationId?: string;
}

/**
 * Agent sessions of the extension's workspace (all of them, for a user extension): their turns, what each changed,
 * and putting a turn's changes back. A session is a view of type "agent": make one with `views.create` (a child view
 * runs in the workspace's own folder) and draw it with `ui.EmbeddedView`; fill in its composer with the
 * `agent.composer.*` commands.
 */
export interface ExtensionAgents {
  /** Every agent session open in the workspace, in tab order; a session that hasn't started says "none". */
  sessions(): AgentSessionInfo[];
  /** A React hook: `sessions()`, drawn again when one opens, closes or changes what it is doing. */
  useSessions(): AgentSessionInfo[];
  /** The session's turns so far, oldest first (the running session's; the last 50). */
  turns(viewId: string): AgentTurn[];
  /** A React hook: the session's turns, drawn again whenever one starts, waits or ends. */
  useTurns(viewId: string | undefined): AgentTurn[];
  /** A React hook: what the session is doing now; "none" before its CLI starts. */
  useActivity(viewId: string | undefined): AgentActivity;
  /** One file a finished turn changed, as it was at the turn's start and at its end. */
  diff(turnId: string, path: string): Promise<AgentTurnDiff>;
  /**
   * Asks the person, in the app's own dialog, whether to put the files the turn changed back as they were at its
   * start; a file edited since then is overwritten only when they say so. Resolves whether anything was put back.
   */
  revert(turnId: string): Promise<boolean>;
}

export interface ExtensionPrompts {
  input(options: PromptInputOptions): Promise<string | undefined>;
  pick(options: PromptPickOptions & { multiple: true }): Promise<PromptPickItem[] | undefined>;
  pick(options: PromptPickOptions): Promise<PromptPickItem | undefined>;
}

/** A view to open: `views.create`. */
export interface ViewCreateOptions {
  /** The view type: "agent", "terminal", or one an extension registered. */
  type: string;
  /** Defaults to the type's own title. */
  title?: string;
  /** The view's saved state to start from, merged over what the type starts with. */
  state?: Record<string, unknown>;
  /**
   * Make it a child of this view (one of the same workspace): drawn inside it with `ui.EmbeddedView` instead of as a
   * tab, until the person opens it in a tab, and closed with it. An agent child runs in the workspace's own folder.
   */
  parentViewId?: string;
  /** Where to open it, for a user extension (default: the workspace shown). A workspace extension's open in its own. */
  workspaceId?: string;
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
  views: {
    register(definition: ViewDefinition): Disposable;
    /** Opens a view and resolves with its id: a tab that is shown, or, with `parentViewId`, a child view that isn't. */
    create(options: ViewCreateOptions): string;
  };
  panels: { register(definition: PanelDefinition): Disposable };
  widgets: { register(definition: WidgetDefinition): Disposable };
  /** A section of Settings with its own sidebar entry. */
  settings: { register(definition: SettingsSectionDefinition): Disposable };
  commands: {
    register<TArgs = unknown, TResult = unknown>(id: string, handler: CommandHandler<TArgs, TResult>, options?: CommandOptions<TArgs>): Disposable;
    /** Runs a command: one of this extension's, another extension's, or one of the app's public commands (see the guide). */
    execute<TResult = unknown>(id: string, args?: unknown): Promise<TResult>;
  };
  /**
   * Default keys for commands. Each shows in Settings ▸ Keyboard shortcuts, where the person can move it or take it away.
   */
  keybindings: { register(binding: KeybindingDefinition): Disposable };
  /**
   * Questions the app asks the person in its own box, where the command palette shows. Each resolves with the answer,
   * or undefined when the person dismissed it. A command should take its answers as arguments and ask only for what
   * is missing, so a key binding or an agent can run it without anyone there to answer.
   */
  prompts: ExtensionPrompts;
  /** Other ways to show files of some kind, inside the file's tab. */
  fileViewers: { register(definition: FileViewerDefinition): Disposable };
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
  /** Declared services (development servers), run in this workspace's folder. Undefined outside a workspace extension. */
  services?: ExtensionServices;
  /** Agent sessions: their turns, what each changed, and undo. */
  agents: ExtensionAgents;
  /** Components the app draws for an extension's own views and panels. */
  ui: {
    /** A page served on this machine (a development server, or a declared service), in a sandboxed frame. */
    LocalPreview: ComponentType<LocalPreviewProps>;
    /** A QR code of `value` (a service's `lanUrl`, say), drawn dark on light so phones can read it in either theme. */
    QrCode: ComponentType<{ value: string; size?: number; label?: string }>;
    /** A run's output, read-only, as the task's tab shows it (colours and progress included). */
    TaskOutput: ComponentType<{ runId: string }>;
    /** Another view of this workspace drawn here, such as an agent session the extension made as its child view. */
    EmbeddedView: ComponentType<EmbeddedViewProps>;
    /** Two panes and a handle to resize them. */
    Split: ComponentType<SplitProps>;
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
