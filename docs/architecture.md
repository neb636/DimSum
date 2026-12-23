# Architecture

DimSum is a generic, local Electron workbench. Concrete harnesses live behind provider adapters; the renderer has no Node access. First-party features use the same registries and prompt contributions available to future extensions.

## Views and runtime resources

A persisted Workspace owns View records. An Agent view persists provider selection, run location (a new worktree, the default in a repository, created from the default branch or a chosen one; or the workspace checkout), the resolved working folder, composer draft, prompt-option selections, submission intent, composer revision, and split position. A new or restored view shows the "Start a new session" launcher with the composer below it. The CLI starts when the first prompt is sent (or on Start session / Resume): Workbench prepares the folder, launches the CLI, waits for a submittable native input, then delivers the composed prompt. The first sent prompt becomes the session title. A File view persists only a workspace root and relative path; it has no Session.

Agent runtimes are separate from views and React components. The renderer runtime registry holds controller and status references; the main-process AgentSessionManager owns the PTY, bounded headless terminal, and provider. Switching tabs or workspaces releases only the terminal attachment. Closing a view terminates its runtime. Window destruction and application shutdown clean up all owned runtimes.

After application restart, Start launches a new CLI; Resume launches the selected provider's native session picker. Workbench does not persist process IDs or infer a native conversation identity. Ordinary shell Terminal views currently retain their component-scoped lifetime.

## Shell

The shell is three resizable, collapsible cards over the app canvas plus a status bar, all built on accessible primitives:

- Left sidebar: workspaces as a tree, with views whose definition sets `listInSidebar` nested beneath each one. Rows show `{status} · {provider}` from the generic view-status store. The `sidebar.workspace.meta` and `sidebar.footer` widget slots supply extra row detail and navigation. A workspace can replace its folder icon with a picture; main crops it to a 64px PNG data URL that persists on the Workspace.
- Center: a tab strip over the active view. Tabs that do not fit move into a "+N more" menu, and the active tab always stays visible.
- Right sidebar: panels from `PanelRegistry` (Active views, Files, Source control), switched from an activity bar. A panel may declare a `badge` component (Source control shows its change count).
- Status bar: the `statusbar.start` and `statusbar.end` widget slots.

Panel sizes, collapsed flags, and the active panel persist in `PersistedState.layout`. Features publish live view status (label, tone, detail, unseen completion) through `publishViewStatus`; a ViewDefinition may supply `idleStatus` for views without a live resource. The shell never inspects agent runtimes directly.

The theme is hybrid: light chrome tokens and dark `--wb-code-*` and `--wb-terminal-*` surfaces, defined in `theme/tokens.css`.

## Native terminal pipeline

```text
Agent view / prompt composer
  -> generic agent controller
  -> narrow typed preload API + validated, owner-checked IPC
  -> AgentSessionManager
  -> registered provider + shared PTY spawn service
  -> native interactive CLI
```

Codex launches as an interactive executable, not `codex exec`; Claude Code uses the same session contract. Provider adapters own executable configuration, launch/resume arguments, interrupt keys, paste encoding, and native-screen interpretation. A view remembers its conversation once something has happened in it; after a restart the view the app opens on reopens that conversation in its folder, and every other view's CLI stays stopped until the person clicks the session, presses Resume, or sends.

The main process parses every PTY chunk using xterm headless with 2,000 lines of scrollback. Attachments receive a serialized screen and sequence number, then consume only newer events. This prevents lost startup output and duplicate replay. Status remains available while the renderer surface is unmounted. The main terminal answers terminal queries; the renderer suppresses duplicate device-query responses.

TerminalSurface handles theme, display, input, and sizing for both agent and shell views. Process creation and termination remain outside this display component. The terminal/composer split uses an accessible panel primitive.

## Prompt contributions and delivery

PromptContributorRegistry supplies removable contributor registrations. Prompt menus and attachments register their contributions through this seam. PromptAssembler (`shared/prompt-assembly.ts`) puts prepended contributions before the user text and appended ones after it.

Composer menus are declared with the prompt-option DSL in `shared/prompt-options.ts`:

- Builders: `toggle`, `select`, `multiSelect`, `textInput`, and `choice`.
- Conditions: `allOf`, `anyOf`, `not`, `isOn`, and `isChoice`.
- Definitions are plain data and validated by `promptOptionDefinitionSchema`, so built-in and user-managed options share one schema.
- `PromptMenuRegistry` entries declare a placement, a reset-after-send default (options may override it), a contribution kind, an options function, and an optional manager.
- The generic `prompt-menus` contributor resolves every menu against the view's selections. Options hidden by `when` contribute nothing, and conditions on hidden options are false.
- A menu may declare `subscribe` (when its options may change; the menu bar re-renders) and `optionTag` (a small marker beside an option).
- The first-party menu is Instructions (appended, kept between sends). Its Persona option (`features/personas/persona-option.ts`) is a dropdown of stored personas, cleared after each send. Saved layouts that hid the older Persona menu keep the option hidden.
- Older `appendedInstructions` state migrates to workspace-scoped toggles on load.

Instructions come in three layers (`shared/instruction-layers.ts`), and the composer offers them in this order:

Each layer is one of the layered `.dimsum` documents (see "Layered configuration" below). Each file has the shape `{ "version": 1, "instructions": [...] }` and is validated by `repoInstructionsFileSchema`.

- **Everywhere** is the person's own instructions, offered in every workspace, in `~/.dimsum/instructions.json`. The defaults in `shared/default-instructions.ts` are seeded there once. `seededInstructionIds` records them, so a deleted default stays deleted until "Restore default instructions".
- **Shared in the repo** is `.dimsum/instructions.json`, checked in, so everyone who works in the repo gets these. Until that file exists, the older `.workbench/instructions.json` is read in its place. The first save writes the new file, and the old file is left alone after that.
  - It is read from the workspace path, not from a view's worktree.
  - A shared instruction replaces a stored one with the same id in that repo.
- **Only me in the repo** is `.dimsum/instructions.local.json`. It is ignored by version control through `.dimsum/.gitignore`, which the first `.local` write creates.

All three layers follow the same rules:

- Writes only replace the version that was read.
- A file reloads when it changes on disk.
- A file that doesn't validate is reported in the manager and contributes nothing.

Older profiles kept the everywhere and only-me layers in the app's saved state (`instructionOptions`). On load, the main process moves them into these files, merged by id, and never replaces an entry a file already has (`main/instruction-migration.ts`). Anything it can't write stays in the saved state and is tried again on the next start.

`Workspace.disabledInstructionIds` turns global or shared instructions off for one workspace without changing them anywhere else. The manager lists the three layers with a per-repo switch, and its "Who gets it" control moves an instruction between layers (the id is kept, so selections and conditions still apply). The composer marks shared and personal options with their layer's icon. Copy composed prompt and Send use the same assembly path. TerminalSurface exposes a focus handle without leaking xterm to the composer.

The agent composer registers recall and send commands through CommandRegistry. Its feature-owned store tracks delivery and up to 20 recent submissions/saved drafts per view, bounded to 2 million serialized characters. History remains in memory until the view closes or the app restarts. Recall saves the current draft before restoring text, attachments, and intent, then uses current persona/instruction contributions on the next send. It refuses to replace a draft too large to save. Revision checks protect edits made during asynchronous delivery, including when the view is detached.

The main process serializes composer delivery against direct terminal input, verifies an empty native input editor, sends bracketed paste in pieces of at most 2 KiB, waits up to two seconds for a recognized native draft and a further quiet moment, then sends Enter. Existing native drafts, approval dialogs, unavailable paste mode, unknown UI, and exited processes reject automated submission. Typed delivery outcomes distinguish submitted (handed to the CLI, not proof of processing), not sent, and uncertain, with the last attempted stage. The composer retains its draft/context on failure or uncertain delivery and never retries automatically. When the deadline after Enter passes on a live CLI with no question on screen, main keeps watching: if the input editor empties before anything is typed in the terminal (or another prompt is sent), it counts a late confirmation (`confirmedDeliveries` in the status), and the composer turns that uncertain delivery into a submitted one, clearing the draft unless it was edited meanwhile. Focus terminal and Copy composed prompt provide explicit handoff.

