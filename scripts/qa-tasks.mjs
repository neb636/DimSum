/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for declared tasks and secrets, with no agent CLI and no model use. The tasks are small `node` scripts.
// - tasks.json: arguments checked against their declarations, an unknown task refused, a misspelled field reported.
// - Approval: a new task asks once per repository and not again, whichever layer declares it; a changed command asks
//   again; a task with `confirm` asks every time, listing its `before` task, and declining cancels the run.
// - `before` tasks keep their own concurrency (a shared `single` one runs once), and one that can't start fails both.
// - cwd "." runs in the workspace folder; a queued run's changed files leave out the earlier run's.
// - Secrets: a missing one fails the run; set through Settings' masked field (asked for by an extension) and imported
//   from a .env file; stored encrypted; injected into the task; its value replaced in the output, the log and events.
// - Runs: progress (OSC 9;4) and its label (the window title), changed `outputs`, `before` runs, single and queue
//   concurrency, cancel (Ctrl+C reaches the script), a failure with its system notification, and a run that keeps going
//   through a window reload and is shown again in its tab.
// - Worktrees: the same tasks run in the worktree's own folder, with the repository's approvals and secrets.
// - Extensions: ctx.tasks and ctx.secrets, task events scoped to the extension's own folder, ctx.ui.TaskOutput.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-tasks-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const repo = join(directory, "repo");
const worktree = join(directory, "worktree");
const SECRET = "sk-qa-secret-7c41e9";
const IMPORTED = "sk-qa-imported-0b52";

await mkdir(join(repo, ".dimsum", "extensions", "probe"), { recursive: true });
await mkdir(join(repo, "scripts"));
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
const tasks = (where) => ({
  version: 1,
  tasks: {
    "qa.write": {
      label: "Write outputs", command: ["node", "scripts/write.mjs", "${name}"],
      args: { name: { type: "string", pattern: "[a-z]+", description: "File name" } },
      outputs: ["out/**/*.txt"], secrets: ["QA_TOKEN"], notify: "never",
    },
    "qa.slow": { label: "Slow", command: ["node", "scripts/slow.mjs"] },
    "qa.queue": { label: "Queued", command: ["node", "-e", "setTimeout(() => console.log('queued done'), 300)"], concurrency: "queue", notify: "never" },
    "qa.prep": { label: "Prepare", command: ["node", "-e", "console.log('prepared')"] },
    "qa.pay": { label: "Pay", command: ["node", "-e", "console.log('paid')"], confirm: { reason: "Spends money (QA)." }, before: ["qa.prep"], notify: "never" },
    "qa.where": { label: "Where", command: ["node", "-e", `console.log('cwd=' + process.cwd() + ' ${where}')`], notify: "never" },
    "qa.fail": { label: "Fails", command: ["node", "-e", "process.exit(3)"] },
  },
});
await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify(tasks("v1"), null, 2));
// Progress, a label, an output file, and the secret printed whole and split across two writes.
await writeFile(join(repo, "scripts", "write.mjs"), `import { mkdirSync, writeFileSync } from "node:fs";
const name = process.argv[2];
const token = process.env.QA_TOKEN ?? "";
process.stdout.write("\\u001b]2;Writing " + name + "\\u0007");
process.stdout.write("\\u001b]9;4;1;50\\u0007");
console.log("token=" + token);
process.stdout.write("split=" + token.slice(0, 5));
await new Promise((resolve) => setTimeout(resolve, 80));
process.stdout.write(token.slice(5) + "\\n");
mkdirSync("out/" + name, { recursive: true });
writeFileSync("out/" + name + "/result.txt", name);
await new Promise((resolve) => setTimeout(resolve, 300));
console.log("written " + name);
`);
await writeFile(join(repo, "scripts", "slow.mjs"), `process.on("SIGINT", () => { console.log("interrupted"); process.exit(130); });
let count = 0;
const timer = setInterval(() => { console.log("tick " + ++count); if (count > 300) clearInterval(timer); }, 100);
`);
await writeFile(join(repo, ".dimsum", "extensions", "probe", "index.tsx"), `import { defineExtension } from "@dimsum/sdk";

const Icon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" /></svg>;

export default defineExtension({
  name: "Task probe",
  activate(ctx) {
    const qa = ((window as unknown as { qa?: Record<string, unknown> }).qa ??= {});
    const events: { name: string; runId: string; root: string; data?: string }[] = [];
    qa[ctx.extension.workspaceId!] = { tasks: ctx.tasks, secrets: ctx.secrets, events, root: ctx.extension.root };
    for (const name of ["task.started", "task.progress", "task.output", "task.finished"] as const) {
      ctx.events.on(name, (event) => events.push("run" in event
        ? { name, runId: event.run.id, root: event.run.root }
        : { name, runId: event.runId, root: event.root, data: event.data }));
    }
    function Runs() {
      const runs = ctx.tasks!.useRuns("qa.write");
      const last = runs.at(-1);
      return <div className="qa-runs" style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <p className="qa-run-count">Runs {runs.length}</p>
        {last && <div style={{ height: 240, display: "flex" }}><ctx.ui.TaskOutput runId={last.id} /></div>}
      </div>;
    }
    ctx.views.register({ id: "probe.runs", label: "Runs", description: "QA view.", icon: Icon, component: Runs });
  },
});
`);
await writeFile(join(directory, "imported.env"), `# QA\nexport QA_TOKEN="${IMPORTED}"\nOTHER_KEY=not-used\n`);
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start"]);
execFileSync("git", ["-C", repo, "worktree", "add", "--quiet", "-b", "feature", worktree]);

