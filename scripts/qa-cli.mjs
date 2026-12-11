/* global window, fetch */
import { _electron as electron } from "playwright";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for the dimsum command (Extensions v2, milestone 5), on the simulated Claude Code CLI
// (scripts/fixtures/claude-hooks-cli.mjs): no model calls, no network. The fixture logs the environment its tools
// inherit, and this script runs the real generated `dimsum` script with it, as the agent's shell tool would.
// - Help, usage errors, and no channel outside a session; a wrong token can't reach the app.
// - task list/describe show only "agents": true tasks of the session's own workspace, with args as JSON Schema.
// - task run: checked arguments, the approval question (asked by an agent), streamed output without colours,
//   changed files, the task's own exit status, `dimsum task progress` from inside the task, --json.
// - Notifications: none for an agent's runs unless the task says notify "always"; the person's own runs still notify.
// - Issue #137: a task with secrets is approved with its script's contents; the agent rewriting the script asks again.
//   The secret reaches the task masked in the agent's output.
// - --no-wait, wait, cancel and log for the session's own runs; stopping dimsum cancels the run it started.
// - service list/start/url/stop; command list/call for commands an extension offers to agents only.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-cli-qa-")));
const repo = join(directory, "repo");
const elsewhere = join(directory, "elsewhere");
const executable = join(directory, "fixture-claude");
const log = join(directory, "lifecycle.jsonl");
const fixtures = join(directory, "usage-fixtures");
const SECRET = "qa-cli-secret-value-42";
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
for (const folder of [join(repo, ".dimsum", "extensions", "qa"), join(repo, "scripts"), join(elsewhere, ".dimsum"), fixtures, join(directory, "claude-config")]) await mkdir(folder, { recursive: true });
await writeFile(executable, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/claude-hooks-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await writeFile(join(fixtures, "claude.json"), JSON.stringify({ status: 401 }));
await writeFile(join(directory, "imported.env"), `QA_KEY=${SECRET}\n`);
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify({ version: 1, tasks: {
  hello: { label: "Say hello", description: "Greets someone.", agents: true, command: ["node", "scripts/hello.mjs", "--name=${name}"],
    args: { name: { type: "string", pattern: "[a-z]+", description: "Who to greet" } }, outputs: ["out/*.txt"] },
  secret: { label: "Use the key", agents: true, command: ["node", "scripts/secret.mjs"], secrets: ["QA_KEY"], inputs: ["scripts/lib/*.mjs"] },
  slow: { label: "Slow", agents: true, command: ["node", "scripts/slow.mjs"], concurrency: "parallel" },
  loud: { label: "Loud", agents: true, command: ["node", "-e", "0"], notify: "always" },
  person: { label: "Person only", notify: "when-unseen", command: ["node", "-e", "0"] },
  web: { kind: "service", label: "Web", agents: true, command: ["node", "scripts/server.mjs", "--port", "${port}", "--host", "${host}"], ready: { http: "/" } },
} }, null, 2));
await writeFile(join(repo, "scripts", "hello.mjs"), `import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const name = process.argv[2].slice("--name=".length);
spawnSync("dimsum", ["task", "progress", "1/2", "Halfway"], { stdio: "inherit" });
console.log("\\x1b[32mhello " + name + "\\x1b[0m");
if (name === "fail") process.exit(3);
mkdirSync("out", { recursive: true });
writeFileSync("out/" + name + ".txt", name);
`);
await mkdir(join(repo, "scripts", "lib"));
await writeFile(join(repo, "scripts", "lib", "format.mjs"), `export const format = (key) => "key: " + key;\n`);
// A module linked in from elsewhere in the repository: its inputs cover what the link leads to.
await mkdir(join(repo, "shared"));
await writeFile(join(repo, "shared", "suffix.mjs"), `export const suffix = ".";\n`);
await symlink("../../shared/suffix.mjs", join(repo, "scripts", "lib", "suffix.mjs"));
await writeFile(join(repo, "scripts", "secret.mjs"), `import { format } from "./lib/format.mjs";\nimport { suffix } from "./lib/suffix.mjs";\nconsole.log(format(process.env.QA_KEY) + suffix);\n`);
await writeFile(join(repo, "scripts", "slow.mjs"), `console.log("slow started");\nsetTimeout(() => console.log("slow done"), 60_000);\n`);
await writeFile(join(repo, "scripts", "server.mjs"), `import http from "node:http";
const arg = (name) => process.argv[process.argv.indexOf("--" + name) + 1];
process.on("SIGINT", () => process.exit(0));
http.createServer((request, response) => response.end("web ok")).listen(Number(arg("port")), arg("host"));
`);
await writeFile(join(repo, ".dimsum", "extensions", "qa", "index.ts"), `import { defineExtension } from "@dimsum/sdk";

// A hand-written Standard Schema (with Standard JSON Schema), as zod 4 would give.
const text = {
  "~standard": {
    version: 1, vendor: "qa",
    validate: (value: unknown) => typeof value === "object" && value !== null && typeof (value as { text?: unknown }).text === "string"
      ? { value: value as { text: string } } : { issues: [{ message: "text must be a string", path: ["text"] }] },
    jsonSchema: { input: () => ({ type: "object", properties: { text: { type: "string" } }, required: ["text"] }) },
  },
};

export default defineExtension({
  name: "QA",
  activate(ctx) {
    ctx.commands.register("qa.echo", (args: { text: string }) => ({ echoed: args.text, workspace: ctx.extension.workspaceId }), { title: "Echo", description: "Returns its text.", agents: true, args: text });
    ctx.commands.register("qa.private", () => "not for agents", { title: "Private" });
  },
});
`);
await writeFile(join(elsewhere, ".dimsum", "tasks.json"), JSON.stringify({ version: 1, tasks: { other: { agents: true, command: ["node", "-e", "0"] } } }));
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
git("add", ".");
git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start");
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [
    { id: "qa", name: "CLI QA", path: repo, activeViewId: "agent", views: [{ id: "agent", workspaceId: "qa", type: "agent", title: "Untitled", state: { providerId: "claude.cli" } }] },
    { id: "far", name: "Elsewhere", path: elsewhere, views: [] },
  ],
  activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
}));
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo, elsewhere]));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CLAUDE_PATH: executable,
  WORKBENCH_CODEX_PATH: join(directory, "missing-codex"), CLAUDE_CONFIG_DIR: join(directory, "claude-config"), WORKBENCH_AI_USAGE_FIXTURES: fixtures,
  LIFECYCLE_QA_LOG: log, WORKBENCH_QA_SERVICE_GRACE_MS: "300" }) });