Attachments stay within the CLI-driven model: a CLI takes a prompt as terminal text, so a file goes as a path. The composer's `+` button, file drops, and pasted screenshots all hand bytes to a single preload call; main writes them to `<userData>/attachments/<view id>/<attachment id>/<sanitized name>` and returns the path, so the renderer never names a location on disk. The view persists the attachment list and an `attachment` prompt contribution lists the paths before the prompt. Files stay after sending because the agent reads them while it works; each view's folder is removed on the next launch after the view is gone. Adapters whose CLI asks before reading outside its folder declare `readFolderArgs` (Claude Code: `--add-dir`), so the view's attachment folder is granted at launch; the attachments folder above it is passed to the adapter's `trustFolder` so the CLI doesn't ask about each view's folder. Limits: 25 MB per file, 10 per prompt.

Submission requests contain text and a generic `default` or `plan` intent. Planning is an optional provider capability, unavailable by default. The composer's mode is authoritative: before pasting, main reads the CLI's current mode from its footer (`mode()` on the adapter) and switches when it differs, using the adapter's `enterPlan`/`leavePlan` (`ModeSwitch`):

- `command`: type it, check it in the editor (`commandTyped`), press Enter, wait for the footer (Codex `/plan`, which takes no prompt).
- `cycle`: press the key and re-read the footer after each press, at most five times (Claude's Shift+Tab; Codex leaves Plan this way).

Leaving Plan returns to the mode the session settled in, never to one the adapter calls unsafe (`isUnsafeMode`, such as skipping permission prompts). A switch that can't be confirmed stops before the paste and reports `not-sent` at stage `mode`. Planning submissions require a ready CLI, never a working session.

The first prompt waits for the CLI to settle: ready activity, a quiet period (`max(startupSettleMs, 300 ms)`), the window's terminal size (or 3 s), and, when the adapter reads one, no busy self-report (`reportedState`, Codex's OSC 7501) or busy window title (`startupBusy`, at most 15 s). Mouse reports, focus changes and terminal replies are not counted as typing. Output reaches the window at most once per frame, and status is re-read at most every 100 ms; `attach` flushes both first.

Send stays available while a CLI starts or asks something in the terminal: the composer holds the prompt until the CLI can take it (45 s, or 5 minutes while it waits on the person).

Adapters turn a model choice into launch arguments (`modelArgs`) and may say how to read the CLI's current models (`listModels`, which starts no conversation). `AgentModelCatalogue` runs those reads in main at startup and every 30 minutes, keeps the last good list in memory, and pushes a changed list to the renderer; an adapter's static `models` stand in until the first read succeeds. Nothing is chosen by default: the composer's Model picker starts empty, and Send and Start session stay disabled until a model is picked for each new conversation (New conversation clears the choice). Resumed conversations keep their own model. A harness offering no models isn't gated. Settings apply only to new conversations: before the first prompt, Send relaunches with the new choice; afterwards the composer offers "Restart with…". Main rejects any model or effort the catalogue doesn't list.

`scripts/cli-probe.mjs` records what a real CLI draws into `tests/fixtures/*.json`; the recordings remain available for focused QA of the adapters. Re-record them when a CLI update changes its screens.

When the CLI is working and its input editor is available, submission follows the harness's native steering/queue behavior. Workbench does not own a second prompt queue. Claude Code holds a prompt sent mid-turn (its empty input reads "Press up to edit queued messages", the held prompt "ctrl+enter to send now") and takes it at its next opening; its adapter reads that input as empty and reports `queuedPrompt` (which also means working), so the send is confirmed at once and the composer shows the adapter's reason (queued, and how to edit it) until the CLI takes it. Codex steers the running turn with Enter, so nothing is queued (`tests/fixtures/*-queued.json`). Approval responses and slash commands belong in the terminal. Interrupt sends the provider's native interrupt key; it does not terminate the session.

## Status and extension boundaries

Process lifecycle (`starting/alive/exited/failed`) is separate from inferred activity (`ready/working/waiting-for-input/unknown`). Provider-owned rules examine the live bottom screen and cursor position, not the scrolled renderer viewport. Unmatched screens stay unknown; output silence is never completion. A recognized working-to-ready transition records a completion attention event, distinct from task success; an observed interrupt suppresses it. Background tabs show unseen completions until opened.

Status includes the detector rule, observation time, input-editor state, and reason. Diagnostics are available through the typed snapshot; the toolbar exposes the current rule in its tooltip. No global hooks or CLI configuration edits are installed.

**Structured sources first, the screen as fallback.** An adapter with `lifecycle` has its CLI report its own activity. `AgentLifecycleChannel` (main) is one HTTP server on a Unix socket in a private (0700) temp folder. Each session gets its own random token, and the CLI's environment carries the socket path and token (`DIMSUM_AGENT_CHANNEL`, `DIMSUM_AGENT_TOKEN`). A message is delivered only to the session whose token it carries, and bodies are size-limited and parsed as JSON. The adapter parses each message into a `LifecycleReport`. Once a session has one, its activity wins over the screen's, except that a question recognized on screen still wins, because trust and plan-approval dialogs send nothing. A report marked `tentative` wins only after the screen has shown that activity once. Claude's `UserPromptSubmit` and `Stop` are tentative, because hooks for one event run in parallel and the person's own hook can still block the prompt or the stop. For the same reason, a reported question whose screen still shows work a second later (another hook approved the tool) gives way to the screen. The screen still gives the input editor's state, which bracketed-paste delivery needs. A report that the CLI took a prompt confirms a delivery, like the editor emptying. After an interrupt (Esc, Ctrl+C or Interrupt), or after the person types while a report says the CLI is waiting, the screen decides until the next report: neither sends one. The startup quiet period stays, since the CLI's start event comes before its input editor can take a paste. Without the channel (Windows, no `curl`, hooks disabled, an older CLI) the screen rules apply as before; they are heuristic, and CLI UI changes can require rule updates.

Claude Code's adapter gives its hooks (`SessionStart`, `UserPromptSubmit`, `Pre/PostToolUse`, `PermissionRequest`, `Stop`, `StopFailure` and others) in `--settings` for that session only. Each hook is a `curl` to the channel that prints nothing and always exits 0, because hook output can enter the conversation and a failing hook can block it. Hooks from every settings source merge, so the person's own hooks still run. Claude Code applies only the last `--settings`, so the adapter's `mergeArgs` folds every inline `--settings` (the hooks, the AI usage status line) into one. Subagent tool events are ignored, since a background subagent can run after the turn ends. Mode switching still reads the footer.

**Session usage.** An adapter with `usage` says what a session's conversation has used, as an `AgentSessionUsage` that the session manager keeps in the snapshot and sends as a `usage` event. A CLI that reports it does so through the same channel: Claude Code's status line payload carries the cost it worked out itself, so `claude-session-usage.ts` wraps whatever status line is there (the plan usage meter's, or the person's own) in one that forwards the payload first. Codex only keeps token counts in its rollout files. `codex-session-usage.ts` finds the rollout the session's own process holds open (`lsof`, or `/proc` on Linux) instead of guessing from folders and times, adds the rollouts of its subagents (compressed ones too, which Codex makes of rollouts left alone for days), and prices each request with `ModelPrices`: LiteLLM's public list, downloaded at most once a day when the person allows it, over a copy bundled with the app that `npm run release` refreshes (`npm run update:model-prices`). Prices are never written by hand, and a request without a price means tokens and no cost. The renderer feature (`features/session-usage`) is a widget in the `agent.session.strip` slot. Run `npm run qa:session-usage` for its checks with simulated CLIs.

**Providers come and go.** `AgentProviderRegistry` (`main/agent-provider-registry.ts`) is the one list of agent providers. The built-in adapters are given to it at startup, come first and can't be removed; `add(adapter)` returns the function that removes it again, and an id in use is refused. The session manager, model catalogue, AI usage, agent briefing, internal AI and IPC ask the registry when they need a provider instead of keeping a list. A session holds the adapter it started with, so it keeps working after its provider goes. Beside the built-in ones, only the agent CLI kind of [extension package](#agent-cli-packages) adds providers.

`AgentProviderInfo` tells the window a provider's `source` (`builtin` or `extension`, decided by how the adapter was registered), `vendor` and `icon` (plain shapes the window draws). `features/agent/agent-providers.ts` holds the window's one copy of the list, follows `onProvidersChanged`, and registers and removes the extension providers in `services.sessions`; the built-in ones register in `register-first-party.ts` with their own marks. An extension provider:

