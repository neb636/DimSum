/* global Event, window */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { URLSearchParams } from "node:url";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory, against a temporary repository whose origin is on github.com and a stand-in `gh` (no network):
// - a worktree with an open pull request is named after its title, with the pull request's icon and number;
// - a merged pull request still names the worktree whose HEAD is its last commit;
// - a merged pull request from an earlier use of the same branch name, and one from someone else's fork, don't;
// - Local keeps its name and shows its branch's pull request beside the branch;
// - the Source Control panel links to the active checkout's pull request;
// - only checkouts open in the sidebar with a GitHub remote are asked about, once each, and focusing again soon asks nothing;
// - a pull request opened while an agent session in a checkout works shows up as soon as its turn ends (simulated
//   Claude Code, scripts/fixtures/claude-hooks-cli.mjs; no model calls);
// - the answers are saved, so a restart names rows at once;
// - with Show pull requests off, rows go back to their branch names and gh is never run.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-pull-requests-qa-")));
const repo = join(directory, "repo");
const worktrees = join(directory, "worktrees");
const bin = join(directory, "bin");
const calls = join(directory, "gh-calls.jsonl");
const pullsFile = join(directory, "pulls.json");
const claude = join(directory, "fixture-claude");
const lifecycleLog = join(directory, "lifecycle.jsonl");
const shots = process.env.QA_SCREENSHOT_DIR ?? directory;
await mkdir(shots, { recursive: true });
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
git(repo, "config", "user.email", "qa@example.com");
git(repo, "config", "user.name", "QA");
git(repo, "remote", "add", "origin", "git@github.com:qa/repo.git");
await writeFile(join(repo, "one.txt"), "one\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "Initial commit");
const branches = ["feature-open", "feature-merged", "reused", "forked", "no-pr", "hidden-away"];
for (const branch of branches) {
  git(repo, "worktree", "add", "--quiet", "-b", branch, join(worktrees, branch));
  git(join(worktrees, branch), "commit", "--quiet", "--allow-empty", "-m", `Work on ${branch}`);
}
const headOf = (branch) => git(join(worktrees, branch), "rev-parse", "HEAD");
const pull = (number, title, state, branch, extra = {}) => ({
  number, title, state, url: `https://github.com/qa/repo/pull/${number}`, headRefOid: headOf(branch), owner: "qa", ...extra,
});
const pulls = {
  "feature-open": [pull(12, "Add pull request links", "OPEN", "feature-open")],
  // The branch name was used before, for work this checkout doesn't have.
  reused: [pull(5, "An old pull request", "MERGED", "reused", { headRefOid: "0123456789abcdef0123456789abcdef01234567" })],
  // Someone else's branch of the same name, in their fork.
  forked: [pull(7, "Someone else's work", "OPEN", "forked", { owner: "someone-else" })],
  // Many forks' same-named branches never crowd out this checkout's own: GitHub is asked for its owner's alone.
  "feature-merged": [
    ...Array.from({ length: 12 }, (_, index) => pull(40 + index, `Fork ${index}`, "OPEN", "feature-merged", { owner: `fork-${index}` })),
    pull(9, "Fix the flaky upload test", "MERGED", "feature-merged"),
  ],
  main: [pull(3, "Release notes", "OPEN", "no-pr", { headRefOid: git(repo, "rev-parse", "HEAD") })],
  "hidden-away": [pull(15, "Never asked about", "OPEN", "hidden-away")],
};
await writeFile(pullsFile, JSON.stringify(pulls));
await mkdir(bin);
await writeFile(claude, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/claude-hooks-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await mkdir(join(directory, "claude-config"));
await mkdir(join(directory, "usage-fixtures"));
await writeFile(join(directory, "usage-fixtures", "claude.json"), JSON.stringify({ status: 401 }));
await writeFile(join(bin, "gh"), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/gh-cli.mjs"))} "$@"\n`, { mode: 0o755 });

// An agent session waits in no-pr, the checkout an agent opens a pull request for.
const agentView = { id: "agent", workspaceId: "wt-4", type: "agent", title: "Open a pull request", state: { providerId: "claude.cli" } };
const worktreeWorkspace = (branch, index) => ({
  id: `wt-${index}`, name: branch, path: join(worktrees, branch), parentId: "qa",
  ...(branch === "no-pr" ? { views: [agentView], activeViewId: agentView.id } : { views: [] }),
});
const state = (preferences) => ({
  workspaces: [
    { id: "qa", name: "repo", path: repo, views: [] },
    ...branches.filter((branch) => branch !== "hidden-away").map(worktreeWorkspace),
    // A repository with no remote, never asked about. ("hidden-away" isn't open in DimSum, so it isn't either.)
    { id: "other", name: "other", path: join(directory, "other"), views: [] },
  ],
  activeWorkspaceId: "wt-0", personas: [], instructionOptions: [],
  layout: { rightPanel: "source-control", rightCollapsed: false, leftCollapsed: false },
  ...(preferences ? { preferences } : {}),
});
execFileSync("git", ["init", "--quiet", "-b", "main", join(directory, "other")]);
await writeFile(join(directory, "workbench-state.json"), JSON.stringify(state()));
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo, ...branches.map((branch) => join(worktrees, branch))]));

const env = qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, GH_QA_PULLS: pullsFile, GH_QA_CALLS: calls,
  WORKBENCH_CLAUDE_PATH: claude, WORKBENCH_CODEX_PATH: join(directory, "missing-codex"), CLAUDE_CONFIG_DIR: join(directory, "claude-config"),
  WORKBENCH_AI_USAGE_FIXTURES: join(directory, "usage-fixtures"), LIFECYCLE_QA_LOG: lifecycleLog });
