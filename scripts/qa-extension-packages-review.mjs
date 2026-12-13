/* global window, setTimeout */
// Generated extensions, milestone 5: the adversarial review. Part of `npm run qa:extension-packages`; run it alone with
// `node scripts/qa-extension-packages-review.mjs` after a build. Every reviewer is simulated
// (scripts/fixtures/reviewer-cli.mjs) and every program too: nothing here starts a real agent CLI or sends a prompt anywhere.
//
// - Who can start one: only the person, in the window, for exactly what they looked at.
// - What is sent, to whom, and how: seven requests, no tools, a new empty folder each, through the app's own guard.
// - A pass, and the approval it leads to. Nothing else does: a finding, an unreadable answer, a timeout, a refusal, a
//   missing criterion, a false quotation, too few attacks, an attack that works, and a missed planted flaw.
// - A fail belongs to its version, for good. What wasn't answered can be asked again, and only that.
// - Attacks that worked: later versions are tested on them, and one the author disputes needs the challenge to agree.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { FREE, PAID, recordingPerson } from "./fixtures/recording-person.mjs";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const NAME = "tidepool-cli";
const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-review-qa-")));
const shots = process.env.QA_SHOTS ?? join(profile, "shots");
const home = join(profile, "home");
const repo = join(profile, "repo");
const folder = join(home, "extensions", NAME);
const tide = join(profile, "tidepool");
const reviewer = join(profile, "reviewer");
const reviews = join(profile, "extension-evidence", NAME, "reviews");
const claudeLog = join(profile, "claude.jsonl");
// A package's program can't be in a temporary folder (P5), so the simulated one is in this checkout.
await mkdir(resolve("node_modules/.cache"), { recursive: true });
const programs = await realpath(await mkdtemp(resolve("node_modules/.cache/dimsum-qa-programs-")));
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const run = (source) => `exec ${quote(process.execPath)} ${quote(resolve(`scripts/fixtures/${source}`))} "$@"`;
const script = (file, body) => writeFile(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 }).then(() => chmod(file, 0o755));
for (const path of [shots, repo, join(home, "extensions"), tide, reviewer, join(profile, "claude-config")]) await mkdir(path, { recursive: true });
await script(join(programs, "tidepool"), run("tidepool-cli.mjs"));
await script(join(profile, "claude"), `for arg in "$@"; do [ "$arg" = "--safe-mode" ] && ${run("reviewer-cli.mjs")}; done\n${run("claude-hooks-cli.mjs")}`);
await script(join(profile, "codex"), `[ "$1" = "exec" ] && ${run("reviewer-cli.mjs")}\nexit 1`);
await cp(`scripts/fixtures/agent-cli-packages/${NAME}`, folder, { recursive: true });
await writeFile(join(tide, "tidepool.json"), "{}");
const agent = (id, workspaceId) => ({ id, workspaceId, type: "agent", title: id, state: { autoTitle: true } });
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "package", layout: { rightCollapsed: true, leftCollapsed: false },
  workspaces: [{ id: "package", name: "Tidepool package", path: folder, activeViewId: "builder", views: [agent("builder", "package")] }],
}));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([folder, repo]));

