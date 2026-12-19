# Settings

Open Settings with the button at the bottom of the left sidebar. It fills the window: choose a section in its sidebar, and press **Done** or <kbd>Esc</kbd> to go back. Appearance and composer changes apply at once.

## General

The General section groups its settings into **Built-in AI**, **Pull requests**, **Storage and trust**, **AI usage** and **Session usage**.

- **Default CLI** runs DimSum’s built-in AI actions, including writing commit messages and naming sessions. You choose the agent session’s harness separately. Harnesses turned off in [AI providers](#ai-providers) aren't offered.
- **Fallback CLI** defaults to **None**. Choose another CLI to retry built-in AI requests once when the default CLI fails, for example when it hits a plan limit. The fallback receives the same text or repository changes. Extension package reviews use the reviewer you select for each review.
- **Automatically name sessions** is on by default. Built-in AI generates a short title from up to 8,000 characters of the first submitted composer draft. The title request excludes attachments and instructions added by the composer. If the CLI fails and no fallback succeeds, DimSum keeps the first-line excerpt and shows a brief in-app notice. Turning automatic naming off keeps the first-line excerpt for new sessions.
- **Show pull requests** is on by default. DimSum asks GitHub, through the GitHub CLI (`gh`), for the pull request of each checkout shown in the sidebar, names worktrees after it, and links it from the Source control panel. Turn it off and DimSum never runs `gh`. See [Pull requests](/guide/source-control#pull-requests).
- **Remove attachments for closed views**: deletes attachment copies that belong to views you have closed. Attachments for open views are kept so their conversations still work.
- **Reset workspace execution trust**: forgets which workspaces you trusted. See [Workspace trust](/guide/trust).
- **AI usage**: show or hide the plan-usage meter, and choose which CLIs it shows. See [AI usage and resources](/guide/ai-usage-resources).
- **Session usage**: **Download current model prices** is on by default. It keeps the [cost estimate of Codex sessions](/guide/ai-usage-resources#session-usage) current. Turned off, DimSum uses the prices it already has.

Extensions can add their own groups to this section.

## AI providers

Lists every coding harness DimSum supports (Claude Code, Codex, GitHub Copilot CLI and OpenCode), each marked **Ready** when DimSum found its CLI or **Not installed** with how to fix that.

Turn a harness off with its switch to leave it out of the new-session launcher and the Built-in AI CLI choices. All harnesses are on by default. A saved conversation still resumes in the harness it ran in, even when that harness is turned off.

**Add a CLI…** connects an agent CLI that isn't in the list, as an extension that one of your agents builds. See [Connect another agent CLI](/extend/agent-cli). Once it is turned on, it is listed here as well, with an **Extension** tag.

## Appearance

- **Theme**: **Light**, **Dark**, or **System**, which follows your Mac's appearance (System Settings ▸ Appearance) and switches when it does. Terminals and the file editor stay dark in every theme.
- **Terminal**: the font and size of terminals and agent sessions. Open terminals change at once.
- **File editor**: the font and size of files opened in a tab and of commit diffs, and the syntax theme, which also colors Markdown previews. Choose from **Gatito** (the default), **One Dark Pro**, **Dracula**, **Tokyo Night**, **Night Owl**, **One Monokai** and **DimSum**, DimSum's original palette. Each is DimSum's closest match to the VS Code theme of that name; each card shows a sample in its colors.

The font lists show the monospace fonts installed on your Mac; **System (SF Mono)** is the default.

## Quick commands

Add, edit, run and delete the shell commands and housekeeping tasks the menu bar item runs, even when the window is closed. **Run** starts a command straight away. See [Menu bar and quick commands](/guide/quick-commands).

## Keyboard shortcuts

Every [command](/guide/command-palette) you can run by name, with its keys and where each key comes from: a default, your own file, or the workspace's. Search by command or by key. Select the pencil to record new keys for a command, **+** to add a key, the bin to remove one, and the arrow to put a command's default keys back. **Open keybindings.json** opens your own file in a tab.

Changes are saved in `~/.dimsum/keybindings.json` and apply in every workspace. A change to a key the workspace's file set is saved in that workspace's `.dimsum/keybindings.local.json`. The section also lists bindings DimSum couldn't use, with the reason. See [Keys](/guide/command-palette#keys) and the [`keybindings.json`](/configure/config-files#keybindingsjson) format.

## Secrets

The secrets the active workspace's [tasks](/guide/tasks) use, for its repository and every worktree of it: whether each is set and which tasks use it. Set or replace one in a masked field, import them from a `.env` file, or delete one. Values are stored encrypted and are never shown again. See [Tasks and secrets](/guide/tasks#secrets).

## Prompt composer

### Layout

Choose **Global default** to set up your toolbar for all workspaces. Choose the repository name to customize just that repository and its worktrees. Your first change makes a personal copy. **Use global layout** restores inheritance. Layout changes save immediately in your profile.

To keep **Open PR** beside the menus, drag it from **Elements** to the end of the preview toolbar or click its plus button. Select **On by default in this layout**. A new conversation starts with the switch on. Click it once to skip the instruction for that conversation. Use **Edit instruction** to review the actual wording, including whether the PR should be a draft.

![The layout editor with Open PR pinned and a sample prompt expanded](/composer-layout.png)

- Select **Dropdown menu** to create a group. Drag instructions onto its name, or select an instruction and choose its location. Each instruction appears in one place.
- Use the grips or arrow buttons to reorder controls. Switch off an item to hide it and exclude its text. Hiding a menu also excludes its contents. Extension menus can move as a unit.
- Try a draft and open **Prompt preview** to check the text your controls add. The preview never sends anything. In a narrow composer, **More controls** holds the remaining items.
- Creating a control saves an instruction for the audience you choose. Editing the layout alone leaves shared files untouched.

### Personas

Create, edit and delete personas. See [Personas and instructions](/guide/personas-instructions#personas).

### Instructions

Manage the instructions the composer offers in the current workspace:

- Edit any option's label, text, kind and choices.
- Move an option between *Everywhere*, *Shared in repo* and *Only me here*.
- Turn an option on or off for this repository only.
- **Restore default instructions**.

See [Personas and instructions](/guide/personas-instructions#instructions).

## Extensions

Everything that adds to DimSum, in three groups: **Yours, everywhere** (from `~/.dimsum/extensions`), the active workspace's own, and **Built in**. Each of the first two kinds shows whether it is running, off, failed (with the error) or waiting for you, and has a switch. The workspace's wait until you [trust the workspace](/guide/trust). Your own wait until you [allow them](/extend/#allowing-your-own-extensions) with **Allow…**, and again when they change, unless **Develop** is on. Built-in ones are always on. The [Extensions panel](/extend/#the-extensions-panel) has the same switches, and creates new workspace extensions.

**New ▸ Agent CLI** [connects another agent CLI](/extend/agent-cli), like **Add a CLI…** in AI providers. The result is an extension **package**. Its row says where it stands, and **Continue building** opens the session that builds it, with the next prompt written but not sent. The **⋯** menu also shows its folder or removes it.

A package has to pass a review before you can allow it. When it is ready, **Review…** shows who can review it (Claude Code or Codex), how many requests that takes, and every file and recorded screen it sends. **Start review…** asks once more. The requests count towards your plan, or are charged to your account. The review takes minutes, and you can go on working. Afterwards:

- **Passed**: press **Allow…** to turn the package on.
- **Failed**: this version can't be turned on or reviewed again. Its findings are listed. **Continue building** has the agent read them and fix the cause.
- **Isn't complete**: some requests gave no usable answer, for example because of a timeout. **Continue review…** asks only for those.
- **Doesn't count**: DimSum tests every reviewer with a broken copy, and this one didn't notice. Start another.

Off here means the extension isn't loaded. That differs from [AI providers](#ai-providers), where off means a harness isn't offered for new sessions.
