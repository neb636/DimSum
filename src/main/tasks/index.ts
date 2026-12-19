import { app, BrowserWindow, dialog, Notification, shell } from "electron";
import path from "node:path";
import {
  mergeTaskLayers, SERVICES_IPC, serviceAcquireSchema, serviceLanSchema, serviceLeaseSchema, serviceRefSchema, TASKS_IPC, taskDefinitionsRequestSchema,
  taskInputSchema, taskResizeSchema, taskRunIdSchema, taskRunRequestSchema, type TasksFile,
} from "../../shared/tasks";
import { notifiesPerson, type ServiceState, type TaskDefinitions, type TaskEvent, type TaskInfo, type TaskLayer, type TaskRequester, type TaskRun } from "../../shared/task-types";
import { readLayers } from "../config-layers";
import { handle } from "../ipc";
import type { WorkspaceRoots } from "../workspace-files";
import { authorizeWorkspaceExecution } from "../workspace-trust";
import { TaskApprovals, type ApprovedCommand } from "./approvals";
import { ServiceManager } from "./service-manager";
import { pruneTaskLogs, TaskService, type TaskConfirmation } from "./task-service";

export interface TasksHost {
  roots: WorkspaceRoots;
  /** The repository a workspace folder belongs to (see `SourceControlProvider.repository`). */
  repository: (root: string) => Promise<string>;
  secrets: (repository: string, names: string[]) => Promise<Record<string, string>>;
  /** Brings a window forward, opening one when there is none. */
  showWindow: () => void;
  /** Extra environment for every run (`dimsum` on its `PATH`). */
  environment: () => Record<string, string>;
}

/** A workspace's tasks from `~/.dimsum/tasks.json`, `.dimsum/tasks.json` and `.dimsum/tasks.local.json` (its repository's, in a worktree). */
export async function readTaskDefinitions(roots: WorkspaceRoots, root: string): Promise<TaskDefinitions> {
  const layers = await readLayers("tasks", root, roots.personalRoot(root));
  const errors: TaskDefinitions["errors"] = [];
  const order: TaskLayer[] = ["user", "workspace", "local"];
  const files = order.map((layer) => {
    const document = layers[layer];
    if (document?.status === "invalid") errors.push({ layer, path: document.path, error: document.error });
    return { layer, file: document?.status === "ok" ? document.value as TasksFile : undefined };
  });
  return { tasks: mergeTaskLayers(files), errors };
}

const LAYER_FILES: Record<TaskLayer, string> = { user: "~/.dimsum/tasks.json", workspace: "this repository's .dimsum/tasks.json", local: "your .dimsum/tasks.local.json" };

/** An argument as a person would type it: quoted only when it needs to be. */
const shown = (token: string) => /^[\w@%+=:,./-]+$/.test(token) ? token : `'${token.replace(/'/g, "'\\''")}'`;
const requester = (by: TaskRequester) => by.kind === "person" ? "you"
  : by.kind === "agent" ? "an agent session, with the dimsum command"
  : by.page ? `the page shown by the extension ${by.id}` : `the extension ${by.id}`;

/** Up to a few names, then how many more. */
const some = (names: string[]) => names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");

/** The covered files that were added, changed or removed since the person allowed the task. */
function changedFiles(files: Record<string, string>, previous: Record<string, string> = {}): string[] {
  return [...new Set([...Object.keys(files), ...Object.keys(previous)])].filter((file) => files[file] !== previous[file]).sort();
}

/** What changed in a task since the person allowed it, with what it was. */
function changes(task: TaskInfo, files: Record<string, string>, previous: ApprovedCommand, folder: (cwd: string | undefined) => string): string {
  const edited = changedFiles(files, previous.files);
  const was = [
    task.command.join("\0") !== previous.command.join("\0") ? `the command was ${previous.command.map(shown).join(" ")}` : "",
    (task.cwd ?? "") !== (previous.cwd ?? "") ? `it ran in ${folder(previous.cwd)}` : "",
    [...task.secrets].sort().join() !== previous.secrets.join() ? `its secrets were ${previous.secrets.join(", ") || "none"}` : "",
    edited.length ? `${some(edited)} ${edited.length === 1 ? "is" : "are"} new or edited` : "",
    task.agents && !previous.agents ? "agents may now run it with the dimsum command" : "",
  ].filter(Boolean);
  return `Changed since you allowed it: ${was.join("; ")}.`;
}

