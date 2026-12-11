import { defineExtension } from "@dimsum/sdk";
import { notifiesPerson } from "../../../shared/task-types";
import { services } from "../../core/services";
import { showNotification } from "../../core/notifications";
import { publishViewStatus } from "../../core/view-status";
import { useWorkbenchStore } from "../../state/workbench-store";
import { TerminalIcon } from "../../ui/icons";
import { onShowTaskRun, startTaskRuns, useTaskRuns } from "./task-store";
import { openTaskRun, TASK_RUN_VIEW, taskRunStatus, taskRunViewState, workspaceFor } from "./task-views";
import { TaskRunView } from "./TaskRunView";

/** Live statuses for every task tab, from the runs they show. */
function publishTaskStatuses(): void {
  const { runs } = useTaskRuns.getState();
  for (const workspace of useWorkbenchStore.getState().workspaces) {
    for (const view of workspace.views) {
      if (view.type !== TASK_RUN_VIEW) continue;
      const runId = taskRunViewState(view.state).runId;
      publishViewStatus(view.id, taskRunStatus(runId ? runs[runId] : undefined));
    }
  }
}

/** Whether the person is looking at this run's tab right now. */
function watching(runId: string): boolean {
  if (!document.hasFocus()) return false;
  const { workspaces, activeWorkspaceId } = useWorkbenchStore.getState();
  const workspace = workspaces.find((item) => item.id === activeWorkspaceId);
  const view = workspace?.views.find((item) => item.id === workspace.activeViewId);
  return view?.type === TASK_RUN_VIEW && taskRunViewState(view.state).runId === runId;
}

/**
 * Declared tasks in the window: the `task.run` tab that shows a run's output, the statuses of those tabs, and a
 * notification when a run the person asked for ends while they weren't watching it. The runs themselves, their approval
 * and their secrets belong to the main process (`src/main/tasks/`).
 */
export const tasks = defineExtension({
  name: "Tasks",
  description: "Runs the tasks a workspace declares in .dimsum/tasks.json and shows their output.",
  activate(ctx) {
    ctx.views.register({
      id: TASK_RUN_VIEW,
      label: "Task run",
      description: "The output of one run of a declared task.",
      icon: TerminalIcon,
      component: TaskRunView,
      creatable: false,
      confirmClose: (view) => {
        const runId = taskRunViewState(view.state).runId;
        const run = runId ? useTaskRuns.getState().runs[runId] : undefined;
        if (!run || !["running", "queued", "awaiting-approval"].includes(run.state)) return undefined;
        return {
          title: `Close ${view.title}?`, message: "The task keeps running after its tab closes.",
          warning: "Its output stays in the full log; cancel it from here first if it should stop.",
          subject: { icon: null, name: run.label, detail: run.command.join(" ") }, confirmLabel: "Close tab", tone: "caution",
        };
      },
    });
    const stopRuns = startTaskRuns();
    const offRuns = useTaskRuns.subscribe(publishTaskStatuses);
    const opened = services.events.on("view.opened", ({ type }) => { if (type === TASK_RUN_VIEW) publishTaskStatuses(); });
    queueMicrotask(publishTaskStatuses);
    const finished = services.events.on("task.finished", ({ run }) => {
      if (run.parentRunId || !notifiesPerson(run) || watching(run.id)) return;
      const workspaceId = workspaceFor(run.root);
      const failed = run.state !== "succeeded";
      const changed = run.changedFiles?.length;
      showNotification({
        title: `${run.label} ${failed ? "failed" : "finished"}`,
        body: failed ? run.error ?? (run.exitCode !== undefined ? `Exit code ${run.exitCode}.` : undefined) : changed ? `${changed} file${changed === 1 ? "" : "s"} changed.` : undefined,
        tone: failed ? "error" : "success",
        ...(workspaceId ? { actions: [{ label: "Show output", run: () => openTaskRun(workspaceId, run) }], timeout: 10_000 } : {}),
      });
    });
    const show = onShowTaskRun((runId) => {
      const run = useTaskRuns.getState().runs[runId];
      const workspaceId = run && workspaceFor(run.root);
      if (run && workspaceId) openTaskRun(workspaceId, run);
    });
    return { dispose: () => { stopRuns(); offRuns(); opened.dispose(); finished.dispose(); show(); } };
  },
});
