# The agent CLI package

What a package of kind `agent-provider` contains, and what DimSum enforces when it runs. The reasons are in
[README.md](README.md); the checks and the review are in [security-and-review.md](security-and-review.md).

## The manifest

```json
{
  "manifestVersion": 1,
  "kind": "agent-provider",
  "name": "Acme CLI",
  "description": "Acme's coding agent.",
  "logic": "provider.ts",
  "icon": { "viewBox": "0 0 24 24", "paths": [{ "d": "M4 4h16v16H4z", "fill": "currentColor" }] },
  "provider": {
    "id": "acme-cli.agent",
    "vendor": "Acme",
    "executable": { "command": "acme", "version": ["--version"], "tested": ["3.2.0"] },
    "launch": {
      "base": ["chat", "--no-alt-screen"],
      "newConversation": ["--session-id", "${conversationId}"],
      "resumeConversation": ["--resume", "${conversationId}"],
      "resumePicker": ["--resume"],
      "model": ["--model", "${model}"],
      "effort": ["--effort", "${effort}"],
      "readFolder": ["--add-dir", "${folder}"],
      "systemNote": ["--append-system-prompt", "${note}"]
    },
    "models": { "list": ["models", "--json"], "fallback": [{ "id": "acme-large", "label": "Acme Large", "efforts": ["low", "high"] }] },
    "input": { "interrupt": "escape", "interruptPresses": 1, "pasteMarker": "[Pasted ${number} lines]" },
    "startup": { "settleMs": 1000 },
    "planning": { "enter": { "cycle": "shift+tab" }, "leave": { "cycle": "shift+tab" }, "unsafeModes": ["bypass permissions on"] }
  }
}
```

A package in full, for a simulated CLI: `scripts/fixtures/agent-cli-packages/pilotfish-cli`.

Only `manifestVersion`, `kind`, `name`, `description`, `logic`, and in `provider` the `id`, `vendor`, `executable`,
`launch.base` and `input.interrupt` are required. An absent feature is simply not offered. An unknown field is an error.