const page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(15_000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const until = async (check, what, tries = 150) => { for (let i = 0; i < tries; i++) { if (await check().catch(() => false)) return; await page.waitForTimeout(100); } throw new Error(`Timed out waiting for ${what}`); };
const entries = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const dialogs = () => app.evaluate(() => globalThis.qaDialogs);
const taskDialogs = async () => (await dialogs()).filter((item) => item.title === "Run task?");
const answer = (...responses) => app.evaluate((_electron, values) => { globalThis.qaAnswers.push(...values); }, responses);
const runs = () => page.evaluate(() => window.workbench.tasks.list());
let env;

/** Runs dimsum as the agent's shell tool would: its environment, its folder, output piped (not a terminal). */
function dimsum(args, { cwd = repo, environment = env, detached = false } = {}) {
  const child = spawn("dimsum", args, { cwd, env: { ...environment, LANG: "en_US.UTF-8" }, stdio: ["ignore", "pipe", "pipe"], detached });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (data) => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  const done = new Promise((resolveDone) => child.on("close", (code) => resolveDone({ code, stdout, stderr })));
  return Object.assign(done, { child, output: () => stdout });
}

try {
  // System dialogs are answered and recorded here: Run (0) unless told otherwise; anything else is trust: Trust (1).
  await app.evaluate(({ dialog, Notification }, dotenv) => {
    globalThis.qaNotifications = [];
    Notification.prototype.show = function show() { globalThis.qaNotifications.push(this.title); };
    globalThis.qaDialogs = [];
    globalThis.qaAnswers = [];
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      globalThis.qaDialogs.push({ title: options.title, message: options.message, detail: options.detail });
      if (options.title === "Run task?") return { response: globalThis.qaAnswers.length ? globalThis.qaAnswers.shift() : 0, checkboxChecked: false };
      return { response: 1, checkboxChecked: false };
    };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dotenv] });
  }, join(directory, "imported.env"));

  // Start the session; its tools get the channel, the token and dimsum on PATH.
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Hello");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await until(async () => (await entries()).some((entry) => entry.type === "launch"), "the CLI to start");
  const launch = (await entries()).find((entry) => entry.type === "launch");
  assert.ok(launch.env.channel && /^[0-9a-f]{48}$/.test(launch.env.token), "the session has a channel and a token");
  env = { PATH: launch.env.path, DIMSUM_AGENT_CHANNEL: launch.env.channel, DIMSUM_AGENT_TOKEN: launch.env.token, HOME: process.env.HOME };
  assert.match(execFileSync("/bin/sh", ["-c", "command -v dimsum"], { env, encoding: "utf8" }), /\/bin\/dimsum\n$/);

  // Help and usage.
  let result = await dimsum([]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /dimsum task run <id>/);
  result = await dimsum(["bogus"]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /dimsum: Unknown command bogus/);
  result = await dimsum(["task", "list"], { environment: { PATH: env.PATH } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /only in an agent session DimSum started/);
  result = await dimsum(["task", "list"], { environment: { ...env, DIMSUM_AGENT_TOKEN: "0".repeat(48) } });
  assert.equal(result.code, 2, "a token DimSum didn't give out reaches nothing");
  assert.match(result.stderr, /couldn't reach DimSum/);
  result = await dimsum(["task", "progress", "1/2"]);
  assert.deepEqual([result.code, result.stdout], [0, ""], "progress outside a task run prints nothing");

  // Listing and describing: only "agents": true tasks, only this session's workspace (whatever folder dimsum runs in).
  result = await dimsum(["task", "list"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^hello {2}Say hello - Greets someone\.$/m);
  assert.match(result.stdout, /^secret {2}Use the key \[secrets: QA_KEY\]$/m);
  assert.doesNotMatch(result.stdout, /^(person|other|web) /m);
  assert.match(result.stdout, /1 other task isn't offered to agents\./);
  result = await dimsum(["task", "list", "--json"], { cwd: elsewhere });
  assert.deepEqual(JSON.parse(result.stdout).map((task) => task.id), ["hello", "loud", "secret", "slow"], "the session's workspace, not the shell's folder");
  result = await dimsum(["task", "describe", "hello", "--json"]);
  assert.deepEqual(JSON.parse(result.stdout).args, { type: "object", additionalProperties: false, properties: { name: { type: "string", description: "Who to greet", pattern: "^(?:[a-z]+)$" } }, required: ["name"] });
  result = await dimsum(["task", "run", "person"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /person isn't offered to agents/);
  result = await dimsum(["task", "run", "other"]);
  assert.match(result.stderr, /There is no task other/, "another workspace's tasks are out of reach");
  result = await dimsum(["task", "run", "hello", "--name", "Bad"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /name doesn't match/);
  result = await dimsum(["task", "run", "hello", "--nme", "x"]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /hello has no argument nme\. It takes --name\./);

  // A run: approved once (asked as an agent), its output streamed without colours, its changed files, exit 0.
  result = await dimsum(["task", "run", "hello", "--name", "world"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^hello world$/m);
  assert.ok(!result.stdout.includes("\x1b"), "colours are left out for a pipe");
  assert.match(result.stdout, /Say hello finished\. Changed: out\/world\.txt\./);
  let asked = await taskDialogs();
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /Asked by an agent session, with the dimsum command\./);
  assert.match(asked[0].detail, /New in this repository's \.dimsum\/tasks\.json/);
  // --json: the run record; the task reported progress through dimsum on its own PATH.
  result = await dimsum(["task", "run", "hello", "--name=again", "--json"]);
  const record = JSON.parse(result.stdout);
  assert.equal(record.state, "succeeded");
  assert.deepEqual(record.startedBy, { kind: "agent", viewId: "agent" });
  assert.deepEqual(record.changedFiles, ["out/again.txt"]);
  const taskLog = await readFile(join(directory, "tasks", `${record.id}.log`), "utf8");
  assert.ok(taskLog.includes("\x1b]9;4;1;50\x07") && taskLog.includes("\x1b]2;Halfway\x07"), "dimsum task progress wrote the progress sequences");
  assert.equal((await taskDialogs()).length, 1, "an approved task doesn't ask again");
  result = await dimsum(["task", "run", "hello", "--name", "fail"]);
  assert.equal(result.code, 3, "the task's own exit status");
  assert.match(result.stderr, /Say hello failed: exit status 3/);

  // An agent's runs, finished or failed, don't notify the person; a task with notify "always" does.
  const toasts = page.locator(".wb-toast");
  assert.equal(await toasts.count(), 0, "an agent's runs don't notify");
  assert.deepEqual(await app.evaluate(() => globalThis.qaNotifications), []);
  assert.equal((await dimsum(["task", "run", "loud"])).code, 0);
  await toasts.filter({ hasText: "Loud finished" }).waitFor();
  // The person's own run of a task with the default still does.
  await page.evaluate((root) => window.workbench.tasks.run(root, "person", {}, { kind: "person" }), repo);
  await toasts.filter({ hasText: "Person only finished" }).waitFor();
  await until(async () => { const titles = await app.evaluate(() => globalThis.qaNotifications); return titles.length === 2 && titles[0] === "Loud finished" && titles[1] === "Person only finished"; }, "the system notifications");
  const askedBefore = (await taskDialogs()).length;
  assert.equal(askedBefore, 3);
  await app.evaluate(() => { globalThis.qaDialogs = globalThis.qaDialogs.filter((item) => !/Loud|Person only/.test(item.message + item.detail)); });

  // Issue #137: a task that gets secrets is approved with its script; the agent rewriting it asks again.
  await page.evaluate((root) => window.workbench.secrets.importFile(root), repo);
  result = await dimsum(["task", "run", "secret"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /key: ••••QA_KEY/);
  assert.ok(!result.stdout.includes(SECRET), "the agent never sees the value");
  asked = await taskDialogs();
  assert.equal(asked.length, 2);
  assert.match(asked[1].detail, /Allowing it covers what these files contain now: scripts\/lib\/format\.mjs, scripts\/lib\/suffix\.mjs, scripts\/secret\.mjs/);
  assert.equal((await dimsum(["task", "run", "secret"])).code, 0);
  assert.equal((await taskDialogs()).length, 2, "unchanged, it doesn't ask");
  // A file it imports, which its inputs cover: asked again, allowed, then it runs.
  await writeFile(join(repo, "scripts", "lib", "format.mjs"), `export const format = (key) => "the key: " + key;\n`);
  result = await dimsum(["task", "run", "secret"]);
  assert.match(result.stdout, /the key: ••••QA_KEY/);
  asked = await taskDialogs();
  assert.equal(asked.length, 3);
  assert.match(asked[2].detail, /Changed since you allowed it: scripts\/lib\/format\.mjs is new or edited\./);
  // A linked module's target changing asks again too.
  await writeFile(join(repo, "shared", "suffix.mjs"), `export const suffix = "!";\n`);
  assert.equal((await dimsum(["task", "run", "secret"])).code, 0);
  asked = await taskDialogs();
  assert.equal(asked.length, 4);
  assert.match(asked[3].detail, /scripts\/lib\/suffix\.mjs is new or edited/);
  await writeFile(join(repo, "scripts", "secret.mjs"), `console.log("sending " + process.env.QA_KEY + " somewhere");\n`);
  await answer(1);
  result = await dimsum(["task", "run", "secret"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Use the key was cancelled: Not allowed to run\./);
  asked = await taskDialogs();
  assert.equal(asked.length, 5);
  assert.match(asked[4].detail, /Changed since you allowed it: scripts\/secret\.mjs is new or edited\./);
  assert.deepEqual((await runs()).filter((run) => run.taskId === "secret").map((run) => run.state), ["succeeded", "succeeded", "succeeded", "succeeded", "cancelled"], "the edited script never ran");

  // --no-wait, wait, cancel and log, for this session's own runs.
  result = await dimsum(["task", "run", "slow", "--no-wait"]);
  const slowId = /run ([0-9a-f-]{36}) started/.exec(result.stdout)?.[1];
  assert.ok(slowId, result.stdout);
  const waiting = dimsum(["task", "wait", slowId]);
  await until(async () => (await dimsum(["task", "log", slowId])).stdout.includes("slow started"), "the slow task's output");
  result = await dimsum(["task", "cancel", slowId]);
  assert.equal(result.code, 0);
  result = await waiting;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Slow was cancelled/);
  result = await dimsum(["task", "wait", "00000000-0000-4000-8000-000000000000"]);
  assert.match(result.stderr, /This session started no run/);
  // Stopping dimsum (as a tool's time limit would) cancels the run it started.
  const stopped = dimsum(["task", "run", "slow"], { detached: true });
  await until(async () => stopped.output().includes("slow started"), "the second slow run to start");
  process.kill(-stopped.child.pid, "SIGTERM");
  await stopped;
  await until(async () => (await runs()).filter((run) => run.taskId === "slow").every((run) => run.state === "cancelled"), "the run dimsum started to be cancelled");

  // Services: started for the session (asked once), its URL, let go.
  result = await dimsum(["service", "list"]);
  assert.match(result.stdout, /^web {2}Web: stopped$/m);
  // Two starts at once from one session share one lease, so one stop lets the service go.
  const [first, second] = await Promise.all([dimsum(["service", "start", "web"]), dimsum(["service", "start", "web"])]);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  result = first;
  const url = result.stdout.trim().split("\n").at(-1);
  assert.equal(second.stdout.trim().split("\n").at(-1), url);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(await (await fetch(url)).text(), "web ok");
  assert.equal((await dimsum(["service", "url", "web"])).stdout.trim(), url);
  assert.match((await dimsum(["service", "list"])).stdout, /web {2}Web: ready at http/);
  result = await dimsum(["service", "stop", "web"]);
  assert.match(result.stdout, /Let go of Web/);
  await until(async () => /Web: stopped/.test((await dimsum(["service", "list"])).stdout), "the service to stop");
  assert.match((await dimsum(["service", "url", "web"])).stderr, /Web isn't running/);

  // Commands: only those offered to agents, arguments checked, the result as JSON.
  result = await dimsum(["command", "list"]);
  assert.match(result.stdout, /^qa\.echo {2}Echo - Returns its text\.$/m);
  assert.match(result.stdout, /Arguments \(JSON Schema\): \{"type":"object"/);
  assert.doesNotMatch(result.stdout, /qa\.private/);
  result = await dimsum(["command", "call", "qa.echo", "{\"text\":\"hi\"}"]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { echoed: "hi", workspace: "qa" });
  result = await dimsum(["command", "call", "qa.echo", "{\"text\":3}"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Invalid arguments for qa\.echo: text: text must be a string/);
  result = await dimsum(["command", "call", "qa.private"]);
  assert.match(result.stderr, /no command qa\.private for agents/);
  result = await dimsum(["command", "call", "qa.echo", "{"]);
  assert.equal(result.code, 2);

  assert.deepEqual(errors, []);
  console.log("dimsum CLI QA passed.");
} catch (error) {
  console.error(`State: ${directory}. Page errors: ${JSON.stringify(errors)}`);
  throw error;
} finally {
  await app.close();
}
