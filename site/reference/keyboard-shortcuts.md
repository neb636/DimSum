# Keyboard shortcuts

On Windows and Linux, use <kbd>Ctrl</kbd> in place of <kbd>⌘</kbd>. DimSum hasn't been tested on those systems yet.

## Everywhere

These run [commands](/guide/command-palette), so you can change them: see [Changing a shortcut](#changing-a-shortcut). They work while a terminal or the editor has focus.

| Shortcut | Command |
| --- | --- |
| <kbd>⇧</kbd><kbd>⌘</kbd><kbd>P</kbd> | Show All Commands (the command palette) |
| <kbd>⌘</kbd><kbd>P</kbd> | Go to File… |
| <kbd>⇧</kbd><kbd>⌘</kbd><kbd>F</kbd> | Find in Files |
| <kbd>⇧</kbd><kbd>⌘</kbd><kbd>O</kbd> | Switch Between Overview and Terminal, in an agent session |
| <kbd>⌘</kbd><kbd>,</kbd> | Open Settings |
| <kbd>⌃</kbd><kbd>Tab</kbd> / <kbd>⌃</kbd><kbd>⇧</kbd><kbd>Tab</kbd> | Next View / Previous View |

These are fixed:

| Shortcut | Action |
| --- | --- |
| <kbd>⌘</kbd><kbd>O</kbd> | Open a file |
| <kbd>⇧</kbd><kbd>F10</kbd> or the menu key | Open the context menu for the focused item |

## Command palette and questions

| Shortcut | Action |
| --- | --- |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move through the list |
| <kbd>Enter</kbd> | Run the command, or accept the answer |
| <kbd>⌘</kbd><kbd>Enter</kbd> | Finish a list that takes several choices |
| <kbd>Esc</kbd> | Close without running anything |

## Composer

| Shortcut | Action |
| --- | --- |
| <kbd>⌘</kbd><kbd>Enter</kbd> | Send the prompt |
| <kbd>Enter</kbd> | New line |
| <kbd>⌘</kbd><kbd>V</kbd> | Paste text, or a screenshot as an attachment |

The terminal above the composer is the agent's own CLI, so its shortcuts are the CLI's. To switch the mode, use the composer's **Mode** picker, and DimSum sends the CLI's own key or command for you.

## Editor

| Shortcut | Action |
| --- | --- |
| <kbd>⌘</kbd><kbd>S</kbd> | Save |
| <kbd>⌘</kbd><kbd>L</kbd> | Send the selection, or the current line, to an agent |
| <kbd>⌘</kbd><kbd>F</kbd> | Find |
| <kbd>⌘</kbd><kbd>Z</kbd> / <kbd>⇧</kbd><kbd>⌘</kbd><kbd>Z</kbd> | Undo / redo |

## Files panel

| Shortcut | Action |
| --- | --- |
| <kbd>⌘</kbd><kbd>X</kbd> / <kbd>⌘</kbd><kbd>C</kbd> / <kbd>⌘</kbd><kbd>V</kbd> | Cut, copy and paste files |
| <kbd>⌘</kbd><kbd>Z</kbd> / <kbd>⇧</kbd><kbd>⌘</kbd><kbd>Z</kbd> | Undo or redo the last file operation |
| <kbd>Esc</kbd> | Cancel a new name or a rename |

## Picture viewer

| Shortcut | Action |
| --- | --- |
| <kbd>←</kbd> / <kbd>→</kbd> | Previous or next attachment |
| <kbd>⌘</kbd><kbd>Z</kbd> | Undo a mark |
| <kbd>⌫</kbd> | Remove the selected mark |
| <kbd>Esc</kbd> | Leave an edit, then close the viewer |

Cropping has its own keys: see [Crop](/guide/attachments#crop).

## Changing a shortcut

The shortcuts under [Everywhere](#everywhere) are commands, so you can change them, and give a key to any other command, in **Settings ▸ Keyboard shortcuts**. A key can be a sequence, such as <kbd>⌘</kbd><kbd>K</kbd> then <kbd>⌘</kbd><kbd>B</kbd>. See [Command palette and keys](/guide/command-palette#keys) and the [`keybindings.json`](/configure/config-files#keybindingsjson) format.

The other shortcuts on this page are fixed.
