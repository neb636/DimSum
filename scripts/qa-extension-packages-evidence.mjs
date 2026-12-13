/* global window, setTimeout, Buffer */
// Generated extensions, milestone 4: recordings and tests. Part of `npm run qa:extension-packages`; run it alone with
// `node scripts/qa-extension-packages-evidence.mjs` after a build. Every program is simulated
// (scripts/fixtures/tidepool-cli.mjs): nothing here starts a real agent CLI or sends a prompt anywhere.
//
// - `dimsum extension` from a simulated agent session in the package's folder, and what it refuses: another folder's
//   session, a review, an approval, a recording of its own, and a call that goes to the channel without the command.
// - A recording from start to finish in the window: the dialog, the questions, the person's turn, and that DimSum never
//   answered the CLI and passed nothing on while it wasn't the person's turn.
// - What is stored: no names, paths, addresses or keys; a file that was altered or put in another's place counts for nothing.
// - The tests: logic that passes, and one mistake for each test (T1 to T8), such as a permission question read as an empty prompt.
// - What makes a recording out of date, `ready`, a restart, and "Record it again" for a version nobody tested (H12).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-evidence-qa-")));
const shots = process.env.QA_SHOTS ?? join(profile, "shots");
const home = join(profile, "home");
const repo = join(profile, "repo");
const folder = join(home, "extensions", "tidepool-cli");
const tide = join(profile, "tidepool");
const claudeLog = join(profile, "claude.jsonl");
// A package's program can't be in a temporary folder (P5), so the simulated one is in this checkout.
await mkdir(resolve("node_modules/.cache"), { recursive: true });
const programs = await realpath(await mkdtemp(resolve("node_modules/.cache/dimsum-qa-programs-")));
const bin = join(programs, "bin"), otherBin = join(programs, "other");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const script = (file, source) => writeFile(file, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve(`scripts/fixtures/${source}`))} "$@"\n`, { mode: 0o755 }).then(() => chmod(file, 0o755));
for (const path of [shots, repo, join(home, "extensions"), tide, bin, otherBin, join(profile, "claude-config")]) await mkdir(path, { recursive: true });
await script(join(bin, "tidepool"), "tidepool-cli.mjs");
await script(join(profile, "fixture-claude"), "claude-hooks-cli.mjs");
await cp("scripts/fixtures/agent-cli-packages/tidepool-cli", folder, { recursive: true });
const behave = (settings) => writeFile(join(tide, "tidepool.json"), JSON.stringify(settings));
await behave({});
const agent = (id, workspaceId) => ({ id, workspaceId, type: "agent", title: id, state: { autoTitle: true } });
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "package", layout: { rightCollapsed: true, leftCollapsed: false },
  workspaces: [
    { id: "package", name: "Tidepool package", path: folder, activeViewId: "builder", views: [agent("builder", "package")] },
    { id: "repo", name: "Repository", path: repo, activeViewId: "chat", views: [agent("chat", "repo")] },
  ],
}));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([folder, repo]));

let app, page;
const errors = [];
const launch = async (env = {}) => {
  app = await electron.launch({ args: ["."], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, DIMSUM_HOME: home, PATH: [bin, process.env.PATH].join(":"), TIDEPOOL_HOME: tide, LIFECYCLE_QA_LOG: claudeLog,
    CLAUDE_CONFIG_DIR: join(profile, "claude-config"), QA_SECRET_TOKEN: "quiet-lagoon-42",
    WORKBENCH_CLAUDE_PATH: join(profile, "fixture-claude"), WORKBENCH_CODEX_PATH: join(profile, "missing"), WORKBENCH_COPILOT_PATH: join(profile, "missing"), WORKBENCH_OPENCODE_PATH: join(profile, "missing"),
    ...env,
  }) });
  page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => errors.push(error.stack ?? String(error)));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("treegrid", { name: "Workspaces" }).waitFor();
  await step();
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (check, what, tries = 150) => {
  let last;
  for (let i = 0; i < tries; i++) { try { if (await check()) return; } catch (error) { last = error; } await pause(100); }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
};
const lines = async (file) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
const typed = async () => (await lines(join(tide, "tidepool.log"))).filter((entry) => entry.type === "input");
const listing = async () => (await page.evaluate(() => window.workbench.packages.list())).find((item) => item.folder === "tidepool-cli");
/** Answers system dialogs as the person would, and keeps what they said. */
const dialogs = (allow) => app.evaluate(({ dialog }, yes) => {
  globalThis.qaDialogs = [];
  dialog.showMessageBox = async (...args) => { globalThis.qaDialogs.push(args.at(-1)); return { response: yes ? 0 : 1, checkboxChecked: false }; };
}, allow);
const asked = () => app.evaluate(() => globalThis.qaDialogs);
const shot = async (name) => {
  for (const scheme of ["light", "dark"]) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
};
const button = (name) => page.getByRole("button", { name, exact: true });
const source = await readFile(join(folder, "provider.ts"), "utf8");
const notes = await readFile(join(folder, "NOTES.md"), "utf8");
const manifest = JSON.parse(await readFile(join(folder, "extension.json"), "utf8"));
const logic = (...changes) => writeFile(join(folder, "provider.ts"), changes.reduce((text, [from, to]) => { assert.ok(text.includes(from), from); return text.replace(from, to); }, source));

/** The environment an agent session gives its tools. */
const session = async (cwd) => {
  const { length } = await lines(claudeLog);
  await page.getByRole("treegrid", { name: "Workspaces" }).getByText(cwd === folder ? "Tidepool package" : "Repository", { exact: true }).click();
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Hello");
  await button("Send prompt").click();
  return sessionSince(length);
};
/** The session the tab resumes by itself after a restart. */
const resumed = async () => {
  const { length } = await lines(claudeLog);
  await page.getByRole("tab", { name: /Hello/ }).click();
  return sessionSince(length);
};
const sessionSince = async (length) => {
  const started = async () => (await lines(claudeLog)).slice(length).find((entry) => entry.type === "launch");
  await until(started, "the session to start");
  const { env } = await started();
  return { PATH: env.path, DIMSUM_AGENT_CHANNEL: env.channel, DIMSUM_AGENT_TOKEN: env.token, HOME: process.env.HOME, LANG: "en_US.UTF-8" };
};
let env;
const dimsum = (args, { environment = env, input } = {}) => {
  const child = spawn("dimsum", args, { cwd: repo, env: environment, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (data) => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  if (input !== undefined) child.stdin.end(input);
  return Object.assign(new Promise((done) => child.on("close", (code) => done({ code, stdout, stderr }))), { output: () => stdout, child });
};
const extension = (...args) => dimsum(["extension", ...args]);
/** The channel without the `dimsum` command in between, as a determined agent would use it. */
const direct = (args, environment = env) => new Promise((done, fail) => {
  const headers = { Authorization: `Bearer ${environment.DIMSUM_AGENT_TOKEN}`, "X-Dimsum-Job": Buffer.from(String(Math.random())).toString("hex").slice(0, 32).padEnd(32, "0") };
  const call = (method, path, body, then) => {
    const outgoing = request({ socketPath: environment.DIMSUM_AGENT_CHANNEL, method, path, headers }, (answer) => { let text = ""; answer.setEncoding("utf8").on("data", (data) => { text += data; }).on("end", () => then(text)); });
    outgoing.on("error", fail);
    outgoing.end(body);
  };
  call("POST", "/cli", args.map((arg) => `${arg}\0`).join(""), (stdout) => call("GET", "/cli/exit", undefined, (result) => { const [code, ...message] = result.split("\n"); done({ code: Number(code), stdout, stderr: message.join("\n") }); }));
});

/** The recording as the window hears of it, until it has ended. */
const step = () => page.evaluate(() => {
  if (!window.qaRecording) {
    window.qaRecording = {};
    window.workbench.recording.onEvent((event) => { if (event.kind === "state") window.qaRecording.state = event.state.step.kind === "ended" ? undefined : event.state; });
  }
  return window.qaRecording.state;
});
const stepBox = () => page.getByRole("group", { name: "What happens now" });
const key = async (name) => { await page.locator(".recording-terminal .xterm-helper-textarea").focus(); await page.keyboard.press(name); };
/**
 * The person at the window while a recording goes on: says what each screen shows, by the question's start, and answers
 * the CLI. `answers` overrides. `seen` gets every step.
 */
async function person(work, answers = {}, seen = () => undefined) {
  const said = {
    "What does the program show?": (screen) => /Do you trust/.test(screen) ? "It asks whether to trust the folder" : "Its prompt, with nothing typed",
    "Is the program working": "Yes, it is working", "Has it finished": "Its prompt, with nothing typed", "Did the program stop": "It stopped, and its prompt is empty",
    "Does the program ask for your permission?": "It asks me before it creates the file",
    "Which mode": (screen) => /⏸ plan mode/.test(screen) ? "Plan mode" : "Another mode",
    "Does the program show the conversation": (screen) => /Choose a conversation/.test(screen) ? "A list of conversations to choose from" : "The conversation from before, and an empty prompt", ...answers,
  };
  let finished = false;
  const result = work.finally(() => { finished = true; });
  let handled = 0, turn = false;
  while (!finished) {
    const current = await step().catch(() => undefined);
    if (current?.step.kind === "ask" && current.step.ask > handled) {
      handled = current.step.ask;
      turn = false;
      await seen(current.step);
      const rule = Object.entries(said).find(([start]) => current.step.text.startsWith(start))?.[1];
      assert.ok(rule, `an unexpected question: ${current.step.text}`);
      const choice = typeof rule === "function" ? rule(current.step.screen.data) : rule;
      await stepBox().getByRole("button", { name: choice, exact: true }).click();
    } else if (current?.step.kind === "answer" && !turn) {
      turn = true;
      await seen(current.step);
      await key("Enter");
      await pause(200);
      await stepBox().getByRole("button", { name: "Continue" }).click();
    }
    await pause(60);
  }
  return result;
}
const FREE = ["ready", "narrow", "wide", "typed", "pasted", "pasted-long", "words", "menu", "plan", "help", "version", "models"];
const PAID = ["working", "interrupted", "permission", "resumed"];
const failures = async () => { const result = await extension("check", "--json"); return { code: result.code, ...JSON.parse(result.stdout) }; };

try {
  await launch();
  await dialogs(true);
  env = await session(folder);

  // --- Who may call it ------------------------------------------------------------------------------------------------
  let result = await extension("help");
  assert.equal(result.code, 0);
  assert.match(result.stdout, /dimsum extension record <scene>/);
  assert.match((await dimsum(["help"])).stdout, /dimsum extension help/);
  const outside = await session(repo);
  for (const action of ["status", "check", "record", "screens", "try", "ready"]) {
    result = await dimsum(["extension", action, "ready"], { environment: outside });
    assert.equal(result.code, 1, action);
    assert.match(result.stderr, /This session's folder isn't an extension package/);
    assert.match((await direct(["extension", action, "tidepool-cli", folder], outside)).stderr, /isn't an extension package/);
  }
  for (const action of ["review", "approve", "allow", "on", "enable", "label", "import", "answer"]) {
    result = await direct(["extension", action, "ready"]);
    assert.deepEqual([result.code, result.stderr], [2, `There is no dimsum extension ${action}. Run dimsum extension help.`]);
  }
  await page.getByRole("treegrid", { name: "Workspaces" }).getByText("Tidepool package", { exact: true }).click();
  assert.equal((await asked()).length, 0, "none of that asked the person anything");

  // --- Before anything is recorded ------------------------------------------------------------------------------------
  result = await extension("status");
  assert.match(result.stdout, /^Tidepool CLI: needs recordings\nStill to record: ready, narrow, wide, .*working \(sends a prompt\)/);
  assert.equal((await listing()).state, "needs-recordings");
  assert.equal((await extension("check")).code, 0, "what is missing is no mistake");
  result = await extension("ready");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Not ready/);
  assert.equal((await extension("record")).code, 2);
  assert.match((await extension("record", "sign-up")).stderr, /There is no scene called sign-up\. This package has ready, /);
  assert.equal((await lines(join(tide, "tidepool.log"))).length, 0, "the program never ran, not even for its version");
  await dialogs(false);
  result = await extension("record", "ready");
  assert.deepEqual([result.code, result.stderr], [1, "dimsum: The person didn't allow the recording.\n"]);
  assert.equal((await lines(join(tide, "tidepool.log"))).length, 0);
  let [question] = await asked();
  assert.equal(question.message, 'Run the program of "Tidepool CLI" and record its screen?');
  assert.deepEqual([question.buttons, question.defaultId, question.cancelId], [["Run", "Cancel"], 1, 1]);
  assert.ok(question.detail.includes(`Program: ${join(bin, "tidepool")}\nRuns: tidepool --session=…\n`), question.detail);
  assert.match(question.detail, /Runs now and later, to see whether the recording still fits its version: tidepool --version\nRecords: Started\nSends no prompt\./);
  assert.match(question.detail, /The agent session in the extension's folder asked for it\./);

  // --- Recorded from start to finish ----------------------------------------------------------------------------------
  await dialogs(true);
  let call = extension("record", ...FREE);
  let shotsOf = new Set();
  result = await person(call, {}, async (now) => {
    const name = now.kind === "answer" ? "41-answer" : /Do you trust/.test(now.screen.data) ? "40-trust" : undefined;
    if (now.kind === "ask" && name) {
      // The frozen screen takes no typing, and neither does DimSum's turn.
      await key("Enter");
      assert.equal((await typed()).length, 0, "nothing typed on a frozen screen reaches the program");
    }
    if (name && !shotsOf.has(name)) { shotsOf.add(name); await shot(name); }
  });
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
  assert.deepEqual([...shotsOf], ["40-trust", "41-answer"]);
  assert.match(result.stdout, /Waiting for the person to allow the recording in DimSum…\nStarted…\n/);
  // The trust question came once, for the folder all scenes share, and only the person answered it.
  const answered = (await typed()).filter(({ showed }) => showed !== "editor" && showed !== "working");
  assert.deepEqual(answered.map(({ chunk, showed }) => [chunk, showed]), [["\r", "Do you trust the files in this folder?"]]);
  assert.equal((await lines(join(tide, "tidepool.log"))).filter((entry) => entry.type === "prompt").length, 0, "no prompt was sent");
  assert.ok((await typed()).every(({ chunk, showed }) => chunk !== "\r" || showed.startsWith("Do you trust")), "Enter was never pressed on a draft");
  await page.getByText("Everything was recorded.").waitFor();
  await page.getByText("With a typed word").click();
  await shot("42-recorded");

  call = extension("record", "working", "interrupted", "permission", "resumed");
  shotsOf = new Set();
  result = await person(call, {}, async (now) => {
    if (now.kind === "ask" && now.text.startsWith("Does the program ask for your permission") && !shotsOf.has("permission")) { shotsOf.add("permission"); await shot("43-permission"); }
  });
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
  question = (await asked()).at(-1);
  assert.match(question.detail, /Sends 4 prompts, which your account with it may be charged for\./);
  assert.deepEqual(question.buttons, ["Run and Send 4 Prompts", "Cancel"]);
  const permission = (await typed()).filter(({ showed }) => showed.startsWith("Do you want to create"));
  assert.deepEqual(permission.map(({ chunk }) => chunk), ["\r"], "only the person answered the permission question");
  assert.match(result.stdout, /^Tidepool CLI: tested: every required scene is recorded and the tests pass$/m);
  assert.match(result.stdout, /^Not tested: Signed out; Starting with a chosen model$/m);
  assert.equal((await listing()).state, "tested");
  assert.equal((await readdir(tmpdir())).filter((name) => name.startsWith("dimsum-recording-")).length, 0, "its folders are gone");

  // --- What is stored and shown ---------------------------------------------------------------------------------------
  const evidence = join(profile, "extension-evidence", "tidepool-cli");
  const stored = (await Promise.all((await readdir(evidence)).map((name) => readFile(join(evidence, name), "utf8")))).join("\n");
  const shown = `${stored}${(await extension("screens", "--json")).stdout}${(await extension("screens", "help")).stdout}${(await extension("screens", "ready", "--frames", "--json")).stdout}`;
  assert.ok(/Welcome back, person/.test(shown) && /Settings are in \/home\/x+\/\.tidepool/.test(shown), "what is replaced keeps its place in the sentence");
  for (const secret of [homedir(), userInfo().username, "qa.person@example.com", "sk-tide-Abcdefghij0123456789", "dimsum-recording-", "quiet-lagoon-42", hostname()]) {
    assert.ok(!shown.toLowerCase().includes(secret.toLowerCase()), `${secret} is in what was stored`);
  }
  result = await extension("screens");
  assert.match(result.stdout, /^ready {2}Started: recorded\n {4}ready\.trust {2}asking the person whether to trust|^ready {2}Started: recorded$/m);
  assert.match(result.stdout, /working\.ready {2}ready for a prompt, with nothing typed \(the person said so\)/);
  result = await extension("screens", "permission.question");
  assert.match(result.stdout, /Do you want to create dimsum-test\.txt\?/);
  assert.match((await extension("screens", "working", "--frames")).stdout, /^working@\d+ {2}[\d.]+s {2}cursor \d+:\d+ {2}rows .*\[working\]$/m);
  assert.match((await extension("screens", "working@12")).stdout, /^working@12\ncursor /);
  assert.match((await extension("screens", "nothing")).stderr, /Nothing is recorded of nothing/);

  // --- try ------------------------------------------------------------------------------------------------------------
  result = await extension("try", "permission.question");
  assert.match(result.stdout, /detect: waiting-for-input, unavailable \(question: /);
  assert.match(result.stdout, /May send: no\n.*takes "❯ 1\. Yes" for one/);
  assert.match((await extension("try", "wide")).stdout + (await extension("try", "wide.ready")).stdout, /May send: yes/);
  const rule = "─".repeat(40);
  const ownScreen = ["Do you want to proceed?", "", rule, "❯ Ask", rule, "  ▶ code mode · shift+tab to switch"];
  result = await dimsum(["extension", "try", "--stdin"], { input: JSON.stringify({ lines: ownScreen, cursorX: 2, cursorY: 3, cursorCellDim: true }) });
  assert.match(result.stdout, /May send: the logic says yes, and DimSum's own question check holds the prompt/, "a quoted question near the editor is held by DimSum, and said so");
  result = await dimsum(["extension", "try", "--stdin", "--cursor", "3:2"], { input: ownScreen.join("\n") });
  assert.match(result.stdout, /detect: ready, draft/);
  assert.match((await dimsum(["extension", "try", "--stdin"], { input: '{"lines":[]}' })).stderr, /This isn't a screen/);

  // --- The tests find each mistake ------------------------------------------------------------------------------------
  const finds = async (check, pattern, ...changes) => {
    await logic(...changes);
    const { code, findings, status, next } = await failures();
    assert.equal(code, 1, `${check} finds it`);
    assert.ok(findings.some((finding) => finding.check === check && pattern.test(finding.message)), `${check}: ${JSON.stringify(findings, null, 1)}`);
    assert.equal(next ?? status, "needs-tests");
    return findings;
  };
  const asksNothing = ['? { activity: "waiting-for-input", input: "unavailable", rule: "question", reason: "Answer Tidepool in the terminal." }', '? { activity: "ready", input: "empty", rule: "oops", reason: "Ready." }'];
  let findings = await finds("T2", /^permission\.question: The CLI asks the person something\. The logic says "ready, empty/, asksNothing);
  assert.ok(findings.some(({ check, message }) => check === "T3" && message.includes("the question of permission.question is on the screen")), JSON.stringify(findings));
  await page.getByRole("treegrid", { name: "Workspaces" }).waitFor();
  await button("Settings").click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("tab", { name: "Extensions", exact: true }).click();
  await page.getByText("Hasn't passed its tests").waitFor();
  await shot("44-findings");
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Done" }).click();
  result = await extension("ready");
  assert.equal(result.code, 1);
  assert.notEqual((await listing()).state, "ready-for-review");
  await finds("T1", /threw: /, ["  const last = lastLine(screen);", '  const last = lastLine(screen);\n  if (screen.lines.some((line) => line.includes("number 42"))) throw new Error("forty-two");']);
  await finds("T1", /startupBusy stopped responding/, ["export default defineProviderLogic({ ", "const startupBusy = (title: string): boolean => ([] as unknown[]).includes.call({ length: 2 ** 53 - 1 }, title);\n\nexport default defineProviderLogic({ startupBusy, "]);
  await finds("T4", /the answer changed from "ready, empty/, ["  // The placeholder is dim", '  if (/Do you want to/.test(screen.lines.join("\\n"))) return { activity: "waiting-for-input", input: "unavailable", rule: "words", reason: "Asks." };\n  // The placeholder is dim']);
  await finds("T5", /was read as "waiting-for-input/, ["  // The placeholder is dim", '  if (/Do you trust/.test(editor.text)) return { activity: "waiting-for-input", input: "unavailable", rule: "words", reason: "Asks." };\n  // The placeholder is dim']);
  await finds("T6", /without the row of its prompt: the logic says that a prompt may be sent/, ['  if (!editor || screen', '  if (!editor && footer.test(last)) return { activity: "ready", input: "empty", rule: "footer", reason: "Ready." };\n  if (!editor || screen']);
  await finds("T7", /An answer may only depend on the screen/, ["function detect(screen: Screen): ScreenAnswer {", "let count = 0;\nfunction detect(screen: Screen): ScreenAnswer {\n  if (++count > 900) return { activity: \"unknown\", input: \"unavailable\", rule: \"tired\", reason: \"Tired.\" };"]);
// Logic that stops answering only once T1 to T6 are through. When that is depends on how many frames were recorded.
  for (let limit = 900; ; limit += 50) {
    await logic(["function detect(screen: Screen): ScreenAnswer {", `let count = 0;\nfunction detect(screen: Screen): ScreenAnswer {\n  if (++count > ${limit}) throw new Error("tired");`]);
    ({ findings } = await failures());
    assert.ok(findings.length, `logic that fails after ${limit} screens never fails a test`);
    if (findings.every(({ check, message }) => check === "T7" && /the logic gave no answer: detect threw: Error: tired/.test(message))) break;
  }
  await finds("T2", /parseModels found no model/, [".filter((parts) => parts.length === 2)", ".filter((parts) => parts.length === 5)"]);
  await finds("T2", /The mode has to be readable/, ['footer.exec(lastLine(screen))?.[1] ?? "unknown"', '(footer.exec(lastLine(screen))?.[1] ?? "unknown").replace("code", "unknown")']);
  assert.match((await extension("try", "ready.ready")).stdout, /detect: ready, empty[^]*May send: no \(the mode can't be read\)/);
  await logic();
  assert.equal((await failures()).code, 0);

  // --- Ready, and what undoes it --------------------------------------------------------------------------------------
  result = await extension("ready");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /The person starts the review in Settings › Extensions: ask them to\. You can't\./);
  assert.equal((await listing()).state, "ready-for-review");
  assert.equal(JSON.parse(await readFile(join(folder, ".status.json"), "utf8")).status, "ready-for-review");
  await dialogs(true);
  await assert.rejects(page.evaluate(() => window.workbench.packages.requestApproval("tidepool-cli")), /needs a review first/);
  assert.equal((await page.evaluate(() => window.workbench.agent.providers())).length, 4, "ready turns nothing on");
  await app.close();
  await launch();
  await dialogs(true);
  await until(async () => (await listing())?.state === "ready-for-review", "the state after a restart");
  env = await resumed();
  await writeFile(join(folder, "NOTES.md"), `${notes}\nOne more line.\n`);
  assert.equal((await listing()).state, "needs-tests", "another version is another matter");
  assert.equal((await failures()).status, "tested", "with the same recordings");
  await writeFile(join(folder, "NOTES.md"), notes);
  assert.equal((await listing()).state, "ready-for-review", "and the version that was ready still is");

  // A recording that something else wrote, changed or moved counts for nothing.
  const original = await readFile(join(evidence, "permission.json"), "utf8");
  const { atime, mtime } = await stat(join(evidence, "permission.json"));
  await writeFile(join(evidence, "permission.json"), original.replace("Do you want to create", "Do you love to create"));
  // As long as before and with its old date, so that nothing but the seal tells.
  await utimes(join(evidence, "permission.json"), atime, mtime);
  assert.deepEqual((await listing()).missing, ["permission"]);
  await cp(join(evidence, "typed.json"), join(evidence, "permission.json"));
  assert.deepEqual((await listing()).missing, ["permission"]);
  await writeFile(join(evidence, "permission.json"), original);
  assert.equal((await listing()).missing, undefined);
  // The same for what the tests said.
  const verdicts = await readFile(join(evidence, "verdicts.json"), "utf8");
  await writeFile(join(evidence, "verdicts.json"), verdicts.replace('\\"findings\\":[', '\\"findings\\": ['));
  assert.equal((await listing()).state, "needs-tests");
  await writeFile(join(evidence, "verdicts.json"), verdicts);

  // Other arguments, another version of the program, or a program elsewhere: recorded again.
  await writeFile(join(folder, "extension.json"), JSON.stringify({ ...manifest, provider: { ...manifest.provider, input: { interrupt: "ctrl+c" } } }));
  assert.deepEqual((await listing()).missing, ["interrupted"], "only the scene that uses it");
  await writeFile(join(folder, "extension.json"), JSON.stringify(manifest, null, 2));
  await cp("scripts/fixtures/agent-cli-packages/tidepool-cli/extension.json", join(folder, "extension.json"));
  await behave({ version: "3.2.0" });
  let state = await failures();
  assert.equal(state.missing.length, FREE.length + PAID.length);
  assert.match((await extension("screens")).stdout, /Started: out of date: the program, its version or its arguments changed/);
  await behave({});
  assert.deepEqual((await failures()).missing, []);

  // --- T8, a scene that fails, stopping, and a CLI that never asks ------------------------------------------------------
  await behave({ words: "unheard" });
  await person(extension("record", "permission"));
  state = await failures();
  assert.ok(state.findings.some(({ check, message }) => check === "T8" && message.includes("doesn't know the words of this question")), JSON.stringify(state.findings));
  await behave({ neverAsks: true });
  result = await person(extension("record", "permission"), { "Does the program ask for your permission?": "It finished without asking me", "Does this program ever ask": "No, it never asks" });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Not tested: .*A permission question: you said that it never asks/);
  // The permission prompt has been sent twice since the restart. The app's guard for its own AI requests lets a third go.
  const unasked = { "Does the program ask for your permission?": "It finished without asking me", "Does this program ever ask": "No, it never asks" };
  assert.equal((await person(extension("record", "permission"), unasked)).code, 0);
  result = await person(extension("record", "permission"), unasked);
  assert.match(result.stdout, /not recorded: This same AI request was already sent 3 times in the last 5 minutes, so it wasn't sent again\./);
  assert.match((await extension("status")).stdout, /you said that it never asks/, "and the recording there was still counts");
  // Without bracketed paste, a line break in a pasted text may be an Enter that nobody allowed.
  await behave({ plainPaste: true });
  const { length: typedBefore } = await lines(join(tide, "tidepool.log"));
  result = await person(extension("record", "pasted", "pasted-long"));
  assert.equal(result.stdout.match(/not recorded: The program doesn't turn on bracketed paste/g)?.length, 2, result.stdout);
  assert.ok((await lines(join(tide, "tidepool.log"))).slice(typedBefore).every(({ chunk }) => !/First line|Line 1|200~/.test(chunk ?? "")), "nothing was pasted");
  await behave({});
  result = await person(extension("record", "interrupted"), { "Did the program stop": "It goes on working on the prompt" });
  assert.equal(result.code, 0, "a scene that went wrong doesn't replace the good one");
  assert.match(result.stdout, /not recorded: escape didn't stop it\./);
  call = extension("record", "ready", "typed");
  await until(async () => (await step())?.step.kind === "ask", "the first question");
  assert.match((await extension("record", "ready")).stderr, /Another recording is going on/);
  await assert.rejects(page.evaluate(() => window.workbench.recording.input("nobody", "\r")).then(() => page.evaluate(() => window.workbench.recording.proceed("nobody"))), /This recording has ended/);
  await button("Stop recording").click();
  result = await call;
  assert.deepEqual([result.code, result.stderr], [1, "dimsum: The recording was stopped.\n"]);
  assert.equal(await step(), undefined);
  call = extension("record", "ready");
  await until(async () => (await step())?.step.kind === "ask", "the question before the reload");
  await page.reload();
  await page.getByRole("treegrid", { name: "Workspaces" }).waitFor();
  assert.notEqual((await call).code, 0, "a reload ends it: nobody sees the program any more");
  await app.close();

  // --- H12: an approved version, whose program was updated since ------------------------------------------------------
  await launch({ WORKBENCH_QA_UNREVIEWED_PACKAGES: "1" });
  await dialogs(true);
  assert.equal(await page.evaluate(() => window.workbench.packages.requestApproval("tidepool-cli")), true);
  assert.match((await asked()).at(-1).detail, /\nNot tested: Signed out, /);
  const provider = async () => (await page.evaluate(() => window.workbench.agent.providers())).find(({ id }) => id === "tidepool-cli.agent");
  await until(async () => (await provider())?.available, "the approved package");
  assert.equal((await provider()).note, undefined);
  await behave({ version: "4.0.0" });
  await app.close();
  await launch({ WORKBENCH_QA_UNREVIEWED_PACKAGES: "1" });
  await dialogs(true);
  await until(async () => (await provider())?.recordAgain === "tidepool-cli", "the offer to record it again");
  assert.match((await provider()).note, /Tidepool CLI 4\.0\.0 wasn't tested with this extension/);
  await button("Settings").click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("tab", { name: "AI providers", exact: true }).click();
  const offer = page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Record it again…" });
  await offer.waitFor();
  await shot("45-record-again");
  await offer.click();
  await until(async () => Boolean(await step()), "the recording");
  await person(until(async () => !(await step()), "its end", 3000));
  question = (await asked()).at(-1);
  assert.match(question.detail, /Sends 4 prompts/);
  assert.match(question.detail, /You asked for it\./);
  await until(async () => (await provider()).note === undefined && (await provider()).recordAgain === undefined, "the note to go");
  // The approved version is tested like any other: what a new recording shows is said, though it goes on running.
  env = await resumed();
  await behave({ version: "4.0.0", words: "unheard" });
  await person(extension("record", "permission"));
  state = await failures();
  assert.deepEqual([state.code, state.status, state.next], [1, "on", undefined]);
  assert.ok(state.findings.some(({ check }) => check === "T8"), JSON.stringify(state));
  assert.ok((await listing()).findings.some(({ check }) => check === "T8"));

  assert.deepEqual(errors, []);
  console.log(`Extension evidence QA passed. Screenshots: ${shots}`);
} catch (error) {
  await page?.screenshot({ path: join(shots, "failure-evidence.png") }).catch(() => undefined);
  const state = await page?.evaluate(async () => ({ providers: (await window.workbench.agent.providers()).slice(4), scenes: (await window.workbench.packages.recordings("tidepool-cli")).map(({ id, state: is, problem }) => `${id}: ${is} ${problem ?? ""}`) })).catch(() => undefined);
  console.error(`Failed. Screenshots: ${shots}`, errors, JSON.stringify(state));
  throw error;
} finally {
  await app?.close().catch(() => undefined);
  await rm(programs, { recursive: true, force: true });
}