/**
 * The shell's question before a task runs, in a system dialog the window can't draw over or answer for the person.
 * It shows every program the run will start, each with its folder and the secrets it gets, says which commands are
 * new or changed and in which tasks.json, and why the task asks every time.
 */
async function confirmRun({ run, steps }: TaskConfirmation): Promise<boolean> {
  const main = steps.at(-1)!;
  const changed = steps.filter((step) => step.approval);
  const reasons = steps.flatMap((step) => step.task.confirm ? [step.task.confirm.reason] : []);
  const folder = (cwd: string | undefined) => path.join(run.root, cwd ?? "");
  // One folder line for the run when every step shares it; otherwise each step says where it runs.
  const oneFolder = steps.every((step) => folder(step.task.cwd) === folder(main.task.cwd));
  const lines = steps.map((step) => {
    const notes = [
      step.approval ? (step.approval.previous ? changes(step.task, step.files, step.approval.previous, folder) : `New in ${LAYER_FILES[step.task.layer]}.`) : "",
      step.task.secrets.length ? `Secrets: ${step.task.secrets.join(", ")}` : "",
      step.approval && Object.keys(step.files).length ? `Allowing it covers what these files contain now: ${some(Object.keys(step.files))}` : "",
      oneFolder ? "" : `In ${folder(step.task.cwd)}`,
    ].filter(Boolean);
    return [`${step.task.label}${steps.length > 1 ? ` (${step === main ? "asked for" : "runs first"})` : ""}:`, `  ${step.command.map(shown).join(" ")}`, ...notes.map((note) => `  ${note}`)].join("\n");
  });
  const detail = [
    ...reasons,
    lines.join("\n\n"),
    oneFolder ? `In ${folder(main.task.cwd)}` : "",
    `Asked by ${requester(run.startedBy)}.`,
    changed.length ? "Allowed tasks are remembered for this repository until they, or the files they run, change." : "",
  ].filter(Boolean).join("\n\n");
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    title: main.task.kind === "terminal" ? "Open terminal program?" : "Run task?",
    message: reasons.length ? `Run ${main.task.label}?` : changed.length === 1 && steps.length === 1 ? `Allow ${main.task.label} to run?` : `Allow these tasks to run?`,
    detail,
    buttons: [reasons.length ? "Run" : "Allow and run", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return response === 0;
}

/** The app's question before a service is shared on the local network, in a system dialog no page or extension can answer. */
async function confirmLan(service: ServiceState, lanUrl: string): Promise<boolean> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    title: "Share on your network?",
    message: `Share ${service.label} on your local network?`,
    detail: [
      `Other devices on the same network, such as a phone or a tablet, will be able to open ${lanUrl}.`,
      "So can anyone else on that network, for as long as it runs and is shared.",
      `${service.label} restarts to listen there. It stops being shared when it stops.`,
      `In ${service.root}`,
    ].join("\n\n"),
    buttons: ["Share", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return response === 0;
}

/** How long a service outlives its last lease; a reloaded window holds it again well within it. */
const SERVICE_GRACE_MS = Number(process.env.WORKBENCH_QA_SERVICE_GRACE_MS) || 30_000;

const outcome = (run: TaskRun) => run.state === "succeeded" ? "finished" : run.error ?? (run.exitCode !== undefined ? `failed with exit code ${run.exitCode}` : "failed");

/**
 * Declared tasks and services: the task service, the service manager, their IPC, the shell's confirmations and the
 * system notification when a run ends unseen.
 */
export function registerTasks(host: TasksHost): {
  service: TaskService; services: ServiceManager; definitions: (root: string) => Promise<TaskDefinitions>;
  /** Every task and service event, as windows get them; returns unsubscribe. */
  onEvent: (listener: (event: TaskEvent) => void) => () => void;
} {
  const logFolder = () => path.join(app.getPath("userData"), "tasks");
  void pruneTaskLogs(logFolder());
  // Services move along with their runs' events. Nothing emits before both exist.
  const listeners = new Set<(event: TaskEvent) => void>();
  const emit = (event: TaskEvent) => {
    manager.observe(event);
    for (const listener of [...listeners]) listener(event);
    for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isDestroyed()) window.webContents.send(TASKS_IPC.event, event);
  };
  const definitions = (root: string) => readTaskDefinitions(host.roots, root);
  const service = new TaskService({
    definitions,
    repository: host.repository,
    authorize: async (root) => authorizeWorkspaceExecution(await host.roots.resolve(root)),
    secrets: host.secrets,
    approvals: new TaskApprovals(() => path.join(app.getPath("userData"), "task-approvals.json")),
    confirm: confirmRun,
    emit,
    logFolder,
    environment: host.environment,
    finished: (run) => {
      if (!notifiesPerson(run) || !Notification.isSupported()) return;
      if (run.notify === "when-unseen" && BrowserWindow.getFocusedWindow()) return;
      const failed = run.state !== "succeeded";
      const notification = new Notification({ title: `${run.label} ${failed ? "failed" : "finished"}`, body: failed ? outcome(run) : run.changedFiles?.length ? `${run.changedFiles.length} file${run.changedFiles.length === 1 ? "" : "s"} changed.` : "" });
      notification.on("click", () => { host.showWindow(); emit({ kind: "show", runId: run.id }); });
      notification.show();
    },
  });
  const manager: ServiceManager = new ServiceManager({
    definitions,
    request: (root, taskId, startedBy, reserved) => service.request(root, taskId, {}, startedBy, reserved),
    cancel: (runId) => service.cancel(runId),
    emit,
    confirmLan,
    graceMs: SERVICE_GRACE_MS,
  });
  // Every folder a run names is a granted workspace root; the run keeps the name the window used for it.
  const granted = async (root: string) => { await host.roots.resolve(root); return root; };
  handle(TASKS_IPC.definitions, async (_event, input) => definitions(await granted(taskDefinitionsRequestSchema.parse(input).root)));
  handle(TASKS_IPC.run, async (_event, input) => {
    const { root, taskId, args, startedBy } = taskRunRequestSchema.parse(input);
    return service.request(await granted(root), taskId, args, startedBy);
  });
  handle(TASKS_IPC.cancel, (_event, input) => service.cancel(taskRunIdSchema.parse(input).runId));
  handle(TASKS_IPC.list, () => service.list());
  handle(TASKS_IPC.attach, (_event, input) => service.attach(taskRunIdSchema.parse(input).runId));
  handle(TASKS_IPC.resize, (_event, input) => { const { runId, cols, rows } = taskResizeSchema.parse(input); service.resize(runId, cols, rows); });
  // Only the app's own window reaches this, and only a terminal program's run takes it (see `TaskService.input`).
  handle(TASKS_IPC.input, (_event, input) => { const { runId, data } = taskInputSchema.parse(input); service.input(runId, data); });
  handle(TASKS_IPC.openLog, async (_event, input) => {
    const log = service.logPath(taskRunIdSchema.parse(input).runId);
    if (!log) throw new Error("That run is no longer known.");
    const failure = await shell.openPath(log);
    if (failure) throw new Error(failure);
  });
  // A lease belongs to the window that took it, which only releases its own.
  handle(SERVICES_IPC.acquire, async (event, input) => {
    const { root, serviceId, startedBy } = serviceAcquireSchema.parse(input);
    return manager.acquire(await granted(root), serviceId, event.sender.id, startedBy);
  });
  handle(SERVICES_IPC.release, (event, input) => manager.release(serviceLeaseSchema.parse(input).leaseId, event.sender.id));
  handle(SERVICES_IPC.restart, async (_event, input) => {
    const { root, serviceId, startedBy } = serviceRefSchema.parse(input);
    return manager.restart(await granted(root), serviceId, startedBy);
  });
  handle(SERVICES_IPC.lan, async (_event, input) => {
    const { root, serviceId, on, startedBy } = serviceLanSchema.parse(input);
    return manager.setLan(await granted(root), serviceId, on, startedBy);
  });
  handle(SERVICES_IPC.list, () => manager.list());
  return { service, services: manager, definitions, onEvent: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
}
