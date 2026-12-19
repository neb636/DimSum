import type { TaskArgValue, TaskRun } from "../../../shared/task-types";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { programViewStatus } from "../../core/program-status";
import type { ViewStatus } from "../../core/view-status";
import { useWorkbenchStore } from "../../state/workbench-store";

/** A `task.run` view: which run it shows, and enough to run the task again once that run is gone (after a restart). */
export interface TaskRunViewState {
  runId?: string;
  taskId: string;
  root: string;
  args: Record<string, TaskArgValue>;
  /** A terminal program's tab: the person types into it, and closing it ends the program. */
  interactive?: boolean;
}

export const TASK_RUN_VIEW = "task.run";

export const taskRunViewState = (state: unknown): Partial<TaskRunViewState> =>
  typeof state === "object" && state !== null ? state as Partial<TaskRunViewState> : {};

/** The workspace showing a folder: the active one if it does, else the first. */
export function workspaceFor(root: string): string | undefined {
  const { workspaces, activeWorkspaceId } = useWorkbenchStore.getState();
  const matching = workspaces.filter((workspace) => !isFilesWorkspace(workspace) && workspace.path === root);
  return (matching.find((workspace) => workspace.id === activeWorkspaceId) ?? matching[0])?.id;
}

/** Shows a run in its own tab of the workspace, reusing the tab already showing it. */
export function openTaskRun(workspaceId: string, run: TaskRun): void {
  const store = useWorkbenchStore.getState();
  const workspace = store.workspaces.find((item) => item.id === workspaceId);
  if (!workspace) return;
  const existing = workspace.views.find((view) => view.type === TASK_RUN_VIEW && taskRunViewState(view.state).runId === run.id);
  if (existing) { store.selectView(workspaceId, existing.id); return; }
  const state: TaskRunViewState = { runId: run.id, taskId: run.taskId, root: run.root, args: run.args, ...(run.interactive ? { interactive: true } : {}) };
  store.selectView(workspaceId, store.createView(workspaceId, TASK_RUN_VIEW, run.label, state));
}

/** The status a run gives its tab and sidebar row. */
export function taskRunStatus(run: TaskRun | undefined): ViewStatus | undefined {
  if (!run) return undefined;
  const percent = run.progress?.value !== undefined && run.progress.state !== "indeterminate" ? `${Math.round(run.progress.value * 100)}%` : undefined;
  switch (run.state) {
    case "awaiting-approval": return { label: "Waiting for you", tone: "attention", detail: "Asks before it runs" };
    case "queued": return { label: "Queued", tone: "working" };
    // What the program says it is doing (OSC 7501) says more than "running" does.
    case "running": return programViewStatus(run.status) ?? { label: run.progress?.label ?? "Running", tone: "working", ...(percent ? { detail: percent } : {}) };
    case "succeeded": return run.interactive ? { label: "Ended", tone: "idle" } : { label: run.status?.message ?? "Done", tone: "ready" };
    case "failed": return { label: run.status?.state === "error" && run.status.message ? run.status.message : "Failed", tone: "error", ...(run.exitCode !== undefined ? { detail: `Exit code ${run.exitCode}` } : {}) };
    case "cancelled": return { label: run.interactive ? "Ended" : "Cancelled", tone: "idle" };
  }
}
