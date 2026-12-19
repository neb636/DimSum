// Declared tasks and their runs, as the renderer and extensions see them. Pure types: no Node, DOM or schema library,
// so the SDK can re-export them. The file format's schema is in `tasks.ts`.
import type { ProgramStatus } from "./program-status";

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
/**
 * when-unseen: tell the person when they weren't looking, unless an agent started the run: it follows its own runs (the
 * default); always: agents' runs too; never.
 */
export type TaskNotify = "when-unseen" | "always" | "never";
/**
 * A task runs to the end; a service (a development server) keeps running while something shows it; a terminal program
 * (a REPL, a serial monitor, a remote shell) runs in a tab the person types into, until they end it.
 */
export type TaskKind = "task" | "service" | "terminal";

/**
 * How the app knows a service is ready: any HTTP answer at a path, a line of its output matching a pattern, or (when
 * nothing is declared) its port taking connections.
 */
export type ServiceReady = { http: string } | { output: string } | { port: true };

/** What a service declares besides its command. */
export interface ServiceInfo {
  /** Where it is opened, with `${port}` in it; loopback, so the app's frame can show it. */
  url: string;
  ready: ServiceReady;
  /** The person may share it on the local network (for a phone or a tablet). */
  lan: boolean;
}

/** Where a task was declared: `~/.dimsum/tasks.json`, `.dimsum/tasks.json` (checked in), `.dimsum/tasks.local.json`. */
export type TaskLayer = "user" | "workspace" | "local";

/** A task as `tasks.json` declares it, after the layers are merged (a later layer replaces a task with the same id). */
export interface TaskInfo {
  id: string;
  kind: TaskKind;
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
  /**
   * Globs of files the task runs besides the ones its command names (a script's imports, `package.json` for
   * `npm run`). For a task that gets secrets, approving it covers their contents too: a changed file asks again.
   */
  inputs: string[];
  /** Agents may run it, through the `dimsum` command in their sessions. */
  agents: boolean;
  notify: TaskNotify;
  /** Tasks run first, in order; the run fails if one of them does. */
  before: string[];
  /** For a service: its URL, how it becomes ready and whether it may be shared on the network. */
  service?: ServiceInfo;
}

export interface TaskDefinitions {
  tasks: TaskInfo[];
  /** A layer that couldn't be used, and why: its tasks are missing from `tasks`. */
  errors: { layer: TaskLayer; path: string; error: string }[];
}

export type TaskRunState = "awaiting-approval" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
export const ACTIVE_TASK_STATES: readonly TaskRunState[] = ["awaiting-approval", "queued", "running"];
export const isTaskRunActive = (run: Pick<TaskRun, "state">): boolean => ACTIVE_TASK_STATES.includes(run.state);

/**
 * Who asked for a run. `page`: the page an extension shows asked, through the page bridge. `agent`: the agent session in
 * that view, through the `dimsum` command (only main says so: a window can't ask as an agent).
 */
export type TaskRequester = { kind: "person" } | { kind: "extension"; id: string; page?: boolean } | { kind: "agent"; viewId: string };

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
  /** A service's run: it keeps going until nothing uses the service. */
  service?: boolean;
  /** A terminal program's run: its tab takes what the person types, and closing the tab ends it. */
  interactive?: boolean;
  /** What the program last said it is doing (OSC 7501), shown on its tab. */
  status?: ProgramStatus;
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

/** Whether the person hears that this run ended, if they weren't watching it. */
export const notifiesPerson = (run: Pick<TaskRun, "notify" | "state" | "startedBy">): boolean =>
  run.state !== "cancelled" && (run.notify === "always" || (run.notify === "when-unseen" && run.startedBy.kind !== "agent"));

/** What a viewer needs to show a run's output from now on: the screen so far, then output with a higher sequence. */
export interface TaskRunSnapshot {
  runId: string;
  sequence: number;
  screen: string;
  cols: number;
  rows: number;
}

export type ServiceStateName = "starting" | "ready" | "failed" | "stopped";

/**
 * A service in one workspace folder: each worktree and the repository's own checkout run their own, on their own port.
 * It starts when something first holds it (a preview, an extension) and stops a little while after the last lets go.
 */
export interface ServiceState {
  serviceId: string;
  label: string;
  root: string;
  state: ServiceStateName;
  /** Where the app's frame opens it, on this machine. */
  url?: string;
  /** Where another device on the local network opens it, while it is shared there. */
  lanUrl?: string;
  port?: number;
  /** Shared on the local network: the person allowed it in the app's own dialog. */
  lan: boolean;
  /** The service declares `lan: true`, so the person may share it. */
  lanAllowed: boolean;
  /** The run of its command (its output and log), once there is one. */
  runId?: string;
  /** Why it failed or stopped. */
  error?: string;
  /** How many previews and extensions hold it now. */
  leases: number;
}

export type TaskEvent =
  | { kind: "run"; run: TaskRun }
  /** A service changed state. */
  | { kind: "service"; service: ServiceState }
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