await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [
    { id: "qa", name: "Tasks QA", path: repo, activeViewId: "runs", views: [{ id: "runs", workspaceId: "qa", type: "probe.runs", title: "Runs", state: {} }] },
    { id: "wt", name: "feature", path: worktree, parentId: "qa", views: [] },
  ],
  activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
  layout: { leftCollapsed: false, rightCollapsed: false, rightPanel: "extensions" },
}));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory }) });
let page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(10_000);
const errors = [];
const watchErrors = () => page.on("pageerror", (error) => errors.push(String(error)));
watchErrors();
const shot = async (name) => {
  await page.waitForTimeout(200);
  const bytes = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); });
  await writeFile(join(shots, `tasks-${name}.png`), Buffer.from(bytes));
};
const until = async (check, what, tries = 150) => { for (let i = 0; i < tries; i++) { if (await check().catch(() => false)) return; await page.waitForTimeout(100); } throw new Error(`Timed out waiting for ${what}`); };
// Through the extension's ctx (the repository's own checkout) or the app's API (any folder).
const ctxRun = (taskId, args, options) => page.evaluate(([id, a, o]) => window.qa.qa.tasks.run(id, a, o), [taskId, args, options]);
const apiRun = (root, taskId, args = {}) => page.evaluate(([r, id, a]) => window.workbench.tasks.run(r, id, a, { kind: "person" }), [root, taskId, args]);
const failure = (promise) => promise.then(() => "ran", (error) => String(error.message ?? error));
const runs = () => page.evaluate(() => window.workbench.tasks.list());
const run = async (id) => (await runs()).find((item) => item.id === id);
const finished = async (id) => { await until(async () => ["succeeded", "failed", "cancelled"].includes((await run(id))?.state), `run ${id} to end`); return run(id); };
const dialogs = () => app.evaluate(() => globalThis.qaDialogs);
const answer = (...responses) => app.evaluate((_electron, values) => { globalThis.qaAnswers.push(...values); }, responses);
const taskDialogs = async () => (await dialogs()).filter((item) => item.title === "Run task?");
const output = (id) => page.evaluate(async (runId) => (await window.workbench.tasks.attach(runId)).screen, id);
const logOf = (id) => readFile(join(directory, "tasks", `${id}.log`), "utf8");

