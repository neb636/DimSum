# Configuration files

DimSum keeps shared configuration in plain JSON files, so a team can check them in and review them like code.

## Three layers

Each configuration file can exist in three places:

| Layer | Path | Use it for |
| --- | --- | --- |
| Yours | `~/.dimsum/<name>.json` | Your own settings, in every workspace. |
| Workspace | `<workspace>/.dimsum/<name>.json` | Settings for everyone in the repository. Check this file in. |
| Local | `<workspace>/.dimsum/<name>.local.json` | Your own settings for one workspace. Never commit this file. |

The first time DimSum writes a local file, it makes sure `.dimsum/.gitignore` keeps `*.local.json` files out of Git. It does the same for the `.status.json` files that extensions write about themselves, and for `.sdk/`, the SDK types copied from your version of DimSum. If you already have that `.gitignore`, the missing rules are added to it.

Workspace files must be ordinary files inside the workspace. If `.dimsum`, or anything inside it, is a symbolic link, DimSum won't read from it or write to it.

There are four layered configuration files: `instructions`, `settings`, `tasks` and `keybindings`. A fifth, `quick-commands.json`, is yours alone and lives only in `~/.dimsum/`. The extensions folders `~/.dimsum/extensions/` and `<workspace>/.dimsum/extensions/` follow the same split. See [Extensions](/extend/).

DimSum watches these files. Edits you make in an editor, or that come in with `git pull`, show up straight away. A file that isn't valid JSON, or doesn't match the format, is reported in the app and isn't used until it is fixed.

Each file can be up to 2 MB. If a save from the app would make a file larger than that, DimSum refuses the save and keeps the existing file as it was.

## instructions.json

