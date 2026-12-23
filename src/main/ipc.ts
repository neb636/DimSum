import { imagePreview } from "./image-previews";
import { windowBackground } from "./appearance";
import { mergePersonalFiles } from "./worktree-adoption";
import { conversationsIn, hasConversations, withConversations } from "./worktree-conversations";
import { worktreeContainer } from "./worktree-location";
import type { AgentProviderRegistry } from "./agent-provider-registry";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, shell, Menu, type WebContents } from "electron";
import { promises as fs } from "node:fs";
import { FileOperations } from "./file-operations";
import { basename, join } from "node:path";
import { authorizeWorkspaceExecution, isWorkspaceTrusted, loadExecutionTrust, revokeExecutionTrust } from "./workspace-trust";
import { assertInputBudget } from "../shared/input-budget";
import { assertAppSender } from "./security";
import { setMenuShortcuts } from "./app-menu";
import { IPC } from "../shared/ipc";
import {
  agentPromptSchema,
  agentSessionActionSchema,
  agentFeedImageSchema,
  agentTurnDiffSchema,
  agentTurnRevertSchema,
  agentSessionCreateOptionsSchema,
  attachmentLocationSchema,
  attachmentSaveSchema,
  checkoutSchema,
  commitSchema,
  baseBranchesSchema,
  createWorktreeSchema,
  openWorktreeSchema,
  removeWorktreeSchema,
  fileOperationSchema,
  fileAtSchema,
  fileCreateSchema,
  fileExistsSchema,
  fileFindSchema,
  fileLocationSchema,
  fileRenameSchema,
  fileSearchSchema,
  fileWriteSchema,
  fileWriteBytesSchema,
  systemNotificationSchema,
  menuShortcutsSchema,
  generateCommitMessageSchema,
  generateSessionTitleSchema,
  persistedStateSchema,
  ptyCreateOptionsSchema,
  ptyInputSchema,
  ptyResizeSchema,
  ptyTerminateSchema,
  workspaceRootSchema,
  reviewForCheckoutSchema,
  sourceControlActionSchema,
  sourceControlBranchActionSchema,
  sourceControlCommitFileSchema,
  sourceControlCommitSchema,
  sourceControlHistorySchema,
  sourceControlPathsSchema,
  sourceControlStashActionSchema,
  themePreferenceSchema,
} from "../shared/schemas";
import type { FilesChangedEvent } from "../shared/models";
import { AgentSessionManager } from "./agent-session-manager";
import type { CommitMessages } from "./internal-ai/commit-message";
import { InternalAiProviderError, type InternalAiService } from "./internal-ai/internal-ai-service";
import { generateSessionTitle } from "./internal-ai/session-title";
import { loadState, saveState, saveStateNow } from "./persistence";
import { THUMBNAIL_SIDE, type PromptAttachments } from "./prompt-attachments";
import { PtyManager } from "./pty-manager";
import type { ResourceMonitor } from "./resource-monitor";
import type { SourceControlService } from "./source-control/source-control-provider";
import type { ReviewService } from "./review/review-service";
import { imageType, type WorkspaceFiles, type WorkspaceRoots } from "./workspace-files";
import type { FilePreviews } from "./file-previews";

/** A picture this large isn't read for a thumbnail in a session's feed. */
const FEED_PICTURE_LIMIT = 25 * 1024 * 1024;

export interface WorkspaceServices {
  roots: WorkspaceRoots;
  files: WorkspaceFiles;
  previews: FilePreviews;
  sourceControl: SourceControlService;
  commitMessages: CommitMessages;
  reviews: ReviewService;
  /** Whether something that isn't running now may have conversations nobody can be asked about. */
  conversationsUnknown: () => Promise<boolean>;
}

/** File watches are owned by the window that asked for them and end with it. */
class FileWatchOwners {
  private readonly owners = new Map<WebContents, Map<string, Promise<() => void>>>();

  constructor(private readonly files: WorkspaceFiles) {}

