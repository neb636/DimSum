import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, shell, Tray, type MenuItemConstructorOptions, type WebContents } from "electron";
import { promises as fs, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { APP_NAME } from "../../shared/app-identity";
import { QUICK_COMMANDS_FILE, QUICK_COMMANDS_IPC, quickCommandRunSchema, quickCommandSaveSchema, quickCommandTitle, type QuickCommand, type QuickCommandResult, type QuickCommandsState } from "../../shared/quick-commands";
import { dimsumHome } from "../dimsum-home";
import { handle } from "../ipc";
import { assertAppSender } from "../security";
import { runQuickCommand } from "./runner";
import { readQuickCommands, writeQuickCommands } from "./store";

/**
 * Quick commands and the menu bar item that runs them, which stays while the app runs, window or not.
 * Self-contained: removing this folder, its renderer feature and the lines in `src/main/index.ts` that call into it
 * removes the feature.
 */
export interface QuickCommandsHost {
  /** Brings a window forward, opening one when there is none. */
  showWindow: () => void;
}

/** The menu bar picture: the app's dumpling in its steamer, as a template image so macOS tints it for the menu bar. */
function trayIcon(): Electron.NativeImage {
  // Packaged, it ships as a resource (see `extraResources`); in development it is read from the source tree.
  const folder = app.isPackaged ? path.join(process.resourcesPath, "tray") : path.join(app.getAppPath(), "build", "tray");
  const image = nativeImage.createFromPath(path.join(folder, "trayTemplate.png"));
  image.setTemplateImage(true);
  return image;
}

/** Held here so the menu bar item lives as long as the app. */
let tray: Tray | undefined;

export function registerQuickCommands(host: QuickCommandsHost): void {
  const logFolder = path.join(app.getPath("userData"), "quick-commands");
  let state: QuickCommandsState = { commands: [], path: "" };
  let manageRequested = false;
  const listening = new Set<WebContents>();

  const notify = (title: string, body: string, onClick?: () => void) => {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body, silent: true });
    if (onClick) notification.on("click", onClick);
    notification.show();
  };
  const events = { failed: (title: string, message: string, log: string) => notify(`${title} failed`, `${message} Click to see its output.`, () => void shell.openPath(log)) };

  const run = async (id: string): Promise<QuickCommandResult> => {
    const command = (await reload()).commands.find((item) => item.id === id);
    if (!command) return { ok: false, message: "That quick command no longer exists." };
    return runQuickCommand(command, logFolder, events);
  };

  /** Opens Settings ▸ Quick commands in a window, once one listens. */
  const deliverManage = () => {
    if (!manageRequested) return;
    const target = [...listening].find((contents) => !contents.isDestroyed());
    if (!target) return;
    manageRequested = false;
    target.send(QUICK_COMMANDS_IPC.manage);
  };
  const manage = () => {
    manageRequested = true;
    host.showWindow();
    deliverManage();
  };

  const buildMenu = (): Menu => {
    const commands: MenuItemConstructorOptions[] = state.error
      ? [{ label: `${QUICK_COMMANDS_FILE} has a problem`, enabled: false }]
      : state.commands.length
        ? state.commands.map((command) => ({
          label: quickCommandTitle(command),
          click: () => void runQuickCommand(command, logFolder, events).then((result) => {
            // A started shell command reports only if it fails; everything else says how it went.
            if (!result.ok) notify(`${quickCommandTitle(command)} failed`, result.message);
            else if (command.kind !== "shell") notify(quickCommandTitle(command), result.message);
          }),
        }))
        : [{ label: "None yet", enabled: false }];
    return Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: host.showWindow },
      { type: "separator" },
      process.platform === "darwin" ? { type: "header", label: "Quick Commands" } : { label: "Quick Commands", enabled: false },
      ...commands,
      { label: "Manage Quick Commands…", click: manage },
      { type: "separator" },
      { label: `Quit ${APP_NAME}`, role: "quit" },
    ]);
  };

  async function reload(): Promise<QuickCommandsState> {
    state = await readQuickCommands();
    tray?.setContextMenu(buildMenu());
    return state;
  }

  handle(QUICK_COMMANDS_IPC.read, () => reload());
  handle(QUICK_COMMANDS_IPC.save, async (event, input) => {
    const { commands } = quickCommandSaveSchema.parse(input);
    const current = await readQuickCommands();
    // A file that can't be read is the person's to fix; saving would replace whatever it holds.
    if (current.error) throw new Error(`${QUICK_COMMANDS_FILE} can't be read (${current.error}). Fix or remove it first.`);
    await approveShellCommands(commands, current.commands, BrowserWindow.fromWebContents(event.sender) ?? undefined);
    await writeQuickCommands(commands);
    return reload();
  });
  handle(QUICK_COMMANDS_IPC.run, (_event, input) => run(quickCommandRunSchema.parse(input).id));
  handle(QUICK_COMMANDS_IPC.chooseFolder, async (_event, input) => {
    const startIn = typeof input === "string" && input.length <= 4096 ? input : undefined;
    const result = await dialog.showOpenDialog({ title: "Choose folder", ...(startIn ? { defaultPath: startIn } : {}), properties: ["openDirectory", "createDirectory"], buttonLabel: "Choose" });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  // The window says when it listens; a Manage request from before then is delivered at that point.
  ipcMain.on(QUICK_COMMANDS_IPC.manage, (event) => {
    try { assertAppSender(event); } catch (error) { console.warn(`Rejected ${QUICK_COMMANDS_IPC.manage}:`, String(error)); return; }
    const contents = event.sender;
    if (!listening.has(contents)) {
      listening.add(contents);
      contents.once("destroyed", () => listening.delete(contents));
    }
    deliverManage();
  });

  // QA runs hidden, with nothing in the menu bar.
  if (process.env.WORKBENCH_QA_HIDDEN !== "1") {
    tray = new Tray(trayIcon());
    tray.setToolTip(APP_NAME);
  }
  void reload();
  watchFile(() => void reload());
}

/**
 * The window can only propose a shell command: the person approves each new or changed one in a native dialog, which
 * the page can't draw or answer, before it is saved and can be run. Commands written to the file by hand need no
 * approval; the file is the person's own.
 */
async function approveShellCommands(next: QuickCommand[], current: QuickCommand[], window?: BrowserWindow): Promise<void> {
  const known = new Set(current.flatMap((item) => item.kind === "shell" ? [`${item.command}\0${item.cwd ?? ""}`] : []));
  const added = next.filter((item): item is Extract<QuickCommand, { kind: "shell" }> => item.kind === "shell" && !known.has(`${item.command}\0${item.cwd ?? ""}`));
  if (!added.length) return;
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    message: added.length === 1 ? "Allow this quick command?" : `Allow these ${added.length} quick commands?`,
    detail: `${added.map((item) => `${item.command}\n(in ${item.cwd ?? "~"})`).join("\n\n")}\n\nIt runs in your login shell whenever you choose it from the menu bar or Settings.`,
    buttons: ["Allow", "Cancel"],
    defaultId: 1,
    cancelId: 1,
  };
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  if (response !== 0) throw new Error("Not saved: the command wasn't allowed.");
}

/** An edit to the file from anywhere (an editor, an agent) updates the menu. */
let watcher: FSWatcher | undefined;
function watchFile(changed: () => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    try {
      watcher = watch(dimsumHome(), (_event, filename) => {
        if (filename && String(filename) !== QUICK_COMMANDS_FILE) return;
        clearTimeout(timer);
        timer = setTimeout(changed, 150);
      });
      watcher.on("error", () => { watcher?.close(); watcher = undefined; });
    } catch { /* No folder yet: the menu still updates on every save from the app. */ }
  };
  void fs.mkdir(dimsumHome(), { recursive: true, mode: 0o700 }).catch(() => undefined).then(start);
}
