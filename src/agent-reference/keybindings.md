# keybindings.json

The keys that run DimSum's commands, in the layers described in `README.md`: `$DIMSUM_HOME/keybindings.json` (the person's own, in every workspace), `<workspace>/.dimsum/keybindings.json` (checked in, for everyone in the repository) and `<workspace>/.dimsum/keybindings.local.json` (the person's own for this workspace).

```json
{
  "version": 1,
  "bindings": [
    { "key": "mod+shift+t", "command": "view.newTerminal" },
    { "key": "mod+k mod+b", "command": "tasks.run", "args": { "taskId": "build", "args": { "target": "release" } } },
    { "key": "mod+p", "command": null }
  ]
}
```

- `key`: modifiers and one key joined by `+`, or a sequence of up to four keys separated by spaces. Modifiers: `ctrl`, `alt`, `shift`, `cmd`, and `mod` (⌘ on macOS, Ctrl elsewhere; prefer it). Keys: letters, digits, `f1`–`f24`, `enter`, `escape`, `space`, `tab`, `backspace`, `delete`, `insert`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown` and ``- = [ ] \ ; ' , . / ` ``.
- The first key needs `ctrl`, `alt` or `cmd`, or to be a function key. Later keys of a sequence may be plain (`mod+k b`).
- `command`: the id of a command that has a title (one the command palette lists), or `null` to take the key away from whatever had it. A binding to any other id does nothing.
- `args`: passed to the command beside the workspace on screen, so it needn't ask.
- Defaults come first, then the person's file, then the workspace's, then its `.local` file. A later binding of a key replaces an earlier one. A key can't be both a binding and the start of a sequence: the later one wins.
- Keep `"version": 1` and the bindings already there. At most 500 bindings.

Which file to write:

- A shortcut the person wants for themselves: `$DIMSUM_HOME/keybindings.json`. It applies at once, in every workspace.
- A shortcut for everyone who works in the repository (a key that runs its build): `.dimsum/keybindings.json`, committed with the change. It applies only once the person trusts the workspace, and it can't bind ⌘ or Ctrl with `C`, `V`, `X`, `A`, `Z`, `Q`, `W`, `H`, `M` or `D` (with or without Shift): those stay the person's.
- Before choosing a key, read the files that exist so you don't take one in use, and tell the person which key you chose. **Settings ▸ Keyboard shortcuts** lists every command with its id and keys, shows any binding DimSum refused and why, and lets them change keys themselves.

Useful command ids:

| Command | What it does | `args` |
| --- | --- | --- |
| `tasks.run` | Runs a declared task, or opens a terminal program (see `tasks.md`). The person is still asked to allow a new or changed task. | `taskId`, and the task's own `args`. Without them it asks. |
| `view.newTerminal`, `view.newAgent`, `view.new` | Opens a terminal, an agent session, or asks which view. | `view.new`: `viewType` |
| `view.next`, `view.previous`, `view.goTo`, `view.closeActive` | Moves between tabs, closes the one on screen. | `view.goTo`: `viewId` |
| `agent.focusPrompt` | Puts the keyboard in the agent session's prompt. | |
| `file.quickOpen`, `files.findInFiles` | Go to File…, Find in Files. | |
| `workspace.switch` | Switches workspace. | `target` (a workspace id) |
| `layout.toggleSidebar`, `layout.toggleSidePanel`, `layout.showPanel` | Shows and hides parts of the window. | `layout.showPanel`: `panel` |
| `agent.toggleTerminal` | Switches the agent session on screen between its overview and its terminal. | |
| `commandPalette.open`, `settings.open`, `keybindings.open` | The palette, Settings, and its Keyboard shortcuts section. | `settings.open`: `section` |

An extension's commands with a `title` can be bound the same way, by their id (`level-editor.open`). An extension gives its own commands default keys with `ctx.keybindings.register`; see `extensions.md`.

The shortcuts of the composer (⌘Enter), the editor (⌘S, ⌘F, ⌘L) and the Files panel aren't commands and can't be changed here.
