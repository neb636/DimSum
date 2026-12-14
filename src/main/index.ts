import { windowBackground } from "./appearance";
import { savedTheme } from "./persistence";
import { app, BrowserWindow, dialog, ipcMain, Menu, MenuItem, nativeTheme, shell, type WebContents } from "electron";
import path from "node:path";
import { promises as fs } from "node:fs";
import { AgentModelCatalogue } from "./agent-model-catalogue";
import { AgentProviderRegistry } from "./agent-provider-registry";
import { AgentLifecycleChannel } from "./agent-lifecycle-channel";
import { agentBriefing } from "./agent-briefing";
import { AgentSessionManager } from "./agent-session-manager";
import { AgentTurns } from "./agent-turns";
import { CommitMessages } from "./internal-ai/commit-message";
import { InternalAiService } from "./internal-ai/internal-ai-service";
import { isWorkspaceTrusted, loadExecutionTrust } from "./workspace-trust";
import { executablePath } from "./executables";
import { APP_URL, assertAppSender, registerAppWindow, developmentUrl, configureSecurity } from "./security";
import { handle, registerIpc } from "./ipc";
import { ClaudeAgentProvider } from "./providers/claude-agent-provider";
import { CodexAgentProvider } from "./providers/codex-agent-provider";
import { ModelPrices } from "./providers/model-prices";
import { CopilotAgentProvider } from "./providers/copilot-agent-provider";
import { OpenCodeAgentProvider } from "./providers/opencode-agent-provider";
import { GitSourceControlProvider } from "./providers/git-source-control-provider";
import { GitHubReviewProvider } from "./providers/github-review-provider";
import { ReviewService } from "./review/review-service";
import { imagePreview } from "./image-previews";
import { PromptAttachments, THUMBNAIL_SIDE } from "./prompt-attachments";
import { PtyManager } from "./pty-manager";
import { ResourceMonitor } from "./resource-monitor";
import { adoptLoginShellPath, forgetLaunchingTerminal } from "./shell-environment";
import { APP_NAME } from "../shared/app-identity";
import { IPC } from "../shared/ipc";
import { priceDownloadsSchema } from "../shared/schemas";
import type { MenuCommand } from "../shared/models";
import { SourceControlService } from "./source-control/source-control-provider";
import { WorkspaceFiles, WorkspaceRoots } from "./workspace-files";
import { FilePreviews } from "./file-previews";
import { createAiUsage, registerAiUsage } from "./ai-usage";
import { registerDimsum } from "./extensions";
import { PageApprovals } from "./extensions/page-approvals";
import { ExtensionPackages, extensionEvidenceFolder, extensionStoreFolder } from "./extension-packages";
import { agentProviderKind } from "./extension-packages/kinds/agent-provider";
import { Seal } from "./extension-packages/seal";
import { registerQuickCommands } from "./quick-commands";
import { registerSecrets } from "./secrets";
import { SecretStore } from "./secrets/secret-store";
import { registerTasks } from "./tasks";
import { AgentCli } from "./cli";
import { ExtensionCommands } from "./cli/extension";
import { AgentCommandsBridge } from "./cli/commands";
import type { TaskService } from "./tasks/task-service";
import type { ServiceManager } from "./tasks/service-manager";
import { forgetPreviews, registerPreviews, watchPreviewConsole } from "./previews";
import { chooseUserData } from "./user-data";

try { chooseUserData(); }
catch (error) {
  dialog.showErrorBox("Profile migration failed", error instanceof Error ? error.message : String(error));
  app.exit(1);
}
forgetLaunchingTerminal();
if (app.isPackaged) adoptLoginShellPath();

const ptyManager = new PtyManager();
const attachments = new PromptAttachments(() => path.join(app.getPath("userData"), "attachments"), (bytes) => imagePreview(bytes, THUMBNAIL_SIDE));
const modelPrices = new ModelPrices(() => path.join(app.getPath("userData"), "model-prices.json"));
/**
 * Exported for QA, which adds a simulated provider from inside the main process (`npm run qa:extension-packages`). It
 * opens nothing to a window, an agent or the environment, and the packaged app's fuses keep debuggers out of its main
 * process (`scripts/harden-package.mjs`).
 */
