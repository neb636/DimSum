/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for the building blocks people customize the workbench with. No agent CLI runs and no model is used:
// every harness path points at a file that doesn't exist, and the programs are small `node` and `sh` scripts.
// - Command palette (⇧⌘P): lists titled commands with their keys, an extension's grouped under its name; one that needs
//   arguments asks for them (a line of text, then a choice); a command without a title is not offered.
// - Prompts (`ctx.prompts`): input with the extension's own check, pick, pick several with a typed-in choice, dismiss.
// - Key bindings: an extension's default, a workspace sequence that waits for trust and shows what was pressed so far,
//   a personal key the workspace's file may not take, rebinding and resetting in Settings ▸ Keyboard shortcuts (written
//   to the person's own keybindings.json), keys while a terminal has focus, and the application menu following along.
// - Terminal programs (`"kind": "terminal"`): listed under Programs in the new-view menu, approved like a task, typed
//   into, ended by closing the tab; a task's run takes no typing.
// - Program status (OSC 7501): from a task (`dimsum task status`), a terminal program and a plain terminal, on the tab.
// - File viewers (`ctx.fileViewers`): a CSV opens as the extension's table, with the code one click away, and saves
//   through the capability it was handed.
// - Agent sessions (`ctx.agents.sessions`): the workspace's agent views, as a hand-off integration would list them.
// QA_DOCS=<folder> also writes the screenshots the documentation uses.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-customize-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const docs = process.env.QA_DOCS;
const repo = join(directory, "repo");
const home = join(directory, "dimsum-home");
const mac = process.platform === "darwin";
const mod = mac ? "Meta" : "Control";

