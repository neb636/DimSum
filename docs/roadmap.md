# Roadmap: from workbench to DimSum

The long-term goal is a starter framework for agentic workspaces in Electron apps. Working name: **DimSum**. It would provide:

- typed registries, events and hooks;
- custom views and extensions;
- the guide, CLI and skills that let agents understand the app and extend it.

It is too early to extract a library. The goal now is to make extraction mechanical when the time comes.

## Where the seams are today

| Seam | Location | Becomes |
| --- | --- | --- |
| Contracts and builders | `src/sdk` (`@dimsum/sdk`). It imports only `react` types and pure `src/shared` modules, and ESLint enforces that. | The published SDK package |
| Host implementation | `src/renderer/core`, `src/renderer/extensions` | The framework's renderer runtime |
| Main-process services | `src/main/config-layers.ts`, `src/main/extensions/` | The framework's main runtime |
| Product features | `src/renderer/features/*`, activated as built-in extensions | The starter app built on the framework |
| On-disk identity | `src/shared/app-identity.ts` | Configuration of the framework |

## Ideas taken from Rex (and what we deliberately do differently)

[Rex](https://www.superlogical.com/rex/docs) informed the design.

What we took:

- **One action surface.** A typed command can be called from the command palette, keys, menus, agents and the `dimsum` CLI. A command that needs arguments declares them once; the palette asks for the ones a caller left out.
- **Rebindable keys with sequences and visible provenance.** Settings shows where each binding comes from, a binding can be removed, and a broken one is reported while the rest still apply.
- **Declared interactive programs.** A terminal program is named and described as data, and opens in a tab from one place.
- **Program status over the terminal.** A program reports `working`, `blocked` or `done` with OSC 7501, the same sequence Rex reads, so a script written for either lights up in both.
- **Questions in the app's own box.** A command asks for text or a choice without bringing its own dialog.
- **Notification-only events plus a few explicit interception points.** Rex lets only key handlers consume input. Here, only send guards can refuse a send.
- **Visible provenance through namespaced ids.** Extensions prefix their ids with their folder name.
- **Keep the last good config when a reload fails.**
- **A guide that ships with the app,** so upgrading refreshes what agents know.
- **Environment variables** that tell an agent where it is (`DIMSUM_HOME`, `DIMSUM_GUIDE`).

What we do differently:

- **TypeScript-first composition with small builder functions, not Lua and config-as-script.**
- **Layering.** Rex has one global `init.lua`. Here, configuration layers: user (`~/.dimsum`), checked-in workspace (`.dimsum/*.json`) and personal workspace (`.dimsum/*.local.json`).
- **Custom UI.** Extensions contribute React views, panels, widgets and file viewers. Rex has no custom UI surface.
- **Workspace keys are limited.** A repository's checked-in bindings wait for workspace trust, run only commands with a title, and can't take the person's editing and window keys. Rex's key handlers are the person's own script and can consume anything.
- **Programs are approved, not just declared.** A terminal program goes through the same per-repository approval and secret handling as a task, and nothing but the person's keyboard reaches its input: there is no "send keys to a tab" API for extensions or agents.
- **No remote transport in core.** Rex connects to its own daemons on other machines. Here sessions are local, and `ctx.agents.sessions()` plus tasks are the seam an integration builds a hand-off on.

## Next steps

1. **Personas in layers.** Move personas from app state to `~/.dimsum/personas.json` and `.dimsum/personas(.local).json`, with the same migration pattern instructions use.
2. **Port the Kaylee Gamepack views into `.dimsum/extensions`.** The game pane, lab, image generator and ship panel. Each needs a host capability added as a narrow, typed seam, not a generic escape hatch:
   - managed long-lived local dev servers: done as services in `tasks.json` (`ctx.services`, `LocalPreview service`), one per worktree;
   - iframe embedding of an origin the extension owns: done as `LocalPreview` with the page bridge (JSON-RPC over a `MessagePort`) and per-origin frame permissions;
   - the agent beside the lab: done as child views (`ctx.views.create({ parentViewId })`, `EmbeddedView`, `Split`), composer commands and context chips, turn events with checkpointed changed files, and Undo;
   - purpose-specific AI through `InternalAiService`, for example the lab's "propose bounded numeric changes". The renderer still never gets a generic run-a-prompt channel;
   - running a fixed command in a named terminal view: done as terminal programs (`"kind": "terminal"` in `tasks.json`).
3. **A `dimsum` CLI**: done for agent sessions (`dimsum task|service|command`, over the session's channel). Still open: a `dimsum` for the person's own terminals, Windows (the channel is a Unix socket), and an MCP front end.
4. **Program status**: done for tasks, terminal programs and plain terminals (OSC 7501, `dimsum task status`). Still open: reading it from agent CLIs that print it, as one more status source beside hooks and screen rules.
5. **Command argument schemas**: done (`options.args`, any Standard Schema or the SDK's `commandArgs`; agents see it as JSON Schema through `dimsum command list`, and the command palette asks for the required ones).
6. **Extraction.** Move `src/sdk` into its own package, publish its types instead of copying them into `.dimsum/.sdk`, and turn the host folders into the framework runtime.
7. **The full rename.** Change the product name, bundle id, userData folder and `WORKBENCH_*` environment variables to DimSum. All on-disk names already come from `app-identity.ts`.
8. **Generated extensions**: planned in [`plans/generated-extensions/`](../plans/generated-extensions/README.md). An agent builds an integration (first an agent CLI, later syntax themes and language services) as a global extension, which must pass recorded tests, an adversarial AI review and the person's approval before it can be turned on.
