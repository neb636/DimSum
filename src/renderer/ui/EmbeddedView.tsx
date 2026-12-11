import { useMemo } from "react";
import type { EmbeddedViewProps } from "@dimsum/sdk";
import { services } from "../core/services";
import { useContributions } from "../core/registry";
import { viewActions } from "../core/view-actions";
import { useViewStatuses, viewStatus } from "../core/view-status";
import { useWorkbenchStore } from "../state/workbench-store";
import { Button } from "./controls";
import { LayersIcon } from "./icons";

/**
 * Another view of the same workspace drawn inside an extension's view (`ctx.ui.EmbeddedView`): usually its child
 * view, such as an agent session. A view shown as a tab is drawn there only, so its session has one place on screen;
 * here it offers to go to that tab.
 */
export function EmbeddedView({ viewId, variant = "compact", className, style, workspaceId }: EmbeddedViewProps & {
  /** The workspace the extension belongs to; a view of another isn't drawn. */
  workspaceId?: string;
}) {
  useContributions();
  const workspace = useWorkbenchStore((state) => state.workspaces.find((item) => item.views.some((view) => view.id === viewId)));
  const view = workspace?.views.find((item) => item.id === viewId);
  const definition = view ? services.views.of(view) : undefined;
  // The live status as stored (a stable value), else the view type's idle one.
  const live = useViewStatuses((statuses) => statuses[viewId]);
  const status = view ? viewStatus(view, live ? { [viewId]: live } : {}) : undefined;
  const workspaceKey = workspace?.id;
  const actions = useMemo(() => workspaceKey ? viewActions(workspaceKey, viewId) : undefined, [workspaceKey, viewId]);
  const classes = `embedded-view is-${variant} ${className ?? ""}`;
  const open = () => { if (workspace) void services.commands.execute("view.activate", { workspaceId: workspace.id, viewId }); };
  if (!workspace || !view || (workspaceId && workspace.id !== workspaceId)) {
    return <div className={classes} style={style}><div className="embedded-view-note"><LayersIcon size={18} /><p>This view was closed.</p></div></div>;
  }
  if (!view.parentViewId) {
    return <div className={classes} style={style}><div className="embedded-view-note"><LayersIcon size={18} /><p>{view.title} is open in its own tab.</p>
      <Button onPress={open}>Show it</Button></div></div>;
  }
  if (!definition || !actions) {
    return <div className={classes} style={style}><div className="embedded-view-note"><LayersIcon size={18} /><p>No view is registered for <code>{view.type}</code>.</p></div></div>;
  }
  const Icon = definition.icon;
  const Component = definition.component;
  return <section className={classes} style={style} aria-label={view.title}>
    {variant === "compact" && <header className="embedded-view-header">
      <Icon size={14} view={view} />
      <span className="embedded-view-title" title={view.title}>{view.title}</span>
      {status && <span className={`session-pill tone-${status.tone}`} title={status.description}><span className="status-dot" />{status.label}</span>}
      <Button className="strip-button" onPress={open}>Open in tab</Button>
    </header>}
    <div className="embedded-view-body">
      <Component key={view.id} view={view} workspace={workspace} {...actions} embedded={variant} />
    </div>
  </section>;
}