try {
  // Dialogs and notifications are the system's: answered and recorded here instead.
  await app.evaluate(({ dialog, Notification }, dotenv) => {
    globalThis.qaDialogs = [];
    globalThis.qaAnswers = [];
    globalThis.qaNotifications = [];
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      globalThis.qaDialogs.push({ title: options.title, message: options.message, detail: options.detail });
      // Task questions: Run (0) unless told otherwise. Anything else is the trust question: Trust (1).
      if (options.title === "Run task?") return { response: globalThis.qaAnswers.length ? globalThis.qaAnswers.shift() : 0, checkboxChecked: false };
      return { response: 1, checkboxChecked: false };
    };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dotenv] });
    Notification.prototype.show = function show() { globalThis.qaNotifications.push({ title: this.title, body: this.body }); };
  }, join(directory, "imported.env"));
  await page.locator(".extensions-panel").getByRole("button", { name: "Trust workspace" }).click();
  await page.locator(".qa-run-count", { hasText: "Runs 0" }).waitFor();
  await until(() => page.evaluate(() => Boolean(window.qa?.qa)), "the probe");

  // Declarations: arguments are checked before anything runs; a misspelled field makes its layer unusable.
  assert.match(await failure(ctxRun("qa.write", { name: "Not Valid" })), /name doesn't match \[a-z\]\+/);
  assert.match(await failure(ctxRun("qa.write", {})), /qa\.write needs name/);
  assert.match(await failure(ctxRun("qa.write", { name: "a", extra: 1 })), /has no argument extra/);
  assert.match(await failure(ctxRun("qa.nothing")), /There is no task qa\.nothing/);
  await writeFile(join(repo, ".dimsum", "tasks.local.json"), JSON.stringify({ version: 1, tasks: { "qa.mine": { command: ["node"], confrim: { reason: "typo" } } } }));
  const definitions = await page.evaluate(() => window.qa.qa.tasks.definitions());
  assert.equal(definitions.tasks.length, 7);
  assert.equal(definitions.errors.length, 1);
  assert.equal(definitions.errors[0].layer, "local");
  assert.match(definitions.errors[0].error, /confrim/);
  assert.equal(await page.evaluate(() => typeof window.workbench.secrets.get), "undefined", "the renderer can't read a secret");

  // A missing secret: the new task is approved first, then the run fails before anything starts.
  const missing = await finished((await ctxRun("qa.write", { name: "alpha" })).id);
  assert.equal(missing.state, "failed");
  assert.match(missing.error, /QA_TOKEN isn't set/);
  let asked = await taskDialogs();
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /New in this repository's \.dimsum\/tasks\.json/);
  assert.match(asked[0].detail, /node scripts\/write\.mjs alpha/);
  assert.match(asked[0].detail, /Secrets: QA_TOKEN/);
  assert.match(asked[0].detail, /Asked by the extension workspace:probe/);

  // Secrets: imported from a .env file (only the names tasks use), then set through the masked field an extension opens.
  const setting = page.evaluate(() => window.qa.qa.secrets.set("QA_TOKEN"));
  const settings = page.getByRole("dialog", { name: "Settings" });
  const field = page.getByRole("dialog", { name: "Set QA_TOKEN" });
  await field.waitFor();
  await shot("1-secret-field");
  await field.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await setting, false);
  await settings.getByRole("button", { name: "Import from .env…" }).click();
  await settings.getByText("Imported QA_TOKEN from imported.env.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.qa.qa.secrets.status()), [{ name: "QA_TOKEN", set: true }]);
  assert.deepEqual(await page.evaluate(() => window.qa.qa.secrets.status(["OTHER_KEY"])), [{ name: "OTHER_KEY", set: false }], "names the tasks don't use aren't imported");
  const replacing = page.evaluate(() => window.qa.qa.secrets.set("QA_TOKEN"));
  await field.getByLabel("Value").fill(SECRET);
  assert.equal(await field.getByLabel("Value").getAttribute("type"), "password");
  await field.getByRole("button", { name: "Save" }).click();
  assert.equal(await replacing, true);
  const row = settings.getByRole("listitem").filter({ hasText: "QA_TOKEN" });
  await row.getByText("Set", { exact: true }).waitFor();
  await row.getByText("Used by qa.write").waitFor();
  await shot("2-secrets");
  const stored = await readFile(join(directory, "secrets.json"), "utf8");
  assert.ok(!stored.includes(SECRET) && !stored.includes(IMPORTED), "secrets are stored encrypted");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // A run: progress and its label, the secret hidden everywhere, the changed outputs, events, its tab.
  const write = await ctxRun("qa.write", { name: "alpha" }, { show: true });
  const tab = page.locator(".task-run-view");
  await tab.waitFor();
  await until(async () => (await run(write.id))?.progress?.label === "Writing alpha", "the progress label");
  assert.equal((await run(write.id)).progress.value, 0.5);
  const written = await finished(write.id);
  assert.equal(written.state, "succeeded", JSON.stringify(written));
  assert.deepEqual(written.changedFiles, ["out/alpha/result.txt"]);
  assert.deepEqual(written.secrets, ["QA_TOKEN"]);
  assert.equal((await taskDialogs()).length, 1, "an approved task doesn't ask again");
  const screen = await output(write.id);
  const log = await logOf(write.id);
  for (const text of [screen, log]) {
    assert.ok(text.includes("token=••••QA_TOKEN"), text);
    assert.ok(text.includes("split=••••QA_TOKEN"), text);
    assert.ok(!text.includes(SECRET) && !text.includes(SECRET.slice(5)), "the secret's value is never shown");
  }
  await tab.getByText("written alpha").waitFor();
  await tab.getByText("1 changed file").waitFor();
  await shot("3-run");
  const events = await page.evaluate(() => window.qa.qa.events);
  const mine = events.filter((event) => event.runId === write.id);
  for (const name of ["task.started", "task.progress", "task.output", "task.finished"]) assert.ok(mine.some((event) => event.name === name), `${name} was heard`);
  assert.ok(!mine.some((event) => event.data?.includes(SECRET)), "events carry no secret");

  // A changed command asks again, saying what it was.
  assert.equal((await finished((await ctxRun("qa.where")).id)).state, "succeeded");
  await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify(tasks("v2"), null, 2));
  const where = await finished((await ctxRun("qa.where")).id);
  assert.equal(where.state, "succeeded");
  asked = await taskDialogs();
  assert.match(asked.at(-1).detail, /Changed since you allowed it: the command was node -e .*v1/);
  assert.match(await output(where.id), /v2/);

  // confirm: asked every time with its `before` task; declined, nothing runs.
  const before = asked.length;
  await answer(1);
  const declined = await finished((await ctxRun("qa.pay")).id);
  assert.equal(declined.state, "cancelled");
  assert.match(declined.error, /Not allowed/);
  const pay = await finished((await ctxRun("qa.pay")).id);
  assert.equal(pay.state, "succeeded");
  const prep = (await runs()).find((item) => item.parentRunId === pay.id);
  assert.equal(prep?.state, "succeeded");
  assert.match(await output(prep.id), /prepared/);
  await finished((await ctxRun("qa.pay")).id);
  asked = await taskDialogs();
  assert.equal(asked.length, before + 3, "confirm asks every run");
  assert.match(asked.at(-1).message, /^Run Pay\?/);
  assert.match(asked.at(-1).detail, /Spends money \(QA\)\./);
  assert.match(asked.at(-1).detail, /Prepare \(runs first\)/);

  // single: asking again gives back the run going; cancel reaches the script as Ctrl+C.
  const slow = await ctxRun("qa.slow");
  assert.equal((await ctxRun("qa.slow")).id, slow.id);
  await until(async () => (await output(slow.id)).includes("tick 2"), "the slow task to tick");
  await page.evaluate((id) => window.qa.qa.tasks.cancel(id), slow.id);
  const cancelled = await finished(slow.id);
  assert.equal(cancelled.state, "cancelled");
  assert.match(await output(slow.id), /interrupted/);

  // queue: each waits for the one before.
  const queued = [await ctxRun("qa.queue"), await ctxRun("qa.queue"), await ctxRun("qa.queue")];
  const ended = await Promise.all(queued.map((item) => finished(item.id)));
  assert.ok(ended.every((item) => item.state === "succeeded"));
  assert.ok(ended[1].startedAt >= ended[0].endedAt && ended[2].startedAt >= ended[1].endedAt, JSON.stringify(ended));

  // The person's own layer asks too: an agent can write it as easily as the checked-in file.
  await writeFile(join(repo, ".dimsum", "tasks.local.json"), JSON.stringify({ version: 1, tasks: {
    "qa.mine": { command: ["node", "-e", "console.log('mine')"], notify: "never" },
    "qa.build": { label: "Build", command: ["node", "-e", "setTimeout(() => console.log('built'), 800)"], notify: "never" },
    "qa.use-a": { command: ["node", "-e", "console.log('a')"], before: ["qa.build"], notify: "never" },
    "qa.use-b": { command: ["node", "-e", "console.log('b')"], before: ["qa.build"], notify: "never" },
    "qa.broken": { label: "Broken", command: ["node", "-e", "0"], cwd: "no-such-folder", notify: "never" },
    "qa.after-broken": { command: ["node", "-e", "0"], before: ["qa.broken"], notify: "never" },
    "qa.in-scripts": { label: "In scripts", command: ["node", "-e", "0"], cwd: "scripts", notify: "never" },
    "qa.after-scripts": { label: "After scripts", command: ["node", "-e", "0"], before: ["qa.in-scripts"], notify: "never" },
    "qa.detach": {
      command: ["node", "-e", "const w = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); w.unref(); require('fs').writeFileSync('detached.pid', String(w.pid)); process.on('SIGINT', () => process.exit(130)); setInterval(() => {}, 1000);"],
      notify: "never",
    },
    "qa.here": { command: ["node", "-e", "console.log('here=' + process.cwd())"], cwd: ".", notify: "never" },
    "qa.stamp": {
      command: ["node", "-e", "setTimeout(() => { require('fs').mkdirSync('stamps', { recursive: true }); require('fs').writeFileSync('stamps/' + process.argv[1] + '.txt', 'x'); }, 300)", "${name}"],
      args: { name: { type: "string", pattern: "[a-z]+" } }, outputs: ["stamps/*.txt"], concurrency: "queue", notify: "never",
    },
  } }));
  const local = await finished((await ctxRun("qa.mine")).id);
  assert.equal(local.state, "succeeded");
  assert.match((await taskDialogs()).at(-1).detail, /New in your \.dimsum\/tasks\.local\.json/);

  // A `before` task with its own folder: the question shows where each step runs.
  assert.equal((await finished((await ctxRun("qa.after-scripts")).id)).state, "succeeded");
  const steps = (await taskDialogs()).at(-1).detail;
  assert.ok(steps.includes(`In ${join(repo, "scripts")}`) && steps.includes(`In ${repo}`), steps);

  // Cancel also ends a worker the task started outside its process group, though the task itself exits on Ctrl+C.
  const detach = await ctxRun("qa.detach");
  await until(async () => existsSync(join(repo, "detached.pid")), "the detached worker to start");
  const worker = Number(await readFile(join(repo, "detached.pid"), "utf8"));
  await page.evaluate((id) => window.qa.qa.tasks.cancel(id), detach.id);
  assert.equal((await finished(detach.id)).state, "cancelled");
  const alive = () => { try { process.kill(worker, 0); return true; } catch { return false; } };
  await until(async () => !alive(), "the detached worker to be ended", 60);

  // cwd "." is the workspace folder itself.
  const here = await finished((await ctxRun("qa.here")).id);
  assert.equal(here.state, "succeeded", here.error);

  // A queued run's changed files are its own, not those of the run it waited for.
  const [stampOne, stampTwo] = [await ctxRun("qa.stamp", { name: "one" }), await ctxRun("qa.stamp", { name: "two" })];
  assert.deepEqual((await finished(stampOne.id)).changedFiles, ["stamps/one.txt"]);
  assert.deepEqual((await finished(stampTwo.id)).changedFiles, ["stamps/two.txt"]);

  // A `single` task run first for two others runs once: the second waits for the first's.
  const [useA, useB] = await Promise.all([ctxRun("qa.use-a"), ctxRun("qa.use-b")]);
  const [doneA, doneB] = [await finished(useA.id), await finished(useB.id)];
  assert.equal(doneA.state, "succeeded");
  assert.equal(doneB.state, "succeeded");
  const builds = (await runs()).filter((item) => item.taskId === "qa.build");
  assert.equal(builds.length, 1, JSON.stringify(builds));
  assert.equal(builds[0].state, "succeeded");

  // A task run first that can't start (its folder is missing) ends failed, and so does the one that needed it.
  const afterBroken = await finished((await ctxRun("qa.after-broken")).id);
  assert.equal(afterBroken.state, "failed");
  assert.match(afterBroken.error, /Broken failed, so this didn't run/);
  const broken = (await runs()).find((item) => item.parentRunId === afterBroken.id);
  assert.equal(broken?.state, "failed", JSON.stringify(broken));
  assert.ok(broken.error);

  // A failure: a notification in the window and, since the window isn't in front, one from the system.
  const failed = await finished((await apiRun(repo, "qa.fail")).id);
  assert.equal(failed.state, "failed");
  assert.equal(failed.exitCode, 3);
  await page.locator(".wb-toast", { hasText: "Fails failed" }).waitFor();
  assert.ok((await app.evaluate(() => globalThis.qaNotifications)).some((note) => note.title === "Fails failed"));

  // A run outlives a window reload, and its tab shows it again.
  const lasting = await ctxRun("qa.slow", {}, { show: true });
  await until(async () => (await output(lasting.id)).includes("tick 2"), "the lasting task to tick");
  await page.reload();
  watchErrors();
  await page.locator(".task-run-view").waitFor();
  assert.equal((await run(lasting.id)).state, "running");
  await page.locator(".task-run-view").getByText(/tick \d+/).first().waitFor();
  await page.locator(".task-run-view").getByText("Running").waitFor();
  await shot("4-after-reload");
  await page.locator(".task-run-view").getByRole("button", { name: "Cancel" }).click();
  assert.equal((await finished(lasting.id)).state, "cancelled");
  await page.locator(".task-run-view").getByRole("button", { name: "Run again" }).waitFor();

  // The worktree: its own folder, the repository's approvals and secrets.
  const dialogsBefore = (await taskDialogs()).length;
  const there = await finished((await apiRun(worktree, "qa.write", { name: "beta" })).id);
  assert.equal(there.state, "succeeded", JSON.stringify(there));
  assert.equal((await taskDialogs()).length, dialogsBefore, "the repository's approval covers its worktrees");
  assert.deepEqual(there.changedFiles, ["out/beta/result.txt"]);
  assert.equal(await readFile(join(worktree, "out", "beta", "result.txt"), "utf8"), "beta");
  assert.ok((await output(there.id)).includes("token=••••QA_TOKEN"));
  const whereThere = await finished((await apiRun(worktree, "qa.where")).id);
  assert.match(await output(whereThere.id), new RegExp(`cwd=${worktree.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} v1`));
  assert.deepEqual(await page.evaluate((root) => window.workbench.secrets.status(root).then((status) => status.secrets), worktree),
    [{ name: "QA_TOKEN", set: true, tasks: ["qa.write"] }]);
  const heard = await page.evaluate(() => window.qa.qa.events);
  assert.ok(!heard.some((event) => event.root === worktree), "the checkout's extension doesn't hear the worktree's runs");

  assert.deepEqual(errors, []);
  console.log(`Tasks QA passed. Screenshots in ${shots}`);
} finally {
  await app.close();
}
