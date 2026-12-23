# settings.json

DimSum's small switches, in the layers described in `README.md`. Today it holds one thing: which extensions are off.

```json
{ "version": 1, "extensions": { "disabled": ["workspace:level-editor", "user:my-panel"] } }
```

- An id is `workspace:<folder>` for an extension in `<workspace>/.dimsum/extensions/<folder>/`, or `user:<folder>` for one in `$DIMSUM_HOME/extensions/<folder>/`.
- Layers only add to the list. To turn an extension back on, remove its id from the file that lists it.
- A `user:` id counts only in `$DIMSUM_HOME/settings.json`. A workspace extension can be turned off in any layer; use `.dimsum/settings.local.json` to turn it off just for this person.
- Keep `"version": 1` and any other entries.
- The person can do the same with the switches in **Settings → Extensions** or the Extensions side panel.

## Adversarial review

The person chooses the reviewer, model, effort and maximum rounds under **Settings → General → Adversarial review**. These are profile preferences. To enable a review, use **Instructions → Adversarial review** in the composer. See [the review command](review.md).

## Session titles

In **Settings → General → Built-in AI**, the person can choose a **Default CLI** and an optional **Fallback CLI** for tasks such as session naming and commit-message generation. The fallback receives the same request once if the default CLI fails. **Automatically name sessions** controls whether DimSum generates a title from a new session's first submitted composer draft. These are profile preferences controlled in the app.

## Session activity on start

When a new agent session's CLI starts in the workspace on screen, DimSum opens the right sidebar on the **Session activity** panel. Resumed conversations don't. The person can turn this off with **Show Session activity when a session starts** in **Settings → General → Agent sessions** (a profile preference, controlled in the app).

## AI providers

**Settings → AI providers** shows whether each coding harness's CLI is installed (Ready or Not installed) and has a switch per harness. A harness turned off there is left out of the new-session launcher and the Default CLI list; saved conversations still resume in it. This is a profile preference controlled in the app, not a config file.

## Pull requests

DimSum names a worktree in the sidebar after its branch's GitHub pull request, and links the pull request from the Source control panel. It asks through the person's own `gh` CLI and sign-in. The person can turn this off with **Show pull requests** in **Settings → General → Pull requests** (a profile preference, controlled in the app). If no pull request shows up, check that `gh auth status` is signed in for the remote's host and that the branch was pushed to the repository the pull request is from.