export const agentProviders = new AgentProviderRegistry([new ClaudeAgentProvider(), new CodexAgentProvider(modelPrices), new CopilotAgentProvider(), new OpenCodeAgentProvider()]);
/** What the person allowed is sealed with one key, for extension packages and for their own page extensions. */
const approvalSeal = new Seal(() => path.join(app.getPath("userData"), "approval-key"));
const pageApprovals = new PageApprovals(() => path.join(app.getPath("userData"), "page-extension-approvals.json"), approvalSeal);
/** Exported for QA as `agentProviders` is: it adds a kind of package that only QA has. */
export const extensionPackages = new ExtensionPackages({
  folder: extensionStoreFolder, evidence: extensionEvidenceFolder, seal: approvalSeal,
  // The names of what ships with the app, and the first part of their ids, which is what people call them.
  reservedNames: () => [APP_NAME, ...agentProviders.list().filter((provider) => agentProviders.sourceOf(provider) === "builtin").flatMap((provider) => [provider.label, provider.id.split(".")[0]!])],
  kinds: [agentProviderKind({ providers: agentProviders, workspaces: () => roots.list() })],
  admitPrompt: (program, prompt) => internalAi.admitWatched("extension-recording", program, prompt),
  ai: () => internalAi,
});
const agentModels = new AgentModelCatalogue(agentProviders);
const aiUsage = createAiUsage(agentProviders);
// `dimsum` in agent sessions: answered once the tasks it reaches exist.
let agentCli: AgentCli | undefined;
const lifecycleChannel = new AgentLifecycleChannel({
  call: (caller, argv, output) => agentCli ? agentCli.call(caller, argv, output) : Promise.resolve({ code: 1, error: "DimSum is still starting. Try again." }),
  closed: (caller) => agentCli?.closed(caller),
});
const sourceControl = new SourceControlService([new GitSourceControlProvider(() => executablePath("git"), isWorkspaceTrusted)]);
// Turns snapshot the session's folder at their start and end (checkpoints), so each knows what it changed.
const agentTurns = new AgentTurns({
  take: (root) => sourceControl.checkpoint(root),
  changes: (root, from, to) => sourceControl.checkpointChanges(root, from, to),
  file: (root, id, file) => sourceControl.checkpointFile(root, id, file),
  restore: (root, from, to, paths, force) => sourceControl.restoreCheckpoint(root, from, to, paths, force),
});
const agentSessionManager = new AgentSessionManager(agentProviders, undefined, (viewId) => attachments.folderFor(viewId), agentModels, [aiUsage.launchArgs, agentBriefing(agentProviders)], isWorkspaceTrusted,
  lifecycleChannel, agentTurns);
const internalAi = new InternalAiService(agentProviders, () => path.join(app.getPath("userData"), "internal-ai"));
const resources = new ResourceMonitor([ptyManager, agentSessionManager]);
const roots = new WorkspaceRoots();
const files = new WorkspaceFiles(roots, (target) => shell.trashItem(target));
const secretStore = new SecretStore(() => path.join(app.getPath("userData"), "secrets.json"));
/**
 * The repository a workspace folder belongs to, which secrets and task approvals are kept by: the same for each of its
 * worktrees and its own checkout. Without source control, the folder whose personal settings it shares.
 */
const repositoryOf = async (root: string): Promise<string> => (await sourceControl.repository(root)) ?? fs.realpath(roots.personalRoot(root));
let taskService: TaskService | undefined;
let serviceManager: ServiceManager | undefined;
const workspaceServices = {
  roots,
  files,
  previews: new FilePreviews(files),
  sourceControl,
  commitMessages: new CommitMessages(sourceControl, internalAi),
  reviews: new ReviewService([new GitHubReviewProvider()], sourceControl),
  conversationsUnknown: () => extensionPackages.anySilent(),
};

/**
 * Files the system asks the app to open: Finder's Open With or a default-app double click, a file dropped on the dock
 * icon, `open -a`, a path on the command line, or File ▸ Open File…. Each is granted on its own (never its folder) and
 * handed to the renderer, which opens it in the workspace that holds it or in the built-in Files workspace.
 * macOS can ask before the app is ready (a cold launch from Finder) and before the page listens, so paths wait here.
 */
const pendingFiles: string[] = [];
const listeningForFiles = new Set<WebContents>();

