# Extending this app

This workspace is open in DimSum, a workbench for coding agents. You can change what the app shows here
(views, side panels, composer menus, checks before a prompt is sent) by writing a TypeScript extension. The app
picks it up as soon as you save the file. You don't build, install or restart anything.

The app ships this guide. Each new version of the app refreshes it, so trust it over memory.

## Where things live

| Folder | Who it is for | Runs |
| --- | --- | --- |
| `<workspace>/.dimsum/extensions/<name>/index.tsx` | Everyone who works in this workspace (check it in) | Only after the person trusts the workspace |
| `~/.dimsum/extensions/<name>/index.tsx` | The person, in every workspace | Always |
| `<workspace>/.dimsum/<name>.json` | Shared settings, checked in (`instructions.json`, `settings.json`, `tasks.json`) | n/a |
| `<workspace>/.dimsum/<name>.local.json` | The person's own settings for this workspace, never committed | n/a |
| `~/.dimsum/<name>.json` | The person's own settings everywhere | n/a |

`settings.json` turns extensions off with `{ "version": 1, "extensions": { "disabled": ["workspace:hello"] } }`. A
workspace extension can be turned off in any of the three files; a user extension (`user:<name>`) runs once for every
workspace, so only `~/.dimsum/settings.json` turns it off.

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
    ctx.commands.register("level-editor.open", ({ workspaceId }: { workspaceId: string }) =>
      ctx.commands.execute("view.create", { workspaceId, viewType: "level-editor.view" }));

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
  your extension is running: `{ "status": "running" | "failed" | "waiting-for-trust" | "disabled", "error"?, "stack"?, "at" }`.
  `error` is the compile or activation message; `at` is when it was written, so wait for it to change after a save.
  The file is only a report, is kept out of Git, and is never something to edit.

## What `ctx` offers

