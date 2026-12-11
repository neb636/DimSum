# tasks.json and secrets

Tasks are the programs DimSum may run in a workspace: from an extension's buttons, and later from agents. They are declared as data in `tasks.json`, in the usual three layers (see `README.md`): `$DIMSUM_HOME/tasks.json` (the person's own), `<workspace>/.dimsum/tasks.json` (checked in; commit it with the change) and `<workspace>/.dimsum/tasks.local.json` (the person's own for this repository). A later layer replaces a task with the same id.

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
- `cwd`: a folder inside the workspace, relative to it. `secrets`: environment variable names. `confirm`: `{ "reason" }`, asked before every run; add it to anything that spends money or publishes. `before`: task ids run first. `outputs`: globs of files the task writes. `concurrency`: `single` (default), `queue` or `parallel`. `notify`: `when-unseen` (default), `always` or `never`. `label`, `description`. `agents` is reserved.
- Unknown fields make the file invalid, so DimSum reports the file and runs none of its tasks until it is fixed. Keep `"version": 1`.

What happens when a task runs:

- Only in a trusted workspace. The person approves each task's command the first time and again whenever its `command`, `cwd` or `secrets` change, in any layer; editing a task's command means they will be asked again. Say so when you change one.
- The task runs in a terminal in the workspace folder (a worktree's own folder in a worktree), with the login shell's `PATH`. It takes no input. Progress: print `ESC ] 9 ; 4 ; 1 ; <percent> BEL` (`3` for indeterminate, `0` to clear); the terminal title (`ESC ] 2 ; <text> BEL`) is its label.

## Secrets

Secrets (API keys) belong to the repository and are shared by all its worktrees. You can't read or set them, and you never need a value: a task that lists a secret receives it in its environment, and its value is hidden in the output. When a task needs one that isn't set, ask the person to set it in **Settings ▸ Secrets** (typed in, or imported from a `.env` file). Never put a secret in `tasks.json`, a script or a commit.
