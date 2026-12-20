import type { PanelDefinition } from "@dimsum/sdk";
import { useAgentRuntimes } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { ActivityIcon } from "../../ui/icons";
import { ActivityBadge, ActivityPanel } from "./ActivityPanel";

const panel: PanelDefinition = { id: "activity", label: "Session activity", icon: ActivityIcon, order: 35, component: ActivityPanel, badge: ActivityBadge };

/**
 * Offers the Session activity panel in each workspace that has an agent session whose CLI was started, and takes it
 * away with the last one: a workspace with no session has nothing to show there.
 */
export function offerActivityPanel(): void {
  const offered = new Map<string, () => void>();
  const sync = () => {
    const sessions = useAgentRuntimes.getState().sessions;
    const wanted = new Set(useWorkbenchStore.getState().workspaces
      .filter((workspace) => workspace.views.some((view) => view.type === "agent" && sessions[view.id])).map((workspace) => workspace.id));
    for (const [workspaceId, withdraw] of offered) if (!wanted.has(workspaceId)) { withdraw(); offered.delete(workspaceId); }
    for (const workspaceId of wanted) if (!offered.has(workspaceId)) offered.set(workspaceId, services.panels.register(panel, workspaceId));
  };
  sync();
  useAgentRuntimes.subscribe((state, previous) => { if (state.sessions !== previous.sessions) sync(); });
  useWorkbenchStore.subscribe((state, previous) => { if (state.workspaces !== previous.workspaces) sync(); });
}
