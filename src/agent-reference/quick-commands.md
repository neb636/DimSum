# quick-commands.json

The person's quick commands: shell commands and folder clean-ups they run from DimSum's menu bar item, even with no window open. One file only, `$DIMSUM_HOME/quick-commands.json` (normally `~/.dimsum/`). There is no workspace or local layer: never write a quick command into a workspace's `.dimsum/`, it would be ignored.

```json
{
  "version": 1,
  "commands": [
    { "id": "run-app", "kind": "shell", "label": "Run app", "command": "npm run app", "cwd": "~/projects/app" },
    { "id": "screenshots", "kind": "clear-folder", "label": "Clear screenshots", "folder": "~/Pictures/Screenshots" }
  ]
}
```

- `kind: "shell"`: `command` (required, up to 4,000 characters) runs in the person's login shell (`$SHELL -lc`), in `cwd` (optional; the home folder when absent). It runs detached, with its output in a log in DimSum's profile.
- `kind: "clear-folder"`: everything inside `folder` (required) moves to the Trash; the folder stays. DimSum refuses the home folder and any folder that contains it.
- `cwd` and `folder` are absolute paths or start with `~/`.
- `label` (optional, up to 80 characters) is what the menu shows.
- Each `id` must be unique (1–100 characters); keep existing ids when editing. At most 50 commands; the file must stay under 256 KB.
- Keep `"version": 1` and the other commands. DimSum picks up a save at once; an invalid file empties the menu until fixed, so leave valid JSON behind.
- Confirm with the person before adding a command that deletes or changes things: it runs whenever they pick it from the menu.

The person can also manage these in **Settings ▸ Quick commands**, or from the menu bar item's **Manage Quick Commands…**.
