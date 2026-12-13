## CLI
Tidepool CLI 3.1.0, the simulated CLI in `scripts/fixtures/tidepool-cli.mjs`.

## Arguments
- `--session` names a new conversation, so that it can be resumed exactly.
- `--resume` reopens the conversation it is given. Alone, it opens the CLI's own list.
- `--model` chooses the model of a new conversation.
- `models` prints the models. It starts no session.
- `--version` prints the version.

## Screen rules
- `prompt`, `draft`: the editor between two rules, with the mode right below it.
- `working`: the line with the spinner right above the editor.
- `question`: a title and numbered choices in place of the editor.

## Not tested
Signed out.
