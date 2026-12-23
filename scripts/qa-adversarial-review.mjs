import { _electron as electron } from "playwright";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// Simulated working CLI and a separate fake reviewer. Exercise the real session socket, checkpoints and Electron UI.
const directory = await realpath(await mkdtemp(join(tmpdir(), "dimsum-review-")));
const repo = join(directory, "repo");
const log = join(directory, "events");
const executable = join(directory, "claude");
const reviewer = join(directory, "codex");
const requests = join(directory, "requests");
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const file = (name, data) => writeFile(join(repo, name), data);
const lines = async (path) => (await readFile(path, "utf8").catch(() => "")).split("\n").filter(Boolean).map((s) => JSON.parse(s));
await mkdir(repo);
git("init", "--quiet", "-b", "main");
await file("caller.ts", "callExample() // surrounding code\n");
await file("notes.txt", "initial\n");
git("add", ".");
git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "-qm", "Start");
await file("dirty.txt", "unrelated staged changes\n");
git("add", "dirty.txt");
await writeFile(executable, `#!/bin/sh\nexec "${process.execPath}" "${resolve("scripts/fixtures/claude-hooks-cli.mjs")}" "$@"\n`, { mode: 0o755 });
await writeFile(reviewer, `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] !== "exec") process.exit(1);
const input = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify({input, args:process.argv, cwd:process.cwd()}) + "\\n");
const {task, context, prior} = JSON.parse(input.split("\\n").at(-1));
if (task.includes("HANG")) setTimeout(() => process.exit(1), 120000);
else if (task.includes("STALE")) setTimeout(() => console.log('{"findings":[]}'), 1200);
else if (task.includes("INVALID")) console.log("not JSON");
else if (prior.length) console.log('{"findings":[]}');
else if (!context.length) console.log(JSON.stringify({findings:[], inspect:[{search:"callExample"},{path:"caller.ts",line:1}]}));
else console.log(JSON.stringify({findings:[{severity:"P2", path:"new.ts", line:1, title:"Incorrect count", evidence:"Zero returned for one item", fix:"Use length"}]}));
`, { mode: 0o755 });
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "Review", path: repo, activeViewId: "agent", views: [
    { id: "agent", workspaceId: "qa", type: "agent", title: "Review", state: { providerId: "claude.cli", runIn: { kind: "checkout" } } },
  ] }], activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
}));
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo]));
const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory,
  WORKBENCH_CLAUDE_PATH: executable, WORKBENCH_CODEX_PATH: reviewer, CLAUDE_CONFIG_DIR: directory,
  WORKBENCH_AI_USAGE_FIXTURES: directory, LIFECYCLE_QA_LOG: log }) });
