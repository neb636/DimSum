import { BrowserWindow, Menu, MenuItem, type MenuItemConstructorOptions } from "electron";
import { IPC } from "../shared/ipc";
import { MENU_COMMANDS, type MenuCommand } from "../shared/models";

const LABELS: Record<MenuCommand, string> = { "command-palette": "Command Palette…", "quick-open": "Go to File…", "find-in-files": "Find in Files" };
/** The keys the items have until the window says which ones its keybindings give them. */
const DEFAULT_SHORTCUTS: Partial<Record<MenuCommand, string>> = { "command-palette": "CmdOrCtrl+Shift+P", "quick-open": "CmdOrCtrl+P", "find-in-files": "CmdOrCtrl+Shift+F" };

let shortcuts = DEFAULT_SHORTCUTS;
let openFile: (() => void) | undefined;

/**
 * The application menu: Electron's standard one, with File ▸ Open File… (⌘O) and, in View, the items that run a
 * command in the window. Those are menu accelerators so they work wherever focus is, a page shown in a frame included;
 * their keys follow the window's keybindings (`setMenuShortcuts`), so a key the person rebinds or takes away is no
 * longer the menu's either. Built again whenever they change: an accelerator can't be changed in place.
 */
export function installAppMenu(options: { openFile: () => void }): void {
  openFile = options.openFile;
  build();
}

/** What the window's keybindings give each item now; an item it leaves out has no key. */
export function setMenuShortcuts(next: Partial<Record<MenuCommand, string>>): void {
  if (JSON.stringify(next) === JSON.stringify(shortcuts)) return;
  shortcuts = next;
  if (openFile) build();
}

function build(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    { role: "fileMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }, { role: "help", submenu: [] },
  ];
  const menu = Menu.buildFromTemplate(template);
  const submenu = (role: string) => menu.items.find((item) => item.role?.toLowerCase() === role)?.submenu;
  const file = submenu("filemenu");
  if (file) {
    file.insert(0, new MenuItem({ type: "separator" }));
    file.insert(0, new MenuItem({ id: "workbench-open-file", label: "Open File…", accelerator: "CmdOrCtrl+O", click: () => openFile?.() }));
  }
  const view = submenu("viewmenu");
  if (view) {
    const send = (command: MenuCommand) => (BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0])?.webContents.send(IPC.menuCommand, command);
    view.insert(0, new MenuItem({ type: "separator" }));
    for (const command of [...MENU_COMMANDS].reverse()) {
      view.insert(0, new MenuItem({ id: `workbench-${command}`, label: LABELS[command], ...(shortcuts[command] ? { accelerator: shortcuts[command] } : {}), click: () => send(command) }));
    }
  }
  Menu.setApplicationMenu(menu);
}
