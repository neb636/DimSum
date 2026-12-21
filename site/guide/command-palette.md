# Command palette and keys

Everything DimSum can do by name is a **command**: open a terminal, go to a file, run a task, switch workspace. Extensions add their own. You run a command from the command palette, or give it a key.

## The command palette

Press <kbd>⇧</kbd><kbd>⌘</kbd><kbd>P</kbd>, or choose **View ▸ Command Palette…**. Type a few letters of what you want, then press <kbd>Enter</kbd>. The palette works wherever the keyboard is, a terminal or the editor included.

![The command palette listing commands with their keys](/screenshots/command-palette.png)

- Each row shows the command's group, its name and its key when it has one. An extension's commands are grouped under the extension's name.
- The search also matches a command's description and other words for it, so `shell` finds **New Terminal**.
- The commands you ran lately come first until you type.
- The palette lists the commands of the workspace you are looking at. A workspace extension's commands appear only in its own workspace.

Some of the commands DimSum comes with:

| Command | What it does |
| --- | --- |
| **View: New View…**, **New Agent Session**, **New Terminal** | Opens a tab in the workspace on screen. |
| **View: Go to View…**, **Next View**, **Previous View**, **Close View** | Moves between tabs. |
| **View: Toggle Sidebar**, **Toggle Side Panel**, **Show Panel…** | Shows and hides the parts of the window. |
| **Agent: Focus Prompt** | Puts the keyboard in the agent session's prompt. |
| **Files: Go to File…**, **Find in Files** | Opens a file by name, or searches file contents. |
| **Tasks: Run Task…** | Runs a [task or terminal program](/guide/tasks) the workspace declares. |
| **Workspace: Switch Workspace…**, **Add Workspace…**, **Reveal Folder**, **Copy Path** | Works with workspaces. |
| **Worktrees: New Worktree…**, **Manage Worktrees…** | Opens the [worktree](/guide/worktrees) dialogs. |
| **Settings: Open Settings**, **Keyboard Shortcuts**, **Open Keyboard Shortcuts File** | Opens Settings, or your `keybindings.json`. |

## When a command needs more

A command that needs something from you asks for it in the same box: a line of text, or a choice from a list. **Run Task…** asks which task and then for each argument the task declares, with the default first. Press <kbd>Esc</kbd> at any question to stop; nothing runs.

![A question with several choices](/screenshots/prompt-pick.png)

In a list you can type to narrow it. When a list lets you choose several, select each one and press **Done** (or <kbd>⌘</kbd><kbd>Enter</kbd>).

## Keys

Any command in the palette can have a key, or a sequence of keys such as <kbd>⌘</kbd><kbd>K</kbd> then <kbd>⌘</kbd><kbd>B</kbd>. After the first key of a sequence, the status bar shows what you pressed while DimSum waits for the next. <kbd>Esc</kbd>, a key that continues nothing, or a few seconds end the wait.

**Settings ▸ Keyboard shortcuts** lists every command with its keys and where each key comes from:

![Settings ▸ Keyboard shortcuts](/screenshots/keyboard-shortcuts.png)

- **Default**: from DimSum or an extension.
- **Yours**: from your own `~/.dimsum/keybindings.json`, which applies in every workspace.
- **Workspace**: from the workspace's checked-in `.dimsum/keybindings.json`, shared with everyone who works in it.
- **Yours, here**: from `.dimsum/keybindings.local.json`, yours for this workspace only.

To change one, select the pencil beside the key and press the new keys. <kbd>Enter</kbd> saves, <kbd>⌫</kbd> takes back the last key, and <kbd>Esc</kbd> cancels. If the keys already run another command, DimSum says so before you save, and the new command takes them over. The **+** adds a second key, the bin removes one, and the arrow puts a command's default keys back.

Your changes are written to `~/.dimsum/keybindings.json`. When you change a key that the workspace's file set, or give a command a key that file uses, the change goes to that workspace's `.local` file instead: it is read after the workspace's file, and it stays yours. When you remove a key you had taken from another command, that command has it again, and Settings says so. Settings never edits a checked-in file. You can also edit the files yourself: see [`keybindings.json`](/configure/config-files#keybindingsjson).

### What a workspace's keys can do

A repository can bring its own key bindings, such as a key that runs its build. DimSum limits what that file can do:

- It applies only after you [trust the workspace](/guide/trust). Until then **Settings ▸ Keyboard shortcuts** says that the workspace's keys are waiting, with a **Trust workspace…** button.
- A key runs only commands the palette lists. It can't reach anything else in the app, and a task it runs still asks you first, like any task.
- A checked-in file can't take the keys you rely on everywhere: copy, cut, paste, select all, undo, quit, close, hide, minimize and the terminal's <kbd>Ctrl</kbd> keys of the same letters. Settings lists any binding it refused, with the reason.

Your own files have no such limit.

## Where keys don't apply

While a dialog is open, its own keys come first and key bindings wait until it closes. Keys you haven't bound go to whatever has focus as usual, so a terminal still gets <kbd>Ctrl</kbd><kbd>C</kbd>, and an agent's CLI keeps its own shortcuts. The fixed shortcuts of the composer, the editor and the Files panel are listed in [Keyboard shortcuts](/reference/keyboard-shortcuts).
