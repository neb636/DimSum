import { create } from "zustand";
import type { RecordingState } from "../../../shared/recordings";
import { errorMessage } from "../../core/errors";
import { showNotification } from "../../core/notifications";
import { services } from "../../core/services";
import type { TerminalSessionController } from "../../core/session-provider-registry";
import { publishViewStatus } from "../../core/view-status";
import { useWorkbenchStore } from "../../state/workbench-store";
import { useSettingsDialog } from "../settings/settings-dialog";

export const RECORDING_VIEW = "extension.recording";
export interface RecordingViewState { folder: string }
export const recordingFolder = (state: unknown): string | undefined =>
  typeof state === "object" && state !== null && "folder" in state && typeof state.folder === "string" ? state.folder : undefined;

/** The recording of this window: the one going on, or the last one until the next starts. The main process runs it. */
export const useRecording = create<{ state?: RecordingState }>(() => ({}));
type Output = { terminal: number; sequence: number; data: string };
const listeners = new Set<(output: Output) => void>();

/** Shows a package's recordings in a tab of the active workspace, reusing the one it has. */
export function openRecordings(folder: string, title: string): void {
  const store = useWorkbenchStore.getState();
  const workspace = store.workspaces.find((item) => item.id === store.activeWorkspaceId);
  if (!workspace) throw new Error("Open a workspace first: its tabs are where recordings are shown.");
  useSettingsDialog.setState({ open: false });
  const existing = workspace.views.find((view) => view.type === RECORDING_VIEW && recordingFolder(view.state) === folder);
  store.selectView(workspace.id, existing?.id ?? store.createView(workspace.id, RECORDING_VIEW, `${title} recordings`, { folder } satisfies RecordingViewState));
}

function publishStatuses(): void {
  const { state } = useRecording.getState();
  for (const { views } of useWorkbenchStore.getState().workspaces) for (const view of views) {
    if (view.type !== RECORDING_VIEW) continue;
    const own = recordingFolder(view.state) === state?.folder ? state : undefined;
    publishViewStatus(view.id, !own ? undefined
      : own.step.kind === "ended" ? { detail: "Recording", label: own.step.failed ? "Not finished" : "Recorded", tone: own.step.failed ? "error" : "ready" }
      : own.step.kind === "working" ? { detail: "Recording", label: "Recording", tone: "working" } : { detail: "Recording", label: "Waiting for you", tone: "attention" });
  }
}

/** Follows the main process's recordings, and opens a tab for each one that starts. Nothing is started before that tab is there. */
export function startRecordings(): () => void {
  const show = (state: RecordingState) => {
    const started = useRecording.getState().state?.id !== state.id;
    useRecording.setState({ state });
    if (started && state.step.kind !== "ended") {
      try { openRecordings(state.folder, state.title); }
      catch (error) {
        void window.workbench.recording.stop(state.id).catch(() => undefined);
        showNotification({ title: `${state.title} can't be recorded`, body: errorMessage(error), tone: "error" });
      }
    }
    publishStatuses();
  };
  const stop = window.workbench.recording.onEvent((event) => {
    if (event.kind === "state") show(event.state);
    else if (event.id === useRecording.getState().state?.id) listeners.forEach((listener) => listener(event));
  });
  const opened = services.events.on("view.opened", ({ type }) => { if (type === RECORDING_VIEW) publishStatuses(); });
  // Without its tab nobody sees the program run or can answer it.
  const closed = services.events.on("view.closed", ({ type, viewId }) => {
    if (type !== RECORDING_VIEW) return;
    publishViewStatus(viewId, undefined);
    const { state } = useRecording.getState();
    if (!state || state.step.kind === "ended") return;
    const shown = useWorkbenchStore.getState().workspaces.some(({ views }) => views.some((view) => view.type === RECORDING_VIEW && recordingFolder(view.state) === state.folder));
    if (!shown) void window.workbench.recording.stop(state.id).catch(() => undefined);
  });
  return () => { stop(); opened.dispose(); closed.dispose(); };
}

const still = { id: "", kind: "terminal" as const, input: () => undefined, resize: () => undefined, onExit: () => () => undefined, dispose: () => undefined, terminate: () => undefined };

/** The terminal of the program that runs now. What is typed in it reaches the program only on the person's turn. */
export function liveController(id: string, terminal: number): TerminalSessionController {
  return {
    ...still, id: `${id}:${terminal}`,
    input: (data) => window.workbench.recording.input(id, data),
    attach: (onSnapshot, onData, onError) => {
      let active = true;
      let sequence: number | undefined;
      const pending: Output[] = [];
      const consume = (output: Output) => {
        if (!active || output.terminal !== terminal) return;
        if (sequence === undefined) { pending.push(output); return; }
        if (output.sequence <= sequence) return;
        sequence = output.sequence;
        onData(output.data);
      };
      listeners.add(consume);
      void window.workbench.recording.attach(id).then((snapshot) => {
        if (!active || snapshot.terminal !== terminal) return;
        onSnapshot({ sessionId: id, sequence: snapshot.sequence, screen: snapshot.screen, cols: snapshot.cols, rows: snapshot.rows });
        sequence = snapshot.sequence;
        pending.splice(0).forEach(consume);
      }, (error: unknown) => { if (active) onError(errorMessage(error)); });
      return () => { active = false; listeners.delete(consume); };
    },
  };
}

/** One screen that doesn't change: what the person is asked about. */
export function frozenController(id: string, ask: number, screen: { data: string; cols: number; rows: number }): TerminalSessionController {
  return { ...still, id: `${id}:ask:${ask}`, attach: (onSnapshot) => { onSnapshot({ sessionId: id, sequence: 0, screen: screen.data, cols: screen.cols, rows: screen.rows }); return () => undefined; } };
}
