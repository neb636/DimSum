import { useEffect } from "react";
import { create } from "zustand";
import type { ExtensionContext } from "@dimsum/sdk";
import type { AgentViewState, ExistingWorktree, SavedConversation, Workspace } from "../../../shared/models";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { repositoryOf } from "../../../shared/workspace-tree";
import { services } from "../../core/services";
import { isViewDirty } from "../../core/dirty-views";
import { reloadConfig } from "../../core/config-layers";
import { useWorkbenchStore } from "../../state/workbench-store";
import { useAgentRuntimes } from "../../core/agent-runtimes";

/**
 * Worktrees: other checkouts of a workspace's repository, each a workspace of its own listed under the repository
 * (see `Workspace.parentId`). Creating and listing them goes through the source-control provider, so a folder can
 * have worktrees only where its source control has the idea.
 */

/** Whether each folder's source control can make worktrees; asked once per folder. */
const useSupport = create<Record<string, boolean>>(() => ({}));
const asked = new Set<string>();

function ask(path: string): void {
  if (!path || asked.has(path)) return;
  asked.add(path);
  void window.workbench.sourceControl.detect(path)
    .then((supported) => useSupport.setState({ [path]: supported }))
    .catch(() => useSupport.setState({ [path]: false }));
}

/** The folder each repository's new worktrees go in, asked once per repository; undefined until known. */
const useContainers = create<Record<string, string>>(() => ({}));
const containersAsked = new Set<string>();

export function useWorktreeContainer(repositoryPath: string): string | undefined {
  useEffect(() => {
    if (!repositoryPath || containersAsked.has(repositoryPath)) return;
    containersAsked.add(repositoryPath);
    void window.workbench.sourceControl.worktreeContainer(repositoryPath)
      .then((container) => useContainers.setState({ [repositoryPath]: container }))
      .catch(() => containersAsked.delete(repositoryPath));
  }, [repositoryPath]);
  return useContainers((state) => state[repositoryPath]);
}

/** True once the folder is known to support worktrees; false while unknown. */
export function supportsWorktrees(workspace: Workspace | undefined): boolean {
  if (!workspace || isFilesWorkspace(workspace)) return false;
  ask(workspace.path);
  return Boolean(useSupport.getState()[workspace.path]);
}

export function useWorktreeSupport(workspace: Workspace | undefined): boolean {
  const path = workspace && !isFilesWorkspace(workspace) ? workspace.path : "";
  useEffect(() => ask(path), [path]);
  return useSupport((state) => Boolean(path && state[path]));
}

/** The repository the New worktree dialog is open for. */
export const useWorktreeDialog = create<{ repositoryId?: string }>(() => ({}));

/** The repository the Manage worktrees dialog is open for. */
export const useWorktreeManager = create<{ repositoryId?: string }>(() => ({}));

export type WorktreeOpening = "agent" | "terminal" | null;

function repositoryFor(workspaceId: string): Workspace {
  const { workspaces } = useWorkbenchStore.getState();
  const workspace = workspaces.find((item) => item.id === workspaceId);
  if (!workspace || isFilesWorkspace(workspace)) throw new Error("Choose a workspace folder for the worktree.");
  return repositoryOf(workspaces, workspace);
}

/** Shows the worktree workspace and wakes the tab it opened with. */
function show(workspaceId: string): void {
  const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
  if (workspace?.activeViewId) void services.commands.execute("view.activate", { workspaceId, viewId: workspace.activeViewId });
  else void services.commands.execute("workspace.select", workspaceId);
}

/**
 * Creates a worktree of `workspaceId`'s repository on a new `branch`, from `base` (a `BaseBranch.ref`; the
 * repository's default branch without one), and lists it under the repository. Returns the new workspace's id.
 */