- carries an **Extension** tag in the launcher, in AI providers and on a saved conversation;
- is never picked for the person: not as the default harness, nor as the Default CLI, where `InternalAiService` enforces it. The harness the person last chose in a workspace still counts as their choice;
- can be missing. A saved conversation then says so and opens Settings ▸ Extensions, a chosen harness that went isn't swapped for another, and a prompt written for that conversation is never sent elsewhere.

The types an adapter's screen rules use (`ScreenObservation`, `AgentDetection`) are in `shared/agent-screen.ts`, so the SDK can export them.

To add a built-in harness, implement AgentProviderAdapter in main, register it at the composition root, and register its generic renderer provider. Do not add harness checks to AgentView or Workbench core. To add composer behavior, register a prompt menu, a prompt contributor, a send guard, or a widget in the `agent.composer.toolbar` slot.

## SDK, extensions and layered configuration

### The SDK boundary (`src/sdk`, imported as `@dimsum/sdk`)

The SDK is the contract between the workbench and everything that extends it. It holds:

- **contribution types:** views, panels, widgets, prompt menus and contributors, context menus, commands;
- **the event map**;
- **the extension context;**
- **pure builders:** `defineExtension`, the prompt DSL with `harness()`, `group()` and `promptMenu()`, and `guard()` with its detectors.

It imports only `react` types and pure `src/shared` modules. ESLint enforces that, so the folder can later become its own package unchanged. `src/renderer/core` implements the contracts.

First-party features are extensions too: `app/register-first-party.ts` activates the built-ins (`workbench`, `send-guards`, `ai-usage`, `session-usage`, `extensions`) through the same host and context a workspace extension gets.

### The extension host (`renderer/extensions/host.ts`)

The host builds an `ExtensionContext` per extension. Every registration goes through it and is tracked, so deactivating or reloading removes all of it.

User and workspace extensions follow these extra rules:

- They must prefix their ids with their folder name.
- Their components render inside an error boundary.
- A workspace extension's contributions are scoped to its workspace: registries key on `(workspaceId, id)`, and consumers pass the active workspace. That way each worktree of a repo runs its own copy.
- They run only the app's public commands (`PUBLIC_APP_COMMANDS` in `core/command-registry.ts`, the ones the guide documents) besides extensions' own. Every command may declare an `args` Standard Schema, checked before its handler runs.
- `window.workbench` is replaced at bundle time with a getter that throws (`WITHOUT_APP_API` in `main/extensions/bundler.ts`), so extensions build on `ctx`. This is API discipline, not a security boundary: extension code runs in the app's page, behind workspace trust.

If `activate` throws, everything it registered is removed.

What `ctx` adds beyond registries:

- **Views change themselves.** The shell passes every view `setState`, `setTitle` and `setStatus` (`core/view-actions.ts`), backed by `updateViewState`, `renameView` and `publishViewStatus`. The host clears the statuses an extension's views published when the view closes or the extension stops.
- **Notifications.** `ctx.notifications.show` puts a toast in a React Aria `ToastRegion` (`core/notifications.ts`, `ui/Toasts.tsx`) and, with `system` while the window isn't focused, sends an Electron `Notification` through `app.notify`. An extension's notifications close when it stops.
- **Files.** `ctx.files` adds `readBytes`/`writeBytes` (25 MB, the same `expectedHash` check and per-file write queue as text), `stat`, `mkdir`, `update` (read, change and write, retried on conflict) and `watch(globs)`, built on the shared per-root watch with `shared/glob.ts`. It reports `{ changed, deleted }` and `unknown` when a file operation names no paths.
- **Source control.** `ctx.sourceControl` is read-only: `status()` and `original(path)` (`fileAt`).
- **Tasks and secrets.** `ctx.tasks`, `ctx.secrets` and `ctx.ui.TaskOutput` (see below). A workspace extension sees only its own folder's runs, and its `task.*` events are filtered to that folder.
- **Services and previews.** `ctx.services`, `ctx.ui.LocalPreview` (with `service`, `allow`, `bridge` and `onFrame`) and `ctx.ui.QrCode` (see "Services" and "Local previews and the page bridge" below). The host gives each extension's `LocalPreview` a `PreviewScope`: its id, folder, file watch and notifications, which the page bridge acts through.
- **Keys, questions and file viewers.** `ctx.keybindings`, `ctx.prompts` and `ctx.fileViewers` (see "Commands, keys and questions" below). A question still open when its extension stops is withdrawn, and what an extension hands the app's box (an icon, its `validate`) is guarded like its components.
- **The open sessions.** `ctx.agents.sessions()` describes the workspace's agent views from their saved state and live runtimes (folder, harness, activity, the CLI's conversation id). It is the seam for integrations that list sessions elsewhere or hand one off; core has no remote transport.

### Commands, keys and questions

