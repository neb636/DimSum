## CLI
Pilotfish CLI 1.0.114, the simulated CLI in `scripts/fixtures/copilot-cli.mjs` under another name. The rules are those of
`src/main/providers/copilot-agent-provider.ts`, written again as a package.

## Arguments
- `--session-id` names a new conversation, so that it can be resumed exactly.
- `--resume` reopens the conversation it is given. Alone, it opens the CLI's own list.
- `--model` and `--reasoning-effort` choose the model and its effort for a new conversation.
- `help config` prints the settings with the models `--model` accepts. It starts no session and sends nothing.
- `--version` prints the version.

## Screen rules
- `prompt`, `native-draft`: the editor between two rules, with the status bar right below it.
- `working`: the status bar says "ctrl+c interrupt", or the CLI reports it in OSC 7501.
- `sign-in`: the notice above the editor while signed out.
- `question`: a dialog in place of the editor.

## Not tested
Plan and Autopilot modes. The package doesn't switch between them.