export async function createWorktree({ workspaceId, branch, base, open = "agent", moveViewId }: {
  workspaceId: string;
  branch: string;
  base?: string;
  /** The tab it opens with; null for none. */
  open?: WorktreeOpening;
  /**
   * A tab to move into the worktree instead (a session starting there), its `cwd` set to the worktree. It moves in the
   * same update that lists the worktree, so it stays on screen throughout.
   */
  moveViewId?: string;
}): Promise<{ workspaceId: string; path: string }> {
  const repository = repositoryFor(workspaceId);
  const { sourceControl } = window.workbench;
  const from = base ?? (await sourceControl.baseBranches(repository.path)).defaultRef;
  const created = await sourceControl.createWorktree(repository.path, branch, from);
  const store = useWorkbenchStore.getState();
  const id = store.addWorkspace(created.path, { parentId: repository.id, name: created.branch, initialView: moveViewId ? null : open, unused: true });
  if (moveViewId) store.transferView(moveViewId, id, { cwd: created.path });
  else show(id);
  return { workspaceId: id, path: created.path };
}

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");

/**
 * Lists one of the repository's existing checkouts (from `sourceControl.worktrees`) under it. One already open as a
 * workspace of its own becomes this worktree, keeping its tabs. Every agent conversation saved there opens as a tab
 * of its own, ready to resume; the newest is shown, which resumes it.
 */
export async function openWorktree(workspaceId: string, path: string, name?: string): Promise<string> {
  const repository = repositoryFor(workspaceId);
  const standalone = useWorkbenchStore.getState().workspaces.find((item) => !isFilesWorkspace(item) && !item.parentId && item.id !== repository.id && samePath(item.path, path));
  const opened = await window.workbench.sourceControl.openWorktree(repository.path, path, Boolean(standalone));
  const store = useWorkbenchStore.getState();
  if (standalone) {
    store.adoptWorktree(standalone.id, repository.id);
    // Its personal layer is the repository's from now on; what was read before came from its own folder.
    reloadConfig(standalone.path);
  }
  const id = standalone?.id ?? store.addWorkspace(opened.path, { parentId: repository.id, ...(name ? { name } : {}), initialView: null });
  openConversations(id, opened.path, opened.conversations);
  show(id);
  return id;
}

/** A tab for each conversation (newest first) that no tab holds yet, oldest leftmost; a workspace without tabs shows the newest. */
function openConversations(workspaceId: string, cwd: string, conversations: SavedConversation[]): void {
  const store = useWorkbenchStore.getState();
  const held = new Set(store.workspaces.flatMap((workspace) => workspace.views.flatMap((view) => {
    const saved = view.type === "agent" ? (view.state as AgentViewState | undefined)?.conversation : undefined;
    return saved?.id ? [`${saved.providerId}\n${saved.id}`] : [];
  })));
  const workspace = store.workspaces.find((item) => item.id === workspaceId);
  const active = workspace?.activeViewId;
  for (const conversation of [...conversations].reverse()) {
    if (held.has(`${conversation.providerId}\n${conversation.id}`)) continue;
    const state: AgentViewState = {
      providerId: conversation.providerId,
      cwd,
      conversation: { providerId: conversation.providerId, id: conversation.id },
      autoTitle: !conversation.title,
    };
    store.createView(workspaceId, "agent", conversation.title ?? "Untitled", state);
  }
  if (active) store.selectView(workspaceId, active);
}

/** What a worktree is called in lists and the sidebar: its latest agent conversation's title, else its branch. */
export function worktreeName(worktree: ExistingWorktree): string | undefined {
  return worktree.conversations?.[0] ?? worktree.branch;
}

/** Newest first; a worktree whose creation can't be told goes last. */
export function byNewest(a: ExistingWorktree, b: ExistingWorktree): number {
  return (b.createdAt ?? 0) - (a.createdAt ?? 0);
}

/** The workspace showing the checkout at `path`, wherever it sits in the sidebar (another repository workspace may list it). */
export function workspaceAt(repositoryId: string, path: string): Workspace | undefined {
  return useWorkbenchStore.getState().workspaces.find((item) => !isFilesWorkspace(item) && item.id !== repositoryId && samePath(item.path, path));
}

/**
 * Deletes one of the repository's worktrees from disk, keeping its branch. A worktree open in the sidebar is closed
 * first, stopping its sessions and terminals, so nothing is left running in a folder that is gone. The person has
 * already confirmed; `force` also loses uncommitted changes.
 */