let app;
let page;
const errors = [];
const launch = async () => {
  app = await electron.launch({ args: ["."], env });
  page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
};
const shot = async (name) => {
  await page.waitForTimeout(200);
  const bytes = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); });
  await writeFile(join(shots, `${name}.png`), Buffer.from(bytes));
};
const until = async (check, what) => {
  for (let i = 0; i < 150; i += 1) { if (await check()) return; await page.waitForTimeout(100); }
  assert.fail(`Timed out waiting for: ${what}`);
};
const tree = () => page.getByRole("treegrid", { name: "Workspaces" });
const row = (name) => tree().getByRole("row", { name, exact: true }).first();
const asked = async () => (await readFile(calls, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => {
  const path = JSON.parse(line).find((arg) => arg.startsWith("repos/"));
  return new URLSearchParams(path.slice(path.indexOf("?") + 1)).get("head").replace(/^qa:/, "");
});
const saved = async () => JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8"));

try {
  await launch();
  await row("Add pull request links").waitFor();
  await row("Fix the flaky upload test").waitFor();
  for (const name of ["reused", "forked", "no-pr"]) await row(name).waitFor();
  await until(async () => (await row("Local").innerText()).includes("#3"), "Local shows its branch's pull request");
  assert.match(await row("Local").innerText(), /main[\s\S]*#3 Release notes/);
  // The worktree named after its pull request keeps its branch and number in the tooltip, not beside the title.
  assert.equal(await row("Add pull request links").locator(".tree-label small").isVisible(), false);
  assert.equal(await row("Add pull request links").locator(".review-icon.review-open").count(), 1);
  assert.equal(await row("Fix the flaky upload test").locator(".review-icon.review-merged").count(), 1);
  assert.equal(await row("reused").locator(".review-icon").count(), 0);
  assert.equal(await row("forked").locator(".review-icon").count(), 0);
  assert.match(await row("Add pull request links").locator(".checkout-row-content").getAttribute("title"), /#12 · Open\nfeature-open\n/);

  const link = page.locator(".source-control-panel a.review-row");
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), "https://github.com/qa/repo/pull/12");
  assert.match(await link.innerText(), /Add pull request links[\s\S]*#12 · Open/);
  await shot("pull-requests");

  // Every shown checkout once; the repository without a remote and the worktree not open in DimSum, never.
  await until(async () => (await asked()).length >= 6, "each shown checkout asked about");
  await page.waitForTimeout(500);
  const first = await asked();
  assert.deepEqual([...first].sort(), ["feature-merged", "feature-open", "forked", "main", "no-pr", "reused"]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(1_000);
  assert.equal((await asked()).length, first.length, "focusing again right away asks nothing");

  // An agent opens a pull request mid-turn: when the turn ends the row is asked about again, without waiting minutes
  // for a focus or a timer. Wait out main's 5 s refresh window first, so no earlier answer is reused.
  await row("no-pr").click();
  const pill = (label) => page.waitForFunction((text) => document.querySelector(".session-pill")?.textContent.includes(text), label);
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  const send = async (text) => {
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(text);
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  };
  // A first turn starts the CLI (its start asks too); the pull request is opened during the next one.
  await send("Hello there");
  await pill("Ready");
  await page.waitForTimeout(6_000);
  await writeFile(pullsFile, JSON.stringify({ ...pulls, "no-pr": [pull(21, "Ship the agent's work", "OPEN", "no-pr")] }));
  await send("QUIET turn");
  await pill("Working");
  assert.equal(await row("Ship the agent's work").count(), 0, "not shown before the turn ends");
  await pill("Ready");
  await until(async () => (await row("Ship the agent's work").count()) > 0, "the pull request the agent opened names its row");
  assert.equal(await row("Ship the agent's work").locator(".review-icon.review-open").count(), 1);
  await shot("pull-requests-after-turn");

  await until(async () => (await saved()).workspaces.find((item) => item.id === "wt-0")?.review?.number === 12, "answer saved");
  const reviews = Object.fromEntries((await saved()).workspaces.map((item) => [item.name, item.review?.number]));
  assert.deepEqual(reviews, { repo: 3, "feature-open": 12, "feature-merged": 9, reused: undefined, forked: undefined, "no-pr": 21, other: undefined });
  await app.close();

  // A restart names rows from the saved answers before gh answers: make gh unable to answer, then look.
  await writeFile(join(bin, "gh"), "#!/bin/sh\necho 'error connecting to api.github.com' >&2\nexit 1\n", { mode: 0o755 });
  await launch();
  await row("Add pull request links").waitFor();
  await row("Fix the flaky upload test").waitFor();
  await app.close();

  // Turned off: branch names again, and gh isn't run.
  await writeFile(calls, "");
  const current = await saved();
  await writeFile(join(directory, "workbench-state.json"), JSON.stringify({ ...current, preferences: { ...current.preferences, showPullRequests: false } }));
  await launch();
  await row("feature-open").waitFor();
  await row("feature-merged").waitFor();
  assert.equal(await page.locator(".review-icon, .workspace-review, a.review-row").count(), 0);
  await page.waitForTimeout(1_000);
  assert.deepEqual(await asked(), []);
  await shot("pull-requests-off");

  assert.deepEqual(errors, []);
  console.log(`Pull request QA passed. Screenshots in ${shots}`);
} catch (error) {
  await shot("pull-requests-failure").catch(() => undefined);
  console.error(`Failed; screenshots in ${shots}.`);
  throw error;
} finally {
  await app?.close().catch(() => undefined);
}