  watch(owner: WebContents, root: string): void {
    let watches = this.owners.get(owner);
    if (!watches) {
      watches = new Map();
      this.owners.set(owner, watches);
      owner.once("destroyed", () => this.release(owner));
    }
    if (watches.has(root)) return;
    const disposal = this.files.watch(root, (paths) => {
      if (!owner.isDestroyed()) owner.send(IPC.filesChanged, { root, paths } satisfies FilesChangedEvent);
    });
    disposal.catch((error: unknown) => { console.warn("Could not watch workspace", String(error)); watches.delete(root); });
    watches.set(root, disposal);
  }

  unwatch(owner: WebContents, root: string): void {
    const disposal = this.owners.get(owner)?.get(root);
    this.owners.get(owner)?.delete(root);
    void disposal?.then((dispose) => dispose()).catch(() => undefined);
  }

  private release(owner: WebContents): void {
    for (const root of [...(this.owners.get(owner)?.keys() ?? [])]) this.unwatch(owner, root);
    this.owners.delete(owner);
  }
}

type SavedState = ReturnType<typeof persistedStateSchema.parse>;

/** The folders of the saved workspaces, each worktree with its repository's; the Files workspace has none. */
function folderPaths(state: SavedState): { path: string; parentPath?: string }[] {
  const folders = state.workspaces.filter((item) => item.kind !== "files");
  return folders.map((item) => ({ path: item.path, parentPath: folders.find((parent) => parent.id === item.parentId)?.path }));
}

/** The files open in the Files workspace: each one was granted when it was opened, and stays granted while its tab does. */
function grantedFiles(state: SavedState): string[] {
  return state.workspaces.filter((item) => item.kind === "files").flatMap((item) => item.views.flatMap((view) => {
    const location = fileLocationSchema.safeParse(view.state);
    return view.type === "file" && location.success && location.data.root ? [join(location.data.root, location.data.path)] : [];
  }));
}

/**
 * The renderer can't widen what the main process lets it read by saving state: a new folder comes only from Choose
 * Directory, and a file in the Files workspace only from the system opening it (Finder, File ▸ Open File…).
 */
function assertKnownLocations(roots: WorkspaceRoots, state: SavedState): void {
  for (const item of state.workspaces) {
    if (item.kind !== "files") {
      if (!roots.isAllowed(item.path)) throw new Error("Add new workspaces using Choose Directory.");
      continue;
    }
    for (const view of item.views) {
      const location = fileLocationSchema.safeParse(view.state);
      if (view.type !== "file" || !location.success || !roots.isGrantedFile(location.data.root, location.data.path)) {
        throw new Error("Only files opened from the system can be kept in Files.");
      }
    }
  }
}

/** Twice the sidebar tile, and small enough to live in the persisted state. */
const WORKSPACE_ICON_SIDE = 64;

function listen(channel: string, handler: (event: Electron.IpcMainEvent, input: unknown) => void): void {
  ipcMain.on(channel, (event, input: unknown) => {
    try {
      assertAppSender(event);
      assertInputBudget(input);
      handler(event, input);
    } catch (error) { console.warn(`Rejected ${channel}:`, String(error)); }
  });
}

let resolveExecutionRoot: ((root: string) => Promise<string>) | undefined;

/** Only the app's own top frame may call privileged handlers. */
export function handle(channel: string, listener: (event: Electron.IpcMainInvokeEvent, input: unknown) => unknown): void {
  ipcMain.handle(channel, (event, input: unknown) => {
    assertAppSender(event);
    assertInputBudget(input);
    const executing = new Set<string>([IPC.sourceControlCommit, IPC.sourceControlRunAction, IPC.sourceControlStage, IPC.sourceControlUnstage, IPC.sourceControlDiscard, IPC.sourceControlBranchAction, IPC.sourceControlRevert, IPC.sourceControlStashAction, IPC.sourceControlCreateWorktree, IPC.sourceControlOpenWorktree, IPC.sourceControlRemoveWorktree, IPC.sourceControlCheckout, IPC.sourceControlGenerateCommitMessage]);
    if (executing.has(channel) || (channel === IPC.sourceControlBaseBranches && baseBranchesSchema.parse(input).refresh)) {
      const { root } = workspaceRootSchema.parse(input);
      if (!resolveExecutionRoot) throw new Error("Workspace authorization is unavailable.");
      return resolveExecutionRoot(root).then(authorizeWorkspaceExecution).then(() => { assertAppSender(event); return listener(event, input); });
    }
    return listener(event, input);
  });
}

