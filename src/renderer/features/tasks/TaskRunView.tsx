import { useState } from "react";
import { ProgressBar } from "react-aria-components";
import type { ViewComponentProps } from "@dimsum/sdk";
import { isTaskRunActive } from "../../../shared/task-types";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { Button, IconButton } from "../../ui/controls";
import { FileIcon, RefreshIcon, StopIcon, TerminalIcon } from "../../ui/icons";
import { QrCode } from "../../ui/QrCode";
import { serviceKey, useHeldService, useServices } from "./service-store";
import { rememberTaskRun, useTaskRuns } from "./task-store";
import { taskRunStatus, taskRunViewState } from "./task-views";
import { TaskOutput } from "./TaskOutput";
import "./tasks.css";

/**
 * A task run's output, read-only, with Cancel while it runs and Run again after. The run lives in the main process.
 * A service's run shows the service instead: its address, Restart, and sharing it on the local network. A terminal
 * program's run is typed into: the same tab, with the keyboard going to the program.
 */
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
  const person = { kind: "person" } as const;
  // Showing a service's live run holds the service, as a preview of it would: it keeps running while it is watched.
  const holding = Boolean(run?.service && active);
  useHeldService(holding ? root : undefined, holding ? state.taskId : undefined, person);
  const service = useServices((store) => run?.service && root && state.taskId ? store.services[serviceKey(root, state.taskId)] : undefined);
  const current = service && service.runId === run?.id ? service : undefined;
  const restart = () => {
    if (!state.taskId || !root) return;
    setError("");
    void window.workbench.services.restart(root, state.taskId, person).then((next) => {
      if (next.runId) setState({ runId: next.runId });
    }, (failure: unknown) => setError(errorMessage(failure)));
  };
  const share = (on: boolean) => {
    if (!state.taskId || !root) return;
    setError("");
    void window.workbench.services.setLan(root, state.taskId, on, person).then((next) => {
      if (next.runId && next.runId !== run?.id) setState({ runId: next.runId });
    }, (failure: unknown) => setError(errorMessage(failure)));
  };
  const progress = run?.state === "running" ? run.progress : undefined;
  const message = error || run?.error;

  return <section className="task-run-view" aria-label={`Task ${view.title}`}>
    <div className="view-toolbar">
      <div className="view-toolbar-title"><TerminalIcon size={15} />{run?.label ?? view.title}</div>
      <div className="task-run-actions">
        <span className="session-status" data-tone={status?.tone}>{status ? `${status.label}${status.detail ? ` · ${status.detail}` : ""}` : "Not running"}</span>
        {run?.service
          ? service?.leases ? <Button onPress={restart}><RefreshIcon size={13} />Restart</Button> : null
          : active
            ? <Button onPress={cancel}><StopIcon size={13} />{run?.interactive ? "End" : "Cancel"}</Button>
            : <Button onPress={rerun} isDisabled={!state.taskId}><RefreshIcon size={13} />{run?.interactive || state.interactive ? "Start again" : "Run again"}</Button>}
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
    {current && <div className="task-run-service">
      <span>{current.state === "ready" ? "Serving" : current.state === "starting" ? "Starting on" : "Was on"} <code>{current.url}</code></span>
      {current.lanAllowed && current.state !== "stopped" && <Button onPress={() => share(!current.lan)}>{current.lan ? "Stop sharing on network" : "Share on network…"}</Button>}
      {current.lanUrl && <div className="task-run-lan">
        <QrCode value={current.lanUrl} size={128} label={`QR code for ${current.lanUrl}`} />
        <span>On your network: <code>{current.lanUrl}</code></span>
      </div>}
    </div>}
    {run
      ? <TaskOutput runId={run.id} workspaceId={workspace.id} interactive={Boolean(run.interactive)} focus={Boolean(run.interactive) && run.state === "running"} />
      : <p className="task-run-gone">{state.interactive ? "This program isn't running: programs don't outlast the app. Start it again to use it." : "This run's output is gone: runs don't outlast the app. Run the task again to see it."}</p>}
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
