import { create } from "zustand";
import type { AgentTurn } from "../../shared/models";
import { services } from "./services";
import { useWorkbenchStore } from "../state/workbench-store";

/** Each agent view's turns, oldest first (its running session's; a new session starts the list again). */
export const useAgentTurns = create<{ views: Record<string, AgentTurn[]> }>(() => ({ views: {} }));
const TURNS_KEPT = 50;

const workspaceOf = (viewId: string) => useWorkbenchStore.getState().workspaces.find((workspace) => workspace.views.some((view) => view.id === viewId))?.id;

/** A turn as its session last reported it: kept with its view, and announced as it starts, waits and finishes. */
export function recordAgentTurn(turn: AgentTurn): void {
  const list = useAgentTurns.getState().views[turn.viewId] ?? [];
  const previous = list.find((item) => item.id === turn.id);
  const next = previous ? list.map((item) => item.id === turn.id ? turn : item) : [...list, turn].slice(-TURNS_KEPT);
  useAgentTurns.setState((state) => ({ views: { ...state.views, [turn.viewId]: next } }));
  const workspaceId = workspaceOf(turn.viewId);
  if (!workspaceId) return;
  if (!previous) services.events.emit("agent.turn.started", { workspaceId, turn });
  if (turn.waiting && JSON.stringify(previous?.waiting) !== JSON.stringify(turn.waiting)) services.events.emit("agent.turn.waiting", { workspaceId, turn });
  if (turn.outcome && !previous?.outcome) services.events.emit("agent.turn.finished", { workspaceId, turn });
}

/** The view's session is gone: so are its turns, which can no longer be diffed or undone. */
export function forgetAgentTurns(viewId: string): void {
  if (!useAgentTurns.getState().views[viewId]) return;
  useAgentTurns.setState((state) => { const views = { ...state.views }; delete views[viewId]; return { views }; });
}

export function findAgentTurn(turnId: string): AgentTurn | undefined {
  for (const turns of Object.values(useAgentTurns.getState().views)) {
    const turn = turns.find((item) => item.id === turnId);
    if (turn) return turn;
  }
  return undefined;
}
