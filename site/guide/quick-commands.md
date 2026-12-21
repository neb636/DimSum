# Menu bar and quick commands

While DimSum runs, its dumpling sits in the macOS menu bar. It stays there when you close DimSum's window, so you can reopen the window or run a quick command without bringing DimSum forward.

## The menu bar item

Click the dumpling for:

- **Open DimSum**: brings the window forward, or opens a new one if you closed it.
- **Quick Commands**: each of your quick commands. Choose one to run it.
- **Manage Quick Commands…**: opens **Settings ▸ Quick commands**.
- **Quit DimSum**.

## Quick commands

A quick command is a shell command or a housekeeping task you run from the menu bar. Quick commands belong to you, not to a workspace: they run the same way whichever workspace is open, or with no window at all.

![Settings ▸ Quick commands, with a shell command and a clear-folder command](/screenshots/quick-commands.png)

Add, edit, run and delete them in **Settings ▸ Quick commands**. When you save a new or changed shell command there, macOS asks you to allow it first; editing only its label doesn't ask again. Each command has a type:

- **Shell command**: runs in your login shell (`$SHELL -lc`), in a **working folder** you choose (your home folder when left empty). It runs in the background, on its own, so a long-running command such as a dev server keeps going until it stops by itself, even after DimSum quits. What it prints goes to a log file. If it exits with an error, DimSum shows a notification; click it to open the log.
- **Clear folder**: moves everything inside a folder to the Trash, and keeps the folder. Finder's own `.DS_Store` and `.localized` files are left in place. DimSum won't clear your home folder or a folder that contains it. A notification says how many items were moved.

Folders are absolute paths, or start with `~/`. The **label** is what the menu shows; without one, the menu shows the command's first line or "Clear" and the folder's name.

Quick commands are saved in `~/.dimsum/quick-commands.json`. You can edit that file directly; DimSum picks up a save at once. See [Configuration files](/configure/config-files#quick-commandsjson).
