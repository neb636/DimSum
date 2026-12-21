# Environment variables

Set these before you start DimSum. Quit DimSum first, then start the app from a terminal with the variables in front:

```sh
WORKBENCH_CLAUDE_PATH=/opt/tools/claude /Applications/DimSum.app/Contents/MacOS/DimSum
```

When you run from source, put them in front of `npm run dev` instead.

| Variable | What it does |
| --- | --- |
| `WORKBENCH_CLAUDE_PATH` | Full path to the `claude` executable, if DimSum doesn't find it on `PATH` or in the usual install folders. |
| `WORKBENCH_CODEX_PATH` | Full path to the `codex` executable. |
| `WORKBENCH_COPILOT_PATH` | Full path to the `copilot` executable. |
| `WORKBENCH_OPENCODE_PATH` | Full path to the `opencode` executable. |
| `WORKBENCH_USER_DATA_DIR` | Use a separate DimSum profile folder, for example to try something out without touching your real workspaces and drafts. |
| `DIMSUM_HOME` | Use a different folder in place of `~/.dimsum` for your own configuration and extensions. |
| `DIMSUM_WORKTREES` | Create new [worktrees](/guide/worktrees) in a different folder in place of `~/dimsum/worktrees`. |
| `CLAUDE_CONFIG_DIR` | Claude Code's own setting. DimSum respects it when reading Claude plan usage. |

```sh
WORKBENCH_USER_DATA_DIR="$HOME/dimsum-scratch" npm run dev
```

## Inside sessions and terminals

DimSum sets these in every terminal and agent session it starts, so scripts and agents can find their way around:

| Variable | Value |
| --- | --- |
| `DIMSUM_HOME` | Your `~/.dimsum` folder (or the folder `DIMSUM_HOME` pointed to). |
| `DIMSUM_GUIDE` | The path to the extension guide for agents, the same text as the [SDK guide](/extend/sdk). |
| `DIMSUM_REFERENCE` | The path to the index of DimSum's agent reference, which every agent session is pointed at. See [What agents know about DimSum](/guide/agent-sessions#what-agents-know-about-dimsum). |

Agent sessions also get the `dimsum` command on their `PATH` (macOS and Linux), with `DIMSUM_AGENT_CHANNEL` and `DIMSUM_AGENT_TOKEN`, the private socket and token it uses to reach DimSum for that session only. Task runs get `dimsum` too, for `dimsum task progress`, and `DIMSUM_TASK_RUN`, the run's id. See [Agents run tasks](/guide/tasks#agents-run-tasks).