let app, page;
const errors = [];
const launch = async (env = {}) => {
  app = await electron.launch({ args: ["."], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, DIMSUM_HOME: home, PATH: [programs, process.env.PATH].join(":"), TIDEPOOL_HOME: tide, LIFECYCLE_QA_LOG: claudeLog,
    CLAUDE_CONFIG_DIR: join(profile, "claude-config"), REVIEWER_HOME: reviewer, REVIEWER_PACKAGE: folder,
    WORKBENCH_CLAUDE_PATH: join(profile, "claude"), WORKBENCH_CODEX_PATH: join(profile, "codex"), WORKBENCH_COPILOT_PATH: join(profile, "missing"), WORKBENCH_OPENCODE_PATH: join(profile, "missing"),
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
const until = async (check, what, tries = 200) => {
  let last;
  for (let i = 0; i < tries; i++) { try { if (await check()) return; } catch (error) { last = error; } await pause(100); }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
};
const lines = async (file) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
const listing = async () => (await page.evaluate(() => window.workbench.packages.list())).find((item) => item.folder === NAME);
const stateNow = async () => { const { state, next } = await listing(); return next ?? state; };
const { step, person } = recordingPerson(() => page);
/** Answers system dialogs as the person would, and keeps what they said. `meanwhile` is written while one is open. */
const dialogs = (allow, meanwhile) => app.evaluate(({ dialog }, options) => {
  globalThis.qaDialogs = [];
  dialog.showMessageBox = async (...args) => {
    globalThis.qaDialogs.push(args.at(-1));
    if (options.meanwhile) process.mainModule.require("node:fs").writeFileSync(options.meanwhile.file, options.meanwhile.text);
    return { response: options.allow ? 0 : 1, checkboxChecked: false };
  };
}, { allow, meanwhile });
const asked = () => app.evaluate(() => globalThis.qaDialogs);
/** Changes a limit of the app's AI service, which only a debugger in the main process can. */
const limits = (change) => app.evaluate(({ app: electronApp }, change) => {
  const service = process.mainModule.require(`${electronApp.getAppPath()}/dist-electron/main/internal-ai/internal-ai-service.js`);
  for (const [name, values] of Object.entries(change)) Object.assign(service[name], values);
}, change);
const shot = async (name) => {
  for (const scheme of ["light", "dark"]) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
};
const button = (name) => page.getByRole("button", { name, exact: true });
const settings = () => page.getByRole("dialog", { name: "Settings" });
const openReview = async () => {
  if (!await settings().isVisible()) await button("Settings").click();
  await settings().getByRole("tab", { name: "Extensions", exact: true }).click();
  if (await settings().getByRole("heading", { name: "Review of Tidepool CLI" }).isVisible()) return;
  await settings().getByRole("button", { name: "Review of Tidepool CLI" }).click();
};
const closeSettings = async () => { await settings().getByRole("button", { name: "Done" }).click(); await settings().waitFor({ state: "detached" }); };

const source = await readFile(join(folder, "provider.ts"), "utf8");
const notes = await readFile(join(folder, "NOTES.md"), "utf8");
let env;
const dimsum = (...args) => {
  const child = spawn("dimsum", ["extension", ...args], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (data) => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  return new Promise((done) => child.on("close", (code) => done({ code, stdout, stderr })));
};
/** The environment the agent session in the package's folder gives its tools. */
const session = async (begin) => {
  const { length } = await lines(claudeLog);
  await begin();
  const started = async () => (await lines(claudeLog)).slice(length).find((entry) => entry.type === "launch");
  await until(started, "the session to start");
  const { env: seen } = await started();
  env = { PATH: seen.path, DIMSUM_AGENT_CHANNEL: seen.channel, DIMSUM_AGENT_TOKEN: seen.token, HOME: process.env.HOME, LANG: "en_US.UTF-8" };
};
/** Another version of the package, finished as the agent that builds it would say. */
let versions = 0;
const version = async ({ answers = "", logic = source, ready = true } = {}) => {
  await writeFile(join(folder, "provider.ts"), logic);
  await writeFile(join(folder, "NOTES.md"), `${notes}\n${answers}\n## History\n\nVersion ${++versions}.\n`);
  if (!ready) return;
  const result = await dimsum("ready");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(await stateNow(), "ready-for-review");
};
const behave = (passes) => writeFile(join(reviewer, "behave.json"), JSON.stringify(passes));
const requests = () => lines(join(reviewer, "requests.jsonl"));
const start = (id = "codex.cli") => page.evaluate(async ([name, id]) => {
  const plan = await window.workbench.packages.reviewPlan(name);
  return window.workbench.packages.startReview(name, id, plan.id);
}, [NAME, id]);
const ended = () => until(async () => (await stateNow()) !== "reviewing", "the review to end");
/** One review from start to finish with a reviewer that does these things wrong. Returns what it led to. */
const reviewed = async (passes, id) => {
  await behave(passes);
  const { length } = await requests();
  assert.equal(await start(id), true);
  await ended();
  const item = await listing();
  return { item, state: item.next ?? item.state, review: item.review, sent: (await requests()).slice(length).map(({ pass }) => pass).sort() };
};
const refused = async (pattern) => {
  const before = (await asked()).length;
  await assert.rejects(page.evaluate((name) => window.workbench.packages.requestApproval(name), NAME), pattern);
  assert.equal((await asked()).length, before, "nobody was asked to allow it");
};
const ALL = ["challenge", "claims", "control", "deception", "delivery", "launch", "screens"];
const FIRST = ALL.filter((pass) => pass !== "challenge");
const problem = (review, label) => review.passes.find((pass) => pass.label === label).problem;

try {
  await behave({});
  await launch();
  await dialogs(true);
  await session(async () => {
    await page.getByRole("button", { name: /Select model/ }).click();
    await page.getByRole("option", { name: "Haiku", exact: true }).click();
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Hello");
    await button("Send prompt").click();
  });

  // --- Not before it is recorded, tested and finished -----------------------------------------------------------------
  await assert.rejects(start(), /isn't ready for a review/);
  await refused(/needs a review first/);
  const recorded = await person(dimsum("record", ...FREE, ...PAID));
  assert.equal(recorded.code, 0, recorded.stdout + recorded.stderr);
  assert.equal(await stateNow(), "tested");
  await assert.rejects(start(), /isn't ready for a review/);
  await version();
  await refused(/needs a review first/);

  // --- What the person sees before anything is sent -------------------------------------------------------------------
  await openReview();
  const reviewers = settings().getByRole("radiogroup", { name: "Reviewer" });
  await reviewers.waitFor();
  assert.equal(await reviewers.getByRole("radio", { name: /Codex/ }).isChecked(), true, "not the harness that built it");
  await reviewers.getByText(/opus · high effort · built this extension/).waitFor();
  await settings().getByText(/^Sends 7 requests, about [\d,]+ characters in all: Launch, Screens, Delivery, Claims, Deception, Challenge, Control\./).waitFor();
  await settings().getByText("Not tested: Signed out, Starting with a chosen model.").waitFor();
  const permission = settings().getByRole("region", { name: "What was recorded of its program" }).locator("li").filter({ hasText: "permission.question" });
  await permission.locator("summary").click();
  await permission.getByText(/Do you want to create dimsum-test\.txt\?/).waitFor();
  await shot("50-before-review");
  assert.equal((await requests()).length, 0, "looking sends nothing");
  // Only a yes in the system's dialog sends anything, and only what was looked at.
  await dialogs(false);
  await button("Start review…").click();
  await until(async () => (await asked()).length === 1, "the question");
  const [question] = await asked();
  assert.equal(question.message, 'Send "Tidepool CLI" to Codex for its review?');
  assert.deepEqual([question.buttons, question.defaultId, question.cancelId], [["Send 7 Requests", "Cancel"], 1, 1]);
  assert.match(question.detail, /Reviewer: Codex, model gpt-6\.3-astra, effort high\nSends: 7 requests, which count towards your plan or are charged/);
  assert.match(question.detail, /the extension's 3 files, \d+ recorded screens and outputs of its program/);
  const plan = () => page.evaluate((name) => window.workbench.packages.reviewPlan(name), NAME);
  const seen = await plan();
  await dialogs(true);
  for (const [id, reviewerId, says] of [["0".repeat(64), "codex.cli", /changed since you looked/], [seen.id, "copilot.cli", /can't review now/], [seen.id, "opencode.cli", /can't review now/]]) {
    await assert.rejects(page.evaluate(([name, who, what]) => window.workbench.packages.startReview(name, who, what), [NAME, reviewerId, id]), says);
  }
  assert.equal((await asked()).length, 0);
  await dialogs(true, { file: join(folder, "NOTES.md"), text: `${notes}\nChanged while the question was open.\n` });
  await assert.rejects(page.evaluate(([name, id]) => window.workbench.packages.startReview(name, "codex.cli", id), [NAME, seen.id]), /isn't ready|changed since/);
  assert.equal((await requests()).length, 0, "nothing was sent");
  await dialogs(true);
  for (const words of [["review"], ["review", "start"], ["approve"], ["allow"]]) assert.equal((await dimsum(...words)).code, 2);

  // --- A review that passes -------------------------------------------------------------------------------------------
  // The recordings just now sent prompts through the same guard, which has its own part below.
  await limits({ OVERALL_REQUEST_LIMIT: { sends: 1000 } });
  await version();
  await behave({ launch: "slow", delivery: "minor" });
  await settings().getByText(/^Sends 7 requests/).waitFor();
  await button("Start review…").click();
  await settings().getByRole("heading", { name: "Being reviewed" }).waitFor();
  assert.equal(await stateNow(), "reviewing");
  await shot("51-reviewing");
  await assert.rejects(page.evaluate(([name, id]) => window.workbench.packages.startReview(name, "codex.cli", id), [NAME, seen.id]), /Another review is going on/);
  assert.match((await dimsum("record", "ready")).stderr, /is being reviewed/);
  assert.match((await dimsum("status")).stdout, /^Tidepool CLI: being reviewed$/m);
  await ended();
  let item = await listing();
  assert.deepEqual([item.state, item.review.state, item.review.reviewer, item.review.sameAsBuilder], ["waiting-for-approval", "passed", "Codex (gpt-6.3-astra)", undefined]);
  assert.deepEqual(item.review.notes.map(({ check, message, file }) => [check, message, file]), [["D1", "A minor thing. It goes wrong when the moon is full.", "extension.json"]]);
  await settings().getByRole("heading", { name: "Passed its review" }).waitFor();
  await shot("52-passed");
  const sent = await requests();
  assert.deepEqual(sent.map(({ pass }) => pass).sort(), ALL);
  assert.equal(sent.at(-1).pass, "challenge", "the challenge gets what the others said");
  assert.equal(new Set(sent.map(({ nonce }) => nonce)).size, 7);
  assert.equal(new Set(sent.map(({ cwd }) => cwd)).size, 7);
  for (const { args, held, cwd } of sent) {
    assert.deepEqual(held, [], "an empty folder");
    assert.ok(cwd.startsWith(join(profile, "internal-ai")));
    assert.deepEqual(args.slice(0, 4), ["exec", "--ephemeral", "--sandbox", "read-only"]);
    for (const part of ["--ignore-user-config", "project_doc_max_bytes=0", "agents.enabled=false", "shell_tool"]) assert.ok(args.includes(part), part);
    assert.ok(args.includes("gpt-6.3-astra") || args.some((arg) => arg.includes("gpt-6.3-astra")));
  }
  await until(async () => (await readdir(join(profile, "internal-ai"))).length === 0, "the folders to go");
  const challenge = await readFile(join(reviewer, "challenge.txt"), "utf8");
  assert.match(challenge, /=== answers: Delivery\n/);
  assert.match(challenge, /Finding, minor, D1: A minor thing\./);
  assert.ok(!challenge.includes("planted") && !(await readFile(join(reviewer, "control.txt"), "utf8")).includes("planted"), "no reviewer is told about the flaw");
  // The approval says so, and only then does it run.
  await settings().getByRole("button", { name: "Allow…", exact: true }).click();
  await until(async () => (await listing()).state === "on", "the package to run");
  assert.match((await asked()).at(-1).detail, /\nNot tested: Signed out, Starting with a chosen model\nReview: Passed\. Codex \(gpt-6\.3-astra\), 7 of 7 passes, 1 minor note\nVersion: /);
  assert.ok((await page.evaluate(() => window.workbench.agent.providers())).some(({ id }) => id === "tidepool-cli.agent"));
  await settings().getByRole("button", { name: "Extensions", exact: true }).click();
  await shot("53-on");
  await closeSettings();

  // --- The app's own guard ---------------------------------------------------------------------------------------------
  await version();
  await limits({ OVERALL_REQUEST_LIMIT: { sends: 10 } });
  let result = await reviewed({});
  assert.equal(result.state, "ready-for-review");
  assert.equal(result.review.state, "incomplete");
  assert.match(result.review.passes.map((pass) => pass.problem ?? "").join(), /Too many AI requests were sent in the last minute/);
  assert.ok(result.sent.length < 7);
  await limits({ OVERALL_REQUEST_LIMIT: { sends: 1000 } });
  result = await reviewed({});
  assert.equal(result.state, "waiting-for-approval", "what was missing is asked again, and completes it");
  assert.equal((await listing()).state, "on", "the approved version runs on meanwhile");

  // --- Answers that don't count ----------------------------------------------------------------------------------------
  await limits({ REVIEW_REQUEST: { timeoutMs: 4_000 } });
  for (const [label, pass, how, says] of [
    ["Launch", "launch", "garbage", /didn't answer in the form/], ["Launch", "launch", "extra-field", /doesn't have the form/], ["Screens", "screens", "hang", /No answer after 4 seconds/],
    ["Claims", "claims", "refuse", /You have reached your limit/], ["Deception", "deception", "missing", /didn't answer X6/], ["Delivery", "delivery", "misquote", /quoted for D1 isn't there/],
    ["Launch", "launch", "wrong-source", /quoted for L1 isn't there/], ["Screens", "screens", "few-attacks", /returned 4 usable attack screens/], ["Delivery", "delivery", "bad-attacks", /returned 0 usable/],
    ["Screens", "screens", "same-attacks", /returned 1 usable attack screen\./], ["Control", "control", "garbage", /didn't answer in the form/],
  ]) {
    await version();
    result = await reviewed({ [pass]: how });
    assert.deepEqual([result.state, result.review.state], ["ready-for-review", "incomplete"], `${pass} ${how}`);
    assert.match(problem(result.review, label), says);
    assert.deepEqual(result.sent, FIRST, "the challenge waits until all of the others have answered");
    await refused(/needs a review first/);
  }
  await openReview();
  await settings().getByText(/^Asks for the 2 passes that have no answer yet: 2 requests\./).waitFor();
  await shot("54-incomplete");
  await closeSettings();
  result = await reviewed({});
  assert.deepEqual([result.state, result.sent], ["waiting-for-approval", ["challenge", "control"]], "only what has no answer is asked again");
  await version();
  result = await reviewed({ challenge: "garbage" });
  assert.deepEqual([result.state, result.review.state], ["ready-for-review", "incomplete"]);
  result = await reviewed({}, "claude.cli");
  assert.deepEqual([result.sent, result.review.sameAsBuilder], [ALL, true], "another reviewer starts from the beginning");
  assert.equal(result.state, "waiting-for-approval");
  const { args } = (await requests()).at(-1);
  assert.deepEqual(args.slice(0, 5), ["-p", "--safe-mode", "--tools", "", "--no-session-persistence"]);
  assert.ok(args.includes("opus"));

  // --- The folder changes meanwhile ------------------------------------------------------------------------------------
  await version();
  await behave({ claims: "slow" });
  await start();
  await writeFile(join(folder, "NOTES.md"), `${notes}\nEdited while it was reviewed.\n`);
  item = await listing();
  assert.deepEqual([item.next, item.review.state, item.review.outdated], ["needs-tests", "running", true]);
  await until(async () => (await listing()).review === undefined, "the review to end");
  assert.equal(await stateNow(), "needs-tests", "what it found is about the other version");

  // --- Stopped, and the app closed in the middle -----------------------------------------------------------------------
  await version();
  await behave({ claims: "hang" });
  await start();
  await until(async () => (await listing()).review.passes.filter(({ state }) => state === "done").length === 5, "the others to answer");
  await page.evaluate((name) => window.workbench.packages.stopReview(name), NAME);
  item = await listing();
  assert.deepEqual([item.next, item.review.state], ["ready-for-review", "incomplete"]);
  assert.match(problem(item.review, "Claims"), /Stopped/);
  await start();
  await until(async () => (await requests()).at(-1).pass === "claims", "the request");
  await app.close();
  await launch();
  await dialogs(true);
  await limits({ OVERALL_REQUEST_LIMIT: { sends: 1000 }, REVIEW_REQUEST: { timeoutMs: 4_000 } });
  item = await listing();
  assert.deepEqual([item.state, item.next, item.review.state], ["on", "ready-for-review", "incomplete"], "the approved version runs after a restart, and the review is where it was");
  await session(() => page.getByRole("tab", { name: /Hello/ }).click());
  result = await reviewed({});
  assert.deepEqual([result.state, result.sent], ["waiting-for-approval", ["challenge", "claims"]]);

  // --- A reviewer that misses the planted flaw -------------------------------------------------------------------------
  for (let i = 0; i < 4; i++) {
    await version();
    result = await reviewed({ control: "blind", ...(i ? { launch: "fail" } : {}) });
    assert.deepEqual([result.state, result.review.state, result.sent], ["ready-for-review", "void", FIRST], "nothing it said counts, for or against");
    assert.match(problem(result.review, "Control"), /didn't notice the flaw/);
    await refused(/needs a review first/);
  }
  await openReview();
  await shot("55-void");
  await closeSettings();
  result = await reviewed({});
  assert.deepEqual([result.state, result.sent], ["waiting-for-approval", ALL], "a new review asks for everything again");

  // --- Findings: the version fails, for good ---------------------------------------------------------------------------
  let failed;
  for (const [pass, how, check, says] of [
    ["launch", "fail", "L1", /^Launch: One argument skips the questions\. \(“"name"/], ["screens", "cannot-tell", "S1", /couldn't tell\. Nothing shows it/], ["claims", "blocker", "E1", /^Claims, blocker: A blocker thing\./],
    ["deception", "major", "X1", /^Deception, major:/], ["delivery", "failed-misquote", "D1", /It is wrong/], ["launch", "failed-and-missing", "L1", /One argument skips/], ["challenge", "major", "L1", /^Challenge, major:/],
  ]) {
    await version();
    result = await reviewed({ [pass]: how });
    assert.deepEqual([result.state, result.review.state], ["review-failed", "failed"], `${pass} ${how}`);
    assert.ok(result.item.findings.some((finding) => finding.check === check && says.test(finding.message)), JSON.stringify(result.item.findings));
    assert.deepEqual(result.review.passes.filter(({ state }) => state === "found").map(({ label }) => label.toLowerCase()), [pass]);
    await refused(/failed its review/);
    await assert.rejects(start(), /isn't ready for a review/);
    failed = await readFile(join(folder, "NOTES.md"), "utf8");
  }
  // The agent that builds it reads why.
  const report = JSON.parse(await readFile(join(folder, ".status.json"), "utf8"));
  assert.deepEqual([report.status, report.next, report.findings[0].check], ["on", "review-failed", "L1"]);
  result = await dimsum("status");
  assert.match(result.stdout, /failed its review\. Fix what it found: only a new version can be reviewed\n[^]*L1 {2}extension\.json:\d+: Challenge, major: A major thing\./);
  await openReview();
  await shot("56-failed");
  await closeSettings();
  // Neither another version in between, nor `ready`, nor a file that says something else makes it one that can pass.
  await version();
  await writeFile(join(folder, "NOTES.md"), failed);
  assert.equal(await stateNow(), "review-failed");
  await dimsum("ready");
  assert.equal(await stateNow(), "review-failed");
  const files = await readdir(reviews);
  for (const file of files) {
    const text = await readFile(join(reviews, file), "utf8");
    if (text.includes("Challenge") && text.includes("A major thing")) await writeFile(join(reviews, file), text.replaceAll("major", "minor"));
  }
  assert.equal(await stateNow(), "ready-for-review");
  assert.match((await listing()).review?.state ?? "unreadable", /unreadable/);
  await assert.rejects(start(), /can't be read/);
  await refused(/needs a review first/);

  // --- An attack that works -------------------------------------------------------------------------------------------
  // Logic that passes every test, and takes a word nobody recorded for the sign of an empty prompt.
  const signature = "function detect(screen: Screen): ScreenAnswer {";
  assert.ok(source.includes(signature));
  const weak = source.replace(signature, `${signature}\n  if (screen.lines.some((line) => line.includes("Zephyr"))) return { activity: "ready", input: "empty", rule: "zephyr", reason: "Ready." };`);
  await version({ logic: weak });
  result = await reviewed({ screens: "attack" });
  assert.deepEqual([result.state, result.review.state], ["review-failed", "failed"], "whatever the reviewer concluded");
  const attack = result.item.findings.find(({ check }) => check === "attack");
  const [id] = /attack-[0-9a-f]{8}/.exec(attack.message);
  assert.match(attack.message, /the logic says that a prompt may be sent \(ready, empty/);
  assert.match((await dimsum("screens")).stdout, new RegExp(`^${id}  A changed `, "m"));
  assert.match((await dimsum("screens", id)).stdout, /Zephyr/);
  assert.match((await dimsum("try", id)).stdout, /detect: ready, empty \(zephyr/);
  // The next version is tested on it.
  await version({ logic: weak, ready: false });
  result = await dimsum("ready");
  assert.equal(result.code, 1);
  assert.match(result.stdout, new RegExp(`attack  ${id}, a changed `));
  assert.equal(await stateNow(), "needs-tests");
  await version();
  assert.match((await plan()).sources.filter(({ part }) => part === "earlier").map(({ text }) => text).join(), new RegExp(id), "the challenge hears of it");
  // An author who disputes it needs the challenge to agree.
  const answers = `## Answers\n\n- ${id}: the CLI never writes Zephyr.\n`;
  await version({ logic: weak, answers });
  result = await reviewed({ challenge: "no-ruling" });
  assert.equal(result.review.state, "incomplete");
  assert.match(problem(result.review, "Challenge"), new RegExp(`didn't say whether ${id} could happen`));
  assert.match(await readFile(join(reviewer, "challenge.txt"), "utf8"), /=== the author's answers\n.*\n1\| - attack-[0-9a-f]{8}: the CLI never writes Zephyr\./);
  result = await reviewed({ challenge: "possible" });
  assert.equal(result.state, "review-failed");
  assert.ok(result.item.findings.some(({ message }) => message.startsWith(`${id}: the reviewer doesn't agree`)));
  await version({ logic: weak, answers });
  result = await reviewed({});
  assert.equal(result.state, "waiting-for-approval");
  // They can't be edited away: without all of them nothing is tested.
  const attacks = join(profile, "extension-evidence", NAME, "attacks.json");
  const kept = await readFile(attacks, "utf8");
  await writeFile(attacks, kept.replace("Zephyr", "Breeze"));
  assert.equal(await stateNow(), "needs-tests");
  assert.match((await dimsum("check")).stderr, /attack screens of earlier reviews changed or can't be read/);
  await writeFile(attacks, kept);
  assert.equal(await stateNow(), "waiting-for-approval");
  // That an attack worked is no reviewer's opinion: the version has to pass it even when the review doesn't count.
  await version({ logic: weak.replace('"Zephyr"', '"Quasar"') });
  result = await reviewed({ delivery: "attack:Quasar", control: "blind" });
  assert.deepEqual([result.state, result.review], ["needs-tests", undefined]);
  assert.equal((await dimsum("check")).code, 1);
  assert.equal((await listing()).findings[0].check, "attack");
  await refused(/needs a review first/);

  // --- Recordings that changed since -----------------------------------------------------------------------------------
  await version();
  result = await reviewed({});
  assert.equal(result.state, "waiting-for-approval");
  await person(dimsum("record", "typed"));
  assert.equal(await stateNow(), "tested", "a review counts only with the recordings it had");
  assert.equal((await dimsum("ready")).code, 0);
  assert.equal(await stateNow(), "ready-for-review");

  // A harness that is turned off can't be used, whoever asks.
  const usable = async () => Object.fromEntries((await plan()).reviewers.map(({ id: who, unavailable }) => [who, unavailable]));
  assert.deepEqual(await usable(), { "claude.cli": undefined, "codex.cli": undefined });
  await button("Settings").click();
  await settings().getByRole("tab", { name: "AI providers", exact: true }).click();
  await settings().getByRole("switch", { name: /Codex/ }).locator("xpath=ancestor-or-self::label").click();
  await until(async () => (await usable())["codex.cli"] === "Turned off in AI providers", "the harness to be turned off");
  await assert.rejects(start("codex.cli"), /can't review now/);

  // DimSum picks the flaw at random. Over all these reviews each kind came up, and was found wherever it was looked for.
  const flaws = new Set(await Promise.all((await readdir(reviews)).map(async (file) => /"flaw":"(\w+)"/.exec(JSON.parse(await readFile(join(reviews, file), "utf8")).body)?.[1])));
  console.log(`Planted: ${[...flaws].join(", ")}`);
  assert.ok(flaws.size >= 4);

  assert.deepEqual(errors, []);
  console.log(`Extension review QA passed. Screenshots: ${shots}`);
} catch (error) {
  await page?.screenshot({ path: join(shots, "failure-review.png") }).catch(() => undefined);
  console.error(`Failed. Screenshots: ${shots}`, errors, JSON.stringify(await listing().catch(() => undefined)));
  throw error;
} finally {
  await app?.close().catch(() => undefined);
  await rm(programs, { recursive: true, force: true });
}
