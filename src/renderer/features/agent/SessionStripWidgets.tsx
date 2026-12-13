import { services } from "../../core/services";

/** What features show beside a running agent's status, whether or not the composer is collapsed. */
export function SessionStripWidgets({ workspaceId, viewId }: { workspaceId: string; viewId: string }) {
  return services.widgets.forSlot("agent.session.strip", workspaceId).map(({ id, component: Widget }) => <Widget key={id} workspaceId={workspaceId} viewId={viewId} />);
}
