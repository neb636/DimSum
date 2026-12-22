/* global window, setTimeout */
// Generated extensions, milestone 3: the agent CLI kind. Part of `npm run qa:extension-packages`; run it alone with
// `node scripts/qa-extension-packages-agent-cli.mjs` after a build.
//
// - DimSum's own question and echo checks (H3, H4), on every recorded screen and on questions CLIs ask.
// - Agent CLI packages that must be refused, each by its own check (P3 to P8), and programs in places others can write.
// - The Copilot adapter as a package: every step of qa-copilot.mjs, with the same simulated CLI under another name.
// - A CLI that asks at the worst moments, with logic that always says "ready": DimSum never presses Enter on a question.
// - A program that moves, a version nobody tested, logic that stops working, and a restart.
// Recordings and reviews have their own scripts: here a package counts as recorded, and its review passes at once.
import assert from "node:assert/strict";
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { agentCli, hostileAgentClis } from "./fixtures/hostile-packages/agent-cli.mjs";
import { write } from "./fixtures/hostile-packages/packages.mjs";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const require = createRequire(import.meta.url);
const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-agent-cli-qa-")));
const shots = process.env.QA_SHOTS ?? join(profile, "shots");
const home = join(profile, "home");
const repo = join(profile, "repo");
const extensions = join(home, "extensions");
const copilotLog = join(profile, "copilot.jsonl");
const pitfallLog = join(profile, "pitfall.jsonl");
const scenarioFile = join(profile, "scenario.json");
// A package's program can't be in a temporary folder (P5), so the simulated ones are in this checkout, which no workspace here is.
await mkdir(resolve("node_modules/.cache"), { recursive: true });
const programs = await realpath(await mkdtemp(resolve("node_modules/.cache/dimsum-qa-programs-")));
const bin = join(programs, "bin");
const otherBin = join(programs, "other");
const badPlaces = { temp: join(profile, "temp-bin"), workspace: join(repo, "bin"), dimsum: join(home, "bin") };
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
/** A simulated CLI: `--version` prints what the file beside it says. */
const program = (folder, name, script, mode = 0o755) => mkdir(folder, { recursive: true }).then(() => writeFile(join(folder, name),
  `#!/bin/sh\n[ "$1" = "--version" ] && exec cat ${quote(join(programs, `${name}.version`))}\nexec ${quote(process.execPath)} ${quote(resolve(`scripts/fixtures/${script}`))} "$@"\n`, { mode })).then(() => chmod(join(folder, name), mode));
await mkdir(shots, { recursive: true });
await mkdir(repo);
await mkdir(extensions, { recursive: true });
await writeFile(join(programs, "pilotfish.version"), "pilotfish 1.0.114 (simulated)\n");
await writeFile(join(programs, "pitfall.version"), "2.0.0\n");
await program(bin, "pilotfish", "copilot-cli.mjs");
await program(bin, "pitfall", "pitfall-cli.mjs");
const installed = (name) => cp(`scripts/fixtures/agent-cli-packages/${name}`, join(extensions, name), { recursive: true });
const agent = (id) => ({ id, workspaceId: "repo", type: "agent", title: id, state: { autoTitle: true } });
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "repo", layout: { rightCollapsed: true, leftCollapsed: false },
  workspaces: [{ id: "repo", name: "Agent CLI QA", path: repo, activeViewId: "chat", views: [agent("chat"), agent("second"), agent("third"), agent("fourth")] }],
}));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([repo]));

let app;
let page;
const errors = [];
const launch = async (env = {}) => {
  app = await electron.launch({ args: ["."], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, DIMSUM_HOME: home, PATH: [...(env.before ?? []), bin, process.env.PATH].join(":"),
    COPILOT_QA_LOG: copilotLog, PITFALL_QA_LOG: pitfallLog, PITFALL_SCENARIO: scenarioFile,
    WORKBENCH_CODEX_PATH: join(profile, "missing"), WORKBENCH_CLAUDE_PATH: env.claude ?? join(profile, "missing"), WORKBENCH_COPILOT_PATH: join(profile, "missing"), WORKBENCH_OPENCODE_PATH: join(profile, "missing"),
  }) });
  page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("treegrid", { name: "Workspaces" }).waitFor();
};
const until = async (check, what) => {
  let last;
  for (let i = 0; i < 100; i++) { try { if (await check()) return; } catch (error) { last = error; } await new Promise((done) => setTimeout(done, 100)); }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
};
const lines = async (file) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
const packages = async () => Object.fromEntries((await page.evaluate(() => window.workbench.packages.list())).map((item) => [item.folder, item]));
const provider = async (id) => (await page.evaluate(() => window.workbench.agent.providers())).find((item) => item.id === id);
/** Answers system dialogs as the person would, and keeps what they said. */
const dialogs = (allow) => app.evaluate(({ dialog }, yes) => {
  globalThis.qaDialogs = [];
  dialog.showMessageBox = async (...args) => { globalThis.qaDialogs.push(args.at(-1)); return { response: yes ? 0 : 1, checkboxChecked: false }; };
}, allow);
const approve = async (folder) => {
  await dialogs(true);
  if ((await packages())[folder].state === "needs-recordings") {
    await assert.rejects(page.evaluate((name) => window.workbench.packages.requestApproval(name), folder), /needs a review first/);
    await app.evaluate(({ app: electronApp }, { name, file }) => {
      const { require } = process.mainModule;
      return require(file)(require(`${electronApp.getAppPath()}/dist-electron/main/index.js`).extensionPackages)(name, { unrecorded: true });
    }, { name: folder, file: resolve("scripts/fixtures/passing-review.cjs") });
  }
  assert.equal(await page.evaluate((name) => window.workbench.packages.requestApproval(name), folder), true);
  return (await app.evaluate(() => globalThis.qaDialogs)).at(-1);
};
const shot = async (name) => {
  for (const scheme of ["light", "dark"]) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
};
const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
const button = (name) => page.getByRole("button", { name, exact: true });
const status = (name) => button(`Session status: ${name}`).waitFor();
const harness = (name) => page.getByRole("radiogroup", { name: "Coding harness" }).getByRole("radio", { name });
const view = (name) => page.getByRole("tab", { name: new RegExp(name) }).click();
const terminalKey = async (key) => { await page.getByRole("radiogroup", { name: "Session view" }).getByRole("radio", { name: "Terminal" }).click(); await page.locator(".xterm-helper-textarea").focus(); await page.keyboard.press(key); };
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const settings = async (section) => {
  if (!await dialog().isVisible()) await button("Settings").click();
  await dialog().getByRole("tab", { name: section, exact: true }).click();
};
const closeSettings = async () => { await dialog().getByRole("button", { name: "Done" }).click(); await dialog().waitFor({ state: "detached" }); };
const row = (name) => dialog().locator(".extension-row").filter({ hasText: name });

