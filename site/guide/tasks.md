# Tasks and secrets

A **task** is a program a workspace declares that DimSum may run for you: a script that records audio, renders a video, or runs the checks. You run one with **Run Task…**, workspace extensions put tasks behind their buttons, and agents can run the ones marked for them; the task runs in its own terminal, with live output and progress, and you can cancel it. Tasks are declared in [`tasks.json`](/configure/config-files#tasksjson); extension authors read [Tasks and secrets](/extend/sdk#tasks-and-secrets) in the SDK guide.

## A first task

Declare tasks in `.dimsum/tasks.json` at the root of the workspace. This one runs the test suite, and lets agents run it too:

```json
{
  "version": 1,
  "tasks": {
    "test": {
      "label": "Run tests",
      "command": ["npm", "test"],
      "agents": true
    }
  }
}
```

Save the file and **Run Task…** offers **Run tests**. The first time you run it, DimSum asks you to allow the command (and to [trust the workspace](/guide/trust), if you haven't). The command is a list, never run through a shell, so arguments can't be used to slip in another command. Every field is in [`tasks.json`](/configure/config-files#tasksjson).

## Running a task

Choose **Tasks: Run Task…** in the [command palette](/guide/command-palette) and pick the task. If it declares arguments, DimSum asks for each one, with the default first. To run a task with one key, bind the key to `tasks.run` with the task's id and arguments in [`keybindings.json`](/configure/config-files#keybindingsjson).

However a task is started, DimSum checks it first:

- The workspace must be [trusted](/guide/trust).
- The first time a task runs, DimSum shows you the exact command, the folder it runs in, the names of the secrets it gets and which `tasks.json` it comes from, and asks you to allow it. It asks again only when the task's command, folder or secrets change, or it is newly offered to agents, for example after a pull or an agent's edit, and shows what the command was before.
- For a task that gets secrets, allowing it also covers what the scripts it runs contain: the files its command names, and those its `inputs` list. If one of them changes, for example because an agent rewrote it, DimSum asks again and names the file, so an edited script never gets your keys without you knowing. Look at the change before you allow it. Your answer is remembered for the repository and all its worktrees. This holds for your own files too (`~/.dimsum/tasks.json` and `.dimsum/tasks.local.json`), since an agent can edit those as easily as the checked-in one.
- A task marked with a reason, such as one that spends money, asks every time it runs, with that reason.

These questions are system dialogs. Extensions, pages and agents can't answer them for you.

![A task run in its own tab, with its progress and output](/screenshots/task-run.png)

A run shows in its own tab: the command, a progress bar when the task reports one, its output with colours, and the files it changed. **Cancel** stops it (it gets Ctrl+C first, then everything it started is ended); **Run again** starts it once more with the same arguments; the file button opens its full log. Runs carry on while you switch tabs, close the run's tab, or reload the window, and DimSum shows a notification when one you asked for finishes while you weren't watching. Quitting DimSum stops every run.

Each worktree runs tasks in its own folder, so two worktrees of the same repository can each run one at the same time.

## Terminal programs

Some programs are for typing into: a REPL, a database shell, a device's serial console, a game engine's command line. Declare one in [`tasks.json`](/configure/config-files#tasksjson) with `"kind": "terminal"` and it opens in a tab of its own, with the keyboard going to the program.

![The new-view menu listing a workspace's terminal program](/screenshots/terminal-programs-menu.png)

- Open it from the **+** menu, where the workspace's programs are listed under **Programs**, or with **Run Task…**. Extensions can open one too.
- DimSum asks before a new or changed program opens, as for a task, and it gets the [secrets](#secrets) it lists the same way.
- **End** stops it. When it exits by itself, the tab stays with what it printed, and **Start again** starts it once more.
- A program belongs to its tab: closing the tab ends it, after asking. Quitting DimSum ends it too.

![A terminal program asking a question, with its status on the tab](/screenshots/terminal-program.png)

Only you type into a terminal program. Agents can't open one or send it keys, and neither can a page an extension shows. Unlike a plain **Terminal** tab, it runs exactly the declared command, so everyone who works in the repository opens the same tool the same way.

## What a program says it is doing

A program can tell DimSum what it is doing, and its tab shows it: a spinner and a few words while it works, an orange dot when it waits for you, and what it finished with. When a task or program starts waiting for you while you are looking elsewhere, DimSum shows a notification with **Show**.

In a task's own script, use the `dimsum` command DimSum puts on its `PATH`:

```sh
dimsum task status working "Baking lightmaps"
dimsum task status blocked "Plug in the board, then press Enter"
dimsum task status done "Baked 12 scenes"
```

The states are `working`, `blocked`, `done`, `error`, `idle` and `clear`. `dimsum task progress 3/10` (or `40%`) moves the tab's progress bar.

Any program can report the same way without `dimsum`, in a task, a terminal program or a plain Terminal tab, by printing the escape sequence other terminals and agent CLIs use for this (OSC 7501):

```sh
printf '\033]7501;state=blocked:kind=question:msg=%s\033\\' "$(printf 'Flash the board?' | base64)"
```

| Field | Meaning |
| --- | --- |
| `state` | `working`, `blocked`, `done`, `error` or `idle`; `clear` removes the status. |
| `kind` | For `blocked`: `permission`, `question` or `auth`. |
| `progress` | 0 to 100. |
| `msg` | A few words, as base64 of UTF-8 text. Up to 200 characters, on one line. |

DimSum treats what a program prints as untrusted: a status is only ever shown as a label. `working`, `blocked` and `idle` go away when the program exits; `done` and `error` stay on the tab.

## Agents run tasks

A task marked `"agents": true` in `tasks.json` can be run by an agent in a session DimSum started (on macOS and Linux). The agent uses the `dimsum` command DimSum puts on its `PATH`: `dimsum task list` shows what it may run, and `dimsum task run <task>` runs one and gives the agent its output and exit status. The agent's own CLI asks you before it runs the command, as for any shell command, and DimSum's own questions above still apply: a new or changed task, or one with a reason, asks you first, and the agent waits for your answer. The question says it was asked by an agent session.

What an agent can reach this way:

- only its own workspace folder (a worktree's agent runs that worktree's tasks);
- only tasks and services marked `"agents": true`, and commands an extension offers to agents. It can't open a [terminal program](#terminal-programs);
- runs it started: it can wait for them, read their output and cancel them. Stopping the agent's command cancels its run.

It never sees a secret's value. An agent can also start a service (`dimsum service start dev`) to get the address of its worktree's own dev server, for example to test the page; it stops once nothing uses it.

DimSum tells agents to run ordinary checks such as lint, tests and builds in their own shell, and to use `dimsum` for what the shell can't do: the dev server, tasks that need a secret, and commands from extensions.

DimSum doesn't notify you when a run an agent started ends, since the agent follows it itself. To hear about a task's agent runs too, set [`"notify": "always"`](/configure/config-files#tasksjson) on it.

## Services

A **service** is a development server a workspace declares in [`tasks.json`](/configure/config-files#tasksjson), such as a game's `npm run dev`. You don't start it yourself: when an extension's view shows it, DimSum picks a free port, starts it (asking you first, as for a task), shows **Starting…** and then the page. Each worktree runs its own on its own port, so you can have several open side by side. If it fails, the view says why, with **Show output** and **Start again**.

A service keeps running while a view shows it, and through a window reload. About 30 seconds after the last view showing it closes, it stops. Quitting DimSum stops it too.

Its output tab (**Show output**) shows its address and **Restart**. If the service allows it, **Share on network…** makes it reachable from your phone or tablet: DimSum asks first, restarts it to listen on your local network, and shows the address with a QR code to scan. Anyone on the same network can open it while it is shared. **Stop sharing on network** puts it back on your computer only.

## Secrets

Many scripts need API keys. Rather than keep them in a `.env` file in every worktree, set them once per repository in **Settings ▸ Secrets**:

![Settings ▸ Secrets, listing the secrets the workspace's tasks use and whether each is set](/screenshots/secrets.png)

- The section lists the secret names the workspace's tasks use, whether each is set, and which tasks use it.
- **Set** (the pencil) opens a masked field. **Add secret** stores one under a name you choose.
- **Import from .env…** reads a `.env` file you pick and stores the values of the names the tasks use. Nothing else in the file is kept. As in the `dotenv` package, `#` starts a comment unless the value is in quotes, so quote a value that contains one.
- Delete a secret with the bin.

Secrets are shared by the repository's own checkout and all its worktrees. They are encrypted with your system's key store (the macOS Keychain) and can't be shown again, only replaced. A task gets only the secrets it lists, as environment variables, and their values are replaced with `••••NAME` in its output and log. Extensions and agents never see a value. A task that needs a secret that isn't set stops before it starts and says which one is missing.