await mkdir(join(repo, ".dimsum", "extensions", "lab"), { recursive: true });
await mkdir(join(repo, "scripts"));
await mkdir(join(repo, "data"));
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify({
  version: 1,
  tasks: {
    "lab.build": {
      label: "Build player", description: "Builds the player for a target.", command: ["sh", "scripts/build.sh", "${target}"],
      args: { target: { type: "string", enum: ["debug", "release"], default: "debug", description: "Which build." } },
    },
    "lab.console": { kind: "terminal", label: "Device console", description: "Talks to the bench device.", command: ["node", "scripts/console.mjs"] },
  },
}, null, 2));
// What the task says it is doing comes from `dimsum task status`, the helper on every run's PATH.
await writeFile(join(repo, "scripts", "build.sh"), `dimsum task status working "Compiling $1"
sleep 1.2
echo "built $1"
dimsum task status done "Built $1"
`);
// A line-at-a-time program: it answers what is typed, and says when it waits on the person.
await writeFile(join(repo, "scripts", "console.mjs"), `import { createInterface } from "node:readline";
const status = (fields) => process.stdout.write("\\u001b]7501;" + fields + "\\u001b\\\\");
const lines = createInterface({ input: process.stdin, output: process.stdout, prompt: "device> " });
console.log("Bench device ready.");
lines.prompt();
lines.on("line", (line) => {
  const text = line.trim();
  if (text === "quit") { console.log("bye"); process.exit(0); }
  if (text === "flash") { status("state=blocked:kind=question:msg=" + Buffer.from("Flash the board?").toString("base64")); console.log("Flash the board? (y/n)"); }
  else if (text === "y") { status("state=working:progress=40:msg=" + Buffer.from("Flashing").toString("base64")); console.log("flashing…"); }
  else { status("state=idle"); console.log("echo " + text); }
  lines.prompt();
});
`);
await writeFile(join(repo, "data", "readings.csv"), "sensor,volts,ok\nvin,11.9,yes\n3v3,3.31,yes\nvref,2.48,no\n");
await writeFile(join(repo, "README.md"), "# Bench\n\nA workspace set up for QA.\n");
// The workspace's own keys: a sequence that runs a task with its arguments, and a personal key it may not take.
await writeFile(join(repo, ".dimsum", "keybindings.json"), JSON.stringify({
  version: 1,
  bindings: [
    { key: "mod+k mod+b", command: "tasks.run", args: { taskId: "lab.build", args: { target: "release" } } },
    { key: "mod+c", command: "lab.greet" },
  ],
}, null, 2));
await writeFile(join(repo, ".dimsum", "extensions", "lab", "index.tsx"), `import { commandArgs, defineExtension, type FileViewerProps } from "@dimsum/sdk";
import { useEffect, useState } from "react";

function Table({ file }: FileViewerProps) {
  const [rows, setRows] = useState<string[][]>([]);
  const [hash, setHash] = useState<string>();
  const load = () => void file.read().then((content) => { setHash(content.hash); setRows(content.content.trim().split("\\n").map((line) => line.split(","))); });
  useEffect(() => { load(); return file.onChange(load); }, [file]);
  const [head, ...body] = rows;
  const cell = { textAlign: "left" as const, padding: "8px 28px 8px 0", borderBottom: "1px solid var(--wb-code-border)" };
  return <div className="qa-table" style={{ padding: 24, fontSize: 14 }}>
    <table style={{ borderCollapse: "collapse" }}><thead><tr>{head?.map((name) => <th key={name} style={{ ...cell, color: "var(--wb-code-muted)", fontWeight: 600 }}>{name}</th>)}</tr></thead>
      <tbody>{body.map((row) => <tr key={row[0]}>{row.map((value, index) => <td key={index} style={{ ...cell, color: value === "no" ? "var(--wb-status-error)" : undefined }}>{value}</td>)}</tr>)}</tbody></table>
    <p className="qa-table-count" style={{ color: "var(--wb-code-muted)" }}>{body.length} readings from {file.path}</p>
    <button className="qa-table-add wb-button" style={{ alignSelf: "flex-start" }} onClick={() => void file.write(rows.map((row) => row.join(",")).join("\\n") + "\\nvbat,4.02,yes\\n", hash ?? null)}>Add a reading</button>
  </div>;
}

export default defineExtension({
  name: "Bench lab",
  activate(ctx) {
    const qa = ((window as unknown as { qa?: Record<string, unknown> }).qa ??= {});
    const greeted: unknown[] = [];
    Object.assign(qa, { prompts: ctx.prompts, agents: ctx.agents, greeted, hidden: 0 });
    ctx.commands.register<{ workspaceId?: string; name: string; tone: string }>("lab.greet", (args) => { greeted.push(args); }, {
      title: "Greet", description: "Says hello to someone.", keywords: ["hello"],
      args: commandArgs({ name: { type: "string", description: "Who to greet.", minLength: 2 }, tone: { type: "string", enum: ["warm", "formal"] } }),
    });
    // No title: for other code and for agents, never the palette or a key.
    ctx.commands.register("lab.hidden", () => { (qa as { hidden: number }).hidden++; });
    ctx.keybindings.register({ key: "mod+shift+g", command: "lab.greet", args: { tone: "warm" } });
    ctx.keybindings.register({ key: "mod+shift+h", command: "lab.hidden" });
    ctx.fileViewers.register({ id: "lab.table", label: "Table", patterns: ["**/*.csv"], component: Table, default: true });
  },
});
`);
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start"]);

await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "Bench", path: repo, activeViewId: "readme", views: [
    { id: "readme", workspaceId: "qa", type: "file", title: "README.md", state: { root: repo, path: "README.md" } },
    { id: "pair", workspaceId: "qa", type: "agent", title: "Pairing", state: { providerId: "claude", draft: "" } },
  ] }],
  activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
  layout: { leftCollapsed: false, rightCollapsed: false, rightPanel: "extensions" },
}));

