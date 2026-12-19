# Extensions

Extensions add views, panels, file viewers, widgets, commands and their keys, menus, prompt contributions and send checks to DimSum. They are TypeScript folders in `<workspace>/.dimsum/extensions/<name>/` (shared with the repository) or `$DIMSUM_HOME/extensions/<name>/` (the person's own, in every workspace).

Read the full guide before writing one: the file named in `$DIMSUM_GUIDE` (also copied to `<workspace>/.dimsum/AGENTS.md` when an extension is scaffolded there). It covers the SDK, the rules every extension follows and how to check your work.

Quick facts:

- DimSum reloads a workspace extension when you save any of its files. A save that doesn't compile keeps the last working version running.
- After saving, read `.dimsum/extensions/<name>/.status.json`: `status` is `running`, `failed` (with `error` and `stack`), `waiting-for-trust`, `waiting-for-approval` or `disabled`. Don't write that file.
- Workspace extensions run only after the person trusts the workspace in DimSum. If the status is `waiting-for-trust`, ask them to.
- The person's own extensions (`$DIMSUM_HOME/extensions/`) run only as the version the person allowed, so after every save the status is `waiting-for-approval`. Ask them to press **Allow…** in Settings ▸ Extensions, or to turn on **Develop** there while you work on it: saves then run at once until DimSum closes. You can't do either for them.
- A folder in `$DIMSUM_HOME/extensions/` with an `extension.json` is an extension package, a different thing: today only a description of an agent CLI. DimSum checks, records and tests it, the person has it reviewed by other agents, and then allows it. The person starts one with **Add a CLI…** in Settings ▸ AI providers, or **New ▸ Agent CLI** in Settings ▸ Extensions, which makes the folder and opens a session in it: ask them to, instead of making the folder yourself. In such a session, follow `agent-provider.md` (the folder's `AGENTS.md` is a copy).
- To turn an extension off without deleting it, see `settings.md`.
- An extension runs programs only through tasks declared in `.dimsum/tasks.json` (`ctx.tasks`), opens interactive ones only as terminal programs declared there (the person types into them; nothing else can), and development servers only as services declared there (`ctx.services`, or `<ctx.ui.LocalPreview service="dev">`); see `tasks.md`.
- A command registered with a `title` is one the person runs: it is listed in the command palette (⇧⌘P) and can be given a key (`ctx.keybindings.register({ key, command })`, or `keybindings.json`; see `keybindings.md`). It is called with `{ workspaceId }` and what its key binding adds, and the palette asks for the required arguments still missing when `args` can say what they are: build `args` with `commandArgs({ name: { type: "string" }, ... })` from the SDK, which needs no schema library.
- To ask the person for a name or a choice, use `ctx.prompts.input` and `ctx.prompts.pick` instead of building a dialog. Both resolve with `undefined` when dismissed.
- To show files of some kind another way (a table for a CSV, a scene's hierarchy), register a file viewer: `ctx.fileViewers.register({ id, label, patterns, component, default? })`. It is drawn in the file's own tab beside Code, and gets that one file to read, write and follow.
- `ctx.agents.sessions()` lists the workspace's open agent sessions (folder, harness, activity, the CLI's conversation id), for an extension that shows them elsewhere or hands one off through a declared task.
- A command registered with `{ agents: true, args: <Standard Schema> }` can be run by agent sessions in the workspace: `dimsum command call <id> '<json>'` (see `tasks.md`). Its arguments are checked against `args`, and its result goes back as JSON. Treat what an agent sends as untrusted.
- An extension can put a real agent session in its view: `ctx.views.create({ type: "agent", parentViewId })` makes a child view (no tab, same folder) and `<ctx.ui.EmbeddedView viewId>` draws it. The `agent.composer.*` commands fill in its prompt and context chips; `ctx.agents` follows its turns, what each changed, and Undo. The guide's "Agent sessions" describes it. There is no hidden prompt API.
- A page an extension shows talks to it through the page bridge: copy `page-bridge.ts` (in the folder of `$DIMSUM_GUIDE`) into the page's own source. The guide's "Showing a local page" describes it.
- Use only the `ctx` an extension's `activate` receives. `window.workbench` throws inside extensions, and the app's internal commands are refused. The guide lists the public ones.