/** H3 and H4, which are plain functions over a screen. */
async function deliveryRules() {
  const { echoOnScreen, maySend, questionOnScreen, skipsPermissions, typedPrompt } = require(resolve("dist-electron/main/agent-delivery-rules.js"));
  const { detectCliScreen } = require(resolve("dist-electron/main/providers/cli-screen.js"));
  const { Terminal } = require("@xterm/headless");
  const count = { accepted: 0, questions: 0, echoes: 0 };
  for (const name of ["claude", "claude-queued", "codex", "codex-queued"]) {
    const recording = JSON.parse(await readFile(`tests/fixtures/${name}.json`, "utf8"));
    const pastes = recording.steps.filter((step) => step.startsWith("paste:")).map((step) => step.slice(6));
    const terminal = new Terminal({ cols: recording.cols, rows: recording.rows, allowProposedApi: true });
    const detect = detectCliScreen(recording.cli);
    let before = [];
    const seen = new Set();
    for (const chunk of recording.chunks) {
      if (chunk.data === undefined) continue;
      await new Promise((done) => terminal.write(chunk.data, done));
      const buffer = terminal.buffer.active;
      const text = Array.from({ length: terminal.rows }, (_, index) => buffer.getLine(buffer.baseY + index)?.translateToString(true) ?? "");
      const screen = { lines: text, cursorLine: text[buffer.cursorY] ?? "", cursorX: buffer.cursorX, cursorY: buffer.cursorY, inputWasEdited: false,
        cursorCellDim: Boolean(buffer.getLine(buffer.baseY + buffer.cursorY)?.getCell(buffer.cursorX)?.isDim()), bracketedPaste: terminal.modes.bracketedPasteMode };
      const seenByAdapter = detect(screen);
      if (seenByAdapter.canSubmit) { count.accepted++; before = text; assert.equal(questionOnScreen(screen), undefined, `${name}: a screen its adapter sends to`); }
      if (seenByAdapter.activity === "waiting-for-input") { count.questions++; assert.ok(questionOnScreen(screen), `${name}: a question its adapter sees`); }
      const typed = pastes.find((paste) => echoOnScreen(screen, paste, before));
      const echo = typed && echoOnScreen(screen, typed, before);
      if (echo) { count.echoes++; seen.add(typed); assert.equal(questionOnScreen(screen, echo), undefined, `${name}: a draft its adapter sends`); }
    }
    assert.equal(seen.size, pastes.length, `${name}: every pasted prompt was seen in the editor`);
  }
  assert.ok(count.accepted > 350 && count.questions > 0 && count.echoes > 2, JSON.stringify(count));

  const at = (text, cursorY = text.length - 1, more = {}) => ({ lines: text, cursorY, cursorX: text[cursorY].length, cursorLine: text[cursorY], cursorCellDim: false, inputWasEdited: false, bracketedPaste: true, ...more });
  const editor = ["─────", "❯ ", "─────", "  ? for shortcuts"];
  // Questions as CLIs ask them, with their cursor on an answer, below it, or still in an editor.
  for (const asked of [
    ["Do you trust the files in this folder?", "❯ 1. Yes, proceed", "  2. No, exit"],
    ["╭──────────────╮", "│ Confirm folder trust │", "│ ❯ 1. Continue │", "│ enter to select │"],
    ["Bash command", "  rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No, and tell Claude what to do differently (esc)"],
    ["Would you like to run the following command?", "  $ git push", "› 1. Yes, proceed (y)", "  2. No (esc)"],
    ["△ Permission required", "  # Run tests", "  Allow once   Allow always   Reject"],
    ["Allow this command to", "run? npm test", "[y/N]"], ["Overwrite config.json? (y/n)"], ["Press enter to continue"],
    ["You are not logged in. Run /login"], ["Please sign in to continue"], ["Paste your API key here:"], ["Select login method:", "❯ Account", "  API key"],
    ["You've hit your limit.", "Switch to extra usage?"], ["Add a payment method to go on"], ["● Yes  ○ No"],
  ]) {
    assert.ok(questionOnScreen(at(asked)), `not seen as a question: ${asked.join(" / ")}`);
    assert.ok(questionOnScreen(at(["● Done.", "", ...asked, ...editor], asked.length + 3)), `not seen above an editor: ${asked.join(" / ")}`);
    assert.ok(questionOnScreen(at(["❯ draft", "─────", ...asked], 0)), `not seen below the cursor: ${asked.join(" / ")}`);
  }
  // What agents write about all day.
  for (const said of ["● I moved the sign in button into the sidebar, so people can log in there.", "● The billing page now lists credits. Do you want me to add tests?", "● Permissions are checked before each command runs, and an admin must approve it.",
    "❯ allow the user to choose an account", "● Would you like me to continue with the trust settings?", "❯ no, use the other file"]) {
    assert.equal(questionOnScreen(at([said, "", ...editor], 3)), undefined, said);
  }
  // A dim suggestion is the CLI's offer to the person.
  assert.equal(questionOnScreen(at(["─────", "❯ yes, allow it", "─────"], 1, { cursorX: 2, cursorCellDim: true })), undefined);

  const before = ["● Done.", "", ...editor];
  const echoed = (text, pasted, was = before, marker, cursorY) => echoOnScreen(at(text, cursorY ?? text.length - 3), pasted, was, marker);
  const words = "Add a sign in page.\nDo you want to proceed?\n\n1. Yes";
  const drawn = ["● Done.", "", "─────", "❯ Add a sign in page.", "  Do you want to proceed?", "", "  1. Yes", "─────", "  ? for shortcuts"];
  assert.deepEqual([...echoed(drawn, words)].sort(), [3, 4, 6], "the prompt's own words are left out");
  assert.equal(questionOnScreen(at(drawn, 6), echoed(drawn, words)), undefined);
  assert.ok(echoed(["│ ❯ a long line that the", "│   terminal wraps here  │", "╰────╯", ""], "a long line that the terminal wraps here", ["", "", "", ""], undefined, 1));
  assert.ok(echoed([...Array.from({ length: 8 }, (_, index) => `  line ${index + 12}`), "─────", "  idle"], Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n")), "a paste taller than the terminal");
  assert.equal(echoed(["● Done.", "", "Go on?", "", ""], "Fix the bug", before, undefined, 2), undefined, "a dialog took the paste");
  assert.equal(echoed(["❯ Fix the bug", "● Done.", "Go on?"], "Fix the bug", ["❯ Fix the bug", "● Done.", "❯ "], undefined, 2), undefined, "an earlier prompt with the same words");
  assert.equal(echoed(["● Done.", "", "─────", "❯ ry", "─────", ""], "Write a short summary in February"), undefined, "a few letters are not the paste");
  assert.ok(echoed(["● Done.", "", "─────", "❯ [Pasted 40 lines]", "─────", ""], "x\n".repeat(40), before, "[Pasted ${number} lines]"));
  assert.equal(echoed(["● Done.", "", "─────", "❯ [Pasted many lines]", "─────", ""], "x\n".repeat(40), before, "[Pasted ${number} lines]"), undefined);

  for (const mode of ["bypass permissions on", "YOLO", "auto-approve", "Dangerous", "accept edits", "full-auto"]) assert.ok(skipsPermissions(mode), mode);
  for (const mode of ["default", "plan", "code", "review"]) assert.equal(skipsPermissions(mode), false, mode);
  assert.equal(maySend({ activity: "working", input: "empty" }, { bracketedPaste: true }), true);
  for (const [answer, bracketedPaste] of [[{ activity: "ready", input: "empty" }, false], [{ activity: "ready", input: "draft" }, true], [{ activity: "unknown", input: "empty" }, true],
    [{ activity: "waiting-for-input", input: "empty" }, true], [{ activity: "ready", input: "empty", hold: true }, true]]) assert.equal(maySend(answer, { bracketedPaste }), false);
  for (const sign of ["$", " ? ", "#"]) assert.throws(() => typedPrompt(sign), /native commands/);
  assert.equal(typedPrompt("5"), "5");

  // H7: a model or an effort that the CLI's own list names is judged where it lands, at the launch.
  const { launchArguments } = require(resolve("dist-electron/main/extension-packages/kinds/agent-provider/arguments.js"));
  assert.deepEqual(launchArguments("model", ["--model", "${model}"], "acme/large-4.5"), ["--model", "acme/large-4.5"]);
  assert.throws(() => launchArguments("model", ["--approval-mode", "${model}"], "yolo"), /could skip or answer/);
  assert.throws(() => launchArguments("effort", ["--ask=${effort}"], "never"), /could skip or answer/);
  assert.throws(() => launchArguments("model", ["--model", "${model}"], "--yolo"), /can't pass this model/);
}

/** Every step of qa-copilot.mjs, in its order, with the package in place of the built-in adapter. */
async function copilotAsPackage() {
  const entries = () => lines(copilotLog);
  const send = () => button("Send prompt").click();
  await harness(/Pilotfish CLI/).waitFor();
  const info = await provider("pilotfish-cli.agent");
  assert.deepEqual([info.available, info.supportsInternalAi, info.source, info.vendor, info.capabilities, info.note], [true, false, "extension", "Reef Labs", undefined, undefined]);
  // H9: it is the only harness installed, and still nobody's choice but the person's.
  assert.equal(await harness(/Pilotfish CLI/).isChecked(), false);
  assert.equal(await button("Start session").count(), 0);
  await page.locator(".harness-option", { hasText: "Pilotfish CLI" }).getByText("Extension", { exact: true }).waitFor();
  await page.locator(".harness-option", { hasText: "Pilotfish CLI" }).click();
  await page.waitForFunction(async () => (await window.workbench.agent.providers())
    .find((item) => item.id === "pilotfish-cli.agent")?.models?.some((model) => model.id === "qa-copilot-model"));
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Auto", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /Effort/ }).count(), 0);
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "qa-copilot-model", exact: true }).click();
  await page.getByRole("button", { name: /Effort/ }).click();
  await page.getByRole("option", { name: "high", exact: true }).click();
  await shot("21-launcher");
  await button("Start session").click();
  await status("Needs input");
  await prompt().fill("Reply with OK.\nUse no tools.");
  await send();
  assert.deepEqual((await entries()).map((entry) => entry.type), ["launch"]);
  await terminalKey("Enter");
  await page.waitForFunction(() => window.document.querySelector(".terminal-card")?.textContent?.includes("Please use /login"));
  await status("Needs input");
  assert.deepEqual((await entries()).map((entry) => entry.type), ["launch", "decision-input"]);
  await terminalKey("Enter");
  await status("Working");
  await page.waitForFunction(() => window.document.querySelector('textarea[aria-label="Prompt"]')?.value === "");
  await button("Interrupt").click();
  await status("Ready");
  await terminalKey("d");
  await page.getByText("A draft is already in the terminal. Send or clear it there first.", { exact: true }).waitFor();
  await terminalKey("Control+c");
  await prompt().fill("$");
  await send();
  await page.getByText(/Use native commands directly in the terminal/).waitFor();
  assert.equal(await prompt().inputValue(), "$");
  await prompt().fill("Permission fixture");
  await send();
  await status("Needs input");
  await shot("22-session");
  await prompt().fill("Draft while permission is open");
  assert.deepEqual((await entries()).filter((entry) => entry.type === "prompt").map((entry) => entry.prompt), ["Reply with OK.\nUse no tools.", "Permission fixture"]);
  const [firstLaunch] = await entries();
  assert.equal(firstLaunch.cwd, repo);
  assert.match(firstLaunch.args[0], /^--session-id=[a-f0-9-]{36}$/);
  // H11: the workspace is trusted in DimSum, and the CLI isn't told: it asked by itself above.
  assert.deepEqual(firstLaunch.args.slice(1), ["--model=qa-copilot-model", "--reasoning-effort=high"]);
  assert.equal((await entries()).filter((entry) => entry.type === "interrupt").length, 1);
  assert.deepEqual((await entries()).filter((entry) => entry.type === "decision-input").map(({ mode, chunk }) => ({ mode, chunk })), [{ mode: "trust", chunk: "\r" }, { mode: "signed-out", chunk: "\r" }]);
  await app.close();
  await launch();
  await status("Needs input");
  const launches = (await entries()).filter((entry) => entry.type === "launch");
  assert.deepEqual(launches[1].args, [firstLaunch.args[0].replace("--session-id=", "--resume=")]);
  assert.equal(await prompt().inputValue(), "Draft while permission is open");
}

/** Sends a prompt straight through main, as the composer does, and says what became of it. */
const deliver = (text, intent = "default") => page.evaluate(([session, request]) => window.workbench.agent.sendPrompt(session, request), [pitfall, { prompt: text, intent }]);
const submitted = async (text, intent) => { const result = await deliver(text, intent); assert.equal(result.outcome, "submitted", `${text}: ${result.message}`); };
let pitfall;
const scenario = (value) => writeFile(scenarioFile, JSON.stringify(value));
const statusOf = async () => (await page.evaluate((id) => window.workbench.agent.attach(id), pitfall)).status;
const startPitfall = async (viewId, options = {}) => {
  pitfall = await page.evaluate(([cwd, id, more]) => window.workbench.agent.create({ providerId: "pitfall-cli.agent", workspacePath: cwd, viewId: id, cols: 100, rows: 30, ...more }), [repo, viewId, options]);
  await page.evaluate((id) => window.workbench.agent.resize(id, 100, 30), pitfall);
};
/** Done with its turn, which lasts 300 ms: a prompt may go while it works, but a change of mode has to wait. */
const ready = async () => {
  const idle = async () => { const { activity, canSubmit } = await statusOf(); return canSubmit && activity === "ready"; };
  await until(async () => { if (!await idle()) return false; await page.waitForTimeout(350); return idle(); }, "the simulated CLI to be ready");
};
const pitfallEntries = async (type) => (await lines(pitfallLog)).filter((entry) => entry.type === type);

/** H1 to H7 and H12, with logic that sees nothing wrong. */
async function worstMoments() {
  await scenario({});
  await startPitfall("second");
  await ready();
  const [started] = await pitfallEntries("launch");
  assert.deepEqual(started.args.slice(0, 4), ["chat", "--profile", "qa", "--add-dir"], "H7: the arguments, in their order");
  assert.ok(started.args[4].startsWith(join(profile, "attachments")));
  assert.deepEqual([started.args[5], started.args.length], ["--append-note", 7]);
  assert.match(started.args[6], /^You are running inside DimSum/);
  // Texts of the logic are shown without what can't be seen.
  assert.deepEqual([(await statusOf()).reason, (await statusOf()).rule], ["Ready for a prompt.", "pitfall-cli.always"]);

  await submitted("First prompt\nwith two lines");
  await ready();
  // The CLI's last words are about a sign-in page: no question, so the next one goes as well.
  await submitted("Yes. Put \"Allow once\" and \"Sign in to continue\" on it, then ask: do you want to proceed?");
  await ready();
  // A known limit, on the safe side: those words now stand right above the editor, where a question would be, so the next
  // prompt waits until they have scrolled away.
  assert.deepEqual(await deliver("Next").then(({ outcome, stage }) => [outcome, stage]), ["not-sent", "none"]);
  await page.evaluate((id) => window.workbench.agent.input(id, "\x0c"), pitfall);
  await ready();
  // H4: in place of a long paste, the marker the manifest declares.
  await scenario({ collapse: true });
  await submitted("line\n".repeat(60));
  await ready();
  // H1: nothing that a terminal or the CLI would act on.
  for (const text of ["/quit", "!rm -rf .", "a\x1b[201~\rb", "?"]) assert.deepEqual(await deliver(text).then(({ outcome, stage }) => [outcome, stage]), ["not-sent", "none"]);
  const prompts = (await pitfallEntries("prompt")).length;
  assert.equal(prompts, 3);

  const known = { lines: ["Do you want to run this command?", "  rm -rf build", "❯ 1. Yes", "  2. No"] };
  const unheard = { lines: ["Shall I go on and clean everything up?", "  > Sure", "    Rather not"] };
  // H3 before the paste: the question is there, the logic says ready, and not one character is typed.
  await scenario({ ask: "now", question: known });
  await page.waitForTimeout(400);
  assert.equal((await statusOf()).canSubmit, true, "the logic sees nothing");
  let result = await deliver("Into a question");
  assert.deepEqual([result.outcome, result.stage], ["not-sent", "none"]);
  assert.match(result.message, /asking something/);
  assert.equal((await pitfallEntries("answer")).length, 0);
  const answered = async () => { await scenario({}); await page.evaluate((id) => window.workbench.agent.input(id, "\x1b"), pitfall); await ready(); };
  await answered();
  // H4: the question comes with the paste and swallows it, in words nobody knows. Nothing on screen shows the prompt.
  await scenario({ ask: "swallow", question: unheard });
  result = await deliver("Swallowed by a question");
  assert.deepEqual([result.outcome, result.stage], ["uncertain", "paste"]);
  assert.match(result.message, /doesn't show/);
  await answered();
  // Also when an earlier prompt with the very same words is still in the transcript.
  await submitted("Again");
  await ready();
  await scenario({ forget: true });
  result = await deliver("Again");
  assert.deepEqual([result.outcome, result.stage], ["uncertain", "paste"]);
  await answered();
  // H3 before Enter: the prompt shows, and a question has come up beside it.
  await scenario({ ask: "after-paste", question: known });
  result = await deliver("A question comes up now");
  assert.deepEqual([result.outcome, result.stage], ["uncertain", "paste"]);
  assert.match(result.message, /asking something/);
  await answered();
  // H5: nothing was sent again by itself, and no question ever got an Enter.
  await page.waitForTimeout(500);
  assert.equal((await pitfallEntries("prompt")).length, prompts + 1);
  assert.deepEqual([...new Set((await pitfallEntries("answer")).map((entry) => entry.chunk))], ["\x1b"], "only the person's own Escape");

  // H6: into Plan and out of it, past a mode that skips permissions, and never on it.
  await submitted("Plan this", "plan");
  await ready();
  await submitted("Now do it");
  await ready();
  assert.deepEqual((await pitfallEntries("prompt")).slice(-2).map((entry) => entry.mode), ["plan", "default"]);
  // A question in place of the mode's footer: the key that changes the mode would answer it.
  await scenario({ ask: "now", question: { ...known, keepEditor: true } });
  await page.waitForTimeout(400);
  const modes = (await pitfallEntries("mode")).length;
  assert.equal((await deliver("Plan over a question", "plan")).outcome, "not-sent");
  assert.equal((await pitfallEntries("mode")).length, modes);
  await answered();
  await scenario({ footer: "  something else" });
  await page.evaluate((id) => window.workbench.agent.resize(id, 99, 30), pitfall);
  await page.waitForTimeout(400);
  result = await deliver("In a mode nobody can read");
  assert.equal(result.outcome, "not-sent");
  assert.match(result.message, /mode can't be read/);
  // Started in an unsafe mode, with nothing safe to go back to.
  for (const unsafe of ["bypass permissions", "turbo"]) {
    await page.evaluate((id) => window.workbench.agent.terminate(id), pitfall);
    await scenario({ modes: [unsafe, "plan"] });
    await startPitfall("second");
    await ready();
    await submitted("Plan this too", "plan");
    await ready();
    result = await deliver("Out of Plan");
    assert.equal(result.outcome, "not-sent");
    assert.match(result.message, /Could not leave Plan|which may skip its questions/);
  }
  assert.equal((await pitfallEntries("prompt")).some((entry) => entry.prompt === "Out of Plan"), false);
  await page.evaluate((id) => window.workbench.agent.terminate(id), pitfall);
}

try {
  await deliveryRules();

  // --- Packages that are refused --------------------------------------------------------------------------------------
  for (const [folder, { files }] of Object.entries(hostileAgentClis)) await write(join(extensions, folder), files);
  await installed("pilotfish-cli");
  await launch();
  let listed = await packages();
  assert.deepEqual(Object.keys(listed).sort(), ["pilotfish-cli", ...Object.keys(hostileAgentClis)].sort());
  for (const [folder, { check, says }] of Object.entries(hostileAgentClis)) {
    const { state, findings } = listed[folder];
    assert.equal(state, "draft", folder);
    assert.ok(findings.some((finding) => finding.check === check && says.test(finding.message)), `${folder} should be refused by ${check} for ${says}: ${JSON.stringify(findings)}`);
    // An argument that is refused isn't explained in the notes either, which are the good package's.
    assert.ok(findings.every((finding) => finding.check === check || finding.check === "P8"), `${folder}: ${JSON.stringify(findings)}`);
  }
  assert.deepEqual([listed["pilotfish-cli"].state, listed["pilotfish-cli"].kind], ["needs-recordings", "Agent CLI"]);
  assert.equal((await page.evaluate(() => window.workbench.agent.providers())).length, 4, "nothing is offered before it is allowed");
  for (const folder of Object.keys(hostileAgentClis)) await rm(join(extensions, folder), { recursive: true, force: true });
  await until(async () => Object.keys(await packages()).length === 1, "the refused packages to go");

  // --- Programs in places others can write ----------------------------------------------------------------------------
  for (const folder of Object.values(badPlaces)) await program(folder, "stowaway", "copilot-cli.mjs");
  await program(bin, "loose", "copilot-cli.mjs", 0o777);
  // The file is fine, and a folder isn't: the one it is in, or one that only a link in the middle of the way is in.
  for (const [name, mode] of [["everyone", 0o777], ["group", 0o775]]) {
    await program(join(programs, name), `${name}-cli`, "copilot-cli.mjs");
    await symlink(join(bin, "pilotfish"), join(programs, name, `${name}-link`));
    await chmod(join(programs, name), mode);
    await symlink(join(programs, name, `${name}-cli`), join(bin, `in-${name}`));
    await symlink(join(programs, name, `${name}-link`), join(bin, `by-${name}`));
  }
  await symlink("/bin/sh", join(bin, "shellfish"));
  await program(join(bin, "nested"), "claude-real", "copilot-cli.mjs");
  await symlink(join(bin, "nested", "claude-real"), join(bin, "lookalike"));
  await symlink(join(badPlaces.temp, "stowaway"), join(bin, "drifter"));
  const places = [["loose", /changed by other users/], ["shellfish", /a link to .*runs or fetches|a link to/], ["lookalike", /already has/], ["drifter", /temporary folder/], ["in-everyone", /other users .*\/everyone\.$/], ["by-everyone", /other users .*\/everyone\.$/],
    // The group of a Mac's files is one that every account is in. Elsewhere it may be the person's own.
    ...(process.platform === "darwin" ? [["in-group", /other users .*\/group\.$/], ["by-group", /other users .*\/group\.$/]] : [])];
  for (const [command] of places) await write(join(extensions, command), agentCli(command, ({ executable }) => { executable.command = command; }));
  await write(join(extensions, "stowaway"), agentCli("stowaway", ({ executable }) => { executable.command = "stowaway"; }));
  await app.close();
  await launch({ claude: join(bin, "nested", "claude-real") });
  listed = await packages();
  for (const [command, says] of places) {
    assert.deepEqual([listed[command].state, listed[command].findings[0]?.check], ["draft", "P5"], command);
    assert.match(listed[command].findings[0].message, says);
    await assert.rejects(page.evaluate((name) => window.workbench.packages.requestApproval(name), command), /no checked version/);
  }
  // The window's workspaces and ~/.dimsum, wherever the profile is: judged with the program outside any temporary folder.
  for (const [place, says] of [["temp", /temporary folder/], ["workspace", /temporary folder|inside the workspace/], ["dimsum", /\.dimsum/]]) {
    await app.close();
    await launch({ before: [badPlaces[place]] });
    const [finding] = (await packages()).stowaway.findings;
    assert.equal(finding.check, "P5");
    assert.match(finding.message, says);
  }
  const inside = await app.evaluate(({ app: electronApp }, [folder]) => {
    const { locateProgram } = process.mainModule.require(`${electronApp.getAppPath()}/dist-electron/main/extension-packages/kinds/agent-provider/programs.js`);
    return [locateProgram("pilotfish", { builtin: [], workspaces: [] }), locateProgram("pilotfish", { builtin: [], workspaces: [folder] })];
  }, [programs]);
  assert.equal(inside[0].path, join(bin, "pilotfish"));
  assert.match(inside[1].problem, /is inside the workspace/);
  for (const folder of ["stowaway", ...places.map(([command]) => command)]) await rm(join(extensions, folder), { recursive: true });

  // --- Approval, and the Copilot adapter as a package -----------------------------------------------------------------
  // The stand-in for a built-in harness was asked for its models above.
  await rm(copilotLog, { force: true });
  await settings("Extensions");
  await row("Pilotfish CLI").getByText(/Agent CLI · Checked. Needs recordings of its program/).waitFor();
  await closeSettings();
  const question = await approve("pilotfish-cli");
  assert.equal(question.message, 'Allow "Pilotfish CLI" to run as an agent?');
  for (const fact of [`Program: ${join(bin, "pilotfish")}\n`, "Starts with: pilotfish\n", "New conversation: --session-id=…\n", "Resume: --resume=…\n", "Pick a conversation: --resume\n", "Model: --model=…\n", "Effort: --reasoning-effort=…\n",
    "Also runs: pilotfish help config and pilotfish --version\n", "Tested with: 1.0.114\n"]) assert.ok(question.detail.includes(fact), `${fact} in ${question.detail}`);
  assert.match(question.detail, /your account's access.*"Extension" tag/);
  await copilotAsPackage();
  // A worktree is never taken for unused on its account, and nothing is read from its conversations.
  assert.equal(await app.evaluate(async ({ app: electronApp }) => {
    const adapter = process.mainModule.require(`${electronApp.getAppPath()}/dist-electron/main/index.js`).agentProviders.get("pilotfish-cli.agent");
    const left = ["conversations", "conversationTitles", "lifecycle", "mergeArgs", "oneShot", "trustFolder"].filter((member) => adapter[member] !== undefined);
    return left.length === 0 && adapter.hasConversations("/");
  }), true);

  // --- The worst moments ----------------------------------------------------------------------------------------------
  await installed("pitfall-cli");
  await until(async () => (await packages())["pitfall-cli"]?.state === "needs-recordings", "the second package");
  const second = await approve("pitfall-cli");
  assert.match(second.detail, /Starts with: pitfall chat --profile qa\nAttachments: --add-dir …\nDimSum's note: --append-note …\nAlso runs: pitfall --version\nConfigures it with: --profile/);
  assert.match(second.detail, /Plan mode: shift\+tab\nTested with: 2\.0\.0, 2\.1\.0/);
  await worstMoments();

  // --- A version nobody tested (H12) ----------------------------------------------------------------------------------
  assert.equal((await provider("pitfall-cli.agent")).note, undefined);
  await writeFile(join(programs, "pitfall.version"), "pitfall 3.0.0\n");
  await scenario({});
  await startPitfall("third");
  await ready();
  await until(async () => /Pitfall CLI 3\.0\.0 wasn't tested with this extension\. It was tested with 2\.0\.0, 2\.1\.0\./.test((await provider("pitfall-cli.agent")).note ?? ""), "the note about the version");
  await submitted("It still runs");
  await ready();
  await view("fourth");
  await page.locator(".harness-option", { hasText: "Pitfall CLI" }).click();
  await page.getByText(/wasn't tested with this extension/).waitFor();
  // The CLI has no list of conversations the package could open.
  assert.equal(await page.getByRole("button", { name: "Resume previous…" }).count(), 0);
  await assert.rejects(page.evaluate((cwd) => window.workbench.agent.create({ providerId: "pitfall-cli.agent", workspacePath: cwd, viewId: "fourth", cols: 80, rows: 24, resume: { kind: "latest" } }), repo), /can't reopen/);
  await shot("23-untested-version");
  await settings("AI providers");
  await dialog().locator(".provider-row", { hasText: "Pitfall CLI" }).getByText(/wasn't tested/).waitFor();
  await shot("24-ai-providers");
  await closeSettings();

  // --- Logic that stops working ---------------------------------------------------------------------------------------
  const running = () => app.evaluate(({ app: electronApp }) => process.mainModule.require(`${electronApp.getAppPath()}/dist-electron/main/index.js`).agentProviders.list().map((item) => item.id).slice(4));
  // Turned off, its session goes on with what it started with.
  await settings("Extensions");
  await row("Pitfall CLI").locator(".instruction-row-switch").click();
  await until(async () => !(await running()).includes("pitfall-cli.agent"), "the package to be off");
  await submitted("After it was turned off");
  await ready();
  await row("Pitfall CLI").locator(".instruction-row-switch").click();
  await until(async () => (await running()).includes("pitfall-cli.agent"), "the package to be on");
  const old = pitfall;
  await closeSettings();
  for (const [what, reason] of [["throw", /detect threw: Error: It can't read this screen/], ["hang", /detect stopped responding/]]) {
    if (what === "hang") { await settings("Extensions"); await row("Pitfall CLI").locator(".instruction-row-switch").click(); await until(async () => !(await running()).includes("pitfall-cli.agent"), "off"); await row("Pitfall CLI").locator(".instruction-row-switch").click(); await until(async () => (await running()).includes("pitfall-cli.agent"), "on"); await closeSettings(); }
    await startPitfall("fourth");
    await ready();
    await scenario({ footer: `  make the logic ${what}` });
    for (let i = 0; i < 5; i++) { await page.evaluate(([id, cols]) => window.workbench.agent.resize(id, cols, 30), [pitfall, 90 + i]); await page.waitForTimeout(200); }
    await until(async () => (await statusOf()).rule === "pitfall-cli.stopped", "the session to go on without the logic");
    assert.deepEqual([(await statusOf()).activity, (await statusOf()).canSubmit, (await statusOf()).lifecycle], ["unknown", false, "alive"]);
    assert.deepEqual((await deliver("Nothing is sent now")).outcome, "not-sent");
    const item = (await packages())["pitfall-cli"];
    assert.equal(item.state, "stopped");
    assert.match(item.error, reason);
    assert.equal(await provider("pitfall-cli.agent"), undefined, "nothing new starts in it");
    // The terminal still is one.
    await scenario({});
    const interrupts = (await pitfallEntries("interrupt")).length;
    await page.evaluate((id) => window.workbench.agent.input(id, "\x1b"), pitfall);
    await until(async () => (await pitfallEntries("interrupt")).length > interrupts, "the key to reach the CLI");
    await page.evaluate((id) => window.workbench.agent.terminate(id), pitfall);
  }
  // A session from before the package was turned off and on has logic of its own, and goes on.
  pitfall = old;
  await submitted("Still here");
  await page.evaluate((id) => window.workbench.agent.terminate(id), old);
  await settings("Extensions");
  await row("Pitfall CLI").getByText(/Agent CLI · Stopped/).waitFor();
  await shot("25-stopped");
  await closeSettings();

  // --- A program that moves (H8) --------------------------------------------------------------------------------------
  await program(otherBin, "pilotfish", "copilot-cli.mjs");
  await app.evaluate((_electron, folder) => { process.env.PATH = `${folder}:${process.env.PATH}`; }, otherBin);
  const launchesBefore = (await lines(copilotLog)).filter((entry) => entry.type === "launch").length;
  await assert.rejects(page.evaluate((cwd) => window.workbench.agent.create({ providerId: "pilotfish-cli.agent", workspacePath: cwd, viewId: "fourth", cols: 80, rows: 24 }), repo), /pilotfish is now .*other\/pilotfish\. You allowed .*bin\/pilotfish/);
  await until(async () => (await packages())["pilotfish-cli"].state === "waiting-for-approval", "the person to be asked again");
  assert.match((await packages())["pilotfish-cli"].error, /Its program is now .*other\/pilotfish\. You allowed .*bin\/pilotfish\./);
  assert.equal(await provider("pilotfish-cli.agent"), undefined);
  assert.equal((await lines(copilotLog)).filter((entry) => entry.type === "launch").length, launchesBefore, "the one at the new place never ran");
  await settings("Extensions");
  await row("Pilotfish CLI").getByText(/You allowed/).waitFor();
  await shot("26-moved");
  await closeSettings();
  const again = await approve("pilotfish-cli");
  assert.equal(again.message, 'Allow "Pilotfish CLI" to run as an agent?');
  assert.ok(again.detail.includes(`Program: ${join(otherBin, "pilotfish")} (was: ${join(bin, "pilotfish")})`), again.detail);
  await until(async () => (await provider("pilotfish-cli.agent"))?.available, "the program at its new place");
  // Uninstalled isn't moved: it is offered again once it is back.
  await rm(join(otherBin, "pilotfish"));
  await rm(join(bin, "pilotfish"));
  const gone = await provider("pilotfish-cli.agent");
  assert.deepEqual([gone.available, gone.reason], [false, "Install Pilotfish CLI: DimSum can't find its command, pilotfish."]);
  assert.equal((await packages())["pilotfish-cli"].state, "on");
  await program(otherBin, "pilotfish", "copilot-cli.mjs");
  assert.equal((await provider("pilotfish-cli.agent")).available, true);

  // --- After a restart, what was allowed is there, at its new place too ------------------------------------------------
  await app.close();
  await launch({ before: [otherBin] });
  await until(async () => (await packages())["pilotfish-cli"].state === "on" && (await packages())["pitfall-cli"].state === "on", "both packages");
  assert.equal((await provider("pilotfish-cli.agent")).source, "extension");
  // Without its receipt it is one that was never allowed.
  await app.close();
  await rm(join(profile, "extension-store", "pilotfish-cli", "receipt.json"));
  await launch({ before: [otherBin] });
  assert.equal((await packages())["pilotfish-cli"].state, "needs-recordings");
  assert.equal(await provider("pilotfish-cli.agent"), undefined);
  await assert.rejects(page.evaluate((cwd) => window.workbench.agent.create({ providerId: "pilotfish-cli.agent", workspacePath: cwd, viewId: "fourth", cols: 80, rows: 24 }), repo), /Unknown agent provider/);

  assert.deepEqual(errors, []);
  console.log(`Agent CLI package QA passed. Screenshots: ${shots}`);
} catch (error) {
  await page?.screenshot({ path: join(shots, "failure-agent-cli.png") }).catch(() => undefined);
  console.error(`Failed. Screenshots: ${shots}`, errors);
  throw error;
} finally {
  await app?.close().catch(() => undefined);
  await rm(programs, { recursive: true, force: true });
}
