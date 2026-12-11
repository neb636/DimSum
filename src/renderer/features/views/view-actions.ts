import type { WorkbenchView, Workspace } from "../../../shared/models";
import { services } from "../../core/services";
import { tabsOf } from "../../state/workbench-store";
import type { ContextAction } from "../../ui/ContextMenu";
export function viewActions(workspace: Workspace, view: WorkbenchView): ContextAction[] {
  const tabs = tabsOf(workspace);
  const close = async (mode: "one" | "others" | "right" | "all") => {
    const index = tabs.findIndex((v) => v.id === view.id);
    const targets = tabs.filter((v, i) => mode === "all" || (mode === "one" ? v.id === view.id : mode === "others" ? v.id !== view.id : i > index));
    for (const target of targets) if (!await services.commands.execute<boolean>("view.close", { workspaceId: workspace.id, viewId: target.id })) break;
  };
  return [
    { id: "close", label: "Close", section: "close", run: () => close("one") },
    { id: "close-others", label: "Close Others", section: "close", disabled: tabs.length < 2, run: () => close("others") },
    { id: "close-right", label: "Close to the Right", section: "close", disabled: tabs.at(-1)?.id === view.id, run: () => close("right") },
    { id: "close-all", label: "Close All", section: "close", run: () => close("all") },
    ...(services.views.of(view)?.tabMenu?.(view) ?? []).map((a) => ({ ...a, section: "view" })),
    ...services.contextMenus.forTarget({ kind: "view", workspace, view }),
  ];
}
/** `local`: for the repository's Local row, which stands for its own checkout rather than the whole workspace. */
export function workspaceActions(workspace: Workspace, local = false): ContextAction[] {
  return services.contextMenus.forTarget({ kind: "workspace", workspace, ...(local ? { local } : {}) });
}
