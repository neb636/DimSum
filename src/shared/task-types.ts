// Declared tasks and their runs, as the renderer and extensions see them. Pure types: no Node, DOM or schema library,
// so the SDK can re-export them. The file format's schema is in `tasks.ts`.

/** A value an argument can take: what the task's `args` declare, after checking. */
export type TaskArgValue = string | number | boolean | string[];

/** One declared argument, a small subset of JSON Schema. Without `default` or `optional` it must be given. */
export type TaskArgSpec = { description?: string; optional?: boolean } & (
  | { type: "string"; pattern?: string; enum?: string[]; minLength?: number; maxLength?: number; default?: string }
  | { type: "number" | "integer"; minimum?: number; maximum?: number; default?: number }
  | { type: "boolean"; default?: boolean }
  | { type: "array"; items: { type: "string"; pattern?: string; enum?: string[] }; minItems?: number; maxItems?: number; default?: string[] }
);

/** single: asking again while one runs gives back that run; queue: the next waits its turn; parallel: no limit. */
export type TaskConcurrency = "single" | "queue" | "parallel";
/** when-unseen: tell the person when they weren't looking (the default); always; never. */
export type TaskNotify = "when-unseen" | "always" | "never";
/** Where a task was declared: `~/.dimsum/tasks.json`, `.dimsum/tasks.json` (checked in), `.dimsum/tasks.local.json`. */
export type TaskLayer = "user" | "workspace" | "local";

/** A task as `tasks.json` declares it, after the layers are merged (a later layer replaces a task with the same id). */
export interface TaskInfo {
  id: string;
  label: string;
  description?: string;
  layer: TaskLayer;
  /** The program and its arguments, with `${name}` where an argument goes. Never run through a shell. */
  command: string[];
  /** A folder inside the workspace to run in; the workspace folder when absent. */
  cwd?: string;
  args: Record<string, TaskArgSpec>;
  /** Secret names put into the task's environment. */
  secrets: string[];
  /** Why the person is asked before every run (it spends money, it publishes something). */
  confirm?: { reason: string };
  concurrency: TaskConcurrency;
  /** Globs of the files the task writes; a finished run reports which of them changed. */
  outputs: string[];
  /** Agents may run it (through the `dimsum` CLI, in a later version). */
  agents: boolean;
  notify: TaskNotify;
  /** Tasks run first, in order; the run fails if one of them does. */
  before: string[];
}

export interface TaskDefinitions {
  tasks: TaskInfo[];
  /** A layer that couldn't be used, and why: its tasks are missing from `tasks`. */
  errors: { layer: TaskLayer; path: string; error: string }[];
}

export type TaskRunState = "awaiting-approval" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
export const ACTIVE_TASK_STATES: readonly TaskRunState[] = ["awaiting-approval", "queued", "running"];
export const isTaskRunActive = (run: Pick<TaskRun, "state">): boolean => ACTIVE_TASK_STATES.includes(run.state);

/** Who asked for a run. */
export type TaskRequester = { kind: "person" } | { kind: "extension"; id: string };

/**
 * How far a run is, from the standard terminal progress sequence (OSC 9;4, `ESC ] 9 ; 4 ; state ; percent BEL`) and
 * its window title (OSC 2), which becomes `label`.
 */
export interface TaskProgress {
  /** 0 to 1; absent while indeterminate. */
  value?: number;
  state: "normal" | "indeterminate" | "error" | "paused";
  label?: string;
}

/** One run of a task in one workspace folder. Runs live in the main process and outlive window reloads, not the app. */
export interface TaskRun {
  id: string;
  taskId: string;
  label: string;
  /** The workspace folder (a worktree's own folder, or the repository's checkout). */
  root: string;
  args: Record<string, TaskArgValue>;
  /** The program and arguments it runs, with the arguments filled in. Secret values are never here. */
  command: string[];
  /** Names of the secrets in its environment. */
  secrets: string[];
  state: TaskRunState;
  startedBy: TaskRequester;
  /** A task run first because this one's `before` named it. */
  parentRunId?: string;
  notify: TaskNotify;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  exitCode?: number;
  /** Why it failed or was cancelled, when the exit code doesn't say (not approved, a missing secret, a `before` task). */
  error?: string;
  progress?: TaskProgress;
  /** Files matching the task's `outputs` that it created, changed or deleted, relative to `root`. */
  changedFiles?: string[];
}

/** What a viewer needs to show a run's output from now on: the screen so far, then output with a higher sequence. */
export interface TaskRunSnapshot {
  runId: string;
  sequence: number;
  screen: string;
  cols: number;
  rows: number;
}

export type TaskEvent =
  | { kind: "run"; run: TaskRun }
  | { kind: "output"; runId: string; root: string; sequence: number; data: string }
  /** The person clicked a system notification about this run: show it. */
  | { kind: "show"; runId: string };

/** Secrets of one repository, shared by its worktrees and its own checkout. Values never leave the main process. */
export interface SecretsStatus {
  /** The repository's folder, which names it to the person. */
  repository: string;
  /** False when the system offers no encrypted storage: nothing can be saved. */
  available: boolean;
  secrets: { name: string; set: boolean; /** Tasks that use it. */ tasks: string[] }[];
}
