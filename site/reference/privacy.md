# Data and privacy

DimSum runs on your computer and has no account. It sends no telemetry.

## Network use

DimSum itself connects to the network for these things only:

| What | Why | Turn it off |
| --- | --- | --- |
| Your [plan usage](/guide/ai-usage-resources#plan-usage) | Reads how much of each subscription you have used, with the credentials the CLI already has. | **Settings ▸ General ▸ AI usage** |
| A public list of model prices, from GitHub | The [cost estimate of Codex sessions](/guide/ai-usage-resources#session-usage). At most once a day, and the request says nothing about you or your sessions. | **Settings ▸ General ▸ Session usage** |
| Pull requests, through the GitHub CLI (`gh`) | Shows each checkout's [pull request](/guide/source-control#pull-requests). Only when `gh` is installed and signed in. | **Settings ▸ General ▸ Show pull requests** |

Everything else on the network is done by the agent CLIs, under their own settings and terms.

That includes what DimSum asks your CLIs to do for a feature, such as a commit message. One of these sends more than the rest: the [review of an extension package](/extend/agent-cli#have-it-reviewed) gives Claude Code or Codex the package's files and the recorded screens of its program. DimSum shows you all of it first, and sends it only when you say so.

A workspace's [services](/guide/tasks#services) (development servers) listen only on your own computer, unless you choose **Share on network** for one. It is then open to every device on your local network until you stop sharing it or it stops.

## What is stored where

| Data | Location |
| --- | --- |
| Workspaces, open views, layout, drafts, prompt history and personas | `workbench-state.json` in your DimSum profile |
| Attachments | `attachments/<view>/` in your profile |
| Workspaces you trusted | `execution-trust.json` in your profile |
| Your instructions, settings, quick commands and extensions | `~/.dimsum/` |
| The output of each quick command's last run | `quick-commands/<id>.log` in your profile |
| Secrets for tasks, encrypted with the system's key store | `secrets.json` in your profile |
| Task commands you allowed, per repository | `task-approvals.json` in your profile |
| Which version of each of your own extensions you allowed | `page-extension-approvals.json` in your profile, sealed with the key in `approval-key`, which the system's key store encrypts |
| Recordings of an extension package's program, which you allow one by one, and what its tests found. Your home folder, account and computer name, email addresses and likely secrets are replaced before they are stored | `extension-evidence/<package>/` in your profile, sealed with the same key |
| What reviewers said about each version of an extension package | `extension-evidence/<package>/reviews/` in your profile, sealed with the same key |
| The output of recent task runs (secret values replaced) | `tasks/<run>.log` in your profile; the newest 200 are kept |
| A workspace's shared and local configuration | `<workspace>/.dimsum/` |
| The model prices last downloaded | `model-prices.json` in your profile |
| Agent conversations | Wherever each CLI keeps them, managed by the CLI |

On macOS the profile is `~/Library/Application Support/DimSum` (`DimSum Dev` when you run from source). Set `WORKBENCH_USER_DATA_DIR` to use a different folder.

DimSum used to be called Agent Workbench. The first time it starts without a profile, it copies the old one (`Agent Workbench`, or `agent-workbench` from source) so your workspaces, views, draft attachments and trusted workspaces carry over, with saved attachment paths pointing into the new folder. The old folder is left in place; delete it once you no longer run the old app.

If the copy fails, DimSum shows the profile paths and the error, then stops. Fix the reported problem and restart to retry the migration; the old profile stays in place.

## Cleaning up

- **Settings ▸ General ▸ Remove attachments for closed views** deletes attachment copies you no longer need.
- **Settings ▸ General ▸ Reset workspace execution trust** forgets the workspaces you trusted.
- Quit DimSum and delete the profile folder to start over completely.
