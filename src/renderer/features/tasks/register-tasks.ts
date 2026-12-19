import { defineExtension } from "@dimsum/sdk";
import { isTaskRunActive, notifiesPerson } from "../../../shared/task-types";
import { registerTaskCommands } from "./task-commands";
import { services } from "../../core/services";
import { showNotification } from "../../core/notifications";
import { publishViewStatus } from "../../core/view-status";
import { useWorkbenchStore } from "../../state/workbench-store";
import { TerminalIcon } from "../../ui/icons";
import { onShowTaskRun, startTaskRuns, useTaskRuns } from "./task-store";
import { openTaskRun, TASK_RUN_VIEW, taskRunStatus, taskRunViewState, workspaceFor } from "./task-views";
import { TaskRunView } from "./TaskRunView";

/** The run each task tab shows, as last seen: a closed tab's state is gone by the time its closing is heard of. */
const shownRuns = new Map<string, string>();

/** Live statuses for every task tab, from the runs they show. */
function publishTaskStatuses(): void {
  const { runs } = useTaskRuns.getState();
  for (const workspace of useWorkbenchStore.getState().workspaces) {
    for (const view of workspace.views) {
      if (view.type !== TASK_RUN_VIEW) continue;
      const runId = taskRunViewState(view.state).runId;
      if (runId) shownRuns.set(view.id, runId); else shownRuns.delete(view.id);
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
        // A terminal program belongs to its tab, as a shell does to a terminal's: closing the tab ends it.
        if (run.interactive) return {
          title: `Close ${view.title}?`, message: "The program is still running. Closing its tab ends it.",
          warning: "Anything it hasn't saved is lost.",
          subject: { icon: null, name: run.label, detail: run.command.join(" ") }, confirmLabel: "End and close", tone: "caution",
        };
        return {
          title: `Close ${view.title}?`, message: "The task keeps running after its tab closes.",
          warning: "Its output stays in the full log; cancel it from here first if it should stop.",
          subject: { icon: null, name: run.label, detail: run.command.join(" ") }, confirmLabel: "Close tab", tone: "caution",
        };
      },
    });
    registerTaskCommands(ctx);
    const stopRuns = startTaskRuns();
    const offRuns = useTaskRuns.subscribe(publishTaskStatuses);
    const opened = services.events.on("view.opened", ({ type }) => { if (type === TASK_RUN_VIEW) publishTaskStatuses(); });
    const closed = services.events.on("view.closed", ({ viewId, type }) => {
      if (type !== TASK_RUN_VIEW) return;
      const run = useTaskRuns.getState().runs[shownRuns.get(viewId) ?? ""];
      shownRuns.delete(viewId);
      if (run?.interactive && isTaskRunActive(run)) void window.workbench.tasks.cancel(run.id).catch(() => undefined);
    });
    // A program that says it waits for the person (OSC 7501 `blocked`) is brought to them when they aren't looking at it.
    const asked = new Set<string>();
    const blocked = services.events.on("task.progress", ({ run }) => {
      if (run.status?.state !== "blocked") { asked.delete(run.id); return; }
      if (asked.has(run.id) || watching(run.id)) return;
      asked.add(run.id);
      const workspaceId = workspaceFor(run.root);
      showNotification({
        title: `${run.label} is waiting for you`, body: run.status.message, tone: "warning", system: true,
        ...(workspaceId ? { actions: [{ label: "Show", run: () => openTaskRun(workspaceId, run) }] } : {}),
      });
    });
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
    return { dispose: () => { stopRuns(); offRuns(); opened.dispose(); closed.dispose(); blocked.dispose(); finished.dispose(); show(); } };
  },
});