const missing = join(directory, "no-such-cli");
const app = await electron.launch({ args: ["."], env: qaEnvironment({
  WORKBENCH_USER_DATA_DIR: directory, SHELL: "/bin/sh",
  WORKBENCH_CLAUDE_PATH: missing, WORKBENCH_CODEX_PATH: missing, WORKBENCH_COPILOT_PATH: missing, WORKBENCH_OPENCODE_PATH: missing,
}) });
const page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(10_000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const capture = async () => Buffer.from(await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); }));
const shot = async (name, doc) => {
  await page.waitForTimeout(250);
  const bytes = await capture();
  await writeFile(join(shots, `customize-${name}.png`), bytes);
  if (docs && doc) await writeFile(join(docs, `${doc}.png`), bytes);
};
const until = async (check, what, tries = 150) => { for (let i = 0; i < tries; i++) { if (await check().catch(() => false)) return; await page.waitForTimeout(100); } throw new Error(`Timed out waiting for ${what}`); };
const press = (keys) => page.keyboard.press(keys);
const greeted = () => page.evaluate(() => window.qa.greeted);
const runs = () => page.evaluate(() => window.workbench.tasks.list());
const dialogs = () => app.evaluate(() => globalThis.qaDialogs);
const menuKey = (id) => app.evaluate(({ Menu }, item) => Menu.getApplicationMenu().getMenuItemById(item)?.accelerator ?? null, id);
const userKeys = async () => JSON.parse(await readFile(join(home, "keybindings.json"), "utf8")).bindings;
const palette = () => page.getByRole("dialog", { name: "Command palette" });
const tab = (name) => page.getByRole("tab", { name });
const tabStatus = (name) => tab(name).locator(".status-dot").getAttribute("aria-label");
const screenOf = (id) => page.evaluate(async (runId) => (await window.workbench.tasks.attach(runId)).screen, id);
/** Types into whatever terminal is on screen, the way a person does. */
const typeLine = async (text) => { await page.keyboard.type(text); await press("Enter"); };

