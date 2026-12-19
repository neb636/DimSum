// Things that happened in the workbench. Events are notifications: a handler can react, but nothing it does can stop or
// change what already happened. The few places that may refuse something are explicit (see `beforeSend`).
import type { ViewStatus } from "./contributions";
import type { ServiceState, TaskRun } from "../shared/task-types";
import type { AgentTurn } from "../shared/models";

export interface WorkbenchEvents {
  "workspace.opened": { workspaceId: string; root: string };
  "workspace.closed": { workspaceId: string; root: string };
  "view.opened": { workspaceId: string; viewId: string; type: string };
  "view.closed": { workspaceId: string; viewId: string; type: string };
  /** The view shown in its workspace changed. */
  "view.activated": { workspaceId: string; viewId: string; type: string };
  /** A view's live status changed (an agent started working, finished, needs attention). Undefined: no live status. */
  "view.status": { viewId: string; status: ViewStatus | undefined };
  /** A prompt reached an agent CLI. `prompt` is what was sent, with every contribution in place. */
  "prompt.sent": { workspaceId: string; viewId: string; providerId?: string; prompt: string };
  /** A task run's program started (after approval, its `before` tasks and its turn). */
  "task.started": { run: TaskRun };
  /** A running task reported progress (OSC 9;4), a new label (its window title), or what it is doing (`run.status`, OSC 7501). */
  "task.progress": { run: TaskRun };
  /** Output from a run, in order: `sequence` goes up by one per batch. Secret values are already replaced. */
  "task.output": { runId: string; root: string; sequence: number; data: string };
  /** A run ended: succeeded, failed or cancelled. `run.changedFiles` lists the outputs it changed. */
  "task.finished": { run: TaskRun };
  /** A service started, became ready, failed or stopped, or its leases or network sharing changed. */
  "service.state": { service: ServiceState };
  /** An agent session started working on a prompt (sent from its composer or typed in its terminal). */
  "agent.turn.started": { workspaceId: string; turn: AgentTurn };
  /** The turn waits for the person: a question, or permission for a tool, in the session's terminal. */
  "agent.turn.waiting": { workspaceId: string; turn: AgentTurn };
  /** The turn is over (completed, interrupted, or the CLI stopped); `turn.changedFiles` lists what it changed. */
  "agent.turn.finished": { workspaceId: string; turn: AgentTurn };
  "extension.activated": { extensionId: string; workspaceId?: string };
  "extension.failed": { extensionId: string; workspaceId?: string; error: string };
}

export type WorkbenchEventName = keyof WorkbenchEvents;
export type WorkbenchEventHandler<K extends WorkbenchEventName> = (event: WorkbenchEvents[K]) => void;