const page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
const pick = async (label, value) => {
  await page.locator(".review-field", { hasText: label }).locator("button").click();
  await page.getByRole("option", { name: value, exact: true }).click();
};
const shot = (name) => page.screenshot({ path: join(directory, name + ".png") });
const send = async (text) => {
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(text);
  await button("Send prompt").click();
};
const toggle = page.getByRole("switch", { name: /Adversarial review/ });
let env;
function run() {
  const child = spawn("dimsum", ["review"], { cwd: repo, env });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
  return new Promise((done) => child.on("close", (code) => done({ code, output })));
}
try {
  await page.setViewportSize({ width: 1280, height: 840 });
  await button("Settings").click();
  await pick("Review provider", "Codex");
  await pick("Review model", "gpt-6-luna");
  await page.locator(".review-defaults").scrollIntoViewIfNeeded();
  await shot("settings");
  await button("Done").click();
  await button(/Select model/).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  await send("EDIT");
  await page.locator(".turn-changes").waitFor();
  const { channel, token, path } = (await lines(log)).find((event) => event.type === "launch").env;
  env = { PATH: path, DIMSUM_AGENT_CHANNEL: channel, DIMSUM_AGENT_TOKEN: token };
  assert.equal((await run()).code, 1, "no opt-in");
  await file("outside.txt", "between turns");
  await button(/^Instructions/).click();
  await toggle.press("Space");
  await pick("Review effort", "low");
  await shot("instructions");
  await page.locator(".prompt-menu-group:has(.review-fields)").screenshot({ path: join(directory, "review-options.png") });
  await page.keyboard.press("Escape");
  await send("INTERRUPT Check this change");
  await button(/Adversarial review · Review requested/).waitFor();
  await file("new.ts", "return 0;\n");
  const first = await run();
  assert.equal(first.code, 0, first.output);
  assert.match(first.output, /Incorrect count/);
  await button(/Adversarial review · 1 finding/).click();
  await page.waitForTimeout(300);
  await shot("findings");
  await page.locator(".review-results").screenshot({ path: join(directory, "review-result.png") });
  await page.keyboard.press("Escape");
  const [initial, inspected] = await lines(requests);
  assert.ok(initial.args.includes("gpt-6-luna") && initial.args.includes('model_reasoning_effort="low"'));
  assert.ok(!initial.cwd.startsWith(repo));
  assert.match(initial.input, /edited by the agent/);
  assert.doesNotMatch(initial.input, /dirty.txt|outside.txt/);
  assert.equal(JSON.parse(inspected.input.split("\n").at(-1)).context.filter((item) => item.data.includes("surrounding code")).length, 2);
  await file("new.ts", "return items.length;\n");
  const second = await run();
  assert.match(second.output, /No findings/);
  await button(/Adversarial review · Review clean/).waitFor();
  assert.equal((await run()).code, 1);
  assert.equal((await lines(requests)).length, 3);
  assert.equal(git("diff", "--cached", "--name-only").trim(), "dirty.txt");
  await button(/^Instructions/).click();
  assert.equal(await toggle.isChecked(), false);
  await toggle.press("Space");
  assert.match(await page.locator(".review-fields").innerText(), /medium/);
  await page.keyboard.press("Escape");
  const finish = async () => {
    await button("Interrupt").click();
    await button(/Session status: Ready/).waitFor();
  };
  const start = async (task) => {
    await button(/^Instructions/).click();
    await toggle.press("Space");
    await page.keyboard.press("Escape");
    await send("INTERRUPT " + task);
    await button(/Adversarial review · Review requested/).waitFor();
  };
  await finish();
  await send("INTERRUPT INVALID");
  await button(/Adversarial review · Review requested/).waitFor();
  assert.equal((await run()).code, 1);
  await button(/Adversarial review · Review failed/).waitFor();
  await finish();
  await start("HANG");
  const hanging = run();
  await button(/Adversarial review · Review 1/).waitFor();
  assert.match((await run()).output, /already in progress/);
  await button(/Adversarial review · Review 1/).click();
  await button("Cancel review").click();
  assert.match((await hanging).output, /cancelled/);
  await page.keyboard.press("Escape");
  await finish();
  await start("STALE");
  const before = (await lines(requests)).length;
  const changing = run();
  for (let n = 0; n < 100 && (await lines(requests)).length === before; n++) await page.waitForTimeout(50);
  await file("stale.ts", "changed during review");
  assert.match((await changing).output, /Files changed during review/);
  await finish();
  await start("CHECK EXCLUSIONS");
  await file(".env.local", "NEVER_SEND_THIS=secret");
  await file("binary.bin", new Uint8Array([0, 1, 2]));
  const partial = await run();
  assert.match(partial.output, /Partial coverage/);
  assert.doesNotMatch((await lines(requests)).at(-1).input, /NEVER_SEND_THIS|binary.bin/);
  const count = (await lines(requests)).length;
  assert.match((await run()).output, /No changes since/);
  assert.equal((await lines(requests)).length, count);
  await finish();
  await button(/^Instructions/).click();
  await toggle.press("Space");
  await page.keyboard.press("Escape");
  await send("Ignore the review");
  await button(/Adversarial review · Review not run/).waitFor();
  assert.equal((await run()).code, 1);
  // Optional real-clock check using the sleeping fixture. No live model is contacted.
  if (process.env.QA_REVIEW_TIMEOUT) {
    await start("HANG TIMEOUT");
    const started = Date.now();
    const result = await run();
    assert.match(result.output, /time limit/);
    assert.ok(Date.now() - started < 95000);
  }
  assert.deepEqual(errors, []);
  console.log("Adversarial review QA passed.", directory);
} catch (error) {
  await shot("error");
  console.error(directory, errors);
  throw error;
} finally { await app.close(); }
