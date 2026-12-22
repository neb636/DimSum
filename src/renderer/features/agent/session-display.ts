import { create } from "zustand";
import type { AgentViewState, SessionDisplayMode } from "../../../shared/models";
import type { ExtensionContext } from "@dimsum/sdk";
import { services } from "../../core/services";
import { getPreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";
import { knownAgentProvider } from "./agent-providers";

/** A session whose terminal a command put on screen: it takes the keyboard once what ran the command (the palette) has closed. */
export const useTerminalFocus = create<{ viewId?: string }>(() => ({}));

/**
 * What a session's main area shows: what the person last chose for it, else their preference. A CLI that keeps no
 * record DimSum reads starts in its terminal, since the overview can't have its replies.
 */
export function sessionDisplay(state: AgentViewState, providerId: string | undefined, preferred: SessionDisplayMode): SessionDisplayMode {
  return state.display ?? (providerId && knownAgentProvider(providerId)?.feed === false ? "terminal" : preferred);
}

/** Shows a session's overview or its terminal. `focus` also puts the keyboard where the person goes on: the terminal, or the prompt. */
export function showSession(target: { workspaceId: string; viewId: string }, display: SessionDisplayMode, focus = false): void {
  const store = useWorkbenchStore.getState();
  store.updateViewState(target.workspaceId, target.viewId, { display });
  if (!focus) return;
  if (display === "terminal") { useTerminalFocus.setState({ viewId: target.viewId }); return; }
  const view = store.workspaces.find((item) => item.id === target.workspaceId)?.views.find((item) => item.id === target.viewId);
  // A composer the person put away stays away.
  if (!(view?.state as AgentViewState | undefined)?.composerCollapsed) void services.commands.execute("agent.composer.focus", target);
}

export function registerSessionDisplay(ctx: ExtensionContext): void {
  ctx.commands.register<{ workspaceId?: string }>("agent.toggleTerminal", ({ workspaceId }) => {
    const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
    const agents = workspace?.views.filter((view) => view.type === "agent") ?? [];
    // An agent session drawn inside the view on screen (an extension's) counts as on screen with it.
    const view = agents.find((item) => item.id === workspace?.activeViewId) ?? agents.find((item) => item.parentViewId && item.parentViewId === workspace?.activeViewId);
    if (!workspace || !view) throw new Error("The view on screen isn't an agent session.");
    const state = (view.state ?? {}) as AgentViewState;
    const shown = sessionDisplay(state, state.providerId, getPreferences().sessionDisplay);
    showSession({ workspaceId: workspace.id, viewId: view.id }, shown === "terminal" ? "overview" : "terminal", true);
  }, { title: "Switch Between Overview and Terminal", category: "Agent", description: "Shows the agent session's overview, or its CLI's own terminal.", keywords: ["session", "activity", "toggle", "output"] });
  ctx.keybindings.register({ key: "mod+shift+o", command: "agent.toggleTerminal" });
}
