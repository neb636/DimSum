import { useEffect, useMemo, useRef, useState } from "react";
import type { ViewComponentProps } from "@dimsum/sdk";
import type { RecordedScene, RecordingScene, RecordingState } from "../../../shared/recordings";
import { errorMessage } from "../../core/errors";
import { Button } from "../../ui/controls";
import { StopIcon, TerminalIcon } from "../../ui/icons";
import { TerminalSurface, type TerminalSurfaceHandle } from "../terminal/TerminalSurface";
import { frozenController, liveController, recordingFolder, useRecording } from "./recording-store";

/**
 * A package's program being recorded: its terminal, which the person types in only to answer the program, and the
 * questions about its screens. Between recordings, what was recorded, as the agent and the review see it.
 */
export function RecordingView({ view, workspace }: ViewComponentProps) {
  const folder = recordingFolder(view.state);
  const state = useRecording((store) => store.state?.folder === folder ? store.state : undefined);
  const live = state && state.step.kind !== "ended" ? state : undefined;
  const [problem, setProblem] = useState("");
  return <section className="recording-view" aria-label={view.title}>
    <div className="view-toolbar">
      <div className="view-toolbar-title"><TerminalIcon size={15} />{view.title}</div>
      {live && <Button onPress={() => void window.workbench.recording.stop(live.id).catch((error: unknown) => setProblem(errorMessage(error)))}><StopIcon size={13} />Stop recording</Button>}
    </div>
    {problem && <p role="alert" className="task-run-error">{problem}</p>}
    {live ? <LiveRecording state={live} workspaceId={workspace.id} onProblem={setProblem} />
      : <>
        {state?.step.kind === "ended" && <p role="status" className={`recording-ended${state.step.failed ? " is-failed" : ""}`}>{state.step.text}</p>}
        {folder !== undefined && <Recordings folder={folder} revision={state?.id} />}
      </>}
  </section>;
}

const SCENE_STATE: Record<RecordingScene["state"], string> = { waiting: "Not yet", recording: "Recording", recorded: "Recorded", failed: "Not recorded" };

function LiveRecording({ state, workspaceId, onProblem }: { state: RecordingState; workspaceId: string; onProblem: (problem: string) => void }) {
  const { id, step, terminal } = state;
  const surface = useRef<TerminalSurfaceHandle>(null);
  const asked = step.kind === "ask" ? step : undefined;
  const live = useMemo(() => liveController(id, terminal), [id, terminal]);
  // The program starts once this view is there to show it.
  useEffect(() => { void window.workbench.recording.attach(id).catch(() => undefined); }, [id]);
  useEffect(() => { if (step.kind === "answer") surface.current?.focus(); }, [step.kind]);
  const run = (action: Promise<void>) => void action.then(() => onProblem(""), (error: unknown) => onProblem(errorMessage(error)));
  return <div className="recording-live">
    <div className="recording-stage">
      <div className={`recording-step is-${step.kind}`} role="group" aria-label="What happens now">
        <p aria-live="polite">{step.text}</p>
        {asked && <div className="recording-choices">{asked.choices.map((choice) => <Button key={choice.id} onPress={() => run(window.workbench.recording.answer(id, asked.ask, choice.id))}>{choice.label}</Button>)}</div>}
        {step.kind === "answer" && <Button className="primary-button" onPress={() => run(window.workbench.recording.proceed(id))}>Continue</Button>}
        <small>{asked ? "This is the screen as it was at one moment. The program isn't shown while you choose." : step.kind === "answer" ? "The terminal is yours until you press Continue." : "The terminal takes no typing right now."}</small>
      </div>
      <div className="terminal-card recording-terminal">{asked ? <FrozenScreen key={asked.ask} id={id} step={asked} workspaceId={workspaceId} />
        : <TerminalSurface key={live.id} ref={surface} controller={live} workspaceId={workspaceId} fixed />}</div>
      {state.command && <code className="task-run-command" title={state.command}>{state.command}</code>}
    </div>
    <ol className="recording-scenes" aria-label="Scenes">{state.scenes.map((scene) => <li key={scene.id} data-state={scene.state}>
      <span>{scene.label}</span><small>{scene.problem ?? SCENE_STATE[scene.state]}</small>
    </li>)}</ol>
  </div>;
}

function FrozenScreen({ id, step, workspaceId }: { id: string; step: Extract<RecordingState["step"], { kind: "ask" }>; workspaceId: string }) {
  const [controller] = useState(() => frozenController(id, step.ask, step.screen));
  return <TerminalSurface controller={controller} workspaceId={workspaceId} fixed />;
}

const RECORDED: Record<RecordedScene["state"], string> = { recorded: "Recorded", missing: "Not recorded", outdated: "Out of date: the program, its version or its arguments changed", failed: "Not recorded" };

/** Everything recorded so far, after names, paths and secrets were replaced. `revision` changes when there may be more. */
function Recordings({ folder, revision }: { folder: string; revision?: string }) {
  const [scenes, setScenes] = useState<RecordedScene[]>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let active = true;
    window.workbench.packages.recordings(folder).then((found) => { if (active) { setScenes(found); setProblem(""); } }, (error: unknown) => { if (active) setProblem(errorMessage(error)); });
    return () => { active = false; };
  }, [folder, revision]);
  if (problem) return <p role="alert" className="task-run-error">{problem}</p>;
  if (!scenes) return <p className="settings-notice">Reading the recordings…</p>;
  if (!scenes.length) return <p className="task-run-gone">There is nothing to show: the version in the folder doesn't pass the checks.</p>;
  return <div className="recording-list">
    <p className="settings-row-help">The agent that builds this extension can read these screens. Names, paths, email addresses and likely secrets were replaced before they were stored.</p>
    <ul aria-label="Recorded scenes">{scenes.map((scene) => <li key={scene.id}>
      <details>
        <summary><span>{scene.label}</span><small>{scene.state === "failed" && scene.problem ? scene.problem : RECORDED[scene.state]}{scene.required ? "" : " · Optional"}</small></summary>
        {scene.text !== undefined && <pre tabIndex={0}>{scene.text}</pre>}
        {scene.screens.map((screen) => <figure key={screen.id}><figcaption>{screen.by === "person" ? "You said" : "DimSum typed"}: {screen.shows}</figcaption><pre tabIndex={0}>{screen.lines.join("\n").trimEnd()}</pre></figure>)}
      </details>
    </li>)}</ul>
  </div>;
}
