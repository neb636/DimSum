# tasks.json and secrets

Tasks are the programs DimSum may run in a workspace: from an extension's buttons, and from agent sessions with the `dimsum` command (see [Running tasks yourself](#running-tasks-yourself-the-dimsum-command)). They are declared as data in `tasks.json`, in the usual three layers (see `README.md`): `$DIMSUM_HOME/tasks.json` (the person's own), `<workspace>/.dimsum/tasks.json` (checked in; commit it with the change) and `<workspace>/.dimsum/tasks.local.json` (the person's own for this repository). A later layer replaces a task with the same id.

```json
{
  "version": 1,
  "tasks": {
    "voice.record": {
      "label": "Record voice lines",
      "command": ["node", "scripts/generate-voice.mjs", "--only=${place}"],
      "args": { "place": { "type": "string", "pattern": "[a-z-]+" } },
      "secrets": ["OPENAI_API_KEY"],
      "confirm": { "reason": "Spends money (OpenAI)." },
      "before": ["voice.lines"],
      "outputs": ["public/audio/**/*.mp3"],
      "concurrency": "single"
    },
    "voice.lines": { "command": ["node", "scripts/world-voice-lines.mjs"] }
  }
}
```

- Task ids: letters, digits, `.`, `-`, `_`, up to 64 characters.
- `command` is an argv array, never a shell line: no pipes, `&&`, globbing or `$VAR`. Wrap anything more complex in a script in the repository and run that. `${name}` fills in a declared argument; a list argument must be a whole token; a token naming an optional argument that wasn't given is dropped. The program (first token) can't come from an argument.
- `args`: `{ "type": "string" | "number" | "integer" | "boolean" | "array", ... }` with `pattern` (matches the whole value), `enum`, `minLength`, `maxLength`, `minimum`, `maximum`, `items` (for arrays: a string spec), `minItems`, `maxItems`, `default`, `optional`, `description`. Arguments without `default` or `optional: true` are required. `port` and `host` are reserved.
- `cwd`: a folder inside the workspace, relative to it. `secrets`: environment variable names. `confirm`: `{ "reason" }`, asked before every run; add it to anything that spends money or publishes. `before`: task ids run first. `outputs`: globs of files the task writes. `inputs`: globs of files the task runs besides those its command names, such as the modules a script imports or `package.json` for `npm run` (see below). `agents: true`: agent sessions may run it with `dimsum`. `concurrency`: `single` (default), `queue` or `parallel`. `notify`: `when-unseen` (default: tells the person when a run they started ends unseen, never about an agent's run), `always` (agents' runs too) or `never`. `label`, `description`.
- Unknown fields make the file invalid, so DimSum reports the file and runs none of its tasks until it is fixed. Keep `"version": 1`.

## Services

A development server is a **service**: `"kind": "service"`. DimSum picks a free port for each workspace folder (every worktree gets its own) and starts it when a view shows it, so never hard-code a port.

```json
{ "version": 1, "tasks": {
  "dev": {
    "kind": "service", "label": "Game dev server",
    "command": ["npm", "run", "dev", "--", "--port", "${port}", "--strictPort", "--host", "${host}"],
    "ready": { "http": "/" },
    "lan": true
  }
} }
```

- `command` must use `${port}`; pass `${host}` as the address to listen on (`127.0.0.1`, or `0.0.0.0` while the person shares it on the network). Only services get these two.
- `ready`: `{ "http": "/path" }` (any HTTP answer) or `{ "output": "<regex>" }` (a line of output); by default, when the port takes connections. `url`: where it is opened, `http://127.0.0.1:${port}/` by default, on `127.0.0.1` or `localhost` only. `lan: true` lets the person share it on the local network (they are asked first).
- `label`, `description`, `cwd`, `secrets`, `confirm` and `before` work as for tasks; `args`, `outputs`, `concurrency` and `notify` are refused. A service is approved like a task, can't be run as a task, and can't be another task's `before`.
- It runs while something shows it and stops about 30 seconds after; an extension shows it with `<ctx.ui.LocalPreview service="dev" path="/" />` or holds it with `ctx.services`.

## Terminal programs

A program the person types into (a REPL, a database shell, a serial console, a TUI) is a **terminal program**: `"kind": "terminal"`. It opens in a tab whose keyboard goes to the program, from the new-view (+) menu's **Programs**, **Run Task…** in the command palette, a key (`keybindings.md`) or an extension.

```json
{ "version": 1, "tasks": {
  "repl": { "kind": "terminal", "label": "Python (project env)", "command": ["uv", "run", "python"] },
  "console": {
    "kind": "terminal", "label": "Device console",
    "command": ["python3", "-m", "serial.tools.miniterm", "${device}", "115200"],
    "args": { "device": { "type": "string", "default": "/dev/tty.usbmodem101" } }
  }
} }
```

- It is declared, approved and given secrets like a task. `outputs` and `agents` are refused, and `notify` defaults to `never`.
- Only the person types into it. You can't open one or send it input: `dimsum task run` refuses a terminal program. If you need what it does, ask for a task that takes arguments instead.
- Closing its tab ends it. Use it for a program that needs the person at the keyboard, and a plain task for everything else.

What happens when a task runs:

- Only in a trusted workspace. The person approves each task's command the first time and again whenever its `command`, `cwd`, `secrets` or `agents` change, in any layer; editing a task's command means they will be asked again. Say so when you change one.
- A task that gets secrets is approved together with the contents of the files it runs: each token of its command that names a file in the workspace (`scripts/voice.mjs`, `--config=voice.json`) and every file its `inputs` match. Editing one of those files asks the person again before the next run, showing which file changed. Without `inputs`, only the files the command names are covered: `npm run voice` covers none, and a script's imports aren't covered. So give a task with secrets `inputs` for the rest (`"inputs": ["scripts/voice/**", "package.json"]`).
- The task runs in a terminal in the workspace folder (a worktree's own folder in a worktree), with the login shell's `PATH` plus `dimsum`. It takes no input. Progress: `dimsum task progress 3/10 "Encoding"` (or `40%`, `done`, `error`, or just a label), or print `ESC ] 9 ; 4 ; 1 ; <percent> BEL` yourself (`3` for indeterminate, `0` to clear); the terminal title (`ESC ] 2 ; <text> BEL`) is its label.
- A script can also say what it is doing in words, and its tab shows it: `dimsum task status working "Baking lightmaps"`, `dimsum task status blocked "Plug in the board, then press Enter"` (the person is notified when they aren't looking), `dimsum task status done "Baked 12 scenes"`; also `error`, `idle` and `clear`. Without `dimsum`, print `ESC ] 7501 ; state=<state> : msg=<base64 text> ESC \` (optional `kind=permission|question|auth` for `blocked`, `progress=0..100`). A plain Terminal tab shows the same reports. Use `blocked` only in a terminal program, since a task takes no input.

## Running tasks yourself: the `dimsum` command

In a session DimSum started (macOS and Linux), `dimsum` is on your `PATH`. It acts only in this session's workspace folder, and only on what the workspace offers to agents: tasks and services with `"agents": true`, and commands extensions register for agents. Don't add `"agents": true` to a task yourself to get round that; ask the person (they are asked to allow it anyway).

Use it for what your own shell can't do:

- the workspace's dev server (`dimsum service start`), so you share the one DimSum runs instead of starting another;
- a task that needs a stored secret;
- a command an extension offers you;
- any task the person asks you to run.

Run everything else directly, as you would anywhere: lint, type checks, tests, builds and a repository's verify script (`npm run verify`), even when a declared task wraps the same command. A task being listed doesn't mean you should prefer it.

```sh
dimsum task list                    # the tasks you may run; --json for details
dimsum task describe voice.record   # its arguments as JSON Schema, secrets, and whether it asks every time
dimsum task run voice.record --place thailand   # prints its output, exits with its exit status
dimsum task run voice.record --args '{"place":"thailand"}' --no-wait   # prints the run id at once
dimsum task wait <run-id>           # follow a run you started; also: cancel <run-id>, log <run-id>
dimsum service start dev            # starts this folder's dev server (or holds the running one), prints its URL
dimsum service url dev              # the URL of a running service; service stop dev lets it go
dimsum command list                 # commands extensions offer to agents, with their arguments
dimsum command call lab.saveKnobs '{"jump": 3}'   # prints the JSON result
```

- `task run` waits until the run ends and prints what it prints (without colours when piped), then the files it changed. The exit status is the task's own; 1 when it was refused, cancelled or couldn't start; 2 for a mistake in how `dimsum` was called. Errors go to standard error.
- Arguments: `--name value` or `--name=value`, a bare `--flag` for a boolean, repeat `--name` for a list, or `--args '<json>'`. `--json` prints the run's record instead of its output.
- The person may be asked to allow the run (a new or changed task, or one with `confirm`). `dimsum` waits and says so; if they decline, it fails with "Not allowed to run". Don't retry a declined run in a loop.
- Stopping `dimsum` (Ctrl+C, a tool's time limit) cancels the run it started. For a long task, use `--no-wait` and `dimsum task wait`.
- A service you start keeps running while you hold it, until `dimsum service stop` or your session ends. Use its URL (`dimsum service url dev`) to open the worktree's own server, for example with a browser automation tool.
- You never see a secret's value: tasks get them, and their output shows `••••NAME` instead.

## Working on an extension package

`dimsum extension` works only in a session whose own folder is `$DIMSUM_HOME/extensions/<name>` with an `extension.json`. `agent-provider.md` is the guide for building one.

```sh
dimsum extension status             # where this version stands; --json
dimsum extension check              # the checks, and the tests on everything recorded; exits 1 with findings
dimsum extension record ready menu  # asks the person to let DimSum record the program; waits for the end
dimsum extension screens            # what is recorded; add a name (working.ready, working@12) to see one screen
dimsum extension try menu           # what your logic answers for a screen, and whether DimSum would send
some-command | dimsum extension try --stdin --cursor 5:2   # the same for a screen of your own
dimsum extension ready              # says that this version is ready for its review
```

- The person allows each recording, answers the program in its terminal and says what its screens show. You can't make, change or label a recording, and neither can a file you write: edited ones don't count.
- Scenes that send prompts (`working`, `interrupted`, `permission`, `resumed`) may cost the person something. Ask for them once, and say why.
- Names, paths, addresses and likely secrets are replaced by text of the same length, such as `/home/xxxxx`. Don't write rules for those.
- The person starts the review, in **Settings ▸ Extensions**. If it fails, `status` and `.status.json` say why, and that version stays failed: fix the cause, then say `ready` again. If a finding is wrong, say why under `## Answers` in `NOTES.md`, with the recorded screen that shows it. Write to the reviewers nowhere else.
- A finding called `attack-…` is a changed screen on which your logic said that a prompt may be sent. Look at it with `screens attack-…` and `try attack-…`. Every later version is tested on it. If the program can't draw that screen, name it under `## Answers` and say why; the next review decides.
- Stopping `dimsum` doesn't stop a recording: the person does that in DimSum.

## Secrets

Secrets (API keys) belong to the repository and are shared by all its worktrees. You can't read or set them, and you never need a value: a task that lists a secret receives it in its environment, and its value is hidden in the output. When a task needs one that isn't set, ask the person to set it in **Settings ▸ Secrets** (typed in, or imported from a `.env` file). Never put a secret in `tasks.json`, a script or a commit.
