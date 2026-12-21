# Connect another agent CLI

::: info For people, not just extension authors
You don't write code for this. One of your agents writes the extension, you record the real CLI with it, and an independent review checks the result before it can run.
:::

DimSum comes with Claude Code, Codex, GitHub Copilot CLI and OpenCode. You can connect another agent CLI as an extension in `~/.dimsum/extensions/`. You don't write it: one of your agents does, and DimSum checks the result before it can run.

It needs macOS or Linux, the CLI itself, installed and signed in, a harness to build with, and Claude Code or Codex for the review. Recording needs you at the keyboard, and a review takes minutes.

## Start

1. Open **Settings ▸ AI providers** and press **Add a CLI…**, or **Settings ▸ Extensions** and choose **New ▸ Agent CLI**.
2. Type the command you start the CLI with, such as `acme`, and press **Find**. DimSum shows which program that is, and runs it once with `--version`. It refuses shells, package runners and other programs that start something else, and the harnesses it already has.
3. Add a link to the CLI's documentation, if there is one, and choose the harness that builds the extension.
4. Press **Create and open session**. DimSum makes a folder such as `~/.dimsum/extensions/acme-cli`, opens it as a workspace, and writes the prompt. Nothing is sent: read it, choose a model, and send it yourself.

The folder holds a guide for the agent (`AGENTS.md`), which says what to write and how to check it.

## Record the CLI

The agent can't make up what the CLI looks like. It asks DimSum to record the real one:

1. A system dialog names the program, every command line and how many prompts are sent. Nothing runs until you allow it.
2. The CLI runs in a tab, in an empty temporary folder. DimSum types into it by a fixed script, and never answers a question.
3. You answer what the CLI asks, such as whether to trust the folder, and say what its screens show. Look closely: everything after this is judged by what you say here.

Most recordings are free. Four send a short prompt with your account: working, interrupted, asking for permission, and reopening a conversation. DimSum replaces names, paths, email addresses and likely secrets before it stores a screen. **Recordings** shows what was kept.

## Have it reviewed

When the agent says that a version is ready, press **Review…** beside it in **Settings ▸ Extensions**. Claude Code or Codex then tries to prove it wrong, in seven separate requests without any tools.

Before anything is sent, DimSum shows who can review it, how many requests that takes, and every file and recorded screen it would send. **Start review…** asks once more. The requests count towards your plan, or are charged to your account. The review takes minutes, and you can go on working. Afterwards the package is:

| Result | What to do |
| --- | --- |
| **Passed** | Press **Allow…** to turn the package on. |
| **Failed** | This version can't be turned on or reviewed again. Its findings are listed. Press **Continue building**: the next prompt is written into the session that builds the extension, and the agent reads the findings and fixes the cause. The new version is reviewed from the start. |
| **Isn't complete** | Some requests gave no usable answer, for example because of a timeout. **Continue review…** asks only for those. |
| **Doesn't count** | DimSum tests every reviewer with a broken copy, and this one didn't notice. Start another review. |

## Allow it

After a review that passed, press **Allow…**. A system dialog shows the program, its arguments and what wasn't tested. Once you agree, the CLI appears in the session launcher with an **Extension** tag.

- **Off** in Settings ▸ Extensions unloads the extension. Sessions that run in it go on.
- When the agent changes the files, the version you allowed keeps running until a new one has passed everything and you allow that one too.
- If the program moves to another place, DimSum asks you again before it starts it.
- When the CLI updates itself, the launcher says that this version wasn't tested, and offers **Record it again…**. Sessions still work.

## Change or remove it

In **Settings ▸ Extensions**, the **⋯** menu beside an extension has:

- **Continue building**: opens its folder and writes a prompt that fits where the extension stands.
- **Show in Finder**: the files.
- **Remove…**: moves the folder to the Trash and closes its workspace. Its recordings and reviews stay in your profile (`extension-evidence/<name>/`), so putting the folder back brings it back as it was. Delete them yourself if you don't want to keep them.

## What it can't do

A connected CLI has sessions, models, Plan mode and resuming, as far as the CLI supports them. DimSum doesn't read its saved conversations, hook into it, run built-in AI features with it or show its plan usage.

## What this protects you from

The extension says how to start the CLI and how to read its screen. It runs in a sandbox without files, network or programs. DimSum types your prompts itself, and looks for questions on the screen on its own before it presses <kbd>Enter</kbd>. The recordings, the tests and the review are there to catch an extension that mistakes a question for an empty prompt.

Some things are outside that:

- **The CLI itself.** It runs with your account's access, as in any terminal. DimSum doesn't judge whether the program is safe. Connect only CLIs you trust.
- **A program that already has full access to your account.** It could change DimSum's own files. What you allowed is sealed with a key, which makes that harder and not impossible.
- **[Your own page extensions](/extend/#allowing-your-own-extensions).** They run with the app's access, which is why each version needs your answer. With **Develop** on, every save of that extension runs.

No check is perfect. Reviewers can miss something, and a CLI can ask in words that nobody has seen. If the status looks wrong, use the terminal.
