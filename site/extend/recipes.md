# Make it yours

DimSum comes set up for writing software with coding agents. Underneath, it is a small set of building blocks, and the same blocks fit other work: a game in Unity, a data project, a circuit board. This page shows how they combine. Each recipe is a starting point to copy and change, and an agent can write any of it for you: ask it to read the [SDK guide](/extend/sdk) first.

## The building blocks

| Block | What it gives you | Where it lives |
| --- | --- | --- |
| [Commands](/guide/command-palette) | Anything you can run by name, from the palette or a key. | An extension, or built in. |
| [Keys](/guide/command-palette#keys) | A key or a sequence of keys for any command, with its arguments. | [`keybindings.json`](/configure/config-files#keybindingsjson) |
| [Tasks](/guide/tasks) | A script run with your approval, its secrets, live progress and the files it changed. | [`tasks.json`](/configure/config-files#tasksjson) |
| [Terminal programs](/guide/tasks#terminal-programs) | An interactive program in a tab you type into. | `tasks.json` |
| [Services](/guide/tasks#services) | A development server, one per worktree, shown inside a view. | `tasks.json` |
| [Instructions and personas](/guide/personas-instructions) | What your agents are told, as switches in the composer. | [`instructions.json`](/configure/config-files#instructionsjson) |
| [Extensions](/extend/) | Views, panels, file viewers, questions, composer menus, send checks. | `.dimsum/extensions/` |

The first six are plain JSON. A workspace can go a long way before anyone writes an extension, and everything checked into `.dimsum/` reaches the whole team with the next pull.

Two rules hold for every recipe, and they are what make sharing a setup safe:

- **Programs are declared, not started by code.** An extension, a page or an agent can only ask for a task that `tasks.json` declares, and you approve each new or changed command. See [Tasks and secrets](/guide/tasks).
- **Keys stay out of reach.** A task gets the secrets it lists; extensions and agents never see a value.

## A Unity project

The goal: run tests and builds without leaving the workbench, let the agent check its own work, and see a scene as a hierarchy instead of YAML.

Declare what the project runs in `.dimsum/tasks.json`:

```json
{
  "version": 1,
  "tasks": {
    "unity.test": {
      "label": "Run play mode tests",
      "command": ["sh", "tools/unity.sh", "-runTests", "-testPlatform", "PlayMode", "-batchmode"],
      "inputs": ["tools/unity.sh"],
      "agents": true
    },
    "unity.build": {
      "label": "Build player",
      "command": ["sh", "tools/unity.sh", "-batchmode", "-quit", "-executeMethod", "Build.Run", "-buildTarget", "${target}"],
      "args": { "target": { "type": "string", "enum": ["StandaloneOSX", "iOS", "Android"], "default": "StandaloneOSX" } },
      "outputs": ["Builds/**"],
      "concurrency": "single"
    },
    "device.log": { "kind": "terminal", "label": "Device log", "command": ["adb", "logcat", "-s", "Unity"] }
  }
}
```

- `unity.test` is marked `"agents": true`, so an agent runs the tests itself with `dimsum task run unity.test` and reads the result.
- `unity.build` asks which target when you run it from **Run Task…**, and its tab lists what landed in `Builds/`.
- `tools/unity.sh` is your own wrapper that finds the editor. Have it say what it is doing with `dimsum task status working "Importing assets"`, and the tab shows it.

Give the common ones keys in `.dimsum/keybindings.json`:

```json
{
  "version": 1,
  "bindings": [
    { "key": "mod+k mod+t", "command": "tasks.run", "args": { "taskId": "unity.test" } },
    { "key": "mod+k mod+b", "command": "tasks.run", "args": { "taskId": "unity.build", "args": { "target": "iOS" } } },
    { "key": "mod+k mod+l", "command": "tasks.run", "args": { "taskId": "device.log" } }
  ]
}
```

Tell agents the project's rules in `.dimsum/instructions.json`, for example a toggle that is on by default: "Never edit `.meta` files by hand, and don't change a scene's YAML when a prefab can be changed instead."

Then add an extension for what JSON can't do. This one shows `.unity` scenes as a list of their objects, beside the YAML:

```tsx
// .dimsum/extensions/unity/index.tsx
import { useEffect, useState } from "react";
import { defineExtension, type FileViewerProps } from "@dimsum/sdk";

function Scene({ file }: FileViewerProps) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    const load = () => void file.read().then(({ content }) => setNames([...content.matchAll(/^  m_Name: (.+)$/gm)].map((match) => match[1]!)));
    load();
    return file.onChange(load);
  }, [file]);
  return <ul style={{ padding: 24, lineHeight: 1.8 }}>{names.map((name, index) => <li key={index}>{name}</li>)}</ul>;
}

export default defineExtension({
  name: "Unity",
  activate(ctx) {
    ctx.fileViewers.register({ id: "unity.scene", label: "Scene", patterns: ["**/*.unity", "**/*.prefab"], component: Scene, default: true });
  },
});
```

From here, a view can show the game's WebGL build through a [service](/guide/tasks#services) with an [agent session beside it](/extend/sdk#agent-sessions), so you can point at what is wrong and the agent sees the same frame.

## A data project

The goal: the project's own Python in a tab, data files you can read, and training runs that don't leak keys.

```json
{
  "version": 1,
  "tasks": {
    "python": { "kind": "terminal", "label": "Python (project env)", "command": ["uv", "run", "ipython"] },
    "sql": { "kind": "terminal", "label": "DuckDB", "command": ["duckdb", "data/warehouse.duckdb"] },
    "train": {
      "label": "Train model",
      "command": ["uv", "run", "python", "train.py", "--epochs", "${epochs}"],
      "args": { "epochs": { "type": "integer", "minimum": 1, "maximum": 500, "default": 20 } },
      "secrets": ["WANDB_API_KEY"],
      "inputs": ["train.py", "src/**/*.py"],
      "outputs": ["models/**", "reports/**"],
      "confirm": { "reason": "Uses the GPU for a while." }
    },
    "app": {
      "kind": "service", "label": "Dashboard",
      "command": ["uv", "run", "streamlit", "run", "app.py", "--server.port", "${port}", "--server.address", "${host}", "--server.headless", "true"]
    }
  }
}
```

- **Python** and **DuckDB** show under **Programs** in the **+** menu. Everyone on the team opens the same interpreter, in the project's environment, without remembering how.
- **Train model** gets `WANDB_API_KEY` from [Settings ▸ Secrets](/guide/tasks#secrets), and its value is hidden in the output. Because it lists `inputs`, an agent that rewrites `train.py` can't have the key sent somewhere without you being asked again.
- In `train.py`, print progress the standard way and the tab shows a bar: `print(f"\033]9;4;1;{percent}\007", end="")`.

A file viewer turns the project's CSVs into tables, as in [the SDK guide's example](/extend/sdk#file-viewers):

![A CSV file shown as a table by a workspace extension](/screenshots/file-viewer.png)

The viewer gets the one file it shows, with `read`, `write` and `onChange`, so the table follows the file while an agent or a script rewrites it.

## A hardware project

The goal: talk to the board, flash it, and look at the design outputs, all from the workspace.

```json
{
  "version": 1,
  "tasks": {
    "console": {
      "kind": "terminal", "label": "Serial console",
      "command": ["python3", "-m", "serial.tools.miniterm", "${device}", "115200"],
      "args": { "device": { "type": "string", "default": "/dev/tty.usbmodem101" } }
    },
    "flash": { "kind": "terminal", "label": "Flash firmware", "command": ["sh", "tools/flash.sh"], "confirm": { "reason": "Overwrites the board's firmware." } },
    "fab": {
      "label": "Export fabrication files",
      "command": ["kicad-cli", "pcb", "export", "gerbers", "--output", "fab/", "board/board.kicad_pcb"],
      "outputs": ["fab/**"]
    }
  }
}
```

- **Flash firmware** is a terminal program because it needs you: it waits while you hold the boot button. Have the script say so and its tab turns orange, with a notification if you are looking elsewhere:

  ```sh
  dimsum task status blocked "Hold BOOT, then press Enter"
  read -r _
  dimsum task status working "Flashing"
  ```

- **Export fabrication files** lists the files it wrote, and an extension can hear `task.finished` to refresh a view of them.
- A file viewer for the design's exported drawings, or a panel listing the bill of materials, is a short extension. Ask an agent for it and say which files it should read.

![A terminal program asking a question, with its status on the tab](/screenshots/terminal-program.png)

## Sessions on another machine

DimSum runs agent sessions on your computer. If you want to continue one somewhere else, such as a cloud sandbox or a build machine, you can build that hand-off yourself from the same blocks, and DimSum stays out of the transport:

1. A **task** does the transfer with the other service's own CLI. Its token is a [secret](/guide/tasks#secrets), so no extension or agent ever holds it, and you approve the exact command.
2. An **extension** adds the command. `ctx.agents.sessions()` lists the open sessions with their folder, harness and the CLI's own conversation id, which is what that CLI resumes a conversation by.
3. The task reports back with `dimsum task status`, and its tab and a notification tell you when the remote side needs you.

```json
{
  "version": 1,
  "tasks": {
    "cloud.push": {
      "label": "Send session to cloud",
      "command": ["sh", "tools/push-session.sh", "${harness}", "${conversation}", "${folder}"],
      "args": { "harness": { "type": "string" }, "conversation": { "type": "string" }, "folder": { "type": "string" } },
      "secrets": ["CLOUD_TOKEN"],
      "inputs": ["tools/push-session.sh"],
      "confirm": { "reason": "Uploads this branch and conversation to your cloud sandbox." }
    }
  }
}
```

```tsx
// .dimsum/extensions/cloud/index.tsx, inside activate(ctx)
ctx.commands.register<{ workspaceId?: string }>("cloud.send", async () => {
  const sessions = ctx.agents.sessions().filter((session) => session.conversationId);
  const chosen = await ctx.prompts.pick({
    title: "Send which session?",
    items: sessions.map((session) => ({ id: session.viewId, title: session.title, subtitle: session.providerId, detail: session.folder })),
  });
  const session = sessions.find((item) => item.viewId === chosen?.id);
  if (!session) return;
  await ctx.tasks!.run("cloud.push", { harness: session.providerId ?? "", conversation: session.conversationId!, folder: session.folder }, { show: true });
}, { title: "Send Session to Cloud…", category: "Cloud" });
```

What `tools/push-session.sh` does is up to the service you use: push the branch, start the remote agent with the conversation, print a link. Nothing leaves your machine unless a task you approved sends it.

## Connecting to things on your computer

Most custom setups need to reach something that already runs locally. Pick the block by what the thing is:

| The thing | How to connect it |
| --- | --- |
| A web app or dev server | Declare it as a [service](/guide/tasks#services) and show it with [`LocalPreview`](/extend/sdk#showing-a-local-page). Through the page bridge the page can run tasks, save files and fill in an agent's prompt, limited to what the extension lists. |
| A command-line tool | A [task](/guide/tasks) when it runs and ends; a [terminal program](/guide/tasks#terminal-programs) when you type into it. |
| A device on a serial port or USB | A terminal program for its console, tasks for flashing and exporting. |
| Another agent CLI, or one that uses a local model | [Connect it as a harness](/extend/agent-cli), and it gets sessions, the composer and status like the built-in ones. |
| A desktop app that reads and writes files | Let it own its files, and follow them: `ctx.files.watch` in an extension, or a [file viewer](/extend/sdk#file-viewers) for its format. |
| A local HTTP API | Call it from a task (`curl`, or a script). |

An extension's own code can't open network connections, to your computer or anywhere else: the app's window is closed to the network on purpose. That is why the table routes everything through a page in a frame, which has its own sandbox, or through a declared task, which you approve.

## Sharing a setup

- **With your team**: check in `.dimsum/`. Tasks, keys, instructions and extensions arrive with the next pull, and apply once each person [trusts the workspace](/guide/trust). Tasks still ask each person before they first run.
- **For yourself, everywhere**: put the same files in `~/.dimsum/`. Your keys and tasks follow you into every workspace, and your own extensions run after [you allow them](/extend/#allowing-your-own-extensions).
- **For yourself, in one repository**: use the `.local.json` files, which are never committed.