The [instructions](/guide/personas-instructions#instructions) the composer offers.

```json
{
  "version": 1,
  "instructions": [
    {
      "kind": "toggle",
      "id": "run-tests",
      "label": "Run tests",
      "category": "Verification",
      "defaultOn": true,
      "text": "Run the test suite before you finish and report the result."
    },
    {
      "kind": "select",
      "id": "review-depth",
      "label": "Review depth",
      "display": "segmented",
      "defaultChoice": "normal",
      "choices": [
        { "id": "normal", "label": "Normal", "text": "" },
        { "id": "deep", "label": "Deep", "text": "Review every changed line and list each risk you find." }
      ]
    }
  ]
}
```

Every option has these fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `kind` | yes | `toggle`, `select`, `multiSelect` or `text`. |
| `id` | yes | A unique id. A workspace option with the same id as one of yours replaces yours in that workspace. |
| `label` | yes | What the menu shows. |
| `description` | no | Help text under the label. |
| `category` | no | Groups options in the menu. |
| `display` | no | `list`, `segmented` or `dropdown`, for choices. |
| `placement` | no | `prepend` puts text before your draft. The default, `append`, puts it after. |
| `resetAfterSend` | no | Turn the option back to its default after each send. |
| `when` | no | Show the option only when a condition holds. See below. |

Each kind adds its own fields:

| Kind | Fields |
| --- | --- |
| `toggle` | `defaultOn` (boolean), `text` |
| `select` | `defaultChoice` (a choice id), `choices` |
| `multiSelect` | `defaultChoices` (choice ids), `choices` |
| `text` | `placeholder`, `defaultValue`, `maxLength` (1–10,000), `template`, in which `{{value}}` is replaced with what was typed |

A choice is `{ "id", "label", "text", "description"? }`. Its `text` is what it adds to the prompt.

### Conditions

`when` takes one condition:

| Condition | True when |
| --- | --- |
| `{ "kind": "isOn", "option": "<id>" }` | That toggle is on. |
| `{ "kind": "isChoice", "option": "<id>", "choice": "<choice id>" }` | That option has that choice selected. |
| `{ "kind": "harness", "harness": "claude.cli" }` | The session runs that harness (`claude.cli`, `codex.cli`, `copilot.cli` or `opencode.cli`). |
| `{ "kind": "all", "conditions": [ ... ] }` | Every condition holds. |
| `{ "kind": "any", "conditions": [ ... ] }` | At least one holds. |
| `{ "kind": "not", "condition": { ... } }` | The condition doesn't hold. |

Older versions of DimSum kept your own instructions in the app's profile, and DimSum moves them into these files when it starts. If a file can't take them yet, for example because it is invalid or its folder is read-only, they stay in your profile and still show in the composer. DimSum tries again on the next start.

Older versions also kept shared instructions in `.workbench/instructions.json`. That file is still read until `.dimsum/instructions.json` exists.

## settings.json

Small switches that layer the same way.

```json
{
  "version": 1,
  "extensions": {
    "disabled": ["workspace:level-editor", "user:my-panel"]
  }
}
```

`extensions.disabled` lists extensions to turn off, by id: `user:<folder name>` for yours and `workspace:<folder name>` for a workspace's. A layer can only add to the list, never take an entry away.

- A **workspace extension** can be turned off in any of the three files. Use the local file to turn it off just for yourself.
- **Your own extension** (`user:<name>`) runs in every workspace, so only `~/.dimsum/settings.json` turns it off. Listing it in a workspace's file has no effect.

The Extensions panel and **Settings ▸ Extensions** write the right file for you.

## tasks.json

The [tasks](/guide/tasks) a workspace's extensions, and agents with `"agents": true`, may run. A task in a later layer replaces one with the same id. DimSum runs a task only in a trusted workspace, and asks you to allow each new or changed task, whichever file it is in. For a task that gets secrets, that covers the scripts it runs: list what its command doesn't name in `inputs`.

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
      "inputs": ["scripts/voice/**"],
      "outputs": ["public/audio/**/*.mp3"],
      "agents": true
    }
  }
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `command` | yes | The program and its arguments as a list, never run through a shell. `${name}` fills in an argument. |
| `label`, `description` | no | What you see. The label defaults to the task's id. |
| `args` | no | Each argument's type and limits: `string` (with `pattern`, `enum`, lengths), `number`, `integer`, `boolean` or `array` of strings, plus `default`, `optional` and `description`. |
| `cwd` | no | A folder inside the workspace to run in. |
| `secrets` | no | Names of [secrets](/guide/tasks#secrets) the task gets as environment variables. |
| `confirm` | no | `{ "reason": "…" }`: ask before every run, with this reason. |
| `before` | no | Ids of tasks to run first. |
| `outputs` | no | Globs of the files the task writes; a finished run lists the ones it changed. |
| `concurrency` | no | `single` (the default), `queue` or `parallel`. |
| `notify` | no | `when-unseen` (the default: when a run ends while you aren't watching it, except runs an agent started), `always` (agents' runs too) or `never`. |
| `kind` | no | `task` (the default), `service` (a development server) or `terminal` (a program you type into); see below. |

A development server is declared as a **service**. DimSum picks its port, starts it when an extension shows it and stops it when nothing does:

```json
{
  "version": 1,
  "tasks": {
    "dev": {
      "kind": "service",
      "command": ["npm", "run", "dev", "--", "--port", "${port}", "--host", "${host}"],
      "ready": { "http": "/" },
      "lan": true
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `command` | Must use `${port}`, the port DimSum picked. `${host}` is the address to listen on. |
| `ready` | `{ "http": "/path" }` (any answer there) or `{ "output": "<pattern>" }` (a line of its output); without it, when the port takes connections. |
| `url` | Where it is opened, `http://127.0.0.1:${port}/` by default. |
| `lan` | `true` lets you share it on your local network, to try it on a phone or a tablet. |

A service takes no `args`, `outputs`, `concurrency` or `notify`.

A program you type into is declared as a **terminal program**: a REPL, a device console, a database shell, a game engine's command line. It opens in a tab from the **+** menu or **Run Task…**, and the keyboard goes to it:

```json
{
  "version": 1,
  "tasks": {
    "console": {
      "kind": "terminal",
      "label": "Device console",
      "command": ["python3", "-m", "serial.tools.miniterm", "${device}", "115200"],
      "args": { "device": { "type": "string", "default": "/dev/tty.usbmodem101" } }
    }
  }
}
```

It takes `label`, `description`, `args`, `cwd`, `secrets`, `confirm`, `before`, `inputs` and `concurrency` as a task does, and is allowed the same way. It takes no `agents` (only you open and type into one) and no `outputs`. See [Terminal programs](/guide/tasks#terminal-programs).

A field DimSum doesn't know makes the file invalid, so a misspelled `confirm` can't be silently ignored. The full format is in the [SDK guide](/extend/sdk#tasks-and-secrets).

## keybindings.json

The keys that run [commands](/guide/command-palette). Each layer adds to the defaults, replaces a key, or takes one away. **Settings ▸ Keyboard shortcuts** writes your own file for you.

```json
{
  "version": 1,
  "bindings": [
    { "key": "mod+shift+t", "command": "view.newTerminal" },
    { "key": "mod+k mod+b", "command": "tasks.run", "args": { "taskId": "build", "args": { "target": "release" } } },
    { "key": "mod+p", "command": null }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `key` | yes | Modifiers and one key joined by `+`, or a sequence of up to four keys separated by spaces. |
| `command` | yes | The id of a command the palette lists (Settings ▸ Keyboard shortcuts shows each id), or `null` to take the key away from whatever had it. |
| `args` | no | Passed to the command, so it needn't ask: `tasks.run` takes `taskId` and the task's `args`. |

Writing a key:

- Modifiers are `ctrl`, `alt` (or `option`), `shift` and `cmd`. `mod` is ⌘ on macOS and Ctrl on Windows and Linux, so one file works on both.
- Keys are letters, digits, `f1` to `f24`, `enter`, `escape`, `space`, `tab`, `backspace`, `delete`, `insert`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown` and the punctuation keys ``- = [ ] \ ; ' , . / ` ``. Write the plus key as `=` with `shift`.
- The first key needs `ctrl`, `alt` or `cmd`, or to be a function key, so a binding can't take over plain typing. The later keys of a sequence may be plain: `mod+k b`.
- Letters follow your keyboard layout. Digits and punctuation, and any key pressed with `alt`, are the key at that place on a US keyboard.

How the layers combine:

- Defaults come first, then your `~/.dimsum/keybindings.json`, then the workspace's file, then its `.local` file. A later binding of a key replaces an earlier one.
- A key is either a binding or the start of a sequence, never both: the later one wins, and the other is dropped.
- The workspace's two files apply only in a [trusted workspace](/guide/trust).
- The checked-in workspace file can't bind ⌘ or Ctrl with `C`, `V`, `X`, `A`, `Z`, `Q`, `W`, `H`, `M` or `D` (with or without Shift). Those stay yours; bind them in your own file if you want to.
- A key only runs commands the palette lists. A binding to anything else does nothing.

A binding that can't be used (a key DimSum can't read, or one a workspace may not take) is skipped and listed in **Settings ▸ Keyboard shortcuts** with the reason; the rest of the file still applies. The file can hold up to 500 bindings.

## quick-commands.json

Your [quick commands](/guide/quick-commands), which the menu bar item runs. This file has one layer: `~/.dimsum/quick-commands.json`. A workspace can't add quick commands, so opening a repository never puts a command in your menu bar.

```json
{
  "version": 1,
  "commands": [
    { "id": "run-app", "kind": "shell", "label": "Run app", "command": "npm run app", "cwd": "~/projects/app" },
    { "id": "screenshots", "kind": "clear-folder", "label": "Clear screenshots", "folder": "~/Pictures/Screenshots" }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | A unique id. |
| `kind` | yes | `shell` or `clear-folder`. |
| `label` | no | What the menu shows, up to 80 characters. |
| `command` | for `shell` | Run by your login shell, up to 4,000 characters. |
| `cwd` | no, for `shell` | The working folder: an absolute path or one starting with `~/`. Your home folder when absent. |
| `folder` | for `clear-folder` | The folder whose contents move to the Trash: an absolute path or one starting with `~/`. |

The file can hold up to 50 commands and be up to 256 KB. If it isn't valid, the menu shows none and Settings says what is wrong, without saving over it.

## Other data

Your workspaces, open views, layout, drafts and personas aren't configuration. They are stored in your DimSum profile. See [Data and privacy](/reference/privacy).