| Member | What it does |
| --- | --- |
| `ctx.views.register(def)` | A view type. It shows in the new-view (+) menu unless `creatable: false`. A view is saved UI state (`view.state`) and doesn't need a running process. |
| `ctx.panels.register(def)` | A right-sidebar panel. |
| `ctx.widgets.register(def)` | A component in a slot: `statusbar.start`, `statusbar.end`, `sidebar.footer`, `sidebar.workspace.meta`, `settings.general` or `agent.composer.toolbar`. |
| `ctx.settings.register(def)` | A section of Settings with its own sidebar entry: `id`, `label`, `description`, `icon`, `order` and a `component` given the active `workspaceId`. The app's own sections are ordered General 10, Appearance 20, Prompt composer 40, Personas 50, Instructions 60. |
| `ctx.commands.register(id, fn, options?)` / `ctx.commands.execute(id, args)` | Commands. `options` gives a `title`, a `description` and an `args` schema (any [Standard Schema](https://standardschema.dev): zod, valibot, ...); arguments that fail it are refused before your handler runs. You can run your own commands, other extensions' commands and the app's public ones: `settings.open` (`{ section }`, opens Settings on that section), `view.create`, `view.activate`, `view.close`, `file.open`, `agent.composer.attach`, `worktree.new` (`{ workspaceId }`, opens the New worktree dialog) and `worktree.manage` (`{ workspaceId }`, opens the Manage worktrees dialog). The app's other commands are its internal wiring and are refused. |
| `ctx.notifications.show(options)` | A notification in the corner of the window: `title`, `body`, `tone` (`info`, `success`, `warning`, `error`), `progress` (0 to 1, or `"indeterminate"`), `actions` (buttons) and `timeout`. With `system: true` it also reaches the system's notifications when the window isn't in front, for long work that finishes while the person looks elsewhere. Returns a handle: `update(patch)` as work moves on, `close()`. |
| `ctx.promptMenus.register(menu)` | A composer menu whose options add text before or after the prompt. Build one with `promptMenu`, `group`, `toggle`, `select`, `multiSelect`, `textInput` and `choice`. Show an option only sometimes with `when` and the conditions `allOf`, `anyOf`, `not`, `isOn`, `isChoice` and `harness`. |
| `ctx.promptContributors.register(c)` | Adds text to every prompt (context, attachments). |
| `ctx.contextMenus.register(c)` | Items for the menus of workspaces, views, files and selected text. A workspace menu opened from a repository's Local row has `local: true`: it is for that checkout, so leave out what acts on the whole workspace and its worktrees. |
| `ctx.beforeSend(guards)` | Checks before a prompt is sent. Build one with `guard(id, detector, { onMatch: "block" \| "warn" })`. The detectors are `maxLength(n)`, `pattern(re, message)`, `secrets()` and `nativeCommand()`, or any `(input) => string \| undefined`. |
| `ctx.events.on(name, fn)` | Notifications: `workspace.opened`, `workspace.closed`, `view.opened`, `view.closed`, `view.activated`, `view.status`, `prompt.sent`, `task.started`, `task.progress`, `task.output`, `task.finished`, `extension.activated` and `extension.failed`. A workspace extension hears only its own folder's `task.*` events. A handler can't stop what happened. Only guards can refuse a send. |
| `ctx.files` | Files of this workspace (workspace extensions only). See [Files](#files). |
| `ctx.tasks` | Run the tasks this workspace declares in `.dimsum/tasks.json`, follow their runs and cancel them (workspace extensions only). See [Tasks and secrets](#tasks-and-secrets). |
| `ctx.secrets` | This repository's secrets, write-only: whether each is set, the app's own field to set one, delete (workspace extensions only). |
| `ctx.sourceControl` | Read-only source control of this workspace (workspace extensions only): `status()` (branch and changed files) and `original(path, "head" \| "default")`, a file's text at the last commit or where the branch left the default branch. |
| `ctx.extension` | Who you are: `id`, `name`, `layer` and, for a workspace extension, `workspaceId` and `root`. |
| `ctx.ui.LocalPreview` | A component that shows a page served on this machine (a development server) inside your view. See below. |
| `ctx.ui.TaskOutput` | A component that shows a task run's output, read-only: `<ctx.ui.TaskOutput runId={run.id} />`. |

A view's component gets `view`, `workspace` and three ways to change the view itself:

- `setState(patch)` merges into the view's saved state (`view.state`). It is kept with the workspace, survives a
  restart, and the view draws again with it. Keep it small: the tab you're on, a URL, panel sizes.
- `setTitle(title)` renames its tab.
- `setStatus(status)` shows a live status on its tab and sidebar row: `{ label, tone: "idle" | "ready" | "working" |
  "attention" | "error", detail?, unseen? }`. It outlives the component (a background job keeps showing "working"
  after the person switches tabs), so set `undefined` when the work is over. It goes when the view closes or your
  extension stops.

`window.workbench` is the app's internal API, not part of the SDK: in an extension it throws. Everything an extension
may do is on `ctx`.

A workspace extension's contributions appear only in its own workspace. Two worktrees of one repository each run
their own copy, each with its own folder: `ctx.files` and `ctx.sourceControl` act on that worktree (or on the
repository's own checkout, for its Local row), never on another.

A worktree is a `Workspace` of its own, with its own `path` and views, whose `parentId` names its repository's workspace.
The sidebar lists it under that workspace, beside **Local** (the repository's own checkout). A `workspace` context-menu
target can therefore be a worktree; check `workspace.parentId` when an item only makes sense for one or the other.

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
| `notify` | `when-unseen` (the default: a notification when the run ends while the person isn't watching it), `always` or `never`. |
| `label`, `description` | What the person sees. |
| `agents` | Reserved for letting agents run the task; it does nothing yet. |

A misspelled field makes the whole file invalid (it might have been `confirm`); `definitions()` reports why.

**What the person approves.** Tasks run only in a trusted workspace. The first time a task runs, and again whenever its
command, folder or secrets change (a pull, a branch, an agent's edit), the app shows the person what it will run and
asks. That holds for every layer, the person's own files included, because an agent can write those too. The answer is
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
| `run(id, args?, { show? })` | Asks for a run. It resolves at once with the run, which may still be waiting for the person (`awaiting-approval`), `queued` or `running`. It rejects for an unknown task or arguments that don't fit. `show: true` opens its output in a tab. |
| `get(runId)`, `list(taskId?)` | Runs of this workspace folder as last heard: the active ones and the recent finished ones. |
| `wait(runId)` | Resolves with the run once it has ended. |
| `cancel(runId)` | Stops it: Ctrl+C first, then its whole process tree. |
| `open(runId)` | Shows the run's output in a tab, with Cancel and Run again. |
| `useRun(runId)`, `useRuns(taskId?)` | React hooks that draw again when the run changes. |

A run is `{ id, taskId, label, root, args, command, secrets, state, startedBy, exitCode?, error?, progress?, changedFiles?, createdAt, startedAt?, endedAt? }`.
`state` is `awaiting-approval`, `queued`, `running`, `succeeded`, `failed` or `cancelled`; `error` says why when the exit
code doesn't (not allowed, a missing secret, a `before` task failed).

**Progress** comes from the script itself, through the standard terminal sequences: `ESC ] 9 ; 4 ; 1 ; <percent> BEL`
sets a bar (`3` instead of `1` for an indeterminate one, `2` for an error, `0` to clear it), and the window title
(`ESC ] 2 ; <text> BEL`) becomes `progress.label`. In Node: `process.stdout.write("\x1b]9;4;1;40\x07")`. Tasks run in a
terminal, so colours work. They take no input. `DIMSUM_TASK_RUN` holds the run's id.

Runs belong to the app, not the window: they keep going through a reload, and `list()` finds them again. Quitting the
app stops them. Closing a run's tab doesn't.

## Showing a local page

`ctx.ui.LocalPreview` shows a page from a server on this machine, such as a game's or a site's development server,
inside one of your views or panels. Use it when the thing you are building a tool for is itself a web page.

```tsx
function Game({ workspace }: ViewComponentProps) {
  const [snapshot, setSnapshot] = useState<unknown>();
  const connection = useRef<LocalPreviewConnection>();
  return <ctx.ui.LocalPreview
    url="http://127.0.0.1:5174/#/lab?feel=1"
    title="Game"
    onConnect={(next) => { connection.current = next; next.post({ type: "snapshot" }); }}
    onMessage={(data) => setSnapshot(data)} />;
}
```

`ctx` is the one `activate` received, so declare such components inside `activate` (or pass `ctx.ui.LocalPreview` to
them).

- **Only this machine.** The URL must be `http` or `https` on `127.0.0.1` or `localhost`. Anything else shows an
  error instead of a frame. The page, and any frame it opens, can't navigate anywhere else.
- **No access to the app.** The page runs in a sandboxed frame with its own origin. It can't reach the app, open
  popups, download, or use the clipboard, camera or other permissions. The app doesn't start the server; the person
  (or a terminal view) does.
- **Talking to the page.** The page posts `{ dimsum: "local-preview.hello" }` to its parent when it is ready to talk.
  The app answers with `{ dimsum: "local-preview.connect" }` and a `MessagePort` in `event.ports[0]`, and calls your
  `onConnect` with a connection whose `post(data)` sends to that port. Whatever the page sends on the port reaches
  `onMessage`. After a reload or a navigation the page says hello again and you get a new connection; the old one
  does nothing. What the page sends is its own data: check it before acting on it.

The page's side:

```ts
addEventListener("message", (event) => {
  if (event.source !== parent || event.data?.dimsum !== "local-preview.connect") return;
  const port = event.ports[0];
  port.onmessage = ({ data }) => { if (data.type === "snapshot") port.postMessage(readSnapshot()); };
});
if (parent !== window) parent.postMessage({ dimsum: "local-preview.hello" }, "*");
```

The hello carries nothing, so posting it to `"*"` gives nothing away. The page doesn't need to know the app's origin,
but it can check `event.origin` on the connect message (`workbench://app` in the installed app).

## Types

The types are in `.dimsum/.sdk/` and `.dimsum/tsconfig.json` maps `@dimsum/sdk` to them. They come from the app the
person runs and are kept out of Git, so don't commit them. To type-check, run
`npm install` and then `npm run typecheck` inside `.dimsum/`. That step is optional, because the app compiles the
extension itself.

## Trust

Workspace extensions run inside the app's own page, so they have the access the app has. The app runs them only after
the person trusts the workspace. That is the same trust that lets source-control actions run repository hooks. Never ask
the person to trust a workspace on someone else's behalf.

Build only on `ctx`: the app's internal API and commands are refused, and keeping to `ctx` keeps an extension working
as the app changes. Treat what a local page sends and what an agent writes as untrusted input. Check it before acting
on it.

What can run is declared as data, not code: programs only through `.dimsum/tasks.json`, where the person approves each
checked-in command and confirms the costly ones in the app's own dialog. Secrets stay in the app and reach only the
tasks that list them, so extension code, pages and agents never hold a key.