/** `folderRuntimes`: other things running in workspace folders (task runs), ended with the folder's worktree. */
export function registerIpc(ptyManager: PtyManager, agentSessionManager: AgentSessionManager, workspace: WorkspaceServices, attachments: PromptAttachments, resources: ResourceMonitor, agentProviders: AgentProviderRegistry, internalAi: InternalAiService, folderRuntimes: { terminateIn: (folder: string) => Promise<void> }[] = []): void {
  resolveExecutionRoot = (root) => workspace.roots.resolve(root);
  handle(IPC.revokeExecutionTrust, () => revokeExecutionTrust());
  handle(IPC.appSetTheme, (_event, input) => {
    nativeTheme.themeSource = themePreferenceSchema.parse(input);
    for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(windowBackground());
  });
  handle(IPC.storageMaintenance, async (_event, prune) => {
    if (typeof prune !== "boolean") throw new Error("Invalid maintenance request.");
    if (prune) {
      const state = await loadState(true);
      await attachments.retain(state.workspaces.flatMap((w) => w.views.map((v) => v.id)), true);
    }
    return attachments.storageBytes();
  });
  listen(IPC.appNotify, (event, input: unknown) => {
    const { title, body } = systemNotificationSchema.parse(input);
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body: body ?? "" });
    notification.on("click", () => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show(); window.focus();
    });
    notification.show();
  });
  listen(IPC.menuShortcuts, (_event, input: unknown) => setMenuShortcuts(menuShortcutsSchema.parse(input)));
  listen(IPC.appTextMenu, () => Menu.buildFromTemplate([{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" }, { role: "selectAll" }]).popup());
  const histories = new Map<WebContents, FileOperations>();
  const cache = join(app.getPath("userData"), "file-history");
  const ready = fs.rm(cache, { recursive: true, force: true });
  handle(IPC.filesOperate, async (event, input) => {
    await ready;
    let history = histories.get(event.sender);
    if (!history) {
      history = new FileOperations(workspace.roots, workspace.files, join(cache, String(event.sender.id)), 50, 256 * 1024 * 1024, (progress) => { if (!event.sender.isDestroyed()) event.sender.send(IPC.filesProgress, progress); });
      histories.set(event.sender, history);
      const owned = history;
      event.sender.once("destroyed", () => { histories.delete(event.sender); void owned.dispose(); });
    }
    const result = await history.run(fileOperationSchema.parse(input));
    for (const root of new Set(result.effects.flatMap((e) => [e.source?.root, e.target?.root]).filter((r): r is string => Boolean(r)))) {
      if (!event.sender.isDestroyed()) event.sender.send(IPC.filesChanged, { root, paths: [""] });
    }
    return result;
  });
  handle(IPC.filesLocate, (_event, input) => {
    const { root, path } = fileLocationSchema.parse(input); return workspace.files.absolutePath(root, path);
  });
  handle(IPC.filesOpenExternal, async (_event, input) => {
    const { root, path } = fileLocationSchema.parse(input);
    const error = await shell.openPath(await workspace.files.locate(root, path));
    if (error) throw new Error(error);
  });
  const watches = new FileWatchOwners(workspace.files);
  const allowedRoot = async (root: string) => { await workspace.roots.resolve(root); return root; };
  handle(IPC.persistenceLoad, async () => {
    const state = await loadState();
    internalAi.setDisabledProviders(state.preferences?.disabledAgentProviders ?? []);
    workspace.roots.replace(folderPaths(state));
    workspace.roots.grantFiles(grantedFiles(state));
    // Nothing listed can also mean the state file couldn't be read: only tidy up against a real list of views.
    if (state.workspaces.length) {
      void attachments.retain(state.workspaces.flatMap((item) => item.views.map((view) => view.id)))
        .catch((error: unknown) => console.warn("Could not tidy attachments", String(error)));
    }
    return state;
  });
  handle(IPC.persistenceSave, async (_event, input: unknown) => {
    const state = persistedStateSchema.parse(input);
    assertKnownLocations(workspace.roots, state);
    await saveState(state);
    internalAi.setDisabledProviders(state.preferences?.disabledAgentProviders ?? []);
    workspace.roots.replace(folderPaths(state));
  });
  // Synchronous on purpose: the closing window waits here, so the write finishes before the app can exit.
  ipcMain.on(IPC.persistenceSaveNow, (event, input: unknown) => {
    try {
      assertAppSender(event);
      assertInputBudget(input);
      const state = persistedStateSchema.parse(input);
      assertKnownLocations(workspace.roots, state);
      saveStateNow(state);
      workspace.roots.replace(folderPaths(state));
    } catch (error) { console.error("Could not save workbench state on close", error); }
    event.returnValue = null;
  });
  handle(IPC.workspaceChooseDirectory, async (_event, input: unknown) => {
    const startIn = typeof input === "string" && input.length <= 4096 ? input : undefined;
    const result = await dialog.showOpenDialog({
      title: "Add workspace",
      ...(startIn ? { defaultPath: startIn } : {}),
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Add workspace",
    });
    const chosen = result.canceled ? null : result.filePaths[0] ?? null;
    if (!chosen) return null;
    const repository = workspace.roots.repositoryOf(chosen);
    workspace.roots.add(chosen, repository);
    return { path: chosen, ...(repository ? { repository } : {}) };
  });
  handle(IPC.workspaceChooseIcon, async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose workspace icon",
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }],
      buttonLabel: "Choose",
    });
    const chosen = result.canceled ? undefined : result.filePaths[0];
    if (!chosen) return null;
    if ((await fs.stat(chosen)).size > 8 * 1024 * 1024) throw new Error("Workspace icons must be under 8 MB.");
    const icon = await imagePreview(await fs.readFile(chosen).catch(() => Buffer.alloc(0)), WORKSPACE_ICON_SIDE, true);
    if (!icon) await dialog.showMessageBox({ type: "warning", message: "That image couldn't be read.", detail: "Choose a PNG or JPEG file." });
    return icon;
  });
  handle(IPC.resourcesSnapshot, (event) => resources.snapshot(event.sender));
  handle(IPC.resourcesSummary, (event) => resources.summary(event.sender));
  handle(IPC.resourcesEnd, (event, input: unknown) => resources.end(event.sender, agentSessionActionSchema.parse(input).sessionId));
  handle(IPC.attachmentsSave, (_event, input: unknown) => {
    const { viewId, name, bytes } = attachmentSaveSchema.parse(input);
    return attachments.save(viewId, name, bytes);
  });
  handle(IPC.attachmentsThumbnail, (_event, input: unknown) => {
    const { viewId, id } = attachmentLocationSchema.parse(input);
    return attachments.thumbnail(viewId, id);
  });
  handle(IPC.attachmentsImage, (_event, input: unknown) => {
    const { viewId, id } = attachmentLocationSchema.parse(input);
    return attachments.image(viewId, id);
  });
  handle(IPC.attachmentsOpen, async (_event, input: unknown) => {
    const { viewId, id } = attachmentLocationSchema.parse(input);
    const error = await shell.openPath(await attachments.locatePicture(viewId, id));
    if (error) throw new Error(error);
  });
  handle(IPC.attachmentsReveal, async (_event, input: unknown) => {
    const { viewId, id } = attachmentLocationSchema.parse(input);
    shell.showItemInFolder(await attachments.locate(viewId, id));
  });
  handle(IPC.attachmentsSaveCopy, async (event, input: unknown) => {
    const { viewId, id } = attachmentLocationSchema.parse(input);
    const file = await attachments.locate(viewId, id);
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.SaveDialogOptions = { title: "Save a copy", defaultPath: join(app.getPath("downloads"), basename(file)) };
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return false;
    await fs.copyFile(file, filePath);
    return true;
  });
  handle(IPC.filesList, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.list(root, path);
  });
  handle(IPC.filesRead, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.read(root, path);
  });
  handle(IPC.filesFind, (_event, input: unknown) => {
    const { root, query } = fileFindSchema.parse(input);
    return workspace.files.find(root, query);
  });
  handle(IPC.filesWrite, (_event, input: unknown) => {
    const { root, path, content, expectedHash } = fileWriteSchema.parse(input);
    return workspace.files.write(root, path, content, expectedHash);
  });
  handle(IPC.filesReadBytes, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.readBytes(root, path);
  });
  handle(IPC.filesWriteBytes, (_event, input: unknown) => {
    const { root, path, bytes, expectedHash } = fileWriteBytesSchema.parse(input);
    return workspace.files.writeBytes(root, path, bytes, expectedHash);
  });
  handle(IPC.filesStat, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.stat(root, path);
  });
  handle(IPC.filesMkdir, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.mkdir(root, path);
  });
  handle(IPC.filesSearch, async (_event, input: unknown) => {
    const { root, query, ...options } = fileSearchSchema.parse(input);
    await allowedRoot(root);
    if (options.directory) await workspace.files.locate(root, options.directory);
    const provider = await workspace.sourceControl.providerFor(root);
    return provider?.search ? provider.search(root, query, options) : workspace.files.search(root, query, options);
  });
  handle(IPC.filesImage, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.image(root, path);
  });
  handle(IPC.filesPreviewUrl, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.previews.urlFor(root, path);
  });
  handle(IPC.filesExists, (_event, input: unknown) => {
    const { root, paths } = fileExistsSchema.parse(input);
    return workspace.files.exists(root, paths);
  });
  handle(IPC.filesCreate, (_event, input: unknown) => {
    const { root, path, kind } = fileCreateSchema.parse(input);
    return workspace.files.create(root, path, kind);
  });
  handle(IPC.filesRename, (_event, input: unknown) => {
    const { root, from, to } = fileRenameSchema.parse(input);
    return workspace.files.rename(root, from, to);
  });
  handle(IPC.filesTrash, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    return workspace.files.trash(root, path);
  });
  listen(IPC.filesReveal, (_event, input: unknown) => {
    const { root, path } = fileLocationSchema.parse(input);
    void workspace.files.locate(root, path).then((target) => shell.showItemInFolder(target))
      .catch((error: unknown) => console.warn("Could not reveal file", String(error)));
  });
  listen(IPC.filesWatch, (event, input: unknown) => watches.watch(event.sender, workspaceRootSchema.parse(input).root));
  listen(IPC.filesUnwatch, (event, input: unknown) => watches.unwatch(event.sender, workspaceRootSchema.parse(input).root));
  handle(IPC.reviewForCheckout, async (_event, input: unknown) => {
    const { root, refresh } = reviewForCheckoutSchema.parse(input);
    return workspace.reviews.forCheckout(await allowedRoot(root), refresh);
  });
  handle(IPC.sourceControlDetect, async (_event, input: unknown) => {
    const root = await allowedRoot(workspaceRootSchema.parse(input).root);
    return Boolean(await workspace.sourceControl.providerFor(root));
  });
  handle(IPC.sourceControlStatus, async (_event, input: unknown) =>
    workspace.sourceControl.status(await allowedRoot(workspaceRootSchema.parse(input).root)));
  handle(IPC.sourceControlCommit, async (_event, input: unknown) => {
    const { root, message, ...options } = commitSchema.parse(input);
    return workspace.sourceControl.commit(await allowedRoot(root), message, options);
  });
  handle(IPC.sourceControlRunAction, async (_event, input: unknown) => {
    const { root, action } = sourceControlActionSchema.parse(input);
    return workspace.sourceControl.runAction(await allowedRoot(root), action);
  });
  handle(IPC.sourceControlStage, async (_event, input: unknown) => {
    const { root, paths } = sourceControlPathsSchema.parse(input);
    return workspace.sourceControl.stage(await allowedRoot(root), paths);
  });
  handle(IPC.sourceControlUnstage, async (_event, input: unknown) => {
    const { root, paths } = sourceControlPathsSchema.parse(input);
    return workspace.sourceControl.unstage(await allowedRoot(root), paths);
  });
  handle(IPC.sourceControlDiscard, async (_event, input: unknown) => {
    const { root, paths } = sourceControlPathsSchema.parse(input);
    return workspace.sourceControl.discard(await allowedRoot(root), paths);
  });
  handle(IPC.sourceControlBranchAction, async (_event, input: unknown) => {
    const { root, action, target } = sourceControlBranchActionSchema.parse(input);
    return workspace.sourceControl.branchAction(await allowedRoot(root), action, target);
  });
  handle(IPC.sourceControlHistory, async (_event, input: unknown) => {
    const { root, skip, limit } = sourceControlHistorySchema.parse(input);
    return workspace.sourceControl.history(await allowedRoot(root), skip, limit);
  });
  handle(IPC.sourceControlCommitFiles, async (_event, input: unknown) => {
    const { root, id } = sourceControlCommitSchema.parse(input);
    return workspace.sourceControl.commitFiles(await allowedRoot(root), id);
  });
  handle(IPC.sourceControlCommitFile, async (_event, input: unknown) => {
    const { root, id, path, originalPath } = sourceControlCommitFileSchema.parse(input);
    return workspace.sourceControl.commitFile(await allowedRoot(root), id, path, originalPath);
  });
  handle(IPC.sourceControlRevert, async (_event, input: unknown) => {
    const { root, id } = sourceControlCommitSchema.parse(input);
    return workspace.sourceControl.revert(await allowedRoot(root), id);
  });
  handle(IPC.sourceControlStashes, async (_event, input: unknown) =>
    workspace.sourceControl.stashes(await allowedRoot(workspaceRootSchema.parse(input).root)));
  handle(IPC.sourceControlStashAction, async (_event, input: unknown) => {
    const { root, action, id } = sourceControlStashActionSchema.parse(input);
    return workspace.sourceControl.stashAction(await allowedRoot(root), action, id);
  });
  handle(IPC.sourceControlCreateWorktree, async (_event, input: unknown) => {
    const { root, branch, base } = createWorktreeSchema.parse(input);
    const result = await workspace.sourceControl.createWorktree(await allowedRoot(root), branch, base);
    workspace.roots.add(result.path, root);
    return result;
  });
  handle(IPC.sourceControlWorktreeContainer, async (_event, input: unknown) =>
    worktreeContainer(await fs.realpath(await allowedRoot(workspaceRootSchema.parse(input).root))));
  handle(IPC.sourceControlWorktrees, async (_event, input: unknown) =>
    withConversations(agentProviders.list(), await workspace.sourceControl.worktrees(await allowedRoot(workspaceRootSchema.parse(input).root))));
  // Only a checkout the repository itself lists can be opened or removed through these.
  const listedWorktree = async (root: string, requested: string) => {
    const listed = await workspace.sourceControl.worktrees(root);
    const wanted = await fs.realpath(requested).catch(() => undefined);
    const resolved = await Promise.all(listed.map((entry) => fs.realpath(entry.path).catch(() => undefined)));
    const match = wanted ? listed.find((_entry, index) => resolved[index] === wanted) : undefined;
    if (!match) throw new Error("That folder is not a worktree of this repository.");
    return match;
  };
  handle(IPC.sourceControlOpenWorktree, async (_event, input: unknown) => {
    const { root, path: requested, adopting } = openWorktreeSchema.parse(input);
    const match = await listedWorktree(await allowedRoot(root), requested);
    workspace.roots.add(match.path, root);
    // A workspace of its own becoming this worktree: its personal files join the repository's, which it reads from now.
    if (adopting) await mergePersonalFiles(match.path, root);
    const folder = await fs.realpath(match.path).catch(() => match.path);
    return { path: match.path, conversations: await conversationsIn(agentProviders.list(), [...new Set([match.path, folder])]) };
  });
  handle(IPC.sourceControlWorktreeDetails, async (_event, input: unknown) =>
    withConversations(agentProviders.list(), await workspace.sourceControl.worktreeDetails(await allowedRoot(workspaceRootSchema.parse(input).root))));
  handle(IPC.sourceControlRemoveWorktree, async (_event, input: unknown) => {
    const { root, path: requested, force } = removeWorktreeSchema.parse(input);
    const allowed = await allowedRoot(root);
    const match = await listedWorktree(allowed, requested);
    // Nothing may still be running there, or writing into it, as the folder goes: the renderer has already closed its
    // tabs, and this waits until their processes are gone.
    const folder = await fs.realpath(match.path);
    await Promise.all([ptyManager, agentSessionManager, ...folderRuntimes].flatMap((owner) => [owner.terminateIn(folder), owner.terminateIn(match.path)]));
    await workspace.sourceControl.removeWorktree(allowed, match.path, Boolean(force));
  });
  handle(IPC.sourceControlRemoveUnusedWorktree, async (_event, input: unknown) => {
    const { root, path: requested } = workspaceRootSchema.extend({ path: removeWorktreeSchema.shape.path }).parse(input);
    const allowed = await allowedRoot(root);
    // Tidying up after a close runs git, but never asks for trust: a repository no longer trusted keeps the checkout.
    await loadExecutionTrust();
    if (!isWorkspaceTrusted(allowed)) return false;
    const match = await listedWorktree(allowed, requested);
    const folder = await fs.realpath(match.path);
    await Promise.all([ptyManager, agentSessionManager, ...folderRuntimes].flatMap((owner) => [owner.terminateIn(folder), owner.terminateIn(match.path)]));
    // An agent conversation there, even one from before the app last started, is work worth keeping the checkout for.
    if (await workspace.conversationsUnknown() || await hasConversations(agentProviders.list(), [...new Set([match.path, folder])])) return false;
    return workspace.sourceControl.removeUnusedWorktree(allowed, match.path);
  });
  handle(IPC.sourceControlBranches, async (_event, input: unknown) =>
    workspace.sourceControl.branches(await allowedRoot(workspaceRootSchema.parse(input).root)));
  handle(IPC.sourceControlBaseBranches, async (_event, input: unknown) => {
    const { root, refresh } = baseBranchesSchema.parse(input);
    return workspace.sourceControl.baseBranches(await allowedRoot(root), refresh);
  });
  handle(IPC.sourceControlCheckout, async (_event, input: unknown) => {
    const { root, branch } = checkoutSchema.parse(input);
    return workspace.sourceControl.checkout(await allowedRoot(root), branch);
  });
  handle(IPC.sourceControlFileAt, async (_event, input: unknown) => {
    const { root, path, base } = fileAtSchema.parse(input);
    return workspace.sourceControl.fileAt(await allowedRoot(root), path, base);
  });
  handle(IPC.sourceControlIgnored, async (_event, input: unknown) =>
    workspace.sourceControl.ignored(await allowedRoot(workspaceRootSchema.parse(input).root)));
  handle(IPC.sourceControlGenerateCommitMessage, async (_event, input: unknown) => {
    const { root, providerId, stagedOnly, fallbackProviderId } = generateCommitMessageSchema.parse(input);
    return workspace.commitMessages.generate(await allowedRoot(root), providerId, stagedOnly, fallbackProviderId);
  });
  handle(IPC.ptyCreate, async (event, input: unknown) => {
    const options = ptyCreateOptionsSchema.parse(input);
    options.cwd = await workspace.roots.directory(options.cwd);
    if (!(await fs.stat(options.cwd)).isDirectory()) throw new Error("Terminal working directory must be a folder.");
    return ptyManager.create(options, event.sender);
  });
  handle(IPC.ptyAttach, (event, input: unknown) => ptyManager.attach(ptyTerminateSchema.parse(input).sessionId, event.sender));
  listen(IPC.ptyInput, (event, input: unknown) => {
    const parsed = ptyInputSchema.parse(input);
    ptyManager.input(parsed.sessionId, parsed.data, event.sender);
  });
  listen(IPC.ptyResize, (event, input: unknown) => {
    const parsed = ptyResizeSchema.parse(input);
    ptyManager.resize(parsed.sessionId, parsed.cols, parsed.rows, event.sender);
  });
  listen(IPC.ptyTerminate, (event, input: unknown) => {
    void ptyManager.terminate(ptyTerminateSchema.parse(input).sessionId, event.sender);
  });
  handle(IPC.agentCreate, async (event, input: unknown) => {
    const options = agentSessionCreateOptionsSchema.parse(input);
    options.workspacePath = await workspace.roots.directory(options.workspacePath);
    return agentSessionManager.create(options, event.sender);
  });
  handle(IPC.agentProviders, () => agentSessionManager.discover());
  handle(IPC.agentAttach, (event, input: unknown) => agentSessionManager.attach(agentSessionActionSchema.parse(input).sessionId, event.sender));
  listen(IPC.agentInput, (event, input: unknown) => {
    const p = ptyInputSchema.parse(input);
    agentSessionManager.input(p.sessionId, p.data, event.sender);
  });
  listen(IPC.agentResize, (event, input: unknown) => {
    const p = ptyResizeSchema.parse(input);
    agentSessionManager.resize(p.sessionId, p.cols, p.rows, event.sender);
  });
  handle(IPC.agentSendPrompt, (event, input: unknown) => {
    const parsed = agentPromptSchema.parse(input);
    return agentSessionManager.sendPrompt(parsed.sessionId, { prompt: parsed.prompt, intent: parsed.intent, written: parsed.written, overDraft: parsed.overDraft, review: parsed.review }, event.sender);
  });
  handle(IPC.agentGenerateTitle, async (_event, input) => {
    const { draft, providerId, fallbackProviderId } = generateSessionTitleSchema.parse(input);
    try {
      return { title: await generateSessionTitle(internalAi, draft, { providerId, fallbackProviderId }) };
    } catch (error) {
      return error instanceof InternalAiProviderError ? { title: null, providerFailed: true } : { title: null };
    }
  });
  listen(IPC.agentCancelReview, (event, input: unknown) => {
    agentSessionManager.cancelReview(agentSessionActionSchema.parse(input).sessionId, event.sender);
  });
  listen(IPC.agentInterrupt, (event, input: unknown) => {
    agentSessionManager.interrupt(agentSessionActionSchema.parse(input).sessionId, event.sender);
  });
  listen(IPC.agentTerminate, (event, input: unknown) => {
    void agentSessionManager.terminate(agentSessionActionSchema.parse(input).sessionId, event.sender);
  });
  handle(IPC.agentFeed, (event, input: unknown) => agentSessionManager.feed(agentSessionActionSchema.parse(input).sessionId, event.sender));
  handle(IPC.agentFeedImage, async (event, input: unknown) => {
    const { sessionId, itemId } = agentFeedImageSchema.parse(input);
    // Only a picture one of this window's sessions looked at or made, as its feed names it: never a path from the window.
    const file = agentSessionManager.feedPicture(sessionId, itemId, event.sender);
    if (!file || !imageType(file)) return null;
    const info = await fs.stat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > FEED_PICTURE_LIMIT) return null;
    return imagePreview(await fs.readFile(file).catch(() => Buffer.alloc(0)), THUMBNAIL_SIDE);
  });
  handle(IPC.agentTurnDiff, (event, input: unknown) => {
    const { turnId, path: file } = agentTurnDiffSchema.parse(input);
    return agentSessionManager.turnDiff(turnId, file, event.sender);
  });
  handle(IPC.agentTurnRevert, (event, input: unknown) => {
    const { turnId, force } = agentTurnRevertSchema.parse(input);
    return agentSessionManager.revertTurn(turnId, force, event.sender);
  });
}

export function unregisterIpc(): void {
  for (const channel of Object.values(IPC)) { ipcMain.removeHandler(channel); ipcMain.removeAllListeners(channel); }
}

export function directoryName(directoryPath: string): string {
  return basename(directoryPath);
}
