# AI usage and resources

DimSum shows what your agent subscriptions have left, what each session has used, and what DimSum and its processes are running, without sending a prompt.

## Plan usage

The usage meter in the status bar shows how much of each agent subscription you have used: the current session window (5 hours), the weekly window, and credits where the plan has them. A meter turns to a warning color as you get close to a limit.

Click the meter for details. The popover has **Compact** and **Detailed** views and a **Refresh** button.

![The plan usage popover in its Detailed view](/screenshots/ai-usage.png)

Reading usage doesn't send a prompt and doesn't spend anything.

- **Claude Code** usage is read with the credentials Claude Code already has (from `CLAUDE_CONFIG_DIR` if you set it) and refreshed every 15 minutes.
- **Codex** usage is refreshed every 10 minutes.

Turn the meter off, or hide one of the CLIs, under **Settings ▸ General ▸ AI usage**.

## Session usage

Beside the status of a running Claude Code or Codex session, DimSum shows what its conversation has used so far: a cost in US dollars, or the number of tokens when there is no price. It is there with the composer collapsed too, and also counts prompts you type in the terminal. Click it for how the figure was worked out.

The cost is an estimate at API prices. On a subscription it is what the same work would cost through the API, not something you are charged.

- **Claude Code** works out the cost itself and reports it through its status line. If you have a status line of your own, it still shows.
- **Codex** keeps token counts in its own files, and DimSum multiplies them by OpenAI's published API prices, including those for the priority tier and very long prompts. Subagents and `/review` count too. Codex's automatic approval reviews don't, because their model has no published price. If a price is missing, or one of the files can't be read, you see tokens instead of a guess.

Nothing shows until there is something to report, when DimSum can't tell which conversation a session is running, or on Windows. GitHub Copilot CLI, OpenCode and CLIs added as extensions don't have it.

The prices come from [LiteLLM's public list](https://github.com/BerriAI/litellm), which DimSum downloads from GitHub at most once a day, and only when a Codex session needs them. To stop the download, turn off **Settings ▸ General ▸ Session usage ▸ Download current model prices**. DimSum then uses the prices it already has.

## Resource Manager

The Resource Manager in the status bar opens a window with two tabs:

![The Resource Manager listing running sessions by workspace](/screenshots/resource-manager.png)

- **Sessions** lists the running agent CLIs and terminals, grouped by workspace. Sessions that no longer have an open view are grouped under *No open view*, and **End all** stops them.
- **Resources** shows how much CPU and memory DimSum and its processes are using. **Refresh** measures again.
