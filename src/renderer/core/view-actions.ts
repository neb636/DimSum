import type { ViewComponentProps } from "@dimsum/sdk";
import { useWorkbenchStore } from "../state/workbench-store";
import { publishViewStatus } from "./view-status";

export type ViewActions = Pick<ViewComponentProps, "setState" | "setTitle" | "setStatus">;

/** What a drawn view can change about itself: its saved state, its tab's title and its live status. */
export function viewActions(workspaceId: string, viewId: string): ViewActions {
  // Each acts only while the view still exists, so a late call from a closing component changes nothing.
  const exists = () => useWorkbenchStore.getState().workspaces.some((workspace) => workspace.id === workspaceId && workspace.views.some((view) => view.id === viewId));
  return {
    setState: (patch) => { if (exists()) useWorkbenchStore.getState().updateViewState(workspaceId, viewId, patch); },
    setTitle: (title) => { if (exists() && title.trim()) useWorkbenchStore.getState().renameView(workspaceId, viewId, title.trim()); },
    setStatus: (status) => { if (exists() || !status) publishViewStatus(viewId, status); },
  };
}
