import type { ReactNode } from "react";
import type { AgentViewState } from "../../../shared/models";
import { APP_DIR, EXTENSIONS_DIR } from "../../../shared/app-identity";
import type { PackageListing, PreparedBuild } from "../../../shared/extension-packages";
import { isViewDirty } from "../../core/dirty-views";
import { useAgentRuntimes } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { confirmDestructive } from "../../ui/confirm";
import { useComposerFocus } from "../agent/send-selection";
import { patchComposer } from "../agent/composer-state";
import { useSettingsDialog } from "../settings/settings-dialog";
import { closeWorkspace } from "../worktrees/worktrees";

/**
 * Shows the session that builds a package, with the prompt in its composer. Nothing is sent and no CLI starts: that is the
 * person's to do. A session that is already in the folder goes on, with whatever was typed there kept above the prompt,
 * unless the person chose a harness (`providerId`) that none of them runs in.
 */
async function openBuild({ path, prompt, title }: PreparedBuild, providerId?: string): Promise<void> {
  const store = useWorkbenchStore.getState();
  const workspaceId = store.addWorkspace(path, { initialView: null });
  const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
  const sessions = workspace?.views.filter((view) => view.type === "agent" && !view.parentViewId
    && (!providerId || (view.state as AgentViewState | undefined)?.providerId === providerId)) ?? [];
  const { sessions: running } = useAgentRuntimes.getState();
  const current = sessions.find((view) => view.id === workspace?.activeViewId) ?? [...sessions].reverse().find((view) => running[view.id]) ?? sessions.at(-1);
  if (providerId) store.rememberAgentProvider(workspaceId, providerId);
  const viewId = current?.id ?? store.createView(workspaceId, "agent", `Build ${title}`, { autoTitle: false, ...(providerId ? { providerId } : {}), draft: prompt } satisfies AgentViewState);
  if (current) {
    const { draft = "", composerCollapsed } = (current.state ?? {}) as AgentViewState;
    if (!draft.includes(prompt)) patchComposer({ workspaceId, viewId }, { draft: draft.trim() ? `${draft.trimEnd()}\n\n${prompt}` : prompt });
    if (composerCollapsed) store.updateViewState(workspaceId, viewId, { composerCollapsed: false });
  }
  useSettingsDialog.setState({ open: false });
  useComposerFocus.setState({ viewId });
  await services.commands.execute("view.activate", { workspaceId, viewId });
}

/** Makes a new agent CLI package and opens it in a session with the chosen harness. */
export async function buildAgentCli(request: { command: string; documentation?: string }, providerId: string): Promise<void> {
  await openBuild(await window.workbench.packages.create(request), providerId);
}

/** Opens a package again, with a prompt about what comes next for it. */
export async function continueBuilding(folder: string, providerId?: string): Promise<void> {
  await openBuild(await window.workbench.packages.continueBuild(folder), providerId);
}

/** Closes the workspace a package is open in and moves its folder to the Trash, once the person agrees. */
export async function removePackage({ folder, title }: PackageListing, icon: ReactNode): Promise<void> {
  const path = await window.workbench.packages.removable(folder);
  if (!await confirmDestructive({
    title: "Remove extension?", message: "Its folder goes to the Trash.", confirmLabel: "Move to Trash",
    warning: "New sessions can't use it any more, and its workspace and the sessions in it are closed. Put the folder back to have it again: what was recorded and allowed is kept.",
    subject: { icon, name: title, detail: `~/${APP_DIR}/${EXTENSIONS_DIR}/${folder}` },
  })) return;
  const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.path === path);
  // Before the folder goes, and files with unsaved changes first: they ask about them, and a no there keeps everything.
  const views = [...workspace?.views ?? []].sort((a, b) => Number(isViewDirty(b.id)) - Number(isViewDirty(a.id)));
  for (const { id: viewId } of views) if (!await services.commands.execute<boolean>("view.close", { workspaceId: workspace!.id, viewId, confirmed: true })) return;
  await window.workbench.packages.remove(folder);
  if (workspace) closeWorkspace(workspace.id);
}