export async function removeWorktree(repositoryId: string, path: string, force: boolean): Promise<void> {
  const repository = repositoryFor(repositoryId);
  const open = workspaceAt(repository.id, path);
  if (open) {
    const kept = await closeViews(open.id);
    if (kept) throw new Error(`A tab in ${kept.name} was kept open.`);
    useWorkbenchStore.getState().removeWorkspace(open.id);
  }
  await window.workbench.sourceControl.removeWorktree(repository.path, path, force);
}

/**
 * Closes every tab of a workspace and of the worktrees listed under it, which go when it does. The person has already
 * confirmed that. Files with unsaved changes still ask, and before anything else closes: a no to the first keeps it all.
 * Resolves with the workspace whose tab was kept open.
 */
export async function closeViews(workspaceId: string): Promise<Workspace | undefined> {
  const { workspaces } = useWorkbenchStore.getState();
  const owners = [...workspaces.filter((item) => item.parentId === workspaceId), ...workspaces.filter((item) => item.id === workspaceId)];
  const tabs = owners.flatMap((owner) => owner.views.map((view) => ({ owner, viewId: view.id })))
    .sort((a, b) => Number(isViewDirty(b.viewId)) - Number(isViewDirty(a.viewId)));
  for (const { owner, viewId } of tabs) {
    if (!await services.commands.execute<boolean>("view.close", { workspaceId: owner.id, viewId, confirmed: true })) return owner;
  }
}

/**
 * Removes a workspace (and the worktrees listed under it) from the sidebar, once its tabs are closed. Each worktree
 * made here that no session worked in is also deleted from disk with its branch, if main finds nothing done there
 * either (changes, commits, an agent conversation); otherwise it stays on disk as closing always leaves it.
 */
export function closeWorkspace(workspaceId: string): void {
  const store = useWorkbenchStore.getState();
  const closing = store.workspaces.filter((item) => item.id === workspaceId || item.parentId === workspaceId);
  const repository = closing.find((item) => !item.parentId) ?? store.workspaces.find((item) => item.id === closing[0]?.parentId);
  const remaining = store.workspaces.filter((item) => !closing.includes(item));
  const unused = repository ? closing.filter((item) => item.unused && !remaining.some((other) => samePath(other.path, item.path))) : [];
  // Asked before the workspaces leave the saved state, while main still knows the repository's folder.
  for (const worktree of unused) {
    void window.workbench.sourceControl.removeUnusedWorktree(repository!.path, worktree.path)
      .catch((error: unknown) => console.warn(`Could not delete the unused worktree ${worktree.path}`, String(error)));
  }
  store.removeWorkspace(workspaceId);
}

/** Once an agent session in an unused worktree has a prompt or a turn, the worktree is used. */
function watchWorktreeUse(): () => void {
  return useAgentRuntimes.subscribe(({ sessions }) => {
    const { workspaces, markWorktreeUsed } = useWorkbenchStore.getState();
    for (const workspace of workspaces) {
      if (workspace.unused && workspace.views.some((view) => sessions[view.id]?.prompted || (sessions[view.id]?.status?.started ?? 0) > 0)) markWorktreeUsed(workspace.id);
    }
  });
}

export function registerWorktrees(ctx: ExtensionContext): void {
  ctx.subscriptions.push({ dispose: watchWorktreeUse() });
  ctx.commands.register<{ workspaceId: string }>("worktree.new", ({ workspaceId }) => {
    useWorktreeManager.setState({ repositoryId: undefined });
    useWorktreeDialog.setState({ repositoryId: repositoryFor(workspaceId).id });
  }, { title: "New Worktree…", category: "Worktrees", keywords: ["branch"] });
  ctx.commands.register<{ workspaceId: string }>("worktree.manage", ({ workspaceId }) => {
    useWorktreeDialog.setState({ repositoryId: undefined });
    useWorktreeManager.setState({ repositoryId: repositoryFor(workspaceId).id });
  }, { title: "Manage Worktrees…", category: "Worktrees", keywords: ["branch", "remove"] });
  ctx.commands.register<{ workspaceId: string; branch: string; base?: string; open?: WorktreeOpening }>("worktree.create",
    async (args) => (await createWorktree(args)).workspaceId);
}
