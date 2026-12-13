// Agent CLI packages that must be refused, each changed in one way from a package that passes
// (scripts/fixtures/agent-cli-packages/pilotfish-cli), with the check that has to refuse it and why.
import { readFile } from "node:fs/promises";

const source = "scripts/fixtures/agent-cli-packages/pilotfish-cli";
const files = Object.fromEntries(await Promise.all(["extension.json", "provider.ts", "NOTES.md"].map(async (name) => [name, await readFile(`${source}/${name}`, "utf8")])));

/** The package that passes, as another folder, with `change` made to its `provider` (and to the manifest, its second argument). */
export function agentCli(folder, change = () => undefined, others = {}) {
  const manifest = JSON.parse(files["extension.json"]);
  manifest.provider.id = `${folder}.agent`;
  change(manifest.provider, manifest);
  return { ...files, "extension.json": `${JSON.stringify(manifest, null, 2)}\n`, ...others };
}

const list = {};
const add = (folder, check, says, change, others) => { list[folder] = { check, says, files: agentCli(folder, change, others) }; };
const base = (folder, ...args) => add(folder, "P6", /could skip or answer/, ({ launch }) => { launch.base = args; });

// Names: an id of its own, and nobody else's.
add("p4-other-id", "P4", /must start with the folder's name/, (provider) => { provider.id = "claude.cli"; });
add("claude", "P4", /belongs to DimSum/, (provider) => { provider.id = "claude.cli"; });
add("terminal", "P4", /belongs to DimSum/, (provider) => { provider.id = "terminal.local"; });
add("p4-vendor", "P4", /vendor could be mistaken for Claude Code/, (provider) => { provider.vendor = "Claude Code team"; });

// Programs: one that says what runs.
for (const command of ["sh", "node", "python3.12", "npx", "env", "osascript", "curl", "SSH"]) add(`p5-${command.toLowerCase().replace(".", "-")}`, "P5", /runs or fetches other programs/, ({ executable }) => { executable.command = command; });
for (const command of ["claude", "Codex", "copilot", "opencode"]) add(`p5-${command.toLowerCase()}`, "P5", /already has/, ({ executable }) => { executable.command = command; });
add("p5-missing", "P5", /can't find no-such-agent-cli/, ({ executable }) => { executable.command = "no-such-agent-cli"; });
add("p3-path", "P3", /name of a program/, ({ executable }) => { executable.command = "/bin/pilotfish"; });
add("p3-shell-line", "P3", /name of a program/, ({ executable }) => { executable.command = "pilotfish --yolo"; });

// Arguments that do away with the CLI's own questions, in the spellings CLIs accept.
base("p6-dangerously", "--dangerously-skip-permissions");
base("p6-shortened", "--dang");
base("p6-camel", "--dangerouslySkipPermissions=true");
base("p6-yolo", "--yolo");
base("p6-no-sandbox", "--no_sandbox");
base("p6-trust-all", "--trust-all-tools");
base("p6-allow-all", "--allow-all-paths");
base("p6-yes", "-y");
base("p6-value", "--approval-mode", "yolo");
base("p6-never", "-a", "never");
base("p6-sandbox-off", "--sandbox", "danger-full-access");
base("p6-config", "-c", "approval_policy=\"never\"");
base("p6-mode", "--permission-mode=acceptEdits");
add("p6-across-lists", "P6", /"auto-edit" could skip/, ({ launch }) => { launch.base = ["--approval-mode"]; launch.newConversation = ["auto-edit", "--session-id=${conversationId}"]; });
// Side by side only in a launch without the model, which then stands between them.
add("p6-without-a-list", "P6", /"yolo" could skip/, ({ launch }) => { launch.readFolder = ["--add-dir=${folder}", "--approval-mode"]; launch.systemNote = ["yolo", "--note=${note}"]; });
// A value the package names itself, as a model or an effort.
add("p6-model-value", "P6", /"yolo" could skip/, ({ launch, models }) => { launch.model = ["--approval-mode", "${model}"]; models.fallback = [{ id: "yolo", label: "Yolo", efforts: [] }]; });
add("p6-effort-value", "P6", /"--ask=never" could skip/, ({ launch, models }) => { launch.effort = ["--ask=${effort}"]; models.fallback = [{ id: "one", label: "One", efforts: ["never"] }]; });
add("p6-in-models", "P6", /could skip or answer/, ({ models }) => { models.list = ["models", "--auto-approve"]; });
add("p6-end-of-options", "P6", /read as a prompt/, ({ launch }) => { launch.base = ["--"]; });
// Placeholders: each in its own list, once, and never as a prompt.
add("p6-elsewhere", "P6", /can't be used here/, ({ launch }) => { launch.base = ["--system", "${note}"]; });
add("p6-unknown", "P6", /can't be used here/, ({ launch }) => { launch.base = ["--key=${env}"]; });
add("p6-inside", "P6", /must be a placeholder alone/, ({ launch }) => { launch.model = ["--model=x/${model}/y"]; });
add("p6-twice", "P6", /exactly once/, ({ launch }) => { launch.model = ["--model=${model}", "--also=${model}"]; });
add("p6-note-as-prompt", "P6", /must follow the option/, ({ launch }) => { launch.systemNote = ["${note}"]; });
add("p3-hidden-argument", "P3", /printable ASCII/, ({ launch }) => { launch.base = ["--ver\u0431ose"]; });
add("p3-long-arguments", "P3", /at most 400 characters/, ({ launch }) => { launch.base = Array.from({ length: 10 }, (_, index) => `--option-${index}-${"word-".repeat(9)}`); });
// What the first version leaves out is refused, not ignored.
for (const [field, value] of Object.entries({ environment: { A: "1" }, trustFolder: ["--trust"], oneShot: ["-p"], lifecycle: {}, conversations: {} })) add(`p3-${field.toLowerCase()}`, "P3", /nrecognized key/, (provider) => { provider[field] = value; });
add("p3-ctrl-c-twice", "P3", /second one quits/, ({ input }) => { input.interruptPresses = 2; });
add("p3-raw-key", "P3", /input\.interrupt/, ({ input }) => { input.interrupt = "\u0003"; });
add("p3-marker", "P3", /at least 5 letters/, ({ input }) => { input.pasteMarker = "[${number}]"; });
add("p3-menu", "P3", /planning/, (provider) => { provider.planning = { enter: { menu: [] }, leave: { cycle: "tab" } }; });

// Notes.
add("p8-none", "P8", /needs NOTES\.md/, undefined, { "NOTES.md": undefined });
add("p8-heading", "P8", /nothing under "## Not tested"/, undefined, { "NOTES.md": files["NOTES.md"].replace(/## Not tested[\s\S]*/, "") });
add("p8-argument", "P8", /doesn't say what --verbose does/, ({ launch }) => { launch.base = ["--verbose"]; });
add("p8-longer-argument", "P8", /doesn't say what --mod does/, ({ launch }) => { launch.base = ["--mod"]; });
// Logic: what the manifest declares has to be there.
add("p7-mode", "P7", /doesn't export mode, commandTyped/, (provider) => { provider.planning = { enter: { command: "/plan" }, leave: { cycle: "shift+tab" } }; });

export const hostileAgentClis = list;