try {
  // Dialogs and notifications are the system's: answered and recorded here instead.
  await app.evaluate(({ dialog, Notification }) => {
    globalThis.qaDialogs = [];
    globalThis.qaNotifications = [];
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      globalThis.qaDialogs.push({ title: options.title, message: options.message, detail: options.detail });
      // A task or a program asking to run: Allow and run (0). Anything else is the trust question: Trust (1).
      return { response: options.title === "Run task?" || options.title === "Open terminal program?" ? 0 : 1, checkboxChecked: false };
    };
    Notification.prototype.show = function show() { globalThis.qaNotifications.push({ title: this.title, body: this.body }); };
  });
  await page.locator(".extensions-panel").getByRole("button", { name: "Trust workspace" }).waitFor();

  // Before the workspace is trusted its extension doesn't run and its keys don't apply; the app's own keys do.
  await press(`${mod}+k`);
  await page.waitForTimeout(150);
  assert.equal(await page.locator(".pending-keys").count(), 0, "an untrusted workspace's sequence isn't waited for");
  assert.equal(await menuKey("workbench-command-palette"), "Shift+Cmd+P");
  await press(`${mod}+Shift+p`);
  await palette().waitFor();
  await palette().getByRole("searchbox").fill("greet");
  await palette().getByText("No command matches").waitFor();
  await palette().getByRole("searchbox").fill("keyboard shortcuts");
  await palette().getByRole("option", { name: /Keyboard Shortcuts/ }).first().click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByText("They apply once you trust the workspace.").waitFor();
  await shot("0-keys-wait-for-trust");
  // Trusting it right there: the keys apply at once (main says so, wherever trust is given) and its extension starts.
  await settings.getByRole("button", { name: "Trust workspace…" }).click();
  await settings.getByText("They apply once you trust the workspace.").waitFor({ state: "hidden" });
  assert.equal((await app.evaluate(() => globalThis.qaDialogs)).at(-1).title, "Trust workspace?");
  await press("Escape");
  await settings.waitFor({ state: "hidden" });
  await until(() => page.evaluate(() => Boolean(window.qa?.prompts)), "the lab extension");

  // The palette: titled commands, an extension's under its name with its key; untitled ones are not offered.
  await press(`${mod}+Shift+p`);
  await palette().waitFor();
  await palette().getByRole("option", { name: /New Terminal/ }).waitFor();
  await shot("1-palette", "command-palette");
  await palette().getByRole("searchbox").fill("hidden");
  await palette().getByText("No command matches").waitFor();
  await palette().getByRole("searchbox").fill("hello");
  const greet = palette().getByRole("option", { name: /Bench lab.*Greet/ });
  await greet.waitFor();
  assert.match(await greet.innerText(), mac ? /⇧⌘G/ : /Ctrl\+Shift\+G/);
  // It needs a name and a tone: the palette asks for each, by the command's own schema.
  await press("Enter");
  const name = page.getByRole("dialog", { name: "Greet: name" });
  await name.getByRole("textbox").fill("Ada");
  await shot("2-prompt-input");
  await press("Enter");
  const tone = page.getByRole("dialog", { name: "Greet: tone" });
  await tone.getByRole("option", { name: "formal" }).click();
  await until(async () => (await greeted()).length === 1, "the greeting");
  assert.deepEqual((await greeted())[0], { workspaceId: "qa", name: "Ada", tone: "formal" });
  // Run lately, so it leads the list next time.
  await press(`${mod}+Shift+p`);
  assert.match(await palette().getByRole("option").first().innerText(), /Greet[\s\S]*recently used/);
  await press("Escape");
  await palette().waitFor({ state: "hidden" });

  // An extension's default key: it carries one argument, the other is asked for; dismissing the question runs nothing.
  await press(`${mod}+Shift+g`);
  await page.getByRole("dialog", { name: "Greet: name" }).getByRole("textbox").fill("Grace");
  await press("Enter");
  await until(async () => (await greeted()).length === 2, "the greeting by key");
  assert.deepEqual((await greeted())[1], { workspaceId: "qa", tone: "warm", name: "Grace" });
  await press(`${mod}+Shift+g`);
  await page.getByRole("dialog", { name: "Greet: name" }).waitFor();
  await press("Escape");
  await page.waitForTimeout(200);
  assert.equal((await greeted()).length, 2);
  // A key can only run what the palette could: a command without a title stays out of reach.
  await press(`${mod}+Shift+h`);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.qa.hidden), 0);

  // Prompts from an extension: its own check of the text, several choices with one typed in, and a dismissal.
  const typed = page.evaluate(() => window.qa.prompts.input({ title: "Board revision", description: "As printed on the silkscreen.", value: "rev", validate: (value) => /^rev [a-z]$/.test(value) ? undefined : "Like rev c." }));
  const revision = page.getByRole("dialog", { name: "Board revision" });
  await revision.getByRole("textbox").fill("revision 3");
  await press("Enter");
  await revision.getByText("Like rev c.").waitFor();
  await revision.getByRole("textbox").fill("rev c");
  await press("Enter");
  assert.equal(await typed, "rev c");
  const chosen = page.evaluate(() => window.qa.prompts.pick({
    title: "Scenes to bake", multiple: true, allowOther: true,
    items: [{ id: "lobby", title: "Lobby", subtitle: "12 lights", detail: "Assets/Scenes/Lobby.unity" }, { id: "arena", title: "Arena", subtitle: "40 lights" }, { id: "credits", title: "Credits" }],
  }));
  const scenes = page.getByRole("dialog", { name: "Scenes to bake" });
  await scenes.getByRole("option", { name: /Lobby/ }).click();
  await scenes.getByRole("option", { name: /Arena/ }).click();
  await shot("3-prompt-pick", "prompt-pick");
  await scenes.getByRole("searchbox").fill("Sandbox");
  await scenes.getByRole("option", { name: "Use “Sandbox”" }).click();
  await scenes.getByText("3 chosen").waitFor();
  await scenes.getByRole("button", { name: "Done" }).click();
  assert.deepEqual((await chosen).map((item) => item.id), ["lobby", "arena", "Sandbox"]);
  const dismissed = page.evaluate(() => window.qa.prompts.pick({ title: "Pick one", items: [{ id: "a", title: "A" }] }));
  await page.getByRole("dialog", { name: "Pick one" }).waitFor();
  await press("Escape");
  assert.equal(await dismissed, undefined);

  // The workspace's sequence, now that it is trusted: the first key waits, the second runs the task with its arguments.
  await press(`${mod}+k`);
  await page.locator(".pending-keys").waitFor();
  assert.match(await page.locator(".pending-keys").innerText(), mac ? /⌘K/ : /Ctrl\+K/);
  await shot("4-pending-keys");
  await press(`${mod}+b`);
  await tab(/Build player/).waitFor();
  assert.equal(await page.locator(".pending-keys").count(), 0);
  // Program status from `dimsum task status`: on the tab while it runs, and what it finished with afterwards.
  await until(async () => (await tabStatus(/Build player/)) === "Compiling release", "the task's status on its tab");
  const build = (await runs()).find((run) => run.taskId === "lab.build");
  assert.deepEqual(build.args, { target: "release" });
  assert.equal(build.interactive, undefined);
  await until(async () => (await runs()).find((run) => run.id === build.id).state === "succeeded", "the build to end");
  await until(async () => (await tabStatus(/Build player/)) === "Built release", "the task's last word on its tab");
  // A task takes no typing: nothing reaches it, whatever asks.
  await page.evaluate((id) => window.workbench.tasks.input(id, "echo typed\n"), build.id);
  assert.doesNotMatch(await screenOf(build.id), /typed/);
  assert.equal((await dialogs()).filter((item) => item.title === "Run task?").length, 1, "the build was asked about once");

  // Run Task… from the palette asks which task, then for its argument, default first.
  await press(`${mod}+Shift+p`);
  await palette().getByRole("searchbox").fill("run task");
  await press("Enter");
  const which = page.getByRole("dialog", { name: "Run task" });
  await which.getByRole("option", { name: /Device console/ }).waitFor();
  assert.match(await which.getByRole("option", { name: /Device console/ }).innerText(), /terminal program/);
  await which.getByRole("option", { name: /Build player/ }).click();
  const target = page.getByRole("dialog", { name: "Build player: target" });
  assert.match(await target.getByRole("option").first().innerText(), /debug[\s\S]*default/);
  await target.getByRole("option", { name: /debug/ }).click();
  await until(async () => (await runs()).some((run) => run.taskId === "lab.build" && run.args.target === "debug"), "the build asked for in the palette");
  await until(async () => (await runs()).every((run) => run.state === "succeeded"), "the builds to end");

  // A terminal program: under Programs in the new-view menu, approved like a task, and typed into.
  await page.getByRole("button", { name: "Create view" }).click();
  const program = page.getByRole("menuitem", { name: /Device console/ });
  await program.waitFor();
  await shot("5-new-view-menu", "terminal-programs-menu");
  await program.click();
  await tab(/Device console/).waitFor();
  const programDialogs = async () => (await dialogs()).filter((item) => item.title === "Open terminal program?");
  await until(async () => (await programDialogs()).length === 1, "the question before the program opens");
  const asked = await programDialogs();
  assert.match(asked[0].detail, /node scripts\/console\.mjs/);
  const consoleRun = async () => (await runs()).findLast((run) => run.taskId === "lab.console");
  await until(async () => /device>/.test(await screenOf((await consoleRun()).id)), "the program's prompt");
  assert.equal((await consoleRun()).interactive, true);
  await until(() => page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea")), "the keyboard to be in the program");
  await typeLine("hello bench");
  await until(async () => /echo hello bench/.test(await screenOf((await consoleRun()).id)), "the program's answer");
  // Its status (OSC 7501) shows on its tab: waiting on the person, then working.
  await typeLine("flash");
  await until(async () => (await tabStatus(/Device console/)) === "Flash the board?", "the program's question on its tab");
  assert.equal(await tab(/Device console/).locator(".status-dot.tone-attention").count(), 1);
  await shot("6-terminal-program", "terminal-program");
  await typeLine("y");
  await until(async () => (await tabStatus(/Device console/)) === "Flashing", "the program working");
  // Bindings still work while the program has the keyboard, and a bound key isn't typed into it.
  await press(`${mod}+Shift+p`);
  await palette().waitFor();
  await press("Escape");
  await palette().waitFor({ state: "hidden" });
  // A program that asks while nobody is looking at it brings itself up.
  await tab(/README/).click();
  await page.evaluate(async () => { const run = (await window.workbench.tasks.list()).findLast((item) => item.taskId === "lab.console"); window.workbench.tasks.input(run.id, "flash\n"); });
  const waiting = page.locator(".wb-toast", { hasText: "Device console is waiting for you" });
  await waiting.getByText("Flash the board?").waitFor();
  assert.equal(await waiting.count(), 1, "it asks once, not on every status it sends");
  // Show brings its tab back. Closing its tab ends it, after asking; quitting it from inside leaves the tab to start it again.
  await waiting.getByRole("button", { name: "Show" }).click();
  await until(async () => (await tab(/Device console/).getAttribute("aria-selected")) === "true", "the program's tab to come back");
  await until(() => page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea")), "the keyboard to be back in the program");
  await typeLine("quit");
  await until(async () => (await consoleRun()).state === "succeeded", "the program to quit");
  await page.getByRole("button", { name: "Start again" }).click();
  const second = async () => { const run = await consoleRun(); return run.state === "running" ? run : undefined; };
  await until(async () => Boolean(await second()), "the program to start again");
  assert.equal((await dialogs()).filter((item) => item.title === "Open terminal program?").length, 1, "an approved program isn't asked about twice");
  const ending = (await second()).id;
  await tab(/Device console/).getByRole("button", { name: /Close/ }).click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByText("Closing its tab ends it.").waitFor();
  await confirm.getByRole("button", { name: "End and close" }).click();
  await until(async () => (await runs()).find((run) => run.id === ending).state === "cancelled", "the closed program to end");

  // A plain terminal reports the same way: whatever runs in the shell may say what it is doing.
  await press(`${mod}+Shift+p`);
  await palette().getByRole("searchbox").fill("new terminal");
  await press("Enter");
  await tab(/Terminal/).waitFor();
  await until(() => page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea")), "the keyboard to be in the terminal");
  await page.waitForTimeout(400);
  await typeLine(String.raw`printf '\033]7501;state=blocked:kind=permission\033\\'`);
  await until(async () => (await tabStatus(/Terminal/)) === "Asks for permission", "the terminal's status on its tab");
  // What a program prints is untrusted: a state the app doesn't know is no report, and a message with control
  // characters in it is dropped (the state alone is shown).
  await typeLine(String.raw`printf '\033]7501;state=owned:msg=aGk=\033\\'`);
  await page.waitForTimeout(300);
  assert.equal(await tabStatus(/Terminal/), "Asks for permission");
  await typeLine(String.raw`printf '\033]7501;state=working:msg=%s\033\\' "$(printf 'a\tb' | base64)"`);
  await until(async () => (await tabStatus(/Terminal/)) === "Working", "the state without its bad message");
  await typeLine(String.raw`printf '\033]7501;state=clear\033\\'`);
  await until(async () => (await tab(/Terminal/).locator(".status-dot").count()) === 0, "the terminal's status to clear");
  // "Working" said as the shell leaves ends with it, even when that last output is read after the exit.
  await typeLine(String.raw`printf '\033]7501;state=working:msg=%s\033\\' "$(printf 'Leaving' | base64)"; exit`);
  await page.waitForTimeout(1500);
  const afterExit = await tab(/Terminal/).locator(".status-dot").getAttribute("aria-label", { timeout: 500 }).catch(() => null);
  assert.ok(afterExit !== "Leaving" && afterExit !== "Working", `an exited terminal still says "${afterExit}"`);

  // File viewers: the CSV opens as the extension's table; the code is one click away; saving goes through its capability.
  await press(`${mod}+p`);
  const quickOpen = page.getByRole("dialog", { name: "Go to file" });
  await quickOpen.getByRole("searchbox").fill("readings");
  await quickOpen.getByRole("option", { name: /readings\.csv/ }).first().click();
  await page.locator(".qa-table-count", { hasText: "3 readings from data/readings.csv" }).waitFor();
  await shot("7-file-viewer", "file-viewer");
  await page.locator(".qa-table-add").click();
  await page.locator(".qa-table-count", { hasText: "4 readings" }).waitFor();
  assert.match(await readFile(join(repo, "data", "readings.csv"), "utf8"), /vbat,4\.02,yes/);
  const show = page.getByRole("radiogroup", { name: "Show" });
  await show.getByRole("radio", { name: "Code" }).click();
  await page.locator(".cm-content", { hasText: "vbat,4.02,yes" }).waitFor();
  assert.equal(await page.locator(".qa-table").count(), 0);
  await show.getByRole("radio", { name: "Table" }).click();
  await page.locator(".qa-table").waitFor();
  // A file no viewer matches is as it was.
  await tab(/README/).click();
  assert.equal(await page.getByRole("radio", { name: "Table" }).count(), 0);

  // Agent sessions, as an integration that hands them off would list them. This one never started (no CLI here).
  assert.deepEqual(await page.evaluate(() => window.qa.agents.sessions()), [{ viewId: "pair", workspaceId: "qa", title: "Pairing", folder: repo, activity: "none", providerId: "claude" }]);

  // Settings ▸ Keyboard shortcuts: every command with its keys and where they come from.
  await press(`${mod}+Shift+p`);
  await palette().getByRole("searchbox").fill("keyboard shortcuts");
  await palette().getByRole("option", { name: /Keyboard Shortcuts/ }).first().click();
  await settings.waitFor();
  assert.equal(await settings.getByText("They apply once you trust the workspace.").count(), 0);
  // The workspace's file asked for ⌘C, which stays the person's.
  await settings.getByRole("alert").filter({ hasText: "mod+c" }).waitFor();
  const list = settings.getByRole("list", { name: "Keyboard shortcuts" });
  await settings.getByRole("searchbox").fill("greet");
  const row = list.getByRole("listitem").filter({ hasText: "lab.greet" });
  await row.waitFor();
  assert.match(await row.innerText(), /Default/);
  await settings.getByRole("searchbox").fill("");
  await shot("8-keyboard-shortcuts", "keyboard-shortcuts");
  await settings.getByRole("searchbox").fill("greet");
  // Change it: the keys pressed are the answer, a sequence included; Enter saves to the person's own file.
  await row.getByRole("button", { name: /^Change/ }).click();
  await settings.getByText("Waiting for a key…").waitFor();
  await press(`${mod}+k`);
  await press(`${mod}+b`);
  await settings.getByText("this takes it over").waitFor();
  await press("Backspace");
  await press(`${mod}+g`);
  await shot("9-recording");
  await press("Enter");
  await settings.getByText(/now runs Bench lab: Greet/).waitFor();
  assert.equal(await settings.isVisible(), true, "Escape and Enter while recording stay with the recorder");
  const first = mac ? "cmd+k cmd+g" : "ctrl+k ctrl+g";
  const old = mac ? "shift+cmd+g" : "ctrl+shift+g";
  assert.deepEqual(await userKeys(), [{ key: old, command: null }, { key: first, command: "lab.greet", args: { tone: "warm" } }]);
  assert.match(await row.innerText(), /Yours/);
  await press("Escape");
  await settings.waitFor({ state: "hidden" });
  await press(`${mod}+Shift+g`);
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole("dialog", { name: "Greet: name" }).count(), 0, "the old key no longer runs it");
  await press(`${mod}+k`);
  await press(`${mod}+g`);
  await page.getByRole("dialog", { name: "Greet: name" }).waitFor();
  await press("Escape");
  // Moving the palette's own key moves the application menu's too; taking it away leaves the menu item without one.
  await writeFile(join(home, "keybindings.json"), JSON.stringify({ version: 1, bindings: [{ key: "mod+shift+p", command: null }, { key: "ctrl+alt+space", command: "commandPalette.open" }] }));
  await until(async () => (await menuKey("workbench-command-palette")) === "Ctrl+Alt+Space", "the menu to follow the new key");
  await press("Control+Alt+Space");
  await palette().waitFor();
  await press("Escape");
  await palette().waitFor({ state: "hidden" });
  await press(`${mod}+Shift+p`);
  await page.waitForTimeout(200);
  assert.equal(await palette().count(), 0);
  // A file that can't be read is reported, and the defaults stand.
  await writeFile(join(home, "keybindings.json"), JSON.stringify({ version: 1, bindings: [{ key: "mod+shift+p", comand: "x" }] }));
  await until(async () => (await menuKey("workbench-command-palette")) === "Shift+Cmd+P", "the defaults to come back");
  // Reset in Settings: the person's entries for the command go.
  await writeFile(join(home, "keybindings.json"), JSON.stringify({ version: 1, bindings: [{ key: "mod+shift+g", command: null }, { key: "mod+k mod+g", command: "lab.greet" }] }));
  await press(`${mod}+,`);
  await settings.waitFor();
  await settings.getByRole("tab", { name: "Keyboard shortcuts" }).click();
  await settings.getByRole("searchbox").fill("greet");
  await until(async () => /Yours/.test(await row.innerText()), "the changed key in Settings");
  await row.getByRole("button", { name: /^Reset/ }).click();
  await settings.getByText(/has its default keys again/).waitFor();
  assert.deepEqual(await userKeys(), []);
  assert.match(await row.innerText(), /Default/);
  // A key the workspace's file holds can only be taken in this workspace's personal file, which is read after it.
  const localKeys = async () => JSON.parse(await readFile(join(repo, ".dimsum", "keybindings.local.json"), "utf8")).bindings;
  await row.getByRole("button", { name: /^Add a key/ }).click();
  await settings.getByText("Waiting for a key…").waitFor();
  await press(`${mod}+k`);
  await press(`${mod}+b`);
  await settings.getByText("this takes it over").waitFor();
  await press("Enter");
  await settings.getByText(/now runs Bench lab: Greet in this workspace/).waitFor();
  assert.deepEqual(await localKeys(), [{ key: mac ? "cmd+k cmd+b" : "ctrl+k ctrl+b", command: "lab.greet" }]);
  assert.deepEqual(await userKeys(), [], "the person's own file can't take a key the workspace holds");
  assert.match(await row.innerText(), /Yours, here/);
  // Taking it away again gives the key back to what the workspace's file says, and Settings says so.
  await row.getByRole("button", { name: mac ? /^Remove ⌘K ⌘B/ : /^Remove Ctrl\+K Ctrl\+B/ }).click();
  await settings.getByText(/It runs Tasks: Run Task… again/).waitFor();
  assert.deepEqual(await localKeys(), []);
  assert.doesNotMatch(await row.innerText(), /Yours, here/);
  await press("Escape");
  await settings.waitFor({ state: "hidden" });
  // The workspace's sequence runs its task again, not the command that had borrowed the key.
  const builds = async () => (await runs()).filter((run) => run.taskId === "lab.build").length;
  const before = await builds();
  await press(`${mod}+k`);
  await press(`${mod}+b`);
  await until(async () => (await builds()) === before + 1, "the workspace's key to run its task again");
  assert.equal(await page.getByRole("dialog", { name: "Greet: name" }).count(), 0);

  // A held key runs its command once, and its repeats aren't passed on to whatever has focus.
  await page.evaluate(() => {
    window.qaRepeats = 0; window.qaRepeatsMade = 0;
    // The window hears every key first, as the bindings do; the document only what they let through.
    window.addEventListener("keydown", (event) => { if (event.repeat) window.qaRepeatsMade++; }, true);
    document.addEventListener("keydown", (event) => { if (event.repeat) window.qaRepeats++; });
  });
  for (const key of [mod, "Shift", "g", "g", "g"]) await page.keyboard.down(key);
  for (const key of ["g", "Shift", mod]) await page.keyboard.up(key);
  await page.getByRole("dialog", { name: "Greet: name" }).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Greet: name" }).count(), 1, "held down, it ran once");
  assert.equal(await page.evaluate(() => window.qaRepeatsMade), 2, "the key repeated");
  assert.equal(await page.evaluate(() => window.qaRepeats), 0, "the repeats of a bound key go no further");
  await press("Escape");

  assert.deepEqual(errors, []);
  console.log(`Customize QA passed (${shots})`);
} catch (error) {
  await shot("failure").catch(() => undefined);
  console.error(`Failed; screenshots in ${shots}. Page errors: ${JSON.stringify(errors)}`);
  throw error;
} finally {
  await app.close();
}
