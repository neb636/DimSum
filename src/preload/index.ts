import { contextBridge, ipcRenderer } from "electron";
import { IPC } from "../shared/ipc";
import { AI_USAGE_IPC, type UsageSnapshot } from "../shared/ai-usage";
import { DIMSUM_IPC } from "../shared/dimsum";
import type { PackageListing } from "../shared/extension-packages";
import type { RecordingEvent } from "../shared/recordings";
import { QUICK_COMMANDS_IPC } from "../shared/quick-commands";
import { SECRETS_IPC, SERVICES_IPC, TASKS_IPC } from "../shared/tasks";
import { AGENT_COMMANDS_IPC, type AgentCommandRequest } from "../shared/agent-commands";
import { LOCAL_PREVIEW_IPC } from "../shared/local-preview";
import type { TaskEvent } from "../shared/task-types";
import type {
  AgentProviderInfo,
  AgentSessionCreateOptions,
  AgentSessionEvent,
  FilesChangedEvent,
  MenuCommand,
  PersistedState,
  PtyCreateOptions,
  PtyDataEvent,
  PtyExitEvent,
  PtyStatusEvent,
  WorkbenchApi,
} from "../shared/models";

const api: WorkbenchApi = {
  platform: process.platform,
  aiUsage: {
    snapshot: () => ipcRenderer.invoke(AI_USAGE_IPC.snapshot),
    refresh: () => ipcRenderer.invoke(AI_USAGE_IPC.refresh),
    configure: (providers) => ipcRenderer.invoke(AI_USAGE_IPC.configure, { providers }),
    onChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: UsageSnapshot) => listener(payload);
      ipcRenderer.on(AI_USAGE_IPC.changed, wrapped);
      return () => ipcRenderer.removeListener(AI_USAGE_IPC.changed, wrapped);
    },
  },
  quickCommands: {
    read: () => ipcRenderer.invoke(QUICK_COMMANDS_IPC.read),
    save: (commands) => ipcRenderer.invoke(QUICK_COMMANDS_IPC.save, { commands }),
    run: (id) => ipcRenderer.invoke(QUICK_COMMANDS_IPC.run, { id }),
    chooseFolder: (startIn) => ipcRenderer.invoke(QUICK_COMMANDS_IPC.chooseFolder, startIn),
    onManage: (listener) => {
      const wrapped = () => listener();
      ipcRenderer.on(QUICK_COMMANDS_IPC.manage, wrapped);
      // A Manage request from before this page listened is delivered now.
      ipcRenderer.send(QUICK_COMMANDS_IPC.manage);
      return () => ipcRenderer.removeListener(QUICK_COMMANDS_IPC.manage, wrapped);
    },
  },
  tasks: {
    definitions: (root) => ipcRenderer.invoke(TASKS_IPC.definitions, { root }),
    run: (root, taskId, args, startedBy) => ipcRenderer.invoke(TASKS_IPC.run, { root, taskId, args, startedBy }),
    cancel: (runId) => ipcRenderer.invoke(TASKS_IPC.cancel, { runId }),
    list: () => ipcRenderer.invoke(TASKS_IPC.list),
    attach: (runId) => ipcRenderer.invoke(TASKS_IPC.attach, { runId }),
    resize: (runId, cols, rows) => { void ipcRenderer.invoke(TASKS_IPC.resize, { runId, cols, rows }).catch(() => undefined); },
    input: (runId, data) => { void ipcRenderer.invoke(TASKS_IPC.input, { runId, data }).catch(() => undefined); },
    openLog: (runId) => ipcRenderer.invoke(TASKS_IPC.openLog, { runId }),
    onEvent: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: TaskEvent) => listener(payload);
      ipcRenderer.on(TASKS_IPC.event, wrapped);
      return () => ipcRenderer.removeListener(TASKS_IPC.event, wrapped);
    },
  },
  agentCommands: {
    serve: (handler) => {
      const wrapped = (_event: Electron.IpcRendererEvent, request: AgentCommandRequest) => {
        void handler(request).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
          .then((reply) => ipcRenderer.invoke(AGENT_COMMANDS_IPC.reply, { ...reply, requestId: request.requestId })).catch(() => undefined);
      };
      ipcRenderer.on(AGENT_COMMANDS_IPC.request, wrapped);
      return () => ipcRenderer.removeListener(AGENT_COMMANDS_IPC.request, wrapped);
    },
  },
  services: {
    acquire: (root, serviceId, startedBy) => ipcRenderer.invoke(SERVICES_IPC.acquire, { root, serviceId, startedBy }),
    release: (leaseId) => ipcRenderer.invoke(SERVICES_IPC.release, { leaseId }),
    restart: (root, serviceId, startedBy) => ipcRenderer.invoke(SERVICES_IPC.restart, { root, serviceId, startedBy }),
    setLan: (root, serviceId, on, startedBy) => ipcRenderer.invoke(SERVICES_IPC.lan, { root, serviceId, on, startedBy }),
    list: () => ipcRenderer.invoke(SERVICES_IPC.list),
  },
  previews: {
    grant: (origin, allow) => ipcRenderer.invoke(LOCAL_PREVIEW_IPC.grant, { origin, allow }),
    revoke: (grantId) => { void ipcRenderer.invoke(LOCAL_PREVIEW_IPC.revoke, { grantId }).catch(() => undefined); },
    capture: (rect) => ipcRenderer.invoke(LOCAL_PREVIEW_IPC.capture, { rect }),
    consoleErrors: (origin) => ipcRenderer.invoke(LOCAL_PREVIEW_IPC.consoleErrors, { origin }),
    saveAs: (name, bytes) => ipcRenderer.invoke(LOCAL_PREVIEW_IPC.saveAs, { name, bytes }),
    writeClipboard: (text) => ipcRenderer.invoke(LOCAL_PREVIEW_IPC.writeClipboard, { text }),
  },
  secrets: {
    status: (root) => ipcRenderer.invoke(SECRETS_IPC.status, { root }),
    set: (root, name, value) => ipcRenderer.invoke(SECRETS_IPC.set, { root, name, value }),
    delete: (root, name) => ipcRenderer.invoke(SECRETS_IPC.delete, { root, name }),
    importFile: (root) => ipcRenderer.invoke(SECRETS_IPC.importFile, { root }),
  },
  config: {
    read: (name, root) => ipcRenderer.invoke(DIMSUM_IPC.configRead, { name, root }),
    write: (name, scope, root, value, expectedHash) => ipcRenderer.invoke(DIMSUM_IPC.configWrite, { name, scope, root, value, expectedHash }),
    onUserChanged: (listener) => {
      const wrapped = () => listener();
      ipcRenderer.on(DIMSUM_IPC.userChanged, wrapped);
      return () => ipcRenderer.removeListener(DIMSUM_IPC.userChanged, wrapped);
    },
    onTrustChanged: (listener) => {
      const wrapped = () => listener();
      ipcRenderer.on(DIMSUM_IPC.trustChanged, wrapped);
      return () => ipcRenderer.removeListener(DIMSUM_IPC.trustChanged, wrapped);
    },
  },
  extensions: {
    list: (root) => ipcRenderer.invoke(DIMSUM_IPC.extensionsList, { root }),
    load: (id, root) => ipcRenderer.invoke(DIMSUM_IPC.extensionsLoad, { id, root }),
    trust: (root) => ipcRenderer.invoke(DIMSUM_IPC.extensionsTrust, { root }),
    scaffold: (root, name) => ipcRenderer.invoke(DIMSUM_IPC.extensionsScaffold, { root, name }),
    reportStatus: (id, root, report) => ipcRenderer.invoke(DIMSUM_IPC.extensionsStatus, { id, root, ...report }),
    requestApproval: (id) => ipcRenderer.invoke(DIMSUM_IPC.extensionsRequestApproval, { id }),
    develop: (id, on) => ipcRenderer.invoke(DIMSUM_IPC.extensionsDevelop, { id, on }),
  },
  packages: {
    list: () => ipcRenderer.invoke(DIMSUM_IPC.packagesList),
    requestApproval: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesRequestApproval, { folder }),
    onChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, packages: PackageListing[]) => listener(packages);
      ipcRenderer.on(DIMSUM_IPC.packagesChanged, wrapped);
      return () => ipcRenderer.removeListener(DIMSUM_IPC.packagesChanged, wrapped);
    },
    findProgram: (command) => ipcRenderer.invoke(DIMSUM_IPC.packagesFindProgram, { command }),
    create: (request) => ipcRenderer.invoke(DIMSUM_IPC.packagesCreate, request),
    continueBuild: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesContinue, { folder }),
    reveal: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesReveal, { folder }),
    removable: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesRemovable, { folder }),
    remove: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesRemove, { folder }),
    record: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesRecord, { folder }),
    recordings: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesRecordings, { folder }),
    reviewPlan: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesReviewPlan, { folder }),
    startReview: (folder, reviewer, seen) => ipcRenderer.invoke(DIMSUM_IPC.packagesReviewStart, { folder, reviewer, seen }),
    stopReview: (folder) => ipcRenderer.invoke(DIMSUM_IPC.packagesReviewStop, { folder }),
  },
  recording: {
    attach: (id) => ipcRenderer.invoke(DIMSUM_IPC.recordingAttach, { id }),
    input: (id, data) => { void ipcRenderer.invoke(DIMSUM_IPC.recordingInput, { id, data }).catch(() => undefined); },
    proceed: (id) => ipcRenderer.invoke(DIMSUM_IPC.recordingContinue, { id }),
    answer: (id, ask, choice) => ipcRenderer.invoke(DIMSUM_IPC.recordingAnswer, { id, ask, choice }),
    stop: (id) => ipcRenderer.invoke(DIMSUM_IPC.recordingStop, { id }),
    onEvent: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: RecordingEvent) => listener(payload);
      ipcRenderer.on(DIMSUM_IPC.recordingEvent, wrapped);
      return () => ipcRenderer.removeListener(DIMSUM_IPC.recordingEvent, wrapped);
    },
  },
  persistence: {
    load: () => ipcRenderer.invoke(IPC.persistenceLoad) as Promise<PersistedState>,
    save: (state) => ipcRenderer.invoke(IPC.persistenceSave, state) as Promise<void>,
    saveNow: (state) => { ipcRenderer.sendSync(IPC.persistenceSaveNow, state); },
  },
  workspace: {
    chooseDirectory: (startIn) => ipcRenderer.invoke(IPC.workspaceChooseDirectory, startIn) as Promise<{ path: string; repository?: string } | null>,
    chooseIcon: () => ipcRenderer.invoke(IPC.workspaceChooseIcon) as Promise<string | null>,
  },
  app: {
    storageMaintenance: (prune) => ipcRenderer.invoke(IPC.storageMaintenance, prune),
    revokeExecutionTrust: () => ipcRenderer.invoke(IPC.revokeExecutionTrust),
    setTheme: (theme) => ipcRenderer.invoke(IPC.appSetTheme, theme),
    textMenu: () => ipcRenderer.send(IPC.appTextMenu),
    notify: (notification) => ipcRenderer.send(IPC.appNotify, notification),
    onMenuCommand: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, command: MenuCommand) => listener(command);
      ipcRenderer.on(IPC.menuCommand, wrapped);
      return () => ipcRenderer.removeListener(IPC.menuCommand, wrapped);
    },
    setMenuShortcuts: (shortcuts) => ipcRenderer.send(IPC.menuShortcuts, shortcuts),
    onOpenFiles: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, paths: unknown) => {
        if (Array.isArray(paths)) listener(paths.filter((item): item is string => typeof item === "string"));
      };
      ipcRenderer.on(IPC.openFiles, wrapped);
      // Files the system asked to open before this page listened are delivered now.
      ipcRenderer.send(IPC.openFiles);
      return () => ipcRenderer.removeListener(IPC.openFiles, wrapped);
    },
  },
  attachments: {
    save: (viewId, name, bytes) => ipcRenderer.invoke(IPC.attachmentsSave, { viewId, name, bytes }),
    thumbnail: (viewId, id) => ipcRenderer.invoke(IPC.attachmentsThumbnail, { viewId, id }),
    image: (viewId, id) => ipcRenderer.invoke(IPC.attachmentsImage, { viewId, id }),
    open: (viewId, id) => ipcRenderer.invoke(IPC.attachmentsOpen, { viewId, id }),
    reveal: (viewId, id) => ipcRenderer.invoke(IPC.attachmentsReveal, { viewId, id }),
    saveCopy: (viewId, id) => ipcRenderer.invoke(IPC.attachmentsSaveCopy, { viewId, id }),
  },
  files: {
    onProgress: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, progress: import("../shared/file-operations").FileOperationProgress) => listener(progress);
      ipcRenderer.on(IPC.filesProgress, wrapped);
      return () => ipcRenderer.removeListener(IPC.filesProgress, wrapped);
    },
    operate: (operation) => ipcRenderer.invoke(IPC.filesOperate, operation),
    locate: (root, path) => ipcRenderer.invoke(IPC.filesLocate, { root, path }),
    openExternal: (root, path) => ipcRenderer.invoke(IPC.filesOpenExternal, { root, path }),
    list: (root, path) => ipcRenderer.invoke(IPC.filesList, { root, path }),
    read: (root, path) => ipcRenderer.invoke(IPC.filesRead, { root, path }),
    find: (root, query) => ipcRenderer.invoke(IPC.filesFind, { root, query }),
    write: (root, path, content, expectedHash) => ipcRenderer.invoke(IPC.filesWrite, { root, path, content, expectedHash }),
    readBytes: (root, path) => ipcRenderer.invoke(IPC.filesReadBytes, { root, path }),
    writeBytes: (root, path, bytes, expectedHash) => ipcRenderer.invoke(IPC.filesWriteBytes, { root, path, bytes, expectedHash }),
    stat: (root, path) => ipcRenderer.invoke(IPC.filesStat, { root, path }),
    mkdir: (root, path) => ipcRenderer.invoke(IPC.filesMkdir, { root, path }),
    search: (root, query, options) => ipcRenderer.invoke(IPC.filesSearch, { root, query, ...options }),
    image: (root, path) => ipcRenderer.invoke(IPC.filesImage, { root, path }),
    previewUrl: (root, path) => ipcRenderer.invoke(IPC.filesPreviewUrl, { root, path }),
    exists: (root, paths) => ipcRenderer.invoke(IPC.filesExists, { root, paths }),
    create: (root, path, kind) => ipcRenderer.invoke(IPC.filesCreate, { root, path, kind }),
    rename: (root, from, to) => ipcRenderer.invoke(IPC.filesRename, { root, from, to }),
    trash: (root, path) => ipcRenderer.invoke(IPC.filesTrash, { root, path }),
    reveal: (root, path) => ipcRenderer.send(IPC.filesReveal, { root, path }),
    watch: (root) => ipcRenderer.send(IPC.filesWatch, { root }),
    unwatch: (root) => ipcRenderer.send(IPC.filesUnwatch, { root }),
    onChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: FilesChangedEvent) => listener(payload);
      ipcRenderer.on(IPC.filesChanged, wrapped);
      return () => ipcRenderer.removeListener(IPC.filesChanged, wrapped);
    },
  },
  review: {
    forCheckout: (root, refresh) => ipcRenderer.invoke(IPC.reviewForCheckout, { root, refresh }),
  },
  sourceControl: {
    detect: (root) => ipcRenderer.invoke(IPC.sourceControlDetect, { root }),
    status: (root) => ipcRenderer.invoke(IPC.sourceControlStatus, { root }),
    commit: (root, message, options) => ipcRenderer.invoke(IPC.sourceControlCommit, { root, message, ...options }),
    runAction: (root, action) => ipcRenderer.invoke(IPC.sourceControlRunAction, { root, action }),
    stage: (root, paths) => ipcRenderer.invoke(IPC.sourceControlStage, { root, paths }),
    unstage: (root, paths) => ipcRenderer.invoke(IPC.sourceControlUnstage, { root, paths }),
    discard: (root, paths) => ipcRenderer.invoke(IPC.sourceControlDiscard, { root, paths }),
    branchAction: (root, action, target) => ipcRenderer.invoke(IPC.sourceControlBranchAction, { root, action, target }),
    history: (root, skip, limit) => ipcRenderer.invoke(IPC.sourceControlHistory, { root, skip, limit }),
    commitFiles: (root, id) => ipcRenderer.invoke(IPC.sourceControlCommitFiles, { root, id }),
    commitFile: (root, id, path, originalPath) => ipcRenderer.invoke(IPC.sourceControlCommitFile, { root, id, path, originalPath }),
    revert: (root, id) => ipcRenderer.invoke(IPC.sourceControlRevert, { root, id }),
    stashes: (root) => ipcRenderer.invoke(IPC.sourceControlStashes, { root }),
    stashAction: (root, action, id) => ipcRenderer.invoke(IPC.sourceControlStashAction, { root, action, id }),
    createWorktree: (root, branch, base) => ipcRenderer.invoke(IPC.sourceControlCreateWorktree, { root, branch, base }),
    worktreeContainer: (root) => ipcRenderer.invoke(IPC.sourceControlWorktreeContainer, { root }),
    worktrees: (root) => ipcRenderer.invoke(IPC.sourceControlWorktrees, { root }),
    openWorktree: (root, path, adopting) => ipcRenderer.invoke(IPC.sourceControlOpenWorktree, { root, path, adopting }),
    worktreeDetails: (root) => ipcRenderer.invoke(IPC.sourceControlWorktreeDetails, { root }),
    removeWorktree: (root, path, force) => ipcRenderer.invoke(IPC.sourceControlRemoveWorktree, { root, path, force }),
    removeUnusedWorktree: (root, path) => ipcRenderer.invoke(IPC.sourceControlRemoveUnusedWorktree, { root, path }),
    branches: (root) => ipcRenderer.invoke(IPC.sourceControlBranches, { root }),
    baseBranches: (root, refresh) => ipcRenderer.invoke(IPC.sourceControlBaseBranches, { root, refresh }),
    checkout: (root, branch) => ipcRenderer.invoke(IPC.sourceControlCheckout, { root, branch }),
    fileAt: (root, path, base) => ipcRenderer.invoke(IPC.sourceControlFileAt, { root, path, base }),
    ignored: (root) => ipcRenderer.invoke(IPC.sourceControlIgnored, { root }),
    generateCommitMessage: (root, providerId, stagedOnly, fallbackProviderId) => ipcRenderer.invoke(IPC.sourceControlGenerateCommitMessage, { root, providerId, stagedOnly, fallbackProviderId }),
  },
  resources: {
    snapshot: () => ipcRenderer.invoke(IPC.resourcesSnapshot),
    summary: () => ipcRenderer.invoke(IPC.resourcesSummary),
    end: (sessionId) => ipcRenderer.invoke(IPC.resourcesEnd, { sessionId }),
  },
  pty: {
    create: (options: PtyCreateOptions) => ipcRenderer.invoke(IPC.ptyCreate, options) as Promise<string>,
    attach: (sessionId) => ipcRenderer.invoke(IPC.ptyAttach, { sessionId }),
    input: (sessionId, data) => ipcRenderer.send(IPC.ptyInput, { sessionId, data }),
    resize: (sessionId, cols, rows) => ipcRenderer.send(IPC.ptyResize, { sessionId, cols, rows }),
    terminate: (sessionId) => ipcRenderer.send(IPC.ptyTerminate, { sessionId }),
    onData: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PtyDataEvent) => listener(payload);
      ipcRenderer.on(IPC.ptyData, wrapped);
      return () => ipcRenderer.removeListener(IPC.ptyData, wrapped);
    },
    onExit: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PtyExitEvent) => listener(payload);
      ipcRenderer.on(IPC.ptyExit, wrapped);
      return () => ipcRenderer.removeListener(IPC.ptyExit, wrapped);
    },
    onStatus: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: PtyStatusEvent) => listener(payload);
      ipcRenderer.on(IPC.ptyStatus, wrapped);
      return () => ipcRenderer.removeListener(IPC.ptyStatus, wrapped);
    },
  },
  agent: {
    providers: () => ipcRenderer.invoke(IPC.agentProviders),
    onProvidersChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AgentProviderInfo[]) => listener(payload);
      ipcRenderer.on(IPC.agentProvidersChanged, wrapped);
      return () => ipcRenderer.removeListener(IPC.agentProvidersChanged, wrapped);
    },
    attach: (sessionId) => ipcRenderer.invoke(IPC.agentAttach, { sessionId }),
    input: (sessionId, data) => ipcRenderer.send(IPC.agentInput, { sessionId, data }),
    resize: (sessionId, cols, rows) => ipcRenderer.send(IPC.agentResize, { sessionId, cols, rows }),
    create: (options: AgentSessionCreateOptions) =>
      ipcRenderer.invoke(IPC.agentCreate, options) as Promise<string>,
    sendPrompt: (sessionId, request) =>
      ipcRenderer.invoke(IPC.agentSendPrompt, { sessionId, ...request }),
    generateTitle: (draft, providerId, fallbackProviderId) => ipcRenderer.invoke(IPC.agentGenerateTitle, { draft, providerId, fallbackProviderId }),
    cancelReview: (sessionId) => ipcRenderer.send(IPC.agentCancelReview, { sessionId }),
    interrupt: (sessionId) => ipcRenderer.send(IPC.agentInterrupt, { sessionId }),
    terminate: (sessionId) => ipcRenderer.send(IPC.agentTerminate, { sessionId }),
    onEvent: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AgentSessionEvent) => listener(payload);
      ipcRenderer.on(IPC.agentEvent, wrapped);
      return () => ipcRenderer.removeListener(IPC.agentEvent, wrapped);
    },
    setPriceDownloads: (allowed) => ipcRenderer.invoke(IPC.agentPriceDownloads, { allowed }),
    feed: (sessionId) => ipcRenderer.invoke(IPC.agentFeed, { sessionId }),
    feedImage: (sessionId, itemId) => ipcRenderer.invoke(IPC.agentFeedImage, { sessionId, itemId }),
    turnDiff: (turnId, path) => ipcRenderer.invoke(IPC.agentTurnDiff, { turnId, path }),
    revertTurn: (turnId, force) => ipcRenderer.invoke(IPC.agentTurnRevert, { turnId, force }),
  },
};

contextBridge.exposeInMainWorld("workbench", api);
