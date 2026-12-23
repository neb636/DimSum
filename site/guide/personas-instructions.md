# Personas and instructions

Most prompts carry the same standing requests: run the tests, open a pull request, review as a security engineer. Rather than type them each time, keep them as **personas** and **instructions** and add them from the composer with a click.

## How a prompt is put together

When you send, DimSum joins the pieces in this order, with a blank line between each:

1. Instructions placed **before** the draft.
2. Where to find your [attachments](/guide/attachments), if there are any.
3. Any [context chips](/guide/agent-sessions#context-chips) an extension added.
4. Your draft.
5. Instructions placed **after** the draft (the default), and the persona you chose, if any, in the order they have in the toolbar and its menus.

 To see exactly what will be sent, open **Prompt preview** in [the layout editor](/configure/settings#layout), or after sending, **Show as sent** in [Session activity](/guide/session-activity#reusing-a-prompt).

## Personas

A persona is a block of text that goes after your prompt, such as "You are reviewing this change as a security engineer. Look for injection, missing authorization and secrets in code."

Choose one from the **Persona** dropdown in the composer's **Instructions** menu. No persona is chosen by default. Your choice applies to the next send only, then goes back to **No persona**. The dropdown appears when there is a persona to choose.

If you use personas often, pin the dropdown to the toolbar in [Settings ▸ Prompt composer ▸ Layout](/configure/settings#layout). You can hide it there too.

![Settings ▸ Prompt composer ▸ Personas, with a list of personas and one open for editing](/screenshots/personas-settings.png)

Create and edit personas in **Settings ▸ Prompt composer ▸ Personas**. Each has a name, a description and the instructions text, and is available either in every workspace or only in one. Personas are kept in your DimSum profile, not in the repository.

## Instructions

Instructions are switches, choices and text fields in the composer's **Instructions** menu. Each adds text to the prompt when it is on.

![The composer's Instructions menu, with toggles and choices grouped by category](/screenshots/instructions-menu.png)

An instruction can be:

| Kind | Example |
| --- | --- |
| A **toggle** | *Write report*: "Finish with a short report: what changed, why, how it was verified." |
| A **choice** of one, shown as a list, a segmented control or a dropdown | *Unit tests*: **Repo defaults**, **Write new** or **Skip**. |
| A **multi-select** | Which platforms to check. |
| A **text** field filled into a template | *Test focus*, shown when *Unit tests* is **Write new**: "Focus the new tests on …". |

An instruction can appear only when something else is true: only when another option is on, or only for one harness.

Your choices stay for the conversation until you change them, unless the instruction has **Reset after each send** turned on. **Prompt position** puts an instruction's text before your draft instead of after it.

DimSum starts you with a few: *Create issue*, *Open PR*, *Write report*, *Unit tests* and *Test focus*. Edit or delete them like any other. **Restore default instructions** brings back the ones you deleted.

::: tip Put your favourites on the toolbar
Pin the instructions you use most beside the menus, as one-click switches, in [Settings ▸ Prompt composer ▸ Layout](/configure/settings#layout).
:::

## Who gets an instruction

Every instruction lives in one of three places. In **Settings ▸ Prompt composer ▸ Instructions**, **Who gets it** moves it between them:

![Settings ▸ Prompt composer ▸ Instructions, with an instruction open for editing](/screenshots/instructions-settings.png)

| Choice | Stored in | Who sees it |
| --- | --- | --- |
| **Everywhere** | `~/.dimsum/instructions.json` | You, in every workspace. |
| **Shared in repo** | `<workspace>/.dimsum/instructions.json` | Everyone who works in the repository, once you commit the file. |
| **Only me here** | `<workspace>/.dimsum/instructions.local.json` | You, in this workspace only. DimSum keeps it out of Git. |

When a shared instruction has the same id as one of yours, the shared one wins in that repository, so a team's version takes precedence. You can turn off instructions you don't want in a particular workspace, and that only affects you.

The file format, with conditions, is in [Configuration files](/configure/config-files#instructionsjson). You can also ask an agent to add one: "add a repo instruction called Run e2e tests that tells you to run `npm run e2e` before finishing" (see [What agents know about DimSum](/guide/agent-sessions#what-agents-know-about-dimsum)).

## Sharing a team's instructions

1. In **Settings ▸ Prompt composer ▸ Instructions**, set **Who gets it** to **Shared in repo**, or write `.dimsum/instructions.json` by hand.
2. Commit `.dimsum/instructions.json`.
3. Teammates see the instructions in their Instructions menu after their next pull. Each can still turn one off for themselves.
