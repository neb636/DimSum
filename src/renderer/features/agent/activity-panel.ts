import type { ExtensionContext, PanelDefinition } from "@dimsum/sdk";
import { useAgentRuntimes, type AgentRuntime } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { getPreferences } from "../../state/preferences";
import { openPanel } from "../explorer/explorer-store";
import { useWorkbenchStore } from "../../state/workbench-store";
import { ActivityIcon } from "../../ui/icons";
import { ActivityBadge, ActivityPanel } from "./ActivityPanel";

const panel: PanelDefinition = { id: "activity", label: "Session activity", icon: ActivityIcon, order: 35, component: ActivityPanel, badge: ActivityBadge };

/**
 * Offers the Session activity panel in each workspace that has an agent session whose CLI was started, and takes it
 * away with the last one: a workspace with no session has nothing to show there. The context registers a panel for
 * its extension's own scope, which for a built-in feature is every workspace, so each workspace's registration goes
 * to the panel registry itself. All of it ends with the context, like what the context registers.
 */
export function offerActivityPanel(ctx: ExtensionContext): void {
  const offered = new Map<string, () => void>();
  const sync = () => {
    const sessions = useAgentRuntimes.getState().sessions;
    const wanted = new Set(useWorkbenchStore.getState().workspaces
      .filter((workspace) => workspace.views.some((view) => view.type === "agent" && sessions[view.id])).map((workspace) => workspace.id));
    for (const [workspaceId, withdraw] of offered) if (!wanted.has(workspaceId)) { withdraw(); offered.delete(workspaceId); }
    for (const workspaceId of wanted) if (!offered.has(workspaceId)) offered.set(workspaceId, services.panels.register(panel, workspaceId));
  };
  sync();
  const offSessions = useAgentRuntimes.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    sync();
    if (startedNewConversation(state.sessions, previous.sessions) && getPreferences().showActivityOnSessionStart) openPanel(panel.id);
  });
  const offWorkspaces = useWorkbenchStore.subscribe((state, previous) => { if (state.workspaces !== previous.workspaces) sync(); });
  ctx.subscriptions.push({ dispose: () => {
    offSessions(); offWorkspaces();
    for (const withdraw of offered.values()) withdraw();
    offered.clear();
  } });
}

/**
 * Whether a new conversation's CLI has just started in the workspace on screen. A resumed conversation (the one the app
 * reopens at launch among them) has no launch settings and doesn't count, nor does a session in another workspace.
 */
function startedNewConversation(sessions: Record<string, AgentRuntime>, previous: Record<string, AgentRuntime>): boolean {
  const workbench = useWorkbenchStore.getState();
  const active = workbench.workspaces.find((workspace) => workspace.id === workbench.activeWorkspaceId);
  return Object.entries(sessions).some(([viewId, runtime]) => !previous[viewId] && runtime.settings !== undefined
    && Boolean(active?.views.some((view) => view.id === viewId)));
}