async function openFiles(paths: string[]): Promise<void> {
  for (const requested of paths) {
    try {
      const absolute = await fs.realpath(path.resolve(requested));
      if (!(await fs.stat(absolute)).isFile()) continue;
      roots.grantFiles([absolute]);
      pendingFiles.push(absolute);
    } catch (error) { console.warn("Could not open file", String(error)); }
  }
  deliverFiles();
}

function deliverFiles(): void {
  if (!pendingFiles.length || !app.isReady()) return;
  const windows = BrowserWindow.getAllWindows();
  if (!windows.length) { createWindow(); return; }
  const target = [BrowserWindow.getFocusedWindow(), ...windows].find((window) => window && listeningForFiles.has(window.webContents));
  if (!target) return;
  target.webContents.send(IPC.openFiles, pendingFiles.splice(0));
  if (process.env.WORKBENCH_QA_HIDDEN === "1") return;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

/** File paths given on the command line (`electron . notes.md`, or the packaged binary with a path). */
function commandLineFiles(argv: string[]): string[] {
  return argv.slice(process.defaultApp ? 2 : 1).filter((arg) => arg && !arg.startsWith("-") && arg !== ".");
}

app.on("open-file", (event, file) => {
  event.preventDefault();
  void openFiles([file]);
});

async function chooseFilesToOpen(): Promise<void> {
  const result = await dialog.showOpenDialog({ title: "Open File", properties: ["openFile", "multiSelections", "showHiddenFiles"], buttonLabel: "Open" });
  if (!result.canceled) await openFiles(result.filePaths);
}

/** File ▸ Open File… (⌘O), added to Electron's default File menu. */
function addFileMenuItems(): void {
  const menu = Menu.getApplicationMenu();
  const file = menu?.items.find((item) => item.role === "fileMenu" || item.label === "File")?.submenu;
  if (!menu || !file) return;
  file.insert(0, new MenuItem({ type: "separator" }));
  file.insert(0, new MenuItem({ id: "workbench-open-file", label: "Open File…", accelerator: "CmdOrCtrl+O", click: () => void chooseFilesToOpen() }));
  Menu.setApplicationMenu(menu);
}

/**
 * View ▸ Go to File (⌘P) and Find in Files (⇧⌘F) as menu accelerators, so they work wherever focus is
 * (a terminal included). Added to Electron's default menu, keeping its Edit/Window roles.
 */
function addMenuItems(): void {
  const menu = Menu.getApplicationMenu();
  const view = menu?.items.find((item) => item.role === "viewMenu" || item.label === "View")?.submenu;
  if (!menu || !view) return;
  const send = (command: MenuCommand) =>
    (BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0])?.webContents.send(IPC.menuCommand, command);
  const items: { id: MenuCommand; label: string; accelerator: string }[] = [
    { id: "quick-open", label: "Go to File…", accelerator: "CmdOrCtrl+P" },
    { id: "find-in-files", label: "Find in Files", accelerator: "CmdOrCtrl+Shift+F" },
  ];
  view.insert(0, new MenuItem({ type: "separator" }));
  for (const item of items.reverse()) {
    view.insert(0, new MenuItem({ id: `workbench-${item.id}`, label: item.label, accelerator: item.accelerator, click: () => send(item.id) }));
  }
  Menu.setApplicationMenu(menu);
}

function createWindow(): BrowserWindow {
  const qaHidden = process.env.WORKBENCH_QA_HIDDEN === "1";
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    // The window canvas (--wb-bg-app) in the system appearance, so the first frame matches the page.
    backgroundColor: windowBackground(),
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 22, y: 22 },
    show: !qaHidden,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !qaHidden,
    },
  });

  registerAppWindow(window);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const allowed = developmentUrl();
    if (!allowed || new URL(url).origin !== new URL(allowed).origin) event.preventDefault();
  });
  // Sessions belong to the page that started them. A reload or a crashed renderer loses every view that showed them,
  // and the webContents outlives both, so they end then too: nothing could reach or close them afterwards. Task runs
  // are the main process's own and carry on: the page finds them again with `tasks.list()`. The page's service leases
  // end, so a service stops after its grace period unless the page holds it again; its preview grants end too.
  const contents = window.webContents;
  const contentsId = contents.id;
  watchPreviewConsole(contents);
  const endSessions = () => {
    listeningForFiles.delete(contents);
    serviceManager?.releaseOwner(contentsId);
    forgetPreviews(contentsId);
    ptyManager.terminateForOwner(contents);
    agentSessionManager.terminateForOwner(contents);
    void extensionPackages.stopRecording(contents);
  };
  window.webContents.on("destroyed", endSessions);
  window.webContents.on("render-process-gone", endSessions);
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) endSessions();
  });

  if (developmentUrl()) {
    void window.loadURL(developmentUrl()!);
  } else {
    void window.loadURL(APP_URL);
  }
  return window;
}

