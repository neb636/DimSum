# Extensions

Extensions add views, panels, widgets, commands, menus, prompt contributions and send checks to DimSum. They are TypeScript folders in `<workspace>/.dimsum/extensions/<name>/` (shared with the repository) or `$DIMSUM_HOME/extensions/<name>/` (the person's own, in every workspace).

Read the full guide before writing one: the file named in `$DIMSUM_GUIDE` (also copied to `<workspace>/.dimsum/AGENTS.md` when an extension is scaffolded there). It covers the SDK, the rules every extension follows and how to check your work.

Quick facts:

- DimSum reloads an extension when you save any of its files. A save that doesn't compile keeps the last working version running.
- After saving, read `.dimsum/extensions/<name>/.status.json`: `status` is `running`, `failed` (with `error` and `stack`), `waiting-for-trust` or `disabled`. Don't write that file.
- Workspace extensions run only after the person trusts the workspace in DimSum. If the status is `waiting-for-trust`, ask them to.
- To turn an extension off without deleting it, see `settings.md`.
- An extension runs programs only through tasks declared in `.dimsum/tasks.json` (`ctx.tasks`), and development servers only as services declared there (`ctx.services`, or `<ctx.ui.LocalPreview service="dev">`); see `tasks.md`.
- A command registered with `{ agents: true, args: <Standard Schema> }` can be run by agent sessions in the workspace: `dimsum command call <id> '<json>'` (see `tasks.md`). Its arguments are checked against `args`, and its result goes back as JSON. Treat what an agent sends as untrusted.
- An extension can put a real agent session in its view: `ctx.views.create({ type: "agent", parentViewId })` makes a child view (no tab, same folder) and `<ctx.ui.EmbeddedView viewId>` draws it. The `agent.composer.*` commands fill in its prompt and context chips; `ctx.agents` follows its turns, what each changed, and Undo. The guide's "Agent sessions" describes it. There is no hidden prompt API.
- A page an extension shows talks to it through the page bridge: copy `page-bridge.ts` (in the folder of `$DIMSUM_GUIDE`) into the page's own source. The guide's "Showing a local page" describes it.
- Use only the `ctx` an extension's `activate` receives. `window.workbench` throws inside extensions, and the app's internal commands are refused. The guide lists the public ones.
