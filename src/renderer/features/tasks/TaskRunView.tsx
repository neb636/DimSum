import { useState } from "react";
import { ProgressBar } from "react-aria-components";
import type { ViewComponentProps } from "@dimsum/sdk";
import { isTaskRunActive } from "../../../shared/task-types";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { Button, IconButton } from "../../ui/controls";
import { FileIcon, RefreshIcon, StopIcon, TerminalIcon } from "../../ui/icons";
import { rememberTaskRun, useTaskRuns } from "./task-store";
import { taskRunStatus, taskRunViewState } from "./task-views";
import { TaskOutput } from "./TaskOutput";
import "./tasks.css";

/** A task run's output, read-only, with Cancel while it runs and Run again after. The run lives in the main process. */
export function TaskRunView({ view, workspace, setState, setTitle }: ViewComponentProps) {
  const state = taskRunViewState(view.state);
  const run = useTaskRuns((store) => state.runId ? store.runs[state.runId] : undefined);
  const [error, setError] = useState("");
  const active = run ? isTaskRunActive(run) : false;
  const root = run?.root ?? state.root;
  const rerun = () => {
    if (!state.taskId || !root) return;
    setError("");
    void window.workbench.tasks.run(root, state.taskId, state.args ?? {}, { kind: "person" }).then((next) => {
      rememberTaskRun(next);
      setState({ runId: next.id, args: next.args });
      if (next.label !== view.title) setTitle(next.label);
    }, (failure: unknown) => setError(errorMessage(failure)));
  };
  const cancel = () => { if (run) void window.workbench.tasks.cancel(run.id).catch((failure: unknown) => setError(errorMessage(failure))); };
  const openLog = () => { if (run) void window.workbench.tasks.openLog(run.id).catch((failure: unknown) => setError(errorMessage(failure))); };
  const status = taskRunStatus(run);
  const progress = run?.state === "running" ? run.progress : undefined;
  const message = error || run?.error;

  return <section className="task-run-view" aria-label={`Task ${view.title}`}>
    <div className="view-toolbar">
      <div className="view-toolbar-title"><TerminalIcon size={15} />{run?.label ?? view.title}</div>
      <div className="task-run-actions">
        <span className="session-status" data-tone={status?.tone}>{status ? `${status.label}${status.detail ? ` · ${status.detail}` : ""}` : "Not running"}</span>
        {active
          ? <Button onPress={cancel}><StopIcon size={13} />Cancel</Button>
          : <Button onPress={rerun} isDisabled={!state.taskId}><RefreshIcon size={13} />Run again</Button>}
        {run && <IconButton label="Open full log" onPress={openLog}><FileIcon size={14} /></IconButton>}
      </div>
    </div>
    {run && <code className="task-run-command" title={run.command.join(" ")}>{run.command.join(" ")}</code>}
    {progress && <ProgressBar className="task-run-progress" aria-label={progress.label ?? "Progress"} isIndeterminate={progress.value === undefined}
      value={progress.value === undefined ? undefined : progress.value * 100}>
      {({ percentage, isIndeterminate }) => <div className="task-run-progress-track" data-state={progress.state}>
        <div className="task-run-progress-fill" data-indeterminate={isIndeterminate || undefined} style={isIndeterminate ? undefined : { width: `${percentage ?? 0}%` }} />
      </div>}
    </ProgressBar>}
    {message && <p role="alert" className="task-run-error">{message}</p>}
    {run
      ? <TaskOutput runId={run.id} workspaceId={workspace.id} />
      : <p className="task-run-gone">This run's output is gone: runs don't outlast the app. Run the task again to see it.</p>}
    {run?.changedFiles && run.changedFiles.length > 0 && <details className="task-run-files">
      <summary>{run.changedFiles.length} changed file{run.changedFiles.length === 1 ? "" : "s"}</summary>
      <ul>
        {run.changedFiles.map((path) => <li key={path}>
          <button type="button" onClick={() => void services.commands.execute("file.open", { workspaceId: workspace.id, root: run.root, path, preview: true })}>{path}</button>
        </li>)}
      </ul>
    </details>}
  </section>;
}