/** Brings a window forward, opening one when every window was closed (the app keeps running in the menu bar). */
function showWindow(): void {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!window) { createWindow(); return; }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  app.focus({ steal: true });
}

/** How long the window waits for approved extension packages to start. */
const PACKAGES_START_MS = 5_000;

app.whenReady().then(async () => {
  await fs.mkdir(app.getPath("userData"), { recursive: true, mode: 0o700 });
  await fs.chmod(app.getPath("userData"), 0o700);
  await loadExecutionTrust();
  configureSecurity();
  workspaceServices.previews.register();
  if (process.env.WORKBENCH_QA_HIDDEN === "1") app.dock?.hide();
  const tasks = registerTasks({
    roots, repository: repositoryOf, secrets: (repository, names) => secretStore.values(repository, names), showWindow,
    environment: () => lifecycleChannel.commandPath(),
  });
  taskService = tasks.service;
  serviceManager = tasks.services;
  agentCli = new AgentCli({ roots, tasks: tasks.service, services: tasks.services, definitions: tasks.definitions, onTaskEvent: tasks.onEvent, commands: new AgentCommandsBridge(), extensions: new ExtensionCommands(extensionPackages) });
  registerPreviews();
  registerSecrets(secretStore, {
    resolve: (root) => roots.resolve(root),
    repository: repositoryOf,
    declared: async (root) => {
      const names = new Map<string, string[]>();
      for (const task of (await tasks.definitions(root)).tasks) for (const name of task.secrets) names.set(name, [...(names.get(name) ?? []), task.id]);
      return names;
    },
  });
  registerIpc(ptyManager, agentSessionManager, workspaceServices, attachments, resources, agentProviders, internalAi, [tasks.service, tasks.services]);
  registerAiUsage(aiUsage);
  handle(IPC.agentPriceDownloads, (_event, input) => modelPrices.allowDownloads(priceDownloadsSchema.parse(input).allowed));
  registerDimsum(roots, extensionPackages, pageApprovals);
  registerQuickCommands({ showWindow });
  // The page says when it listens for files to open; anything that arrived before then is delivered at that point.
  ipcMain.on(IPC.openFiles, (event) => {
    try { assertAppSender(event); } catch (error) { console.warn(`Rejected ${IPC.openFiles}:`, String(error)); return; }
    listeningForFiles.add(event.sender);
    deliverFiles();
  });
  addMenuItems();
  addFileMenuItems();
  nativeTheme.themeSource = await savedTheme();
  // The window finds approved packages running. One that hangs, or a key store that waits for the person, doesn't keep it shut.
  await Promise.race([extensionPackages.start().catch((error: unknown) => { console.error("Extension packages failed to start:", error); }), new Promise((done) => setTimeout(done, PACKAGES_START_MS))]);
  createWindow();
  void openFiles(commandLineFiles(process.argv));
  const announceProviders = () => {
    const providers = agentSessionManager.discover();
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC.agentProvidersChanged, providers);
  };
  agentProviders.onChange(announceProviders);
  agentModels.start(announceProviders);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** At quit, sessions get a short grace to exit on their hang-up (a CLI saving its conversation) before being killed. */
const QUIT_GRACE_MS = 1500;
let quitting = false;
app.on("before-quit", (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  agentModels.stop();
  aiUsage.stop();
  internalAi.terminateAll();
  void Promise.allSettled([agentSessionManager.terminateAll(QUIT_GRACE_MS), ptyManager.terminateAll(QUIT_GRACE_MS), taskService?.terminateAll(QUIT_GRACE_MS), extensionPackages.stopRecording()]).then(() => { lifecycleChannel.dispose(); app.quit(); });
});
