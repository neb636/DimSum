import { create } from "zustand";
import { isTaskRunActive, type TaskEvent, type TaskRun } from "../../../shared/task-types";
import { services } from "../../core/services";
import { loadServices, updateService } from "./service-store";

/**
 * Task runs as this window last heard of them. The runs themselves live in the main process; this mirrors them, so a
 * reloaded window finds the ones still going (`start` lists them) and views draw from here.
 */
export const useTaskRuns = create<{ runs: Record<string, TaskRun> }>(() => ({ runs: {} }));

type OutputListener = (event: Extract<TaskEvent, { kind: "output" }>) => void;
const outputListeners = new Map<string, Set<OutputListener>>();
const showListeners = new Set<(runId: string) => void>();

/** Output of one run as it arrives. Returns unsubscribe. */
export function onTaskOutput(runId: string, listener: OutputListener): () => void {
  let listeners = outputListeners.get(runId);
  if (!listeners) outputListeners.set(runId, listeners = new Set());
  listeners.add(listener);
  return () => { listeners.delete(listener); if (!listeners.size) outputListeners.delete(runId); };
}

/** The person asked to see a run (clicked its system notification). Returns unsubscribe. */
export function onShowTaskRun(listener: (runId: string) => void): () => void {
  showListeners.add(listener);
  return () => { showListeners.delete(listener); };
}

/** Records a run the window just heard about from a request, unless a newer state already came in an event. */
export function rememberTaskRun(run: TaskRun): void {
  useTaskRuns.setState((state) => state.runs[run.id] ? state : { runs: { ...state.runs, [run.id]: run } });
}

function update(run: TaskRun): void {
  const previous = useTaskRuns.getState().runs[run.id];
  useTaskRuns.setState((state) => ({ runs: { ...state.runs, [run.id]: run } }));
  if (run.state === "running" && previous?.state !== "running") services.events.emit("task.started", { run });
  else if (run.state === "running" && JSON.stringify([previous?.progress, previous?.status]) !== JSON.stringify([run.progress, run.status])) services.events.emit("task.progress", { run });
  if (!isTaskRunActive(run) && (!previous || isTaskRunActive(previous))) services.events.emit("task.finished", { run });
}

let started = false;

/** Listens for runs and loads the ones the main process already has. Once per window. */
export function startTaskRuns(): () => void {
  if (started) return () => undefined;
  started = true;
  const stop = window.workbench.tasks.onEvent((event) => {
    if (event.kind === "run") update(event.run);
    else if (event.kind === "service") updateService(event.service);
    else if (event.kind === "output") {
      services.events.emit("task.output", { runId: event.runId, root: event.root, sequence: event.sequence, data: event.data });
      outputListeners.get(event.runId)?.forEach((listener) => listener(event));
    } else showListeners.forEach((listener) => listener(event.runId));
  });
  loadServices();
  void window.workbench.tasks.list().then((runs) => {
    // Events that arrived while listing are newer than the list.
    useTaskRuns.setState((state) => ({ runs: { ...Object.fromEntries(runs.map((run) => [run.id, run])), ...state.runs } }));
  }).catch((error: unknown) => console.warn("Couldn't list task runs:", error));
  return () => { stop(); started = false; };
}

/** Resolves once the run has ended. */
export function waitForTaskRun(runId: string): Promise<TaskRun> {
  return new Promise((resolve, reject) => {
    const check = (run: TaskRun | undefined) => {
      if (!run) return false;
      if (isTaskRunActive(run)) return false;
      resolve(run);
      return true;
    };
    if (check(useTaskRuns.getState().runs[runId])) return;
    if (!useTaskRuns.getState().runs[runId]) {
      void window.workbench.tasks.list().then((runs) => {
        const run = runs.find((item) => item.id === runId);
        if (!run) { stop(); reject(new Error("That run is no longer known.")); return; }
        rememberTaskRun(run);
      });
    }
    const stop = useTaskRuns.subscribe((state) => { if (check(state.runs[runId])) stop(); });
  });
}