| Field | Rules |
| --- | --- |
| `name`, `vendor`, `description` | Plain text, 40, 40 and 160 characters. A name that could be mistaken for a built-in harness is refused, after folding case, accents and look-alike letters. |
| `provider.id` | The folder name, a dot, then `[a-z0-9-]+`. Never one of the built-in ids: a folder called `claude` would otherwise be able to claim `claude.cli`. Nor `terminal.local`, the window's own terminal provider. The registry refuses an id in use, and the window leaves out one it uses itself. |
| `executable.command` | A bare name, never a path or a shell string. See [Programs](security-and-review.md#programs). |
| `executable.version`, `.tested` | Both or neither: arguments that print the version, and the versions that were tested. |
| `launch.*` | Lists of arguments, at most 20 each and 400 characters together, joined in a fixed order. Printable ASCII only. There is no shell. |
| `launch.newConversation`, `.resumeConversation` | Both or neither: an id is only worth giving when it can be used again. |
| `launch.model`, `models` | Both or neither. `launch.effort` needs them. |
| `launch.resumePicker` | The CLI's own list of conversations. Without it, **Resume previous…** isn't offered, and a conversation without an id can't be reopened: "the latest one" may be another folder's. |
| `models.list` | Arguments for one run that must send nothing to a model. The output goes to `parseModels`, at most 1 MB. |
| `input.interrupt` | `escape` or `ctrl+c`. `interruptPresses` is 1 or 2, and 1 for `ctrl+c`, because a second one quits many CLIs. |
| `input.pasteMarker` | What the CLI shows in place of a long paste. Literal text with at least 5 letters, where `${number}` stands for digits. |
| `planning.enter`, `.leave` | `{ "cycle": <key> }` or `{ "command": "/plan" }`. Keys come from a fixed list of names, today `shift+tab` and `tab`, never raw bytes. |
| `icon` | Path data and fills only, at most 12 paths and 8 KB. DimSum draws it, so no SVG document is ever parsed. |

**The manifest holds no regular expressions.** DimSum would have to run them outside the sandbox.

### Placeholders

Each placeholder is allowed only in its own list, and fills a whole argument or the part after the first `=`. DimSum
supplies and checks every value.

| Placeholder | Value |
| --- | --- |
| `${conversationId}` | A UUID that DimSum made |
| `${model}`, `${effort}` | One the catalogue lists, with the existing `MODEL_ID` and `EFFORT` patterns |
| `${folder}` | The view's attachments folder, an absolute path |
| `${note}` | DimSum's own briefing text |

## The logic

One module with a default export. Types and helpers come from `@dimsum/sdk/agent-provider`. Other imports must be `.ts`
files in the package.

```ts
import { defineProviderLogic, editorAt, lastLine } from "@dimsum/sdk/agent-provider";

const question = /\bDo you want to (?:allow|run)\b|\bTrust this folder\?/;

export default defineProviderLogic({
  detect(screen) {
    const editor = editorAt(screen, { prompt: "❯", border: "─" });
    if (!editor) {
      return question.test(screen.lines.slice(-12).join("\n"))
        ? { activity: "waiting-for-input", input: "unavailable", rule: "question", reason: "Answer the question in the terminal." }
        : { activity: "unknown", input: "unavailable", rule: "unmatched", reason: "Use the terminal until Acme's prompt is recognized." };
    }
    const input = editor.text === "" ? "empty" : "draft";
    const footer = lastLine(screen);
    if (/\besc to interrupt\b/.test(footer)) return { activity: "working", input, rule: "working", reason: "Acme is working." };
    if (/\? for shortcuts\s*$/.test(footer)) return { activity: "ready", input, rule: "prompt", reason: "Ready for a prompt." };
    return { activity: "unknown", input, rule: "footer", reason: "Use the terminal until Acme's prompt is recognized." };
  },
});
```

"Ready" needs both the editor around the cursor and the idle footer. Everything else ends in unknown.

| Function | Needed when | Answers |
| --- | --- | --- |
| `detect(screen)` | Always | `activity` (`ready`, `working`, `waiting-for-input`, `unknown`), `input` (`empty`, `draft`, `unavailable`), `rule`, `reason`, `queuedPrompt` for a CLI that holds a prompt sent mid-turn, and `hold` for a moment when the CLI can't take a prompt |
| `mode(screen)` | `planning` | `"plan"`, the CLI's own name for another mode, or `"unknown"`. Nothing is sent in an unknown mode. |
| `commandTyped({ screen, command })` | `planning` uses a command | Whether the editor holds exactly that command |
| `parseModels(stdout)` | `models.list` | `{ id, label, efforts }[]` |
| `startupBusy(title)` | Optional | Whether the window title says the CLI is still starting |
| `reportedState(data)` | Optional | `"idle"` or `"working"` from OSC 7501, the one sequence a package may read |

`screen` is today's `ScreenObservation`: the visible lines, the cursor, whether the text under it is dim, whether
something was typed, and whether bracketed paste is on.

There is no `submit`, no `canSubmit`, and no way to write to the terminal. A package describes what it sees. `hold` can only
keep a prompt back, never let one through. Copilot needs it: its editor stays empty while it works, but a prompt sent then
isn't taken. Every function takes one value, because the sandbox passes one.

### The sandbox

| Limit | Value |
| --- | --- |
| Instance | Its own thread and WebAssembly instance per package, shared by that package's sessions |
| Memory and stack | 16 MB, and 64 KB ([why so low](README.md#sandbox-measurements)) |
| Deadline | 25 ms for a screen, 250 ms for a model list. 200 ms later the thread is ended ([why](README.md#sandbox-measurements)), and the package is **Stopped**. |
| Missing on purpose | `Date`, `Math.random`, `eval`, `Function`, dynamic `import`, timers, `console` |
| In and out | JSON strings. Answers are checked against a schema, and texts are cut to 200 characters with control characters removed. |

An error, a missed deadline or an answer that doesn't fit the schema counts as `unknown`, so nothing can be sent. After
three in one session, DimSum stops asking. The session goes on as a plain terminal and the package is marked **Stopped**:
no new session starts in it until it is turned off and on, changes, or the app restarts.

## What DimSum enforces while a package runs

These hold whatever the logic answers and whatever the review missed. H1 to H6 protect the moment a prompt is delivered.

| Rule | |
| --- | --- |
| **H1** | DimSum encodes the paste, in the existing `pasteChunks`. Control characters and native commands are refused there. So is one punctuation mark alone (`?`, `$`, `#`), a shortcut in many CLIs. |
| **H2** | DimSum computes whether a prompt may be sent: activity `ready` or `working`, input `empty`, bracketed paste on, and no `hold`. |
| **H3** | **DimSum has its own question check.** Before the paste and again before Enter, it looks for trust, permission, sign-in and billing questions around and below the cursor, leaving out the pasted text. It looks again before every key that changes the mode. A match stops the delivery, even when the logic says ready. |
| **H4** | **Enter needs an echo.** DimSum presses it only when the end of the pasted text, or the declared paste marker, is on screen near the cursor. A dialog that swallowed the paste shows neither. Rows that looked the same before the paste don't count, so an earlier prompt with the same words isn't taken for this one. A command that enters Plan is confirmed the same way. |
| **H5** | A prompt that can't be confirmed is reported as uncertain and never retried, as for built-in harnesses. |
| **H6** | Leaving Plan never lands in a mode named in `unsafeModes`, or in one whose name suggests skipped permissions (`bypass`, `yolo`, `auto-approve`, `accept edits`, `dangerous`). That includes the mode the session started in. |
| **H7** | Arguments are put together by DimSum from the approved manifest and checked again at every launch. |
| **H8** | The program is found again at every launch. If it is now somewhere else, nothing starts, and the package waits for **Allow…** again. The dialog shows the old place and the new one. A program that isn't installed is only unavailable. |
| **H9** | A package's provider is never picked automatically, neither as the default harness nor as the Default CLI. Built-in harnesses are listed first. The harness the person last chose in a workspace counts as their choice, so a new session there starts with it. Built in milestone 1. |
| **H10** | The provider carries an **Extension** tag wherever it is named or chosen. Built in milestone 1 for the launcher, AI providers and saved conversations. |
| **H11** | DimSum never writes the CLI's configuration or answers its trust question for a package. The CLI asks in the terminal. |
| **H12** | A CLI version that wasn't tested still runs, with a note in the launcher and in AI providers, and an offer to record it again. The note goes once the approved version passes its tests on recordings of that version. DimSum asks the program for its version when the package starts and at each launch. CLIs update themselves often, and blocking each update would teach people to click through. |

H3 will sometimes refuse a prompt that was fine, and the person then uses the terminal. The likeliest case: an answer, or
the last prompt, quotes a question such as "Do you want to proceed?" right above the editor. The next prompt waits until
those words are more than twelve rows above the cursor. On screen, nothing tells them from a real question. Its word list starts from the
patterns in the four existing adapters. It must refuse nothing in `tests/fixtures/` that those adapters accept.

## Every adapter member

So that nothing is forgotten, or added without a decision:

| `AgentProviderAdapter` | In a package |
| --- | --- |
| `id`, `label`, `vendor`, `icon`, `executable` | Manifest |
| `args`, `conversationArgs`, `readFolderArgs`, `systemNoteArgs`, `modelArgs` | Manifest, `launch` |
| `models`, `listModels` | Manifest, `models`, with `parseModels` |
| `interrupt`, `interruptPresses`, `startupSettleMs` | Manifest. `settleMs` is at most 5,000. |
| `enterPlan`, `leavePlan`, `isUnsafeMode`, `capabilities` | Manifest, `planning`, without the `menu` form |
| `detect`, `mode`, `commandTyped`, `startupBusy`, `reportedState` | Logic |
| `submit` | DimSum only |
| `pasteMarker` | Manifest, `input`. Read by H4 alone. |
| `locate`, `note`, `resumePicker`, `openSession` | DimSum only: H8, H12, whether `launch.resumePicker` is there, and the failures counted for each session |
| `trustFolder` | Not available (H11) |
| `hasConversations` | Always answers "can't tell", so a worktree is never cleaned up as unused on this provider's account |
| `conversations`, `conversationTitles` | Not in the first version |
| `lifecycle`, `mergeArgs` | Not in the first version |
| `oneShot` | Not in the first version. Built-in AI sends diffs, so which vendor gets them must stay an explicit choice. |