These are the primitives people customize the workbench with. Each is a registry or a layered document; the first-party features use them exactly as an extension does (`app/workbench-commands.ts` registers the workbench's own commands and default keys through `ctx`).

- **Commands people run.** A command registered with a `title` is a *person command* (`CommandRegistry.personCommands`, `executeForPerson`). Only those can be run from the palette or a key, so a binding read from a file can never reach the app's internal wiring. A person command is called with `{ workspaceId: <the workspace on screen>, ...binding args }`; the workspace always wins over what a binding says. `core/person-commands.ts` asks for the required arguments still missing, reading the command's schema as JSON Schema (an enum or boolean becomes a choice, a string or number a line of text). `commandArgs` in the SDK builds such a schema from the argument vocabulary `tasks.json` uses (`shared/args.ts`, pure, shared with `checkTaskArgs`), so an extension needs no schema library.
- **The command palette** (`features/palette/`) lists person commands of the active workspace in the quick-open box (React Aria `Autocomplete` over a `ListBox`), with each one's key and the ones run lately first.
- **Questions** (`core/prompts.ts`) are a queue of `input` and `pick` requests drawn one at a time in the same box. Each resolves with the answer or `undefined`. There is one implementation, used by the palette's argument questions, **Run Task…** and `ctx.prompts`.
- **Key bindings** (`shared/keybindings.ts`, pure). Defaults come from `KeybindingRegistry` (`ctx.keybindings.register`); the layered `keybindings.json` adds, replaces or removes (`command: null`). `resolveKeybindings` applies defaults, then `user`, `workspace`, `local`; a key is never both a binding and the start of a sequence. Two rules protect the person from a repository they open: the workspace's layers are read only when main says the workspace is trusted (`ConfigLayers.trusted`, set by the `config:read` handler; anything else counts as untrusted, and main sends `dimsum:trust-changed` so windows read again wherever trust was given or reset), and the checked-in layer may not bind the editing and window keys (`PERSONAL_KEYS`). Refused and unreadable bindings are reported (`problems`), not dropped silently.
- **Dispatch** (`core/keymap.ts`). One capture-phase `keydown` listener on the window, so a binding works while a terminal or an editor has focus. A bound key is consumed and never reaches them, its repeats while it is held included (the command runs once); an unbound one is left alone. A sequence waits for its next key (shown by the `pending-keys` status bar widget) until Escape, a key that continues nothing, or four seconds. Bindings stand down while a dialog is open and while Settings records a key (`suspendKeybindings`). Keys are matched by `keyOfPress`: letters by the layout, digits, punctuation and anything with Alt by physical position.
- **The application menu** (`main/app-menu.ts`) keeps accelerators for the three commands it lists (palette, Go to File, Find in Files), because a menu accelerator also works while a page in a frame has focus. The window sends the keys its keymap gives those commands over one narrow, validated channel (`app:menu-shortcuts`, accelerator strings matched against `ACCELERATOR_PATTERN`), and main rebuilds the menu, since an accelerator can't be changed in place. The three commands only open something, so hearing a key from both the window and the menu is harmless.
- **Settings ▸ Keyboard shortcuts** (`features/keybindings/`) lists person commands with their bindings and provenance. Edits go to the person's own layer; an edit to a binding the workspace's layers set goes to the workspace's `.local` layer, which is read later. It never writes a checked-in file.
- **File viewers.** `FileViewerRegistry` maps globs to components. The built-in `file` view offers the viewers that match its path beside Code (`FileViewState.display` is `"code"`, `"preview"` or a viewer's id) and hands the component a `FileViewerFile`: read, write and change notifications for that one path. The editor stays mounted underneath, so unsaved edits survive switching.

`npm run qa:customize` covers these with a temporary workspace, an example extension and small scripts (no agent CLI): the palette and its argument questions, `ctx.prompts`, an extension's default key, a workspace sequence that waits for trust, a personal key refused, recording and resetting in Settings, the menu following a moved key, a terminal program, program status from a task, a terminal program and a plain terminal, a file viewer, and `ctx.agents.sessions`. With `QA_DOCS=site/public` it also writes the documentation's screenshots.

### Events and before-send guards

Events (`core/event-bus.ts`) are notifications only: `workspace.*`, `view.*`, `prompt.sent` and `extension.*`. A handler that throws is reported and skipped.

The one interception point is send guards (`core/send-guard-registry.ts`). They run after the CLI can take input and before delivery:

- one `block` result refuses the send;
- `warn` results ask once in a caution dialog.

The built-in 500,000-character cap, the native-command refusal and a small secrets warning are guards registered by the `send-guards` built-in.

### Workspace and user extensions

Extensions live in two places:

- `<workspace>/.dimsum/extensions/<name>/index.tsx`, checked in;
- `~/.dimsum/extensions/<name>/index.tsx`, the person's own.

`DIMSUM_HOME` overrides `~/.dimsum`. Loading an extension works like this:

1. **Listing.** Main lists extensions (`main/extensions/catalog.ts`). Listing runs nothing.
2. **Bundling.** On load, main bundles the extension with esbuild (`bundler.ts`).
   - `react`, `react-dom` and `@dimsum/sdk` map to modules the window provides, so there is one React.
   - Imports must stay inside the workspace, or inside `~/.dimsum` for a user extension.
3. **Serving.** The bundle is served from memory at `workbench://ext/<token>.js`, which the CSP allows. Nothing on disk is served.
4. **Activation.** The renderer runs the script and activates the extension.

**Trust.** Workspace extensions are bundled only for a workspace the person trusts, through the same execution trust that source-control hooks use (the dialog names both). 

**Approval.** The person's own extensions need no workspace's trust, but any agent can write to `~/.dimsum/extensions/`, so each version needs their answer (`extensions/page-approvals.ts`). Main builds the extension and hands its script to the window only when the script's SHA-256 is the one they allowed, in a system dialog that main opens. The window has no call that approves: `extensions.requestApproval` only has the person asked. What they answer is about the script that was built before the question, so a save meanwhile waits for another answer. **Develop** lets one extension's edits run as they are saved. It asks once, main keeps it in memory only, and it ends when the app closes.

After an edit, the version already running in the window goes on until the window reloads. DimSum keeps no copy of the old script, so from then on the extension waits. `features/extensions/approval-notice.ts` says which ones wait, so an extension that used to start by itself doesn't just go missing.

**Reloading.** A change under `.dimsum/` reloads that workspace's extensions, and one under `~/.dimsum/` the person's own, unless it is inside a package's folder. A build error keeps the version already running and shows the error in the Extensions panel.

**Turning off.** The Extensions panel and Settings ▸ Extensions (`features/extensions/`, sharing their rows) list each extension's state and turn it off or on in `settings.json`: the `local` layer for a workspace extension, the `user` layer for a user one.

**Scaffolding.** It writes:

- a starter extension;
- `.dimsum/AGENTS.md`, the guide agents read, from `src/sdk/GUIDE.md`;
- `.dimsum/.sdk`, the SDK's types (emitted by `scripts/build-sdk.mjs`);
- a `tsconfig.json`.

Terminals and agent CLIs get `DIMSUM_HOME` and `DIMSUM_GUIDE` in their environment.

### Extension packages

A folder in `~/.dimsum/extensions/` with an `extension.json` is an extension **package**, whatever else it holds: its code never runs in the app's page. `main/extension-packages/` decides everything about it, and the window only shows states (`shared/extension-packages.ts`). The agent CLI is the only kind so far ([plan](../plans/generated-extensions/README.md)).

1. **Snapshot** (`snapshot.ts`). The folder is read once, into memory: plain files only, no links, within size limits, readable text without invisible characters. The guide and every name that starts with a dot are left out, unread: DimSum, Finder and harnesses keep things of their own there. The digest is the SHA-256 of the sorted names, sizes and file hashes. Every later step uses that snapshot.
2. **Checks** (`manifest.ts`, `text.ts`, `logic.ts`, the kind's own). The strict manifest, names that can't be mistaken for a built-in's, and logic that bundles from the snapshot alone and loads in the sandbox. Findings go to the folder's `.status.json`.
3. **Store** (`store.ts`). What passed is copied to `<userData>/extension-store/<folder>/<digest>/`. Reading a copy hashes it again.
4. **Recordings and tests** (`recorder.ts`, `evidence.ts`, the kind's `evidence`). See [below](#recordings-and-tests-of-a-package).
5. **Review** (`review.ts`, the kind's `review`). See [below](#the-review-of-a-package).
6. **Approval** (`approval.ts`, `receipts.ts`). A system dialog for that digest, then a receipt. The receipt names the recordings and the review the version passed. For a kind that runs a program, the dialog shows its full path and the receipt holds it: a program found somewhere else later needs a new answer. Receipts, and the approvals of page extensions, are sealed (`seal.ts`) with an HMAC key that `safeStorage` encrypts in `<userData>/approval-key`. The seal covers what the file is for, so a receipt doesn't count for another package.
7. **Start** (`index.ts`, `apply`). Only an approved copy that is whole, passes today's checks, matches the kind's current rules, has a receipt that covers all it had to pass (`notCovered`), and isn't turned off in `~/.dimsum/settings.json`. The approved version goes on running while the folder holds another one. Packages start before the window opens; one that hangs holds it up for at most five seconds.

A package with logic, or whose kind runs a program, needs steps 4 and 5. That goes by what it has, never by what it says. There is no switch or variable that skips one: QA passes a review with a simulated reviewer, from inside the main process (`scripts/fixtures/passing-review.cjs`). When only the program of an approved version has moved, its receipt still covers what it passed, and the person is asked about the new place alone.

A **kind** (`kinds/index.ts`) is app code: its manifest schema, files, checks, the program it runs, how one is built (`authoring`), what the approval dialog says, and `activate`. It owns the sandbox it is given and disposes it. The composition root (`main/index.ts`) hands the kinds to `ExtensionPackages`.

#### Building one from the app

**Add a CLI…** (Settings ▸ AI providers) and **New ▸ Agent CLI** (Settings ▸ Extensions) open one dialog.

```text
AddCliDialog -> packages.findProgram(command) -> the kind's authoring.find: name, P5, then the program once with --version
  -> packages.create(command, documentation) -> checked again -> folder -> grant of that folder -> { path, prompt }
  -> build-session.ts: workspace, agent view, prompt in the composer. Nothing is sent.
```

- **`authoring.ts`** makes the folder beside the others under a name nothing reads, then renames it, so no half of one is ever seen. It also writes what the agent works with and is no part of the package: the guide (`AGENTS.md`, from `src/agent-reference/`), the SDK's types and the manifest's JSON schema (`.sdk/`). **Continue building** renews those, replacing what is there and never following a link.
- **The kind's part** (`kinds/agent-provider/authoring.ts`) finds the program, names the folder, and has the starter files and the prompt. The starter passes the checks and recognizes nothing.
- **What the person types is data.** The command has to be a bare name that P5 accepts before anything runs, and no shell is involved. The link becomes one normalized http(s) address without credentials, or is refused. Both stand in the prompt as data. Prompts for **Continue building** depend only on the package's state: what reviewers found is read with `dimsum extension status`, never put in the person's words.
- **The grant.** Main gives the window that one folder as a workspace root, after making sure that it is really right inside `~/.dimsum/extensions/`. Never the folder above it.
- **Remove…** closes the workspace the folder is open in, then moves the source to the Trash. Main refuses while it is being recorded or reviewed, and says so before anything is closed. Recordings, reviews and receipts stay in the profile, where they only count for the same version.

#### Agent CLI packages

`kinds/agent-provider/` turns a package into an `AgentProviderAdapter` ([the contract](../plans/generated-extensions/provider-api.md)). Everything with an effect comes from the manifest and is done by DimSum: the program (`programs.ts`), its arguments (`arguments.ts`), keys by name. The logic (`provider.ts`, types in `src/sdk/agent-provider.ts`) runs in the sandbox and only says what a screen shows. `adapter.ts` checks each answer; one that is late or of the wrong shape counts as unknown. After three in a session, or one that ends the sandbox, the logic isn't asked again: the session goes on as a terminal and the package is **Stopped**.

**Stricter delivery.** `AgentSessionManager` marks a session `guarded` when the registry says that its provider came from an extension, never from what the adapter says. For those it applies `agent-delivery-rules.ts`, whatever the logic answers: no prompt while the screen seems to ask something; Enter only when the pasted text, or the CLI's declared marker for it, has appeared near the cursor; no prompt in a mode that can't be read; no way back from Plan into a mode that skips permissions. The built-in harnesses keep their own rules and don't pass through these.

The program is found and judged again at every launch. The installed version is compared with the tested ones in the background, and a different one shows a note. A package can't report conversations, hook into the CLI, answer its trust question, or run DimSum's built-in AI.

**The sandbox** (`sandbox.ts`, `sandbox-worker.ts`) runs a package's logic in QuickJS compiled to WebAssembly: no files, network, processes, clock, randomness or `eval`, 16 MB of memory and a 64 KB stack. JSON goes in and comes out. QuickJS stops a loop at the call's deadline, but its built-in functions never look at the clock (`[].includes.call({ length: 2 ** 53 - 1 })` runs for years). So each package has a worker thread of its own. `call` stays synchronous: main waits with `Atomics.wait` for the deadline plus 200 ms at most, then ends the thread. After that, or after an error that got out of QuickJS, every call to that sandbox fails.

#### Recordings and tests of a package

A kind with `evidence` has its program recorded, and its packages' logic tested on the recordings. A recording is made only by main, and only after the person allows that one in a system dialog that names the program, its command lines and the prompts it sends.

```text
dimsum extension record / Record it again -> ExtensionPackages.record -> system dialog -> Recorder
  -> extension.recording view (the terminal, the questions) <-> person
  -> Redaction -> Evidence (<userData>/extension-evidence/<package>/<scene>.json, sealed) -> tests -> state
```

- **`recorder.ts`** owns the PTY, a headless terminal and one empty temporary folder for the whole recording. It holds every rule about typing: nothing is typed, and Enter isn't pressed, while DimSum's question check sees something, unless the person says that the screen asks nothing. Nothing is pasted into a program without bracketed paste, where a line break could be an Enter. What the person types reaches the program only between a question and **Continue**, and main drops it otherwise. No frame is kept from their first key until they continue. Nothing starts before the window shows the view, and the program ends with the view, the window or the app. The program gets no session token. A recording can't be a one-shot run, so it doesn't go through `InternalAiService.run`, but that service's guard admits or refuses every Enter (`admitWatched`): the same prompt at most three times in five minutes, and ten in a minute.
- **`kinds/agent-provider/scenarios.ts`** has the steps of each scene. They never ask the package's logic. The person says what the screens show; DimSum itself only labels what it has just typed.
- **`recording.ts`** is the format: the screens as the logic would get them, not the raw output, with changed rows only. **`redact.ts`** replaces home and temporary paths, account, full and host names, email addresses and likely secrets before anything is stored, keeping every column.
- **`evidence.ts`** decides what counts. A recording belongs to the program's path (stored as a hash), its version, and the arguments and keys of its scene. With one of them different, it is out of date. Recordings are per package, not per version of it, so a new `provider.ts` is tested on the ones there are. Verdicts are sealed as well, for a digest, the kind's rules and the exact recordings.
- **`kinds/agent-provider/tests.ts`** has T1 to T8 ([what each is for](../plans/generated-extensions/security-and-review.md#step-3-tests)). They run on `check`, on `ready` and after a recording; an ordinary look at the packages only reads the verdict.

The states before a review are **needs-recordings**, **needs-tests**, **tested** and, once the agent says so, **ready-for-review**. After it comes **waiting-for-approval** or **review-failed**. `dimsum extension` (`main/cli/extension.ts`) is the agent's side: main compares the session's real folder with `~/.dimsum/extensions/<name>` on every call, and there is no command that supplies a recording, starts a review or turns anything on. One recording runs at a time in the whole app.

#### The review of a package

Independent AI reviewers try to break a version that is ready. Only the person starts it: the window shows everything that would be sent (`ReviewPlan`), main asks in a system dialog, and main refuses when anything differs from what the person looked at. The command channel of agent sessions has no way to it.

```text
Settings > Extensions > Review -> ExtensionPackages.startReview -> system dialog -> Reviews.start
  -> one request per pass: extension-review.ts -> InternalAiService.run (purpose "extension-review") -> the CLI, one shot
  -> Reviews decides -> <userData>/extension-evidence/<package>/reviews/<digest>.json, sealed -> state, .status.json
```

- **`internal-ai/extension-review.ts`** writes a request and reads its answer, and knows nothing about what an answer means. The package and the recordings are data between marks that are new in every request. An answer of any other form is no answer.
- **`InternalAiService`** runs it with `effort: "review"`: the adapter's `oneShot.review` model and arguments, a new empty folder that is deleted afterwards, and ten minutes. Only a built-in harness can review. The guard compares the request without its marks, so a repeat still counts as one.
- **`kinds/agent-provider/review.ts`** has the criteria, the first five passes, what reviewers see of the recordings, how an attack screen is tried, and the flaws DimSum can plant. A change there that asks more of a package raises the kind's `rules`.
- **`review.ts`** decides. Five passes and the control run together, then the challenge, which gets what the others said. The control is one of the five again on a copy with a planted flaw. A reviewer that misses it makes the review **void**. Otherwise one objection fails the version: a criterion that isn't a pass, a blocker or major finding, or an attack screen on which the logic says that a prompt may be sent. Without an objection, a pass that has no answer that counts leaves the review **incomplete**: a timeout, a missing criterion, or a pass with a quotation that isn't there. Only those are asked again, by the same reviewer.
- **A failed version stays failed**, whatever is recorded or asked later. A result that can't be read blocks its version too.
- **Attacks that worked** are kept (`attacks.json`, sealed), also from a void review, and every later version is tested on them. One that `NOTES.md` disputes by name under "Answers" is put to the challenge instead.

A passed review counts for one digest, with the recordings it was made with and the kind's rules at that time.

#### After the approval

A version of the CLI that the package doesn't name as tested shows a note with **Record it again…**. Once the approved version passes on recordings of the installed one, the note goes.

A package that was approved here but isn't running can't say whether it has conversations in a worktree, so removing unused worktrees treats it as "can't tell" (`anySilent`) and leaves them.

### Layered configuration (`main/config-layers.ts`)

Named documents from an allowlist (`instructions`, `settings`, `tasks`, `keybindings`), each with its own schema, are read and written in three scopes:

- `user`: `~/.dimsum/<name>.json`;
- `workspace`: `<workspace>/.dimsum/<name>.json`;
- `local`: `<workspace>/.dimsum/<name>.local.json`.

Writes are hash-checked, written beside the file and renamed into place. The renderer keeps the documents it has read current (`core/config-layers.ts`): `~/.dimsum` is watched by main, and workspace folders through the files API. App state that isn't configuration (workspaces, views, layout, personas) stays in the profile's `workbench-state.json`.

## Tasks and secrets

Extensions never start processes. A workspace declares the programs the app may run as data, in the layered `tasks`
document (`shared/tasks.ts`: argv `command` with `${arg}` substitution, a JSON Schema subset for `args`, `secrets`,
`confirm`, `before`, `outputs`, `concurrency`, `notify`; unknown fields are refused). The main process enforces it; the
renderer names a task by id and never a program.

```text
extension button / task.run tab
  -> ctx.tasks / window.workbench.tasks (narrow typed preload API)
  -> TaskService (main/tasks): definitions -> args checked -> trust -> approval/confirm dialog -> secrets -> before
     tasks -> its turn -> PTY
  -> task events (run state, output with sequence) to every window
```

- **TaskService** (`main/tasks/task-service.ts`) owns every run. A run is a PTY started with `spawnTerminal` and an
  argv (no shell), in the workspace folder or a `cwd` inside it, with a headless xterm (5,000 lines) for attach
  snapshots, output batched every 30 ms with a sequence number, and a log in `<userData>/tasks/<run>.log` (50 MB cap,
  the newest 200 kept). Progress is OSC 9;4 parsed by the headless terminal, with the OSC 2 title as its label. Cancel
  sends SIGINT to the process group, then `endProcessTree`. `outputs` globs are snapshotted (mtime and size, walking
  only the folders the globs can match) before and after, which gives `changedFiles`. Concurrency is per task and
  folder: `single` returns the active run, `queue` chains turns, `parallel` has no limit.
- **Lifetime.** Runs aren't owned by a webContents, so `endSessions` doesn't touch them: they outlive reloads, and the
  window rebuilds its store from `tasks.list()` and reattaches with `tasks.attach()`. Quit ends them
  (`terminateAll`), and so does removing the worktree they run in (`terminateIn`). The newest 100 finished runs stay
  listed with their final screen.
- **Approval** (`main/tasks/approvals.ts`). Every run needs workspace execution trust. A task also needs the person's approval of its `command`, `cwd`, `secrets` and `agents`, remembered per repository in
  `<userData>/task-approvals.json`; any change asks again, showing the previous command. For a task with secrets the
  approval also holds the SHA-256 of each file it runs (`main/tasks/inputs.ts`: command tokens naming a file in the
  workspace, plus the `inputs` globs), so an edited script asks again, naming the file; the hashes are taken again
  right before each step spawns, and a change since the question fails the run. `confirm` asks every run. The
  question is a native `dialog.showMessageBox` from main listing each step's resolved argv, folder, secret names and who
  asked, so no page, extension or agent can draw or answer it. Every layer needs approval: an agent in a session can
  write `tasks.local.json` or `~/.dimsum/tasks.json` as easily as the checked-in file.
- **Repository identity.** Approvals and secrets are keyed by the repository, the same for its worktrees and its own
  checkout: `SourceControlProvider.repository` (Git: the parent of `--git-common-dir`), else the folder whose personal
  settings a worktree shares (`WorkspaceRoots.personalRoot`).
- **Secrets** (`main/secrets/`) are stored in `<userData>/secrets.json`, each value encrypted with Electron
  `safeStorage`. The renderer API is write-only: `status` (names, set or not, which tasks use each), `set`, `delete`, and
  `importFile`, which opens a native file dialog and imports only the names the tasks use from a dotenv file. Values
  are decrypted only to build the environment of a task that lists them, and `Redactor` replaces them with `••••NAME`
  before output reaches the headless terminal, the log or any window; a value split across chunks is held back until
  the next chunk shows whether it completes.
- **Renderer.** The `tasks` built-in (`features/tasks/`) mirrors runs in a store, emits `task.started`,
  `task.progress`, `task.output` and `task.finished`, registers the `task.run` view (a read-only `TerminalSurface` over a
  run, Cancel, Run again, Open log, changed files), publishes those tabs' statuses, and shows a toast when a run ends
  unseen (main also sends a system notification when no window is focused). `notifiesPerson` decides for both: a run an
  agent started notifies only with `notify: "always"`. The `secrets` built-in adds Settings ▸
  Secrets with the app's own masked field; `ctx.secrets.set(name)` opens it there, so extension code never handles a
  value.

**Terminal programs.** A task with `"kind": "terminal"` is a declared program the person types into. It goes through the same trust, approval, secrets and redaction as any run; what differs is small and enforced in main. `TaskService.input(runId, data)` writes to the PTY only when the run's task is a terminal program, and only the app's window reaches it (`tasks:input`): there is no extension, page or agent path to a program's input, and `dimsum task run` and page callers are refused a terminal program outright. The schema refuses `agents` and `outputs` on one. In the window its run (`interactive: true`) is the same `task.run` view with an input-enabled `TerminalSurface`; the + menu lists a workspace's programs, and closing the tab cancels the run (after `confirmClose`), since a program belongs to its tab the way a shell belongs to a terminal.

**Program status.** A program says what it is doing with OSC 7501 (`state=working|blocked|done|error|idle|clear`, optional `kind`, `progress`, base64 `msg`), the sequence other terminals and agent CLIs use. `shared/program-status.ts` parses it as untrusted input: a size limit, known states only, a message decoded as UTF-8 with control characters refused and cut to 200 characters. Main reads it where the bytes already pass through a headless terminal: `TaskService` puts it on `TaskRun.status`, and `PtyManager` sends `pty:status` for plain terminals. The window turns it into a view status (`core/program-status.ts`), and the tasks feature notifies once when a run becomes `blocked` unseen. `working`, `blocked` and `idle` are dropped when the program exits. `dimsum task status` is the shell helper that prints the sequence; like `task progress` it runs entirely in the script and needs no session.

Run `npm run qa:tasks` for the simulated checks (small `node` scripts, no agent CLI): argument checking, a misspelled
field, approval once per repository and again after a change, `confirm` with a `before` task, a missing secret, the
masked field and a `.env` import, redaction in output, log and events, progress and its label, changed outputs, single
and queue concurrency, cancel, a failure's notifications, a run kept through a window reload, and the same tasks in a
worktree with the repository's approvals and secrets.

## The `dimsum` command

Agents reach declared tasks, services and agent-offered commands through `dimsum`, a POSIX shell script around `curl`
that `AgentLifecycleChannel` writes beside its socket (`main/cli/script.ts`). The packaged app disables Electron's
run-as-Node fuse and agents' machines needn't have Node, so the script holds no logic: it sends its arguments
NUL-separated to the channel's `/cli` route with the session's token, prints the streamed answer, then fetches the exit
status and error message from `/cli/exit` by a job id it made up.

```text
agent's shell tool -> dimsum (sh + curl) -> Unix socket, Bearer <session token>
  -> AgentLifecycleChannel /cli -> AgentCli (main/cli): the session's view, folder and window
     -> TaskService.request(root, id, args, { kind: "agent", viewId }) / ServiceManager.acquire / AgentCommandsBridge
```

- **Every session** gets the channel now, whatever its harness: the token, the socket and `PATH` with the script's folder
  first. Only adapters with `lifecycle` also get the hook `forward` command. Task runs get the `PATH` (for
  `dimsum task progress`, which the script answers itself by printing OSC 9;4 and OSC 2) but no token.
- **Scope.** `AgentCli` (`main/cli/index.ts`) acts in the innermost workspace root holding the session's folder
  (`WorkspaceRoots.rootOf`), never one the agent names. Only tasks and services with `agents: true`; `wait`, `cancel`
  and `log` only for runs whose `startedBy` is the session's view. Runs pass through `TaskService.request` unchanged,
  so trust, approval, `confirm` and secrets apply, and the dialog says an agent asked. Closing the call (Ctrl+C, a
  tool's time limit) cancels the run it started. A service the session starts is a lease under a negative owner id,
  released by `service stop` or when the session ends.
- **`dimsum extension`** is for a session whose own folder is an extension package, whether or not a workspace holds it.
  `try --stdin` is the one command that reads its standard input: the script sends it along as the last argument.
- **Commands** live in the window, so `AgentCommandsBridge` (`main/cli/commands.ts`) sends `agent-commands:request` to
  the session's owner and waits for its `agent-commands:reply` (from that window only; a reload fails the call). The
  renderer (`features/agent/agent-commands.ts`) uses `CommandRegistry.agentCommands` / `executeForAgent`: only
  `agents: true` commands, found in the session's workspace or globally whatever the arguments name, checked against
  their schema, with JSON Schema from Standard JSON Schema when the schema offers it.
- **Output** keeps colours for a terminal and drops escape sequences for a pipe. Exit status: the task's own, 1 when
  refused, cancelled or unable to start, 2 for a usage mistake, 130 when the call was stopped.

Run `npm run qa:cli` for the simulated checks.

## Services

A service is a task with `"kind": "service"`: a development server that runs while something holds it. Its process is an
ordinary task run, so trust, approval, `confirm`, secrets, redaction and the log all apply unchanged; `TaskService.request`
refuses a service unless the service manager passes the port and host, and a `before` list can't name one.

```text
LocalPreview service="dev" / ctx.services / a service's run tab
  -> window.workbench.services.acquire(root, id)  (lease owned by the webContents)
  -> ServiceManager (main/tasks/service-manager.ts): free port -> TaskService.request(..., { port, host }) -> probe
  -> service events ({ kind: "service" } on the task event channel) to every window
```

- **One per (folder, id).** Each worktree and the checkout run their own on their own port. A start picks the previous
  port when it is still free, else any free port, and fills `${port}` and `${host}` (`127.0.0.1`; `0.0.0.0` while shared).
- **Ready** when the HTTP probe gets any answer at `ready.http`, an output line (ANSI removed) matches `ready.output`, or,
  by default, the port takes connections. The run ending makes it `failed` (with the run's error or exit code), unless the
  manager stopped it (`stopped`).
- **Leases** belong to a webContents. `endSessions` (reload, crash, close) releases that window's leases; a service stops
  `SERVICE_GRACE_MS` (30 s) after its last lease, so a reloaded window holds it again first. Removing a worktree stops its
  services (`terminateIn`), and quitting ends their runs with every other run.
- **LAN.** `setLan` needs `"lan": true`, asks in a native dialog naming the LAN URL (first non-internal IPv4 address),
  and restarts the service on `0.0.0.0`. Frames always use the loopback `url`; `lanUrl` is for other devices and the
  QR code in the service's run tab (`ui/QrCode.tsx`, drawn with `--wb-qr-*`, always dark on light).

## Local previews and the page bridge

`ui/LocalPreview.tsx` shows a loopback page in a sandboxed iframe (`allow-scripts allow-same-origin allow-forms
allow-pointer-lock`, no preload). Main refuses frame navigation off loopback and the app's CSP `frame-src` only lists
loopback origins.

- **Connection.** The page posts a hello; the app checks the sender is the frame's window on a loopback origin and
  transfers a `MessagePort`. A hello with `protocol: 1` gets `BridgeHost` (`ui/local-preview-bridge.ts`); one without
  keeps plain `post`/`onMessage`.
- **Bridge.** JSON-RPC 2.0, shaped after MCP Apps. Nothing is sent to the page before its `initialize` is answered. The
  extension's `bridge` is the policy, read at each call: its own `methods` (params checked with their Standard Schema),
  the app's `host` methods it lists (`tasks.run|cancel:<glob>` limit task ids; `tasks.run` is attributed
  `{ kind: "extension", page: true }`, which the run question names), and the `events` it lists (`task.*`,
  `service.state`, `files.changed:<glob>` through the extension's own file watch). State streams send their current value
  on subscribe; every event carries a per-connection `seq`. The page's client is `src/page-bridge/page-bridge.ts` (a runtime file, so not in the SDK; it imports nothing), shipped beside
  the guide and in `.dimsum/.sdk/` (`scripts/build-sdk.mjs`) for pages to copy.
- **Frame permissions** (`main/previews.ts`). `allow` becomes the iframe's `allow` attribute, scoped to the page's
  origin, and a grant the window registers for that origin. The session's permission handlers give a subframe
  `fullscreen` or `clipboard-sanitized-write` only with a matching grant of its own window; grants end when the preview
  unmounts or the window's page goes. Downloads stay blocked: `files.saveAs` goes through a native save dialog.
- **Capture and console.** `capture` measures the iframe and calls `webContents.capturePage` on that rect (scaled by the
  zoom factor). Main keeps the last 100 `console-message` errors per window and loopback origin, from subframes only.

Run `npm run qa:services` for the simulated checks (a small `node` server and a fixture page that uses the shipped
client): approval, starting and ready states, output readiness, failure, restart on the same port, a worktree's own
port, LAN sharing declined and accepted with its QR code, survival across a reload and the grace stop; the bridge's
initialize, schema errors, unlisted methods and task ids, events with snapshots, file events, calls both ways, notify,
clipboard, save as and capture; frame permissions only where allowed; console errors; and a page outside DimSum finding
no bridge. `npm run qa:local-preview` still covers plain messages and the frame's navigation limits.

## Agent turns, checkpoints and child views

A **turn** is what `AgentSessionManager.detect` already sees: the CLI starting to work (`started` counter) until it is
ready again, interrupted, or exits while working. `main/agent-turns.ts` (`AgentTurns`) keeps each session's turns (the
last 50) and publishes a `turn` session event as one starts, waits, gathers a tool, and ends; the renderer's
`core/agent-turns.ts` turns those into the SDK's `agent.turn.started|waiting|finished`. Claude's hooks add the tools and
the paths they named (`PreToolUse`) and what it waits for (`PermissionRequest`, elicitation).

- **Checkpoints** are a `SourceControlProvider` seam (`checkpoint`, `checkpointChanges`, `checkpointFile`,
  `restoreCheckpoint`); the Git provider snapshots the whole checkout through a scratch index (`add --all`,
  `write-tree`, `commit-tree` as DimSum, no signing) into `refs/dimsum/checkpoints/<hash of the toplevel>/`, keeping the
  last 100. The real index, the branch and the files are untouched. `sendPrompt` takes the start snapshot before Enter
  (waiting at most 3 s) and the turn takes the end one when it finishes, so `changedFiles` is the diff between them,
  scoped to the session's folder (`--relative`). A provider without checkpoints leaves `changedFiles` unset.
- **Undo** (`agent:turn-revert`) only for a finished turn of the asking session's own view. It compares each changed
  file with the end snapshot and refuses with the conflicts unless forced; then it checks the files out of the start
  snapshot through a scratch index and deletes those absent from it (never through a symlinked folder). The renderer
  always asks first (`features/agent/turn-actions.ts`), and again before overwriting conflicts.
- **Child views.** `WorkbenchView.parentViewId` makes a view part of another: no tab, no sidebar row; `tabsOf` is the
  tab list. `EmbeddedView` draws it (`embedded` prop on the view's component), `promoteView` (Open in tab) clears the
  parent, `view.close` closes children first, and a child whose parent is gone becomes a tab on hydrate. An agent child
  from `ctx.views.create` runs in the workspace's own folder and is pinned there.
- **Composer commands** (`features/agent/composer-state.ts`): `agent.composer.setDraft|setContext|attachBytes|focus|send`
  act on one agent view; `setContext` chips reach the prompt through the `composer-context` contributor. A workspace
  extension may run them only with its own `workspaceId`. The page bridge offers all but `send`, on its `agent` only.

Run `npm run qa:agent-loop` for the simulated checks (the fixture Claude CLI edits two files in a temporary Git
repository): the child view and Split, draft and context chips, send starting the CLI, turn events with tools and
changed files, diff, the index left alone, Undo with a conflict, the bridge's composer methods and turn events, Open in
tab, and children closing with their parent.

## Workspace files and source control

`WorkspaceRoots` in main lists the folders the renderer may read: persisted workspace paths, folders chosen in the add-workspace dialog, and each worktree by its exact path once it is created or opened from the repository's own worktree list. New worktrees are created in `~/dimsum/worktrees/<repository>-<id>/` (`DIMSUM_WORKTREES` moves it); only the older `<workspace>-worktrees/` folder is still allowed as a whole. Execution trust covers a trusted repository's worktrees in either folder.

`WorkspaceFiles` serves `files:list`, `read`, `find`, `write`, `create`, `rename`, `trash`, `reveal`, `image`, `exists`, and `watch`:

- Every request is resolved with realpath and contained within its root, so `..` paths and escaping symlinks are rejected. New paths need an existing parent inside the root; rename and trash act on a symlink itself, never its target. Nothing is ever written under `.git`.
- Reads are capped at 2 MB, binary files are detected, and each read returns a content hash.
- Writes only replace the version that was opened (its hash): otherwise nothing is written and the disk version comes back. Saves to one file run one at a time, are written beside the file and renamed into place, and re-check the hash just before the rename. Text only, up to 2 MB.
- Trash uses the system trash (Electron's `shell.trashItem`, injected at the composition root).
- Name search is a bounded walk that skips `.git` and `node_modules`. Search inside files goes through the source-control provider.
- Watches are recursive, debounced, and shared per root, and ignore build output and git internals that don't change status. They are owned by the requesting window and released when it closes.

File tabs are editable. A single click opens a preview tab that the next single click replaces; a double click or an edit keeps it. Unsaved tabs show a dot, keep their text while hidden (`core/dirty-views.ts`, not persisted), and ask before closing. A clean tab reloads when the file changes on disk; a dirty one offers Reload or Keep mine. Tabs can be reordered by dragging and have a context menu that view types extend with `tabMenu`. ⌘P opens Go to File and ⇧⌘F searches inside files; both are application-menu accelerators sent on `app:menu-command`, so they work from a terminal too. File paths in a session's terminal output link to the file at that line.

The renderer shares one watch per root through `core/workspace-watch.ts`.

Source control sits behind `SourceControlProvider` (detect, status, commit, create worktree, branches, checkout, and optionally fileAt, ignored, search, amend, staging, branch actions, history, revert, and stashes), selected per root by `SourceControlService`. Status tells the panel which `actions` and `features` the provider has, and the panel offers only those, so it holds no knowledge of a particular system. `GitSourceControlProvider` is the only adapter:

- It runs fixed git argument lists with `execFile`. No shell is involved, and no caller-supplied arguments are accepted beyond validated branch names, commit messages, relative paths, and search text (always after `-e`).
- It parses `status --porcelain=v2 -z`.
- Checkout refuses while there are uncommitted changes; remote branches become local tracking branches.
- `fileAt` shows a file at HEAD or at the merge base with the default branch (origin's HEAD, else `main`, else `master`). The ref is never taken from the renderer. Changes open as diffs in the file tab.
- Commit takes everything, or only what is staged when something is. Commit message generation describes the same set.
- Pull, push, and fetch run with terminal prompts off and a 5 minute limit. A branch with no upstream is published to origin. Without the person's own `pull.rebase` or `pull.ff`, a diverged pull merges. There is no force push.
- A merge, rebase, cherry-pick, or revert left waiting on conflicts is reported in status, and the panel offers Continue and Abort.
- Discard touches only files status still reports as changed. Untracked files are deleted permanently after a confirmation.
- Stashes belong to the whole repository, so they are addressed by commit rather than by position.
- History includes the upstream's commits, and a commit's files open in a read-only `commit-file` view.
- Search is `git grep` over tracked and untracked files, capped at 500 matches or 2 seconds; a newer search cancels the last.

Core and the renderer see only the generic `sourceControl` API and types.

## Validation

Do not add unit tests. Validate changes with `npm run lint`, `npm run build` (which includes type checking), and focused Electron QA as appropriate. Recorded CLI transcripts remain in `tests/fixtures/` for reference.

After `npm run build`, `npm run qa:composer` runs deterministic Electron checks against an isolated simulated CLI, a temporary Git repository, and isolated app persistence. It covers:

- the three-pane shell and nested sessions;
- the launcher with a new worktree;
- the Instructions menu, including the Persona dropdown, a conditional option and a migrated instruction;
- the three instruction layers: a checked-in shared instruction and its tag, turning a global off for the repo, editing a former built-in, moving one into `.dimsum/instructions.json` (read from `.workbench/` until then), a personal one, restoring a deleted default, and an unreadable shared file;
- the exact composed prompt, the folder it was delivered in, and the model and effort it launched with;
- restarting with a different model after a prompt;
- the title taken from the first prompt;
- quote, preview, and recall;
- attachments from the picker, a drop and a paste: their stored paths in the prompt, the limit, restart, and cleanup;
- uncertain delivery handoff;
- Plan chosen before the CLI starts, delivered only after the Plan footer appears, and a first Plan prompt held through startup work;
- the Files tree, search, and editing and saving a file;
- Source control: opening a change as a diff, and commit;
- Active views and tab overflow;
- layout persistence across restart. Screenshots are saved in the printed temporary directory.

`node scripts/qa-electron.mjs --plan` sends harmless no-tools planning checks to installed CLIs, twice to cover an already-planning session. Native account/permission gates remain untouched and are reported as unverified. Use `--claude-only` to target Claude during diagnosis.

`npm run build && node scripts/qa-electron.mjs` runs Electron QA with isolated Workbench persistence. Set `QA_SEND=1` for a harmless live Codex response, or `QA_CLAUDE_SEND=1` for Claude delivery (requires native authentication and uses the user's CLI account). The Claude check follows the native workspace trust flow; it never selects a billing/model-credit option. No application account or API key is introduced.

Verified locally on macOS: Codex CLI 0.155.1 native startup, multiline send/response, and planning submissions from normal and already-planning sessions (native mode indicator and response checked). Claude Code 2.1.280 recognizes the planning prefix with its native argument hint; delivery reaches its model/usage-credit choice. That account choice was left untouched, so Claude's full response and resulting Plan mode remain unverified. Other operating systems also need live verification. Those checks predate the footer-driven mode switch; reference transcripts were recorded from Codex CLI 0.166 and Claude Code 2.1.319 (`tests/fixtures/`); the footer-driven mode switch has not yet been verified by a live run here. New CLI versions and terminal input modes such as Vim mode may produce Unknown; direct terminal interaction remains available.


## Context menus and file operations

`useContextMenu` renders React Aria menus for pointer, keyboard, and overflow-button entry points. Feature panels delegate keyboard invocation from focused collection rows because React Aria owns their internal key handlers. Opening a menu never invokes view activation. The target outline is separate from active-view and collection selection styling.

`services.contextMenus` accepts typed file, workspace, view, and selection contributions. First-party workspace and file actions register here; commands execute through `services.commands`. Existing view definitions' `tabMenu` actions remain compatible and now appear in every view list. Add feature-specific actions through these seams rather than introducing integration checks into the shell.

File commands use `file.operate` and the `files.operate` preload API through typed preload IPC. Main owns one serialized `FileOperations` instance per window, validates both workspace roots and relative paths, preserves symlinks without traversing them during copies, refuses destination overwrites, and returns per-entry effects/errors. The renderer saves affected dirty editors first and reconciles open file paths only for successful effects. Root and protected-path restrictions also apply to Undo/Redo.

History groups bulk operations, retains 50 entries, and fingerprints affected files/folder contents before reversal. Undoing copies retains their actual bytes for Redo, independent of subsequent changes to the original source. Temporary redo payloads are capped at 256 MiB; oldest entries are evicted, and caches are cleaned on window destruction and next startup. History and the app-local file clipboard are not persisted. New successful file operations clear Redo. Trash invalidates dependent entries and is restored only through the OS Trash.

A `selection` target is text selected in a file tab (its location, text, and 1-based inclusive lines). The file editor shows a "Send to agent" pill after the last selected line, which opens a list of the selection contributions (each may carry an icon and a detail line). The same list opens with ⌘L (Ctrl+L), which selects the cursor's line first when nothing is selected, and from "Send to Agent…" in the editor's context menu. The file view never learns what an agent is: without a selection contribution, neither the pill nor the menu item appears. The agent feature contributes one entry per agent session in the workspace (the last one sent to first) and "New session". Choosing one appends `path:from-to` and the code in a fence to that session's composer draft, opens the session, and focuses the composer after the text. Nothing is sent until the person sends it. The path is relative when the session runs in the folder the file came from, or hasn't chosen one yet; otherwise it is absolute.

Folder search carries a relative directory scope through provider search options, with a local filesystem fallback for folders without a search provider. Terminal views persist an optional working directory and continue to acquire/dispose terminal controllers through the provider registry.

Run `npm run qa:extensions` for the extension and layered-configuration checks: instruction migration into `.dimsum` files, trust, reload and build errors, worktree scoping, the `harness()` condition, send guards, turning an extension off, and scaffolding. It uses the simulated CLI. Run `npm run qa:send-selection` for the simulated-CLI checks of sending selected code to an existing and a new session. Run `npm run qa:context-menus` for the hidden Electron interaction checks against temporary workspaces. It requires no real agent CLI or model calls. Run `npm run qa:extension-packages` for agent providers that come and go and for Settings ▸ Extensions: it adds and removes a simulated provider while one of its sessions runs, from inside the main process (which only a debugger reaches, and the packaged app's fuses turn debuggers off). It then runs `qa-extension-packages-store.mjs`: the sandbox's limits measured inside Electron, every package in `scripts/fixtures/hostile-packages/`, altered and borrowed receipts and copies, and the approval of page extensions. Then comes `qa-extension-packages-agent-cli.mjs`: the question and echo checks on every recorded screen in `tests/fixtures/`, agent CLI packages that must be refused, the Copilot adapter rewritten as a package against every step of `qa:copilot`, and a simulated CLI that asks at the worst moments while its package says "ready" (`scripts/fixtures/pitfall-cli.mjs`). Last, `qa-extension-packages-evidence.mjs` records a simulated CLI (`scripts/fixtures/tidepool-cli.mjs`) from start to finish in the window, reads what was stored, and breaks the package's logic once for each test. No script records a real CLI. `npm run qa:composer` remains the broader simulated-CLI regression suite. Finder/Explorer file-clipboard interoperability, persistent history, and undoing Trash are intentionally outside this release.
