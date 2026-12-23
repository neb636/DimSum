# Extending this app

This workspace is open in DimSum, a workbench for coding agents. You can change what the app shows and does here
(views, side panels, file viewers, commands and their keys, composer menus, checks before a prompt is sent) by writing
a TypeScript extension. The app picks it up as soon as you save the file. You don't build, install or restart anything.

DimSum is a set of building blocks with a default setup for writing software. The same blocks fit other work: a game
project gets a scene viewer and a key that bakes its lighting, a data project gets a table for its CSVs and its
notebook's REPL in a tab, a hardware project gets its serial console and a view of its board. Reach for the block that
fits before writing a view from scratch:

| The person wants | Use |
| --- | --- |
| Something to run by name, or with a key | A command with a `title`, and `ctx.keybindings` or `keybindings.json`. See [Commands, keys and questions](#commands-keys-and-questions). |
| To be asked for a name or a choice | `ctx.prompts`. |
| A script run with approval, secrets, progress and its changed files | A task in `tasks.json`. See [Tasks and secrets](#tasks-and-secrets). |
| An interactive program (a REPL, a console, an engine's shell) in a tab | A terminal program: `"kind": "terminal"` in `tasks.json`. See [Terminal programs](#terminal-programs). |
| A dev server shown in a view, one per worktree | A service and `ctx.ui.LocalPreview`. See [Services](#services). |
| A file of some kind shown their way | A file viewer. See [File viewers](#file-viewers). |
| An agent working beside their tool | A child agent view. See [Agent sessions](#agent-sessions). |
| A tab or a side panel of their own | `ctx.views`, `ctx.panels`. |

The app ships this guide. Each new version of the app refreshes it, so trust it over memory.

## Where things live

| Folder | Who it is for | Runs |
| --- | --- | --- |
| `<workspace>/.dimsum/extensions/<name>/index.tsx` | Everyone who works in this workspace (check it in) | Only after the person trusts the workspace |
| `~/.dimsum/extensions/<name>/index.tsx` | The person, in every workspace | Only the version the person allowed |
| `<workspace>/.dimsum/<name>.json` | Shared settings, checked in (`instructions.json`, `settings.json`, `tasks.json`, `keybindings.json`) | n/a |
| `<workspace>/.dimsum/<name>.local.json` | The person's own settings for this workspace, never committed | n/a |
| `~/.dimsum/<name>.json` | The person's own settings everywhere | n/a |

`settings.json` turns extensions off with `{ "version": 1, "extensions": { "disabled": ["workspace:hello"] } }`. A
workspace extension can be turned off in any of the three files; a user extension (`user:<name>`) runs once for every
workspace, so only `~/.dimsum/settings.json` turns it off.

The person's own extensions run with the app's access in every workspace, so DimSum asks them before one runs and again
after every change: **Allow…** on its row in Settings ▸ Extensions. Until then, the version they allowed goes on running
in the open window. While you work on one together, they can turn on **Develop** there: every save then runs at once,
until DimSum closes. Only the person can do either. Ask them, and say what you changed.

Inside a terminal or agent session the app sets `DIMSUM_HOME` (the `~/.dimsum` folder) and `DIMSUM_GUIDE` (this
file).

## An extension

```tsx
// .dimsum/extensions/level-editor/index.tsx
import { useState } from "react";
import { defineExtension, guard, pattern, promptMenu, group, toggle, select, choice, harness, type ViewComponentProps } from "@dimsum/sdk";

function LevelEditor({ workspace }: ViewComponentProps) {
  const [zoom, setZoom] = useState(1);
  return <div style={{ padding: 16, color: "var(--wb-text-primary)" }}>Editing levels in {workspace.name} at {zoom}×</div>;
}

const Icon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="currentColor" /></svg>;

export default defineExtension({
  name: "Level editor",
  description: "Edit levels without leaving the workbench.",
  activate(ctx) {
    ctx.views.register({ id: "level-editor.view", label: "Level editor", description: "Edit a level.", icon: Icon, component: LevelEditor });
    ctx.panels.register({ id: "level-editor.panel", label: "Levels", icon: Icon, component: () => <p>Levels</p> });
    // A title puts the command in the command palette; the key is a default the person can move.
    ctx.commands.register("level-editor.open", ({ workspaceId }: { workspaceId: string }) =>
      ctx.commands.execute("view.create", { workspaceId, viewType: "level-editor.view" }), { title: "Open Level Editor" });
    ctx.keybindings.register({ key: "mod+shift+l", command: "level-editor.open" });

    ctx.promptMenus.register(promptMenu({
      id: "level-editor.menu", label: "Levels", icon: Icon, placement: "append",
      items: [
        group("Verification", [
          toggle("level-editor.playtest", { label: "Playtest", text: "Run the level in the game and describe what you saw." }),
          select("level-editor.scope", { label: "Scope", display: "segmented", choices: [
            choice("one", "One level"), choice("all", "All levels", "Check every level, not only the one changed."),
          ] }),
        ]),
        toggle("level-editor.claude-only", { label: "Use subagents", text: "Use subagents for each level.", when: harness("claude.cli") }),
      ],
    }));

    ctx.beforeSend(guard("level-editor.no-binaries", pattern(/\.(png|glb)\b/i, "Describe assets instead of pasting binary file names."), { onMatch: "warn" }));

    ctx.events.on("view.opened", (event) => console.log("opened", event.type));
  },
});
```

Rules:

- **Ids.** Prefix every id you register with your folder name and a dot (`level-editor.view`). Anything else is
  refused. The prefix shows where a contribution came from and keeps extensions from replacing each other's.
- **Imports.** `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client` and `@dimsum/sdk` come from the app, so
  everything shares one React. Other packages must be installed inside the workspace (for example
  `.dimsum/node_modules`) and are bundled with the extension. Files outside the workspace can't be imported.
- **Styling.** Use the app's semantic CSS variables (`--wb-text-primary`, `--wb-text-secondary`, `--wb-bg-panel`,
  `--wb-bg-raised`, `--wb-border`, `--wb-accent`, `--wb-status-error`, ...) rather than literal colours, so light
  and dark themes both work. Size things from the same scales the app uses so your UI lines up with it: spacing
  `--wb-space-1` … `--wb-space-6` (4 to 24px), type `--wb-font-size-xs` … `--wb-font-size-xl`, corners
  `--wb-radius-xs` … `--wb-radius-2xl`, and control heights `--wb-control-sm|md|lg`.
- **Clean-up.** Everything registered through `ctx` is removed when the extension reloads or is turned off. If you
  start your own timers or listeners, push a `{ dispose() }` onto `ctx.subscriptions` or return one from `activate`.
- **Failure.** If `activate` throws, nothing it registered stays behind and the Extensions panel shows the error.
  A view that throws while rendering shows its error in place, and the rest of the app keeps working. A save that
  doesn't compile keeps the last version that did.
- **Did it run?** After every build and activation the app writes `.status.json` into the extension's folder
  (`.dimsum/extensions/<name>/.status.json`, or the same under `~/.dimsum`). After saving, read it to see whether
  your extension is running: `{ "status": "running" | "failed" | "waiting-for-trust" | "waiting-for-approval" | "disabled", "error"?, "stack"?, "at" }`.
  `waiting-for-approval` means the saved version compiles and waits for the person to allow it.
  `error` is the compile or activation message; `at` is when it was written, so wait for it to change after a save.
  The file is only a report, is kept out of Git, and is never something to edit.

## What `ctx` offers

| Member | What it does |
| --- | --- |
| `ctx.views.register(def)` | A view type. It shows in the new-view (+) menu unless `creatable: false`. A view is saved UI state (`view.state`) and doesn't need a running process. |
| `ctx.views.create(options)` | Opens a view and returns its id: `{ type, title?, state?, parentViewId?, workspaceId? }`. With `parentViewId` it is a child view, drawn inside your view with `ctx.ui.EmbeddedView` instead of as a tab. See [Agent sessions](#agent-sessions). |
| `ctx.panels.register(def)` | A right-sidebar panel. |
| `ctx.widgets.register(def)` | A component in a slot: `statusbar.start`, `statusbar.end`, `sidebar.footer`, `sidebar.workspace.meta`, `settings.general`, `agent.composer.toolbar` or `agent.session.strip` (beside a running agent's status, also while the composer is collapsed). |
| `ctx.settings.register(def)` | A section of Settings with its own sidebar entry: `id`, `label`, `description`, `icon`, `order` and a `component` given the active `workspaceId`. The app's own sections are ordered General 10, Appearance 20, Prompt composer 40. The `personas` and `instructions` section ids open tabs within Prompt composer. |
| `ctx.commands.register(id, fn, options?)` / `ctx.commands.execute(id, args)` | Commands. `options` gives a `title`, a `description` and an `args` schema: `commandArgs({...})` from the SDK, or any [Standard Schema](https://standardschema.dev) (zod, valibot, ...); arguments that fail it are refused before your handler runs. A command with a `title` is one the person can run: it is listed in the command palette and can be given a key. See [Commands, keys and questions](#commands-keys-and-questions). `agents: true` lets agent sessions in the workspace run it with `dimsum command call <id> '<json>'`; give it `args`, which agents see as JSON Schema when the schema can give one (`commandArgs` and zod 4 can), and return something JSON can carry. Treat what an agent sends as untrusted. You can run your own commands, other extensions' commands and the app's public ones: `settings.open` (`{ section }`, opens Settings on that section), `view.create`, `view.activate`, `view.close`, `file.open`, `worktree.new` (`{ workspaceId }`, opens the New worktree dialog), `worktree.manage` (`{ workspaceId }`, opens the Manage worktrees dialog) and the composer's `agent.composer.*` (see [Agent sessions](#agent-sessions)). The app's other commands are its internal wiring and are refused. |
| `ctx.keybindings.register({ key, command, args? })` | A default key for a command with a title: yours or one of the app's. The person can move it or take it away. See [Commands, keys and questions](#commands-keys-and-questions). |
| `ctx.prompts.input(options)` / `ctx.prompts.pick(options)` | Asks the person for a line of text, or a choice from a list, in the app's own box (where the command palette shows). Resolves with the answer, or `undefined` when they dismissed it. |
| `ctx.fileViewers.register(def)` | Another way to show files of some kind inside the file's own tab, beside its code. See [File viewers](#file-viewers). |
| `ctx.notifications.show(options)` | A notification in the corner of the window: `title`, `body`, `tone` (`info`, `success`, `warning`, `error`), `progress` (0 to 1, or `"indeterminate"`), `actions` (buttons) and `timeout`. With `system: true` it also reaches the system's notifications when the window isn't in front, for long work that finishes while the person looks elsewhere. Returns a handle: `update(patch)` as work moves on, `close()`. |
| `ctx.promptMenus.register(menu)` | A composer menu whose options add text before or after the prompt. Build one with `promptMenu`, `group`, `toggle`, `select`, `multiSelect`, `textInput` and `choice`. Set an option’s `placement` to `"prepend"` or `"append"` to override its menu’s placement. People can reorder or hide extension menus in Settings. A hidden menu contributes nothing. Show an option only sometimes with `when` and the conditions `allOf`, `anyOf`, `not`, `isOn`, `isChoice` and `harness`. |
| `ctx.promptContributors.register(c)` | Adds text to every prompt (context, attachments). |
| `ctx.contextMenus.register(c)` | Items for the menus of workspaces, views, files and selected text. A workspace menu opened from a repository's Local row has `local: true`: it is for that checkout, so leave out what acts on the whole workspace and its worktrees. |
| `ctx.beforeSend(guards)` | Checks before a prompt is sent. Build one with `guard(id, detector, { onMatch: "block" \| "warn" })`. The detectors are `maxLength(n)`, `pattern(re, message)`, `secrets()` and `nativeCommand()`, or any `(input) => string \| undefined`. |
| `ctx.events.on(name, fn)` | Notifications: `workspace.opened`, `workspace.closed`, `view.opened`, `view.closed`, `view.activated`, `view.status`, `prompt.sent`, `task.started`, `task.progress` (progress, its label, or what the program says it is doing), `task.output`, `task.finished`, `service.state`, `agent.turn.started`, `agent.turn.waiting`, `agent.turn.finished`, `extension.activated` and `extension.failed`. A workspace extension hears only its own folder's `task.*` and `service.state` events and its own workspace's `agent.turn.*`. A handler can't stop what happened. Only guards can refuse a send. |
| `ctx.files` | Files of this workspace (workspace extensions only). See [Files](#files). |
| `ctx.tasks` | Run the tasks this workspace declares in `.dimsum/tasks.json`, follow their runs and cancel them, and open its terminal programs (workspace extensions only). See [Tasks and secrets](#tasks-and-secrets). |
| `ctx.secrets` | This repository's secrets, write-only: whether each is set, the app's own field to set one, delete (workspace extensions only). |
| `ctx.services` | The development servers this workspace declares as services in `tasks.json`: hold one so it runs, restart it, share it on the local network (workspace extensions only). See [Services](#services). |
| `ctx.agents` | Agent sessions of this workspace (every workspace, for a user extension): which are open and what each is doing, their turns, what each changed, and undoing one. See [Agent sessions](#agent-sessions). |
| `ctx.sourceControl` | Read-only source control of this workspace (workspace extensions only): `status()` (branch and changed files) and `original(path, "head" \| "default")`, a file's text at the last commit or where the branch left the default branch. |
| `ctx.extension` | Who you are: `id`, `name`, `layer` and, for a workspace extension, `workspaceId` and `root`. |
| `ctx.ui.LocalPreview` | A component that shows a page served on this machine (a development server, or a declared service) inside your view, and talks to it over the page bridge. See [Showing a local page](#showing-a-local-page). |
| `ctx.ui.TaskOutput` | A component that shows a task run's output, read-only: `<ctx.ui.TaskOutput runId={run.id} />`. |
| `ctx.ui.QrCode` | A QR code: `<ctx.ui.QrCode value={service.lanUrl} />`, so a phone or a tablet can open a shared service. |
| `ctx.ui.EmbeddedView` | Another view of this workspace drawn inside yours: `<ctx.ui.EmbeddedView viewId={agentId} />`. `variant: "compact"` (the default) adds a header with its title, status and Open in tab. |
| `ctx.ui.Split` | Two panes and a handle between them: `<ctx.ui.Split size={state.split} onResize={(split) => setState({ split })}>{left}{right}</ctx.ui.Split>`. `orientation` is `"horizontal"` (the default) or `"vertical"`; `size` is the first pane's share in percent. |

A view's component gets `view`, `workspace` and three ways to change the view itself:

- `setState(patch)` merges into the view's saved state (`view.state`). It is kept with the workspace, survives a
  restart, and the view draws again with it. Keep it small: the tab you're on, a URL, panel sizes.
- `setTitle(title)` renames its tab.
- `setStatus(status)` shows a live status on its tab and sidebar row: `{ label, tone: "idle" | "ready" | "working" |
  "attention" | "error", detail?, unseen? }`. It outlives the component (a background job keeps showing "working"
  after the person switches tabs), so set `undefined` when the work is over. It goes when the view closes or your
  extension stops.

`embedded` is set when the view is drawn inside another one with `ctx.ui.EmbeddedView`: `"compact"` or `"full"`.

`window.workbench` is the app's internal API, not part of the SDK: in an extension it throws. Everything an extension
may do is on `ctx`.

A workspace extension's contributions appear only in its own workspace. Two worktrees of one repository each run
their own copy, each with its own folder: `ctx.files` and `ctx.sourceControl` act on that worktree (or on the
repository's own checkout, for its Local row), never on another.

A worktree is a `Workspace` of its own, with its own `path` and views, whose `parentId` names its repository's workspace.
The sidebar lists it under that workspace, beside **Local** (the repository's own checkout). A `workspace` context-menu
target can therefore be a worktree; check `workspace.parentId` when an item only makes sense for one or the other.

### Settings under a prompt toggle

Pass `toggleDetails` to `promptMenu` or a registered menu, keyed by toggle id. Its `component` appears below the switch while enabled. It receives an optional string `value` and `onChange(value)`. Keep the value small and non-sensitive. It is stored with the draft under `<toggle id>.override` and follows the toggle’s reset policy. Reserve this key when naming other options. Layout previews have their own values.

```tsx
toggleDetails: {
  "example.check": {
    component: ({ value, onChange }) => (
      <input aria-label="Check focus" value={value ?? ""} onChange={event => onChange(event.target.value)} />
    ),
    describe: value => ({ summary: "Check", text: value ? "Check " + value : "Check the changes." }),
  },
}
```

Give the toggle nonempty base text. The optional synchronous `describe(value)` can replace that text and provide a short toolbar summary while active. A toggle with `disabled: true` stays visible and counts as off.

## Commands, keys and questions

**Commands people run.** A command with a `title` is listed in the command palette (⇧⌘P) and can be given a key. It is
grouped under your extension's name unless you set `category`; `keywords` are more words the search finds it by, and
`palette: false` keeps it out of the list while still letting a key run it. A command without a title is for other code
and agents only: no key and no palette entry can reach it.

However the person runs it, the handler gets `{ workspaceId }` (the workspace on screen) and whatever its key binding
adds. When it declares arguments, the palette asks for the required ones it wasn't given: a choice for an `enum` or a
boolean, a line of text for a string or a number. So one declaration serves a key (with the arguments in the binding),
the palette (asking) and an agent (`dimsum command call`):

```tsx
import { commandArgs, defineExtension } from "@dimsum/sdk";

ctx.commands.register<{ workspaceId?: string; scene: string; quality: string }>("unity.bake", async ({ scene, quality }) => {
  await ctx.tasks!.run("unity.bake", { scene, quality }, { show: true });
}, {
  title: "Bake Lighting…", category: "Unity", keywords: ["lightmap", "gi"],
  args: commandArgs({ scene: { type: "string", description: "Scene name, as in Assets/Scenes." }, quality: { type: "string", enum: ["draft", "final"], default: "draft" } }),
});
ctx.keybindings.register({ key: "mod+k mod+l", command: "unity.bake", args: { quality: "final" } });
```

`commandArgs` declares arguments the way `tasks.json` does (`string` with `enum`, `pattern` and lengths, `number`,
`integer`, `boolean`, an `array` of strings; `default`, `optional`, `description`) and needs no schema library. An
argument without `default` or `optional` is required. `workspaceId` passes through without being declared.

**Keys.** A key is modifiers and one key joined by `+` (`mod+shift+u`; `mod` is ⌘ on macOS and Ctrl elsewhere), or a
sequence of up to four separated by spaces (`mod+k mod+u`). The first key needs `ctrl`, `alt` or `cmd`, or to be a
function key. `ctx.keybindings.register` gives a default; choose keys the app doesn't use (Settings ▸ Keyboard
shortcuts lists them) and prefer a sequence under one prefix for a family of commands. The person's
`~/.dimsum/keybindings.json` replaces or removes any default, and a repository can check in its own
`.dimsum/keybindings.json`, which applies once the workspace is trusted and may not take the person's editing and
window keys (copy, paste, undo, quit, close, ...):

```json
{
  "version": 1,
  "bindings": [
    { "key": "mod+k mod+b", "command": "tasks.run", "args": { "taskId": "unity.build", "args": { "target": "ios" } } },
    { "key": "mod+shift+l", "command": null }
  ]
}
```

`command: null` takes a key away. The app's own commands that take a key include `tasks.run` (`{ taskId?, args? }`:
runs a declared task or opens a terminal program, asking for what is missing), `view.new`, `view.newAgent`,
`view.newTerminal`, `view.next`, `view.previous`, `view.goTo`, `view.closeActive`, `agent.focusPrompt`,
`workspace.switch`, `file.quickOpen`, `files.findInFiles`, `layout.toggleSidebar`, `layout.toggleSidePanel` and
`settings.open`; Settings ▸ Keyboard shortcuts shows every id. Keys work while a terminal or an editor has focus, and
wait while a dialog is open.

**Questions.** `ctx.prompts` asks in the app's own box, so your command doesn't need a dialog of its own. Each call
resolves with the answer, or `undefined` when the person pressed Escape; stop then. Questions asked while one is open
wait their turn, and one still open when your extension stops is withdrawn.

```tsx
const name = await ctx.prompts.input({ title: "Scene name", placeholder: "Lobby", validate: (text) => /^[\w-]+$/.test(text) ? undefined : "Letters, digits, dashes." });
const scene = await ctx.prompts.pick({ title: "Open scene", items: scenes.map((path) => ({ id: path, title: basename(path), detail: path })) });
const targets = await ctx.prompts.pick({ title: "Build for", multiple: true, items: [{ id: "ios", title: "iOS" }, { id: "android", title: "Android" }] });
```

| Option | Meaning |
| --- | --- |
| `input`: `title`, `placeholder`, `value`, `description`, `validate` | `validate(text)` returns why the text can't be accepted, or `undefined`. Resolves with the text. |
| `pick`: `title`, `placeholder`, `items`, `multiple`, `allowOther` | An item is `{ id, title, subtitle?, detail?, icon?, keywords? }`. Resolves with the item, or with a list when `multiple`. `allowOther` also offers what the person typed, as an item whose `id` and `title` are that text. |

## Files

`ctx.files` reads and writes the extension's own workspace, by paths relative to its folder. Nothing reaches `.git`
or leaves the folder.

| Member | What it does |
| --- | --- |
| `read(path)` / `write(path, text, expectedHash)` | Text files up to 2 MB. `write` saves only over the version with `expectedHash` (the `hash` from `read`; `null` for a file that must not exist yet). When someone else saved it since, nothing is written and you get `{ ok: false, disk }` with what's there now. |
| `readBytes(path)` / `writeBytes(path, bytes, expectedHash)` | Any file up to 25 MB as a `Uint8Array` (models, sounds, pictures), with the same check. |
| `update(path, change)` | Read, change and save in one step. `change(current)` gets the text (`null` for a new file) and returns the new text, or `undefined` to leave it. If an agent or a script saves the file in between, `change` runs again on their version. Use it for small edits such as one value in a source file. |
| `stat(path)` | `{ kind, size, modified, hash? }`, or `null` when nothing is there. |
| `list(path?)`, `mkdir(path)` | A folder's entries; create a folder with any missing parents. |
| `watch(patterns, listener)` | Batches of `{ changed, deleted, unknown? }` for paths matching the globs (`public/models/**`, `*.mp3`, `src/{a,b}/*.ts`; a pattern without a slash matches the name in any folder). Anyone's changes count: the person's, an agent's, a script's, git's. `unknown: true` means many files changed at once; read again what you show. Build output and dependency folders (`node_modules`, `dist`, ...) are never reported. |

```tsx
// Save a tuned value straight into the source file, and redraw when anyone changes it.
await ctx.files!.update("src/world/feel/knobs.ts", (text) => text?.replace(/jump: [\d.]+/, `jump: ${jump}`));
ctx.files!.watch("public/models/*.glb", ({ changed }) => reloadModels(changed));
```

## File viewers

A file viewer is another way to show files of some kind, inside the file's own tab: a table for a CSV, a scene's
hierarchy, a board's layers, a waveform. The tab's switch offers it beside **Code**, so the text is always one click
away, and `default: true` opens matching files in it first.

```tsx
import { useEffect, useState } from "react";
import type { FileViewerProps } from "@dimsum/sdk";

function Table({ file }: FileViewerProps) {
  const [rows, setRows] = useState<string[][]>([]);
  useEffect(() => {
    const load = () => void file.read().then(({ content }) => setRows(content.trim().split("\n").map((line) => line.split(","))));
    load();
    return file.onChange(load);   // an agent or the person saved it
  }, [file]);
  return <table style={{ margin: 16 }}><tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at}>{cell}</td>)}</tr>)}</tbody></table>;
}

ctx.fileViewers.register({ id: "data.table", label: "Table", patterns: ["**/*.csv", "**/*.tsv"], component: Table, default: true });
```

| Field | Meaning |
| --- | --- |
| `id`, `label` | The id, and its name on the tab's switch. |
| `patterns` | Globs of the files it shows, matched against the path in the workspace (a pattern without a slash matches the name in any folder). At least one. |
| `component` | Gets `{ file, workspace }`. |
| `default` | Matching files open in it first, instead of as code. The person's choice per tab is remembered. |

`file` is the one file the tab shows, and all the viewer reaches through its props: `root`, `path`, `read()` (text up
to 2 MB), `readBytes()` (up to 25 MB), `write(text, expectedHash)` and `writeBytes(bytes, expectedHash)` (saved only
over the version last read, as `ctx.files` does), and `onChange(listener)`. That works for a user extension too, which
has no `ctx.files`, and for a file the person opened from outside a workspace.

The viewer is drawn on the file tab's own (dark) surface: use `--wb-code-fg`, `--wb-code-muted` and `--wb-code-border`
for text and lines there. While the file has unsaved edits in the editor, the viewer shows the saved file. Pictures and
binary files can have viewers too.

## Tasks and secrets

An extension never starts a program itself. The workspace declares the programs it may run as **tasks** in
`.dimsum/tasks.json`, and the app runs them: it asks the person first when it should, puts in the secrets a task needs,
hides their values in the output, and keeps the run going when the window reloads. The same file layers like the
others: `~/.dimsum/tasks.json` (the person's own, in every workspace), `.dimsum/tasks.json` (checked in) and
`.dimsum/tasks.local.json` (the person's own for this repository). A task in a later layer replaces one with the same id.

```json
{
  "version": 1,
  "tasks": {
    "voice.record": {
      "label": "Record voice lines",
      "command": ["node", "scripts/generate-voice.mjs", "--only=${place}"],
      "args": { "place": { "type": "string", "pattern": "[a-z-]+" } },
      "secrets": ["OPENAI_API_KEY", "ELEVENLABS_API_KEY"],
      "confirm": { "reason": "Spends money (OpenAI, ElevenLabs)." },
      "before": ["voice.lines"],
      "outputs": ["public/audio/**/*.mp3"],
      "concurrency": "single"
    },
    "voice.lines": { "label": "Rewrite voice-lines.json", "command": ["node", "scripts/world-voice-lines.mjs"] }
  }
}
```

| Field | Meaning |
| --- | --- |
| `command` | The program and its arguments, never a shell line. `${name}` fills in an argument, whole or inside a token (`--only=${place}`). A list argument must be a token on its own and becomes one token per item. A token naming an optional argument that wasn't given is left out. The program itself can't come from an argument. Programs are found on the login shell's `PATH`. |
| `args` | Each argument's type, as a small part of JSON Schema: `{ "type": "string", "pattern", "enum", "minLength", "maxLength" }`, `number` or `integer` with `minimum` and `maximum`, `boolean`, or `{ "type": "array", "items": { "type": "string", ... } }`. Add `default`, `optional: true` or `description`. A `pattern` must match the whole value. `port` and `host` are reserved. |
| `cwd` | A folder inside the workspace to run in; the workspace folder when absent. |
| `secrets` | Secret names put into the environment, as variables of the same name. |
| `confirm` | `{ "reason" }`: the person is asked before every run, with the reason, the exact command and the secret names. Use it for anything that spends money or publishes. |
| `before` | Task ids run first, in order, each with the arguments it declares taken by name. If one fails, the task doesn't run. |
| `outputs` | Globs of files the task writes. A finished run lists which of them it created, changed or deleted in `changedFiles`. |
| `concurrency` | `single` (the default: asking again while it runs gives back the run going), `queue` (one after another) or `parallel`. Per workspace folder. |
| `notify` | `when-unseen` (the default: a notification when the run ends while the person isn't watching it, except a run an agent started), `always` (agents' runs too) or `never`. |
| `label`, `description` | What the person sees. |
| `inputs` | Globs of files the task runs besides the ones its command names (a script's imports, `package.json` for `npm run`). For a task that gets secrets, the person's approval covers what these files contain; see below. |
| `agents` | `true` lets agent sessions in the workspace run it with the `dimsum` command (a service: start it). Every gate still applies. |
| `kind` | `"task"` (the default), `"service"` (a development server that keeps running; see [Services](#services)) or `"terminal"` (a program the person types into; see [Terminal programs](#terminal-programs)). |

A misspelled field makes the whole file invalid (it might have been `confirm`); `definitions()` reports why.

**What the person approves.** Tasks run only in a trusted workspace. The first time a task runs, and again whenever its
command, folder, secrets or `agents` change (a pull, a branch, an agent's edit), the app shows the person what it will
run and asks. For a task that gets secrets, the approval also covers the contents of the files it runs: every token of
its command that names a file in the workspace (`scripts/generate-voice.mjs`, `--config=voice.json`) and the files its
`inputs` match. A changed file asks again, naming it, so a script an agent rewrote never gets the secrets unseen. The
files are read again just before each step starts. Without `inputs`, `npm run voice` or a script's imports aren't
covered. That holds for every layer, the person's own files included, because an agent can write those too. The answer is
remembered for the repository, so its worktrees share it. A task with `confirm` asks every time. The question is the
app's own system dialog: no extension, page or agent can answer it.

**Secrets** belong to the repository: every worktree and its own checkout share them. The person sets them in
**Settings ▸ Secrets** (typed into the app's masked field, or imported from a `.env` file), where they are stored
encrypted by the system. Only a task that lists a secret gets it, in its environment. Its value is replaced with
`••••NAME` in the output, the log and every event. Nothing gives a value back to an extension. A run that needs a secret
that isn't set fails before it starts, saying which.

```tsx
// Inside activate(ctx), like any component that uses ctx.
function Voices() {
  const [runId, setRunId] = useState<string>();
  const run = ctx.tasks!.useRun(runId);
  const record = async () => {
    const missing = (await ctx.secrets!.status()).filter((secret) => !secret.set);
    for (const secret of missing) if (!await ctx.secrets!.set(secret.name)) return;
    setRunId((await ctx.tasks!.run("voice.record", { place: "thailand" })).id);
  };
  useEffect(() => {
    const finished = ctx.events.on("task.finished", ({ run }) => { if (run.taskId === "voice.record") reloadClips(run.changedFiles ?? []); });
    return () => finished.dispose();
  }, []);
  return <div>
    <button onClick={record} disabled={run?.state === "running"}>Record</button>
    {run && <p>{run.state} {run.progress?.label} {run.progress?.value !== undefined && `${Math.round(run.progress.value * 100)}%`}</p>}
    {run && <div style={{ height: 240 }}><ctx.ui.TaskOutput runId={run.id} /></div>}
  </div>;
}
```

| `ctx.tasks` | What it does |
| --- | --- |
| `definitions()` | The declared tasks (`id`, `label`, `args`, `secrets`, `confirm`, `layer`, ...) and the layers that couldn't be read. |
| `run(id, args?, { show? })` | Asks for a run. It resolves at once with the run, which may still be waiting for the person (`awaiting-approval`), `queued` or `running`. It rejects for an unknown task or arguments that don't fit. `show: true` opens its output in a tab; a terminal program always opens its tab. |
| `get(runId)`, `list(taskId?)` | Runs of this workspace folder as last heard: the active ones and the recent finished ones. |
| `wait(runId)` | Resolves with the run once it has ended. |
| `cancel(runId)` | Stops it: Ctrl+C first, then its whole process tree. |
| `open(runId)` | Shows the run's output in a tab, with Cancel and Run again. |
| `useRun(runId)`, `useRuns(taskId?)` | React hooks that draw again when the run changes. |

A run is `{ id, taskId, label, root, args, command, secrets, state, startedBy, exitCode?, error?, progress?, status?, interactive?, changedFiles?, createdAt, startedAt?, endedAt? }`.
`state` is `awaiting-approval`, `queued`, `running`, `succeeded`, `failed` or `cancelled`; `error` says why when the exit
code doesn't (not allowed, a missing secret, a `before` task failed).

**Progress** comes from the script itself, through the standard terminal sequences: `ESC ] 9 ; 4 ; 1 ; <percent> BEL`
sets a bar (`3` instead of `1` for an indeterminate one, `2` for an error, `0` to clear it), and the window title
(`ESC ] 2 ; <text> BEL`) becomes `progress.label`. In Node: `process.stdout.write("\x1b]9;4;1;40\x07")`. From a shell
script, `dimsum task progress 3/10 "Encoding"` (also `40%`, `done`, `error`, or a label alone) prints the same; `dimsum`
is on a task's `PATH` on macOS and Linux. Tasks run in a terminal, so colours work. They take no input.
`DIMSUM_TASK_RUN` holds the run's id.

**Status** is what the program says it is doing, in words: `run.status` is `{ state, kind?, progress?, message? }`, with
`state` one of `working`, `blocked` (it waits for the person; `kind` says for a `permission`, a `question` or `auth`),
`done`, `error` or `idle`. The run's tab shows it, and the person is notified when a run becomes `blocked` while they
look elsewhere. From a shell script: `dimsum task status working "Baking lightmaps"`, `dimsum task status blocked
"Plug in the board"`, `dimsum task status done "Baked 12 scenes"` (`clear` removes it). Any program can print the
sequence itself, the one other terminals and agent CLIs use (OSC 7501):
`ESC ] 7501 ; state=working : progress=40 : msg=<base64 of UTF-8 text> ESC \`. It works in a task, a terminal program
and a plain Terminal tab alike. The message is one line of up to 200 characters; a report the app can't read is ignored.
`working`, `blocked` and `idle` go when the program exits; `done` and `error` stay. Treat `run.status` as a label only:
the program wrote it.

**Agents.** In an agent session DimSum started, the `dimsum` command lists and runs the tasks marked `"agents": true` in
the session's own workspace folder (`dimsum task list`, `dimsum task run <id> --<arg> <value>`), starts its services
(`dimsum service start <id>` prints the URL) and calls the commands extensions register with `agents: true`
(`dimsum command call <id> '<json>'`). A run it starts has `startedBy: { kind: "agent", viewId }` and goes through the
same trust, approval and `confirm` questions; the agent waits for the person's answer. It never sees a secret's value.

Runs belong to the app, not the window: they keep going through a reload, and `list()` finds them again. Quitting the
app stops them. Closing a run's tab doesn't.

### Terminal programs

A **terminal program** is a declared program the person types into: a REPL, a database shell, a device's serial
console, an engine's command line, a TUI. Declare it with `"kind": "terminal"`. It opens in a tab whose keyboard goes
to the program, listed under **Programs** in the new-view (+) menu and in **Run Task…**.

```json
{
  "version": 1,
  "tasks": {
    "repl": { "kind": "terminal", "label": "Python (project env)", "command": ["uv", "run", "python"] },
    "console": {
      "kind": "terminal", "label": "Device console",
      "command": ["python3", "-m", "serial.tools.miniterm", "${device}", "115200"],
      "args": { "device": { "type": "string", "default": "/dev/tty.usbmodem101" } }
    }
  }
}
```

It is a task in every other way: the same trust and approval, `args`, `cwd`, `secrets` (their values hidden in what it
prints), `confirm`, `before`, `inputs` and `concurrency`. It takes no `outputs` and no `agents`, and `notify` defaults
to `never`. `ctx.tasks.run("console")` opens one (its run has `interactive: true`), and a key can with
`{ "command": "tasks.run", "args": { "taskId": "console" } }`.

Only the person types into it. There is no API that sends it keys: not for an extension, a page or an agent, and
`dimsum task run` refuses one. If your tool must drive a program, give the program a task of its own with arguments, or
have it serve a page and use the bridge. The program belongs to its tab: closing the tab ends it (after asking), and
**Start again** runs it once more. It can say what it is doing like any task (see **Status** above), which is how a
tab shows "Flashing 40%" or that the program waits for an answer.

### Services

A **service** is a task that doesn't end: a development server. Declare it with `"kind": "service"`. The app picks a
free port and fills in `${port}`, and `${host}` is the address to listen on: `127.0.0.1`, or `0.0.0.0` while the person
shares it on the local network. Each worktree (and the repository's own checkout) runs its own copy on its own port, so
several can run at once.

```json
{
  "version": 1,
  "tasks": {
    "dev": {
      "kind": "service",
      "label": "Game dev server",
      "command": ["npm", "run", "dev", "--", "--port", "${port}", "--strictPort", "--host", "${host}"],
      "ready": { "http": "/" },
      "lan": true
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `command` | As for a task, and it must use `${port}`. Pass `${host}` too, so the server listens where the app looks. |
| `ready` | When it is ready: `{ "http": "/path" }` (any HTTP answer there), or `{ "output": "<pattern>" }` (a line of its output matches). Without it: when the port takes connections. |
| `url` | Where it is opened, with `${port}`: `http://127.0.0.1:${port}/` by default. It must be on `127.0.0.1` or `localhost`. |
| `lan` | `true` lets the person share it on the local network, to try it on a phone or a tablet. |

`label`, `description`, `cwd`, `secrets`, `confirm` and `before` work as for a task; `args`, `outputs`, `concurrency` and
`notify` don't apply. Starting a service asks the person exactly as running a task does. A service can't be run as a
task, and a task's `before` can't name one.

**A service runs while something holds it**: a `LocalPreview` with `service`, `ctx.services.use(id)` in a mounted
component, an `acquire()` lease, or its run's tab. About 30 seconds after the last lets go, it stops; a window reload holds
it again well within that, so it keeps running. Quitting the app or removing the worktree stops it.

| `ctx.services` | What it does |
| --- | --- |
| `use(id)` | A React hook: holds the service while the component is mounted and returns its state, drawn again when it changes. |
| `acquire(id)` | Holds it until the returned lease is disposed (or the extension stops). `lease.service` is its state then. |
| `get(id)`, `list()` | This folder's held services as last heard. |
| `restart(id)` | Stops it and starts it again, on the same port when it is still free. |
| `setLan(id, on)` | Shares it on the local network, or stops sharing it; it restarts either way. Sharing asks the person in the app's own dialog first and needs `"lan": true`. |

A service's state is `{ serviceId, label, root, state, url?, lanUrl?, port?, lan, lanAllowed, runId?, error?, leases }`.
`state` is `starting`, `ready`, `failed` (with `error`) or `stopped`. `runId` is the run of its command, for its output
(`ctx.tasks.open(runId)` or `<ctx.ui.TaskOutput>`). The `service.state` event says when it changes.

```tsx
function Phone() {
  const dev = ctx.services!.use("dev");
  if (!dev?.lanAllowed) return null;
  return dev.lanUrl
    ? <div><ctx.ui.QrCode value={dev.lanUrl} /><button onClick={() => ctx.services!.setLan("dev", false)}>Stop sharing</button></div>
    : <button onClick={() => ctx.services!.setLan("dev", true)}>Open on a phone…</button>;
}
```

## Agent sessions

An extension can put a real agent session in its own view, beside the page it shows: the person types in its composer
and answers its questions in its terminal, as in any agent tab. There is no hidden prompt API: the session is visible,
can be stopped, and every send passes the composer's checks.

**A child view.** Make the session once, as a child of your view, and keep its id in your view's state. A child view
isn't a tab. It runs in this workspace's own folder (the worktree, or the repository's checkout), so the files the
agent edits are the ones your page shows. Its header has **Open in tab**, which turns it into an ordinary tab for good.
It closes when your view closes (asking first if it is working).

```tsx
function Lab({ view, setState }: ViewComponentProps) {
  const { agent, split } = (view.state ?? {}) as { agent?: string; split?: number };
  useEffect(() => {
    if (!agent) setState({ agent: ctx.views.create({ type: "agent", title: "Lab agent", parentViewId: view.id }) });
  }, [agent]);
  return <ctx.ui.Split size={split ?? 55} onResize={(next) => setState({ split: next })} label="Lab and agent">
    <ctx.ui.LocalPreview service="dev" path="/#/feel" title="Lab" bridge={{ agent, host: ["composer.setDraft", "composer.attach"], events: ["agent.turn.*"] }} />
    {agent ? <ctx.ui.EmbeddedView viewId={agent} /> : null}
  </ctx.ui.Split>;
}
```

**The open sessions.** `ctx.agents.sessions()` lists the agent sessions open in the workspace, in tab order, and
`useSessions()` is the same as a React hook that draws again as they change:

```ts
{ viewId, workspaceId, title, folder, activity, providerId?, conversationId? }
```

`folder` is where the session's CLI runs (the workspace's folder, or its own worktree's), `providerId` the harness
(`"claude"`, `"codex"`, ...), `activity` what it does now (`"none"` until its CLI starts), and `conversationId` the
CLI's own id for the conversation once it has one: what that CLI resumes it by. Together with `agent.turn.*` events and
`view.status` this is what an extension needs to show the sessions somewhere else, or to hand one off.

DimSum itself only runs sessions on this machine. An integration that continues one elsewhere (a cloud sandbox, a
build machine, a colleague's computer) is yours to build from these parts: a command with a title ("Send Session to
Cloud…") that picks a session with `ctx.prompts.pick`, a task in `tasks.json` that does the transfer with the
provider's own CLI (given `folder` and `conversationId` as arguments, with its token as a secret the extension never
sees, and the person approving the command), a status on a view of yours while it runs there, and a notification when
it comes back. Nothing leaves the machine unless such a task does it, and the person sees and approves that task.

**The composer.** These commands act on an agent view's composer (`ctx.commands.execute(id, { workspaceId, viewId, ... })`).
A workspace extension passes its own `workspaceId` (`ctx.extension.workspaceId`) and reaches only its workspace's sessions.

| Command | Arguments | What it does |
| --- | --- | --- |
| `agent.composer.setDraft` | `text`, `mode?: "replace" \| "append"` | Fills in the prompt (append adds a blank line first). |
| `agent.composer.setContext` | `key`, `label?`, `text?` | Context sent before every prompt until removed, shown as a chip the person can remove. The same `key` replaces it; no `text` removes it. Use it for what rides along: the tab the lab shows, a selection, the knobs changed. |
| `agent.composer.attachBytes` | `name`, `bytes` | Attaches a file to the prompt: a screenshot (`frame.capture()`), an export. |
| `agent.composer.attach` | `files` (`File[]`) | The same, with files. |
| `agent.composer.focus` | | Shows the composer and puts the cursor in it. |
| `agent.composer.send` | | Sends the draft, starting the CLI first if it isn't running (with the harness and model chosen in the composer). It passes every send guard, as the Send button does. |

An "Ask the agent" button usually fills the draft and focuses the composer, so the person reads it and sends it.
`ctx.promptContributors.register` still works for context the person doesn't need to see.

**Turns.** A turn runs from the CLI starting to work on a prompt (sent from the composer or typed in its terminal)
until it is ready again. Every harness has turns. Claude Code also says which tools ran and the files they named.

| Member | What it does |
| --- | --- |
| `ctx.agents.sessions()` / `useSessions()` | The open agent sessions, described above. |
| `ctx.agents.turns(viewId)` / `useTurns(viewId)` | The session's turns, oldest first (the last 50 of the running session): `{ id, index, startedAt, endedAt?, outcome?, waiting?, tools, changedFiles?, reverted? }`. `outcome` is `"completed"`, `"interrupted"` or `"failed"` (the CLI stopped), unset while the turn runs. `waiting` is set while it asks the person something: `{ kind: "question" \| "permission", detail? }`. |
| `ctx.agents.useActivity(viewId)` | What the session does now: `"none"` (no CLI yet), `"starting"`, `"ready"`, `"working"`, `"waiting"` or `"stopped"`. |
| `ctx.agents.diff(turnId, path)` | One file a finished turn changed: `{ path, before, after }`, each `null` where the file didn't exist (or isn't text under 2 MB). |
| `ctx.agents.revert(turnId)` | Undo: asks the person in the app's dialog, then puts the files the turn changed back as they were at its start (deleting the ones it created). A file edited since the turn is overwritten only if they agree. Resolves whether anything was put back. |

`changedFiles` (`{ path, kind: "added" | "modified" | "deleted", additions?, deletions? }`, relative to the session's
folder; the line counts are left out for a file that isn't text) is known when the folder is under Git. The app snapshots the folder just before a prompt goes and again when the turn ends, without
touching the branch, what is staged or the files (`refs/dimsum/checkpoints/`, the last hundred per checkout). It counts
every change in that time, whoever made it, and ignored files aren't seen. The events `agent.turn.started`,
`agent.turn.waiting` and `agent.turn.finished` carry `{ workspaceId, turn }`; `finished` comes once `changedFiles` is known.

The agent tab itself shows the last turn's changed files, and Undo, in its status strip.

## Showing a local page

`ctx.ui.LocalPreview` shows a page from a server on this machine, such as a game's or a site's development server,
inside one of your views or panels. Use it when the thing you are building a tool for is itself a web page.

```tsx
function Lab({ view, setState }: ViewComponentProps) {
  return <ctx.ui.LocalPreview service="dev" path="/#/world/feel" title="Lab"
    allow={["autoplay", "fullscreen"]}
    bridge={{
      methods: { "lab.saveKnobs": bridgeMethod(KnobEdits, (edits) => saveKnobs(edits)) },
      host: ["tasks.run:voice.*", "tasks.get", "notify", "clipboard.writeText", "files.saveAs", "preview.capture"],
      events: ["task.*", "service.state", "files.changed:public/models/**"],
      context: () => ({ tab: view.state?.tab }),
    }} />;
}
```

`ctx` is the one `activate` received, so declare such components inside `activate` (or pass `ctx.ui.LocalPreview` to
them).

| Prop | Meaning |
| --- | --- |
| `url` | A page on `http(s)://127.0.0.1` or `localhost`. Anything else shows an error instead of a frame. |
| `service`, `path` | Instead of `url`: a [service](#services) of this workspace (workspace extensions only). The preview holds it while it is shown, says when it is starting, waiting for the person's approval or failed (with its output and Start again), and opens `path` on it once it is ready. |
| `title` | The frame's accessible name. |
| `allow` | What the page may use besides scripts and its own storage: `autoplay` (sound without a click first), `fullscreen` and `clipboard-write`. Each is granted to the page's own origin only. |
| `bridge` | What the page may call and hear, below. |
| `onConnect`, `onMessage` | The page said hello: its connection. `onMessage` gets the messages of a page that doesn't use the bridge. |
| `onFrame` | The frame, once shown: `capture()` (a PNG of it as drawn, as a `Uint8Array`), `consoleErrors()` (its recent console errors and uncaught exceptions, `{ message, source?, line?, at }`) and `reload()`. Called with `undefined` when it goes. |

- **Only this machine.** The page, and any frame it opens, can't navigate anywhere else.
- **No access to the app.** The page runs in a sandboxed frame with its own origin. It can't reach the app, open
  popups, download, or use the camera or other permissions beyond `allow`. It reaches the app only through what your
  `bridge` lists, and every call still passes the app's own checks: a task the person must confirm still asks them.

### The page bridge

A page that wants to talk to the app uses the page bridge: JSON-RPC 2.0 over a `MessagePort`. Copy the client,
`page-bridge.ts` (no dependencies), into the page's own source and check it in. It is beside this guide (in the folder
of `$DIMSUM_GUIDE`) and in `.dimsum/.sdk/` once an extension has been created. The page's build then works the same
deployed, on a phone and inside the app:

```ts
import { connect } from "./page-bridge";

const bridge = await connect(); // undefined after 300 ms when the page isn't shown by DimSum
if (bridge) {
  showAppControls(bridge.context.workspace.name);  // "Ask the agent", "Record" ... only inside the app
  await bridge.call("lab.saveKnobs", { jump: 1.2 });
  bridge.on("files.changed", ({ changed }) => reloadModels(changed));
  bridge.on("task.finished", (run) => showResult(run));
  bridge.handle("lab.snapshot", () => readSnapshot());   // the extension's connection.call("lab.snapshot")
}
```

The extension sets the policy with `bridge`:

- **`methods`**: your own methods, by name. Build each with `bridgeMethod(schema, handler)` (from `@dimsum/sdk`), whose
  schema is any Standard Schema (zod, valibot, ...): params that fail it are refused with `-32602` before the handler
  runs, and the handler gets the parsed value. A plain `{ handler }` without `params` gets the page's data unchecked.
- **`host`**: the app's methods the page may call. Nothing is offered unless listed.

  | Method | Params → result |
  | --- | --- |
  | `tasks.run` | `{ taskId, args? }` → the run. `tasks.run:voice.*` allows only matching task ids. The person's approval question names the page. |
  | `tasks.get` | `{ runId }` → the run, or `null` when it isn't this workspace's. |
  | `tasks.cancel` | `{ runId }`. `tasks.cancel:<glob>` limits it like `tasks.run`. |
  | `clipboard.writeText` | `{ text }` (up to 1 MB). |
  | `files.saveAs` | `{ name, data }` (text or a `Uint8Array`, up to 25 MB) → `{ saved }`. The person picks where, in the system's save dialog. Use it instead of a download, which the frame can't do. |
  | `notify` | `{ title, body?, tone? }`: a notification in your extension's name. |
  | `preview.capture` | → `{ png }`: a picture of the frame. |
  | `composer.setDraft` | `{ text, mode? }`: fills in the prompt of the bridge's `agent`. |
  | `composer.setContext` | `{ key, label?, text? }`: a context chip on that prompt (no `text` removes it). |
  | `composer.attach` | `{ name, data }` (text or a `Uint8Array`), or `{ capture: true, name? }` for a picture of the frame: an attachment on that prompt. |
  | `composer.focus` | `{}`: shows that composer with the cursor in it. |

  The page can fill in the composer but never send it: the person sends, or your extension does with
  `agent.composer.send`.

- **`events`**: what the page may subscribe to with `bridge.on(name)`: `task.started`, `task.progress`, `task.output`,
  `task.finished` (`task.*` for all), `service.state`, `files.changed:<glob>`, and `agent.turn.started`,
  `agent.turn.waiting` and `agent.turn.finished` (`agent.turn.*`) for the bridge's `agent`. Only this workspace's are sent. A state
  (`service.state`, and `task.progress` for the runs going) arrives at once when subscribed, so a reloaded page never
  misses where things are. Each event carries a `seq` that goes up by one.
- **`context`**: anything else the page should know when it connects (`context.extension`).
- **`agent`**: the agent view (usually your child view) whose composer the `composer.*` methods fill in and whose turns
  the page hears. Without it they are refused.

The protocol, for a page that doesn't use the client:

1. The page posts `{ dimsum: "local-preview.hello", protocol: 1 }` to its parent (`"*"` is fine: it carries nothing).
2. The app answers `{ dimsum: "local-preview.connect", protocol: 1 }` with the port in `event.ports[0]`.
3. The page calls `initialize` (`{ protocol: 1, client? }`). The answer is `{ protocol, methods, events, context }`, where
   `context` is `{ app: "dimsum", workspace: { name, branch?, worktree }, theme, extension? }`. Nothing else is sent to the
   page before it, and calls before it are refused with `-32002`.
4. Requests and answers go both ways. The page subscribes with `events.subscribe` `{ names }` (and
   `events.unsubscribe`), and gets notifications `{ method: "event", params: { name, seq, data } }` and
   `{ method: "host.contextChanged", params: { context } }` (the theme changed).

Errors: `-32601` for a method that isn't offered, `-32602` for bad params, `-32000` when the method ran and failed.
Each hello replaces the previous connection: after a reload or a navigation the page connects again and `onConnect` gets
the new one.

On the extension's side the connection has `call(method, params)` (resolves with the page's answer, or rejects after
30 s), `notify(method, params)` and `protocol` (`1`). Calls made before the page's `initialize` wait for it.

### Plain messages

A page that posts `{ dimsum: "local-preview.hello" }` without `protocol` gets the first version: a port without the
bridge. `connection.post(data)` sends to it (`protocol` is `0`), and whatever the page sends reaches `onMessage`. Check it
before acting on it.

## Types

The types are in `.dimsum/.sdk/` and `.dimsum/tsconfig.json` maps `@dimsum/sdk` to them. They come from the app the
person runs and are kept out of Git, so don't commit them. To type-check, run
`npm install` and then `npm run typecheck` inside `.dimsum/`. That step is optional, because the app compiles the
extension itself.

## Packages

A folder in `~/.dimsum/extensions/` with an `extension.json` is an extension *package*, not an extension as described
here: DimSum checks it, runs its code in a sandbox and never in the app's page. The one kind so far connects an agent
CLI that DimSum doesn't support, with types from `@dimsum/sdk/agent-provider`.

The person starts one with **Add a CLI…** in Settings ▸ AI providers. That makes the folder, with a guide of its own as
`AGENTS.md`, and opens a session in it. Don't make the folder yourself. DimSum can record the CLI and test the package on
the recordings (`dimsum extension help`, in a session in the package's folder). Then the person starts a review, in which
other agents try to prove the package wrong, and allows the version that passed. You can do neither for them.

## Trust

Workspace extensions run inside the app's own page, so they have the access the app has. The app runs them only after
the person trusts the workspace. That is the same trust that lets source-control actions run repository hooks. Never ask
the person to trust a workspace on someone else's behalf.

Build only on `ctx`: the app's internal API and commands are refused, and keeping to `ctx` keeps an extension working
as the app changes. Treat what a local page sends and what an agent writes as untrusted input. Check it before acting
on it. A page reaches only the methods and events your `bridge` lists, with schemas on your own methods, and the app's
own checks still apply to everything it asks for. A page can fill in an agent's composer but not send it, and Undo
always asks the person.

What can run is declared as data, not code: programs only through `.dimsum/tasks.json`, where the person approves each
command (and, for a task with secrets, the files it runs) and confirms the costly ones in the app's own dialog. That
covers terminal programs too, which only the person types into. A key binding is data as well: it can only run a
command with a title, a workspace's bindings wait for trust, and they can't take the person's editing and window keys.
What a program prints about itself (its status, its progress) is a label, never an instruction. Secrets
stay in the app and reach only the tasks that list them, so extension code, pages and agents never hold a key. Agents
reach only what is marked `agents`: tasks and services through `dimsum`, and your commands registered with
`agents: true`, whose arguments you must check as you would a page's.
