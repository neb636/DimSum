/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { transform } from "esbuild";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for the agent loop (Extensions v2, milestone 4), on the simulated Claude Code CLI
// (scripts/fixtures/claude-hooks-cli.mjs): no model calls, no network, ~/.claude untouched.
// - Child views: an extension makes an agent session as a child of its view; it is no tab, it is drawn with
//   EmbeddedView (compact) beside a Split, "Open in tab" makes it a tab, and closing the parent closes its children.
// - Composer commands: setDraft, setContext (a chip, sent with the prompt), send (which starts the CLI), only in the
//   extension's own workspace.
// - Turns: agent.turn.started/finished in order, the tool Claude's hook named with its file, changedFiles from the
//   checkpoints, diff before/after, the real index left alone; the agent view's "files changed" and the Session activity panel, and Undo, which asks,
//   then asks again about a file edited since, and puts the files back (deleting the one the turn made).
// - Page bridge: composer.setDraft, setContext, attach (a capture of the frame) and focus on the bridge's agent, no
//   way to send, and agent.turn.* events for that agent.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-agent-loop-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const repo = join(directory, "repo");
const executable = join(directory, "fixture-claude");
const log = join(directory, "lifecycle.jsonl");
const fixtures = join(directory, "usage-fixtures");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await mkdir(join(repo, ".dimsum", "extensions", "lab"), { recursive: true });
await mkdir(fixtures);
await mkdir(join(directory, "claude-config"));
await writeFile(executable, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/claude-hooks-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await writeFile(join(fixtures, "claude.json"), JSON.stringify({ status: 401 }));
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
await writeFile(join(repo, "notes.txt"), "original\n");
await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify({
  version: 1, tasks: { web: { kind: "service", label: "Lab page", command: ["node", "server.mjs", "--port", "${port}", "--host", "${host}"], ready: { http: "/" } } },
}, null, 2));
await writeFile(join(repo, "server.mjs"), `import http from "node:http";
import { readFileSync } from "node:fs";
const arg = (name) => process.argv[process.argv.indexOf("--" + name) + 1];
const page = readFileSync(new URL("./lab.html", import.meta.url));
const client = readFileSync(new URL("./page-bridge.js", import.meta.url));
process.on("SIGINT", () => process.exit(0));
http.createServer((request, response) => {
  if (request.url === "/page-bridge.js") { response.writeHead(200, { "Content-Type": "text/javascript" }); response.end(client); return; }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(page);
}).listen(Number(arg("port")), arg("host"));
`);
const client = await transform(await readFile("src/page-bridge/page-bridge.ts", "utf8"), { loader: "ts", format: "esm", target: "es2022" });
await writeFile(join(repo, "page-bridge.js"), client.code);
await writeFile(join(repo, "lab.html"), `<!doctype html><meta charset="utf-8"><title>Lab</title>
<body style="font: 14px sans-serif; background: #8ac"><h1>Lab page</h1><p id="mode">connecting</p>
<script type="module">
import { connect } from "/page-bridge.js";
window.qaEvents = [];
const bridge = await connect({ client: { name: "qa-lab" } });
window.bridge = bridge;
document.getElementById("mode").textContent = bridge ? "bridge" : "standalone";
for (const name of ["agent.turn.started", "agent.turn.finished"]) bridge?.on(name, (turn) => window.qaEvents.push({ name, turn }));
window.callBridge = async (method, params) => {
  try { return { result: await bridge.call(method, params) }; }
  catch (error) { return { error: { code: error.code, message: error.message } }; }
};
</script>`);
await writeFile(join(repo, ".dimsum", "extensions", "lab", "index.tsx"), `import { useEffect } from "react";
import { defineExtension, type ViewComponentProps } from "@dimsum/sdk";

const Icon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" /></svg>;

export default defineExtension({
  name: "Lab",
  activate(ctx) {
    const qa = ((window as unknown as { qa?: Record<string, unknown> }).qa ??= {});
    const mine = { ctx, events: [] as { name: string; turn: unknown }[] };
    qa[ctx.extension.workspaceId!] = mine;
    for (const name of ["agent.turn.started", "agent.turn.waiting", "agent.turn.finished"] as const) {
      ctx.events.on(name, ({ turn }) => { mine.events.push({ name, turn }); });
    }
    function Lab({ view, setState }: ViewComponentProps) {
      const state = (view.state ?? {}) as { agent?: string; split?: number };
      useEffect(() => {
        if (!state.agent) setState({ agent: ctx.views.create({ type: "agent", title: "Lab agent", parentViewId: view.id }) });
      }, [state.agent, view.id, setState]);
      const turns = ctx.agents.useTurns(state.agent);
      const activity = ctx.agents.useActivity(state.agent);
      return <ctx.ui.Split size={state.split ?? 45} onResize={(split) => setState({ split })} label="Lab and agent">
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          <p className="qa-lab-state">{activity} · {turns.length} turns</p>
          <ctx.ui.LocalPreview service="web" path="/#/lab" title="Lab page" style={{ flex: 1 }}
            bridge={{ agent: state.agent, host: ["composer.setDraft", "composer.setContext", "composer.attach", "composer.focus"], events: ["agent.turn.*"] }} />
        </div>
        {state.agent ? <ctx.ui.EmbeddedView viewId={state.agent} /> : <p>Starting…</p>}
      </ctx.ui.Split>;
    }
    ctx.views.register({ id: "lab.view", label: "Lab", description: "QA lab.", icon: Icon, component: Lab });
  },
});
`);
git("add", ".");
git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start");
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [
    { id: "qa", name: "Agent loop QA", path: repo, activeViewId: "lab", views: [{ id: "lab", workspaceId: "qa", type: "lab.view", title: "Lab", state: {} }] },
    { id: "other", name: "Other", path: directory, views: [{ id: "other-agent", workspaceId: "other", type: "agent", title: "Elsewhere", state: { draft: "not yours" } }] },
  ],
  activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
  layout: { leftCollapsed: false, rightCollapsed: false, rightPanel: "extensions" },
}));
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo]));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CLAUDE_PATH: executable,
  WORKBENCH_CODEX_PATH: join(directory, "missing-codex"), CLAUDE_CONFIG_DIR: join(directory, "claude-config"), WORKBENCH_AI_USAGE_FIXTURES: fixtures,
  LIFECYCLE_QA_LOG: log }) });
const page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(15_000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const shot = async (name) => {
  await page.waitForTimeout(200);
  const bytes = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); });
  await writeFile(join(shots, `agent-loop-${name}.png`), Buffer.from(bytes));
};
const until = async (check, what, tries = 150) => { for (let i = 0; i < tries; i++) { if (await check().catch(() => false)) return; await page.waitForTimeout(100); } throw new Error(`Timed out waiting for ${what}`); };
const saved = async () => JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8")).workspaces.find((w) => w.id === "qa");
const ext = (fn, arg) => page.evaluate(([source, value]) => (0, eval)(source)(window.qa.qa, value), [fn.toString(), arg]);
const embedded = () => page.locator(".embedded-view");
const prompt = () => embedded().getByRole("textbox", { name: "Prompt", exact: true });
const labFrame = () => page.frames().find((frame) => /^http:\/\/127\.0\.0\.1:\d+\/#\/lab$/.test(frame.url()));
const inPage = async (fn, arg) => { await until(async () => Boolean(labFrame()), "the lab frame"); return labFrame().evaluate(fn, arg); };
const call = (method, params) => inPage(([m, p]) => window.callBridge(m, p), [method, params]);
const prompts = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.type === "prompt").map((entry) => entry.prompt);
const finishedTurns = () => ext((qa) => qa.events.filter((event) => event.name === "agent.turn.finished").map((event) => event.turn));

try {
  await app.evaluate(({ dialog }) => {
    // Running the page's service: yes (0). Anything else is the trust question: Trust (1).
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      return { response: options.title === "Run task?" ? 0 : 1, checkboxChecked: false };
    };
  });
  // The workspace is trusted already (execution-trust.json), so its extension loads at once.

  // The lab makes its agent as a child view: drawn inside it, not a tab of its own.
  await embedded().locator(".embedded-view-title", { hasText: "Lab agent" }).waitFor();
  await page.getByRole("separator", { name: "Lab and agent" }).waitFor();
  await until(async () => (await saved()).views.length === 2, "the child view to be saved");
  const child = (await saved()).views.find((view) => view.type === "agent");
  assert.equal(child.parentViewId, "lab");
  assert.equal(child.state.cwd, repo, "a child agent runs in the workspace's own folder");
  assert.equal(child.state.pinned, true);
  assert.equal(await page.getByRole("tab").count(), 1, "the child view is no tab");
  const agent = child.id;
  const target = { workspaceId: "qa", viewId: agent };
  assert.equal(await page.locator(".qa-lab-state").textContent(), "none · 0 turns");

  // The composer, from the extension: a draft, a context chip; another workspace's id is refused.
  await embedded().getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  await ext((qa, t) => qa.ctx.commands.execute("agent.composer.setDraft", { ...t, text: "EDIT the notes" }), target);
  assert.equal(await prompt().inputValue(), "EDIT the notes");
  await ext((qa, t) => qa.ctx.commands.execute("agent.composer.setDraft", { ...t, text: "please", mode: "append" }), target);
  assert.equal(await prompt().inputValue(), "EDIT the notes\n\nplease");
  await ext((qa, t) => qa.ctx.commands.execute("agent.composer.setContext", { ...t, key: "tab", label: "Tab: feel", text: "The lab shows the Feel tab." }), target);
  await embedded().locator(".composer-context-chip", { hasText: "Tab: feel" }).waitFor();
  const refused = await ext((qa, t) => qa.ctx.commands.execute("agent.composer.setDraft", { ...t, workspaceId: "other", text: "x" }).then(() => "ran", (error) => error.message), target);
  assert.match(refused, /this workspace's own id/);
  // Its own id with another workspace's view is refused too, before any command (send included) runs.
  const elsewhere = await ext((qa, t) => qa.ctx.commands.execute("agent.composer.send", { ...t, viewId: "other-agent" }).then(() => "ran", (error) => error.message), target);
  assert.match(elsewhere, /only on an agent session of this workspace/);
  assert.equal(JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8")).workspaces.find((w) => w.id === "other").views[0].state.draft, "not yours");
  await shot("1-draft");

  // Send starts the CLI and delivers; the turn edits two files.
  await ext((qa, t) => qa.ctx.commands.execute("agent.composer.send", t), target);
  await until(async () => (await finishedTurns()).length === 1, "the first turn to finish");
  const sent = await prompts();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /The lab shows the Feel tab\./);
  assert.match(sent[0], /EDIT the notes\n\nplease/);
  const events = await ext((qa) => qa.events.map((event) => event.name));
  assert.equal(events[0], "agent.turn.started");
  assert.equal(events.at(-1), "agent.turn.finished");
  const [turn] = await finishedTurns();
  assert.equal(turn.viewId, agent);
  assert.equal(turn.index, 1);
  assert.equal(turn.outcome, "completed");
  assert.equal(turn.root, repo);
  assert.deepEqual(turn.tools, [{ name: "Write", paths: [join(repo, "notes.txt")] }]);
  assert.deepEqual(turn.changedFiles, [{ path: "made.txt", kind: "added", additions: 1, deletions: 0 }, { path: "notes.txt", kind: "modified", additions: 1, deletions: 0 }]);
  assert.deepEqual(await ext((qa, viewId) => qa.ctx.agents.turns(viewId).map((item) => item.id), agent), [turn.id]);
  await until(async () => /ready · 1 turns/.test(await page.locator(".qa-lab-state").textContent()), "the lab to show the turn");
  assert.equal(git("diff", "--cached", "--name-only").trim(), "", "checkpoints leave what is staged alone");
  assert.ok(git("for-each-ref", "refs/dimsum/checkpoints").trim().split("\n").length >= 2);

  // Diff: before and after the turn; a file it didn't change is refused.
  assert.deepEqual(await ext((qa, id) => qa.ctx.agents.diff(id, "notes.txt"), turn.id), { path: "notes.txt", before: "original\n", after: "original\nedited by the agent\n" });
  assert.deepEqual(await ext((qa, id) => qa.ctx.agents.diff(id, "made.txt"), turn.id), { path: "made.txt", before: null, after: "made by the agent\n" });
  assert.match(await ext((qa, id) => qa.ctx.agents.diff(id, "server.mjs").then(() => "ran", (error) => error.message), turn.id), /didn't change that file/);

  // The agent view's own "files changed".
  const changes = embedded().getByRole("button", { name: "Turn 1: 2 files changed" });
  await changes.click();
  await page.locator(".turn-changes-popover").getByText("notes.txt").waitFor();
  await shot("2-turn-changes");
  await page.keyboard.press("Escape");

  // The Session activity panel shows the embedded session (its view is the active tab): the prompt as it was written
  // (the context chip went with it, and isn't part of it), the turn and its files with their line counts.
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Session activity" }).click();
  const timeline = page.getByRole("complementary", { name: "Side panels" }).getByRole("list", { name: "Session activity" });
  assert.equal(await timeline.locator(".activity-prompt-text p").innerText(), "EDIT the notes\n\nplease");
  assert.match(await timeline.locator(".activity-turn-line").innerText(), /Turn 1\s*Completed/);
  await timeline.getByRole("button", { name: "Turn 1: 2 files changed", exact: true }).click();
  assert.match((await timeline.getByRole("list", { name: "Files changed in turn 1" }).innerText()).replace(/\s+/g, " "), /Added made\.txt \+1 −0 Changed notes\.txt \+1 −0/);
  await shot("2-activity-panel");

  // Undo asks; a file edited since the turn is overwritten only when the person says so.
  await writeFile(join(repo, "notes.txt"), "original\nedited by the agent\nand by the person\n");
  let undo = ext((qa, id) => qa.ctx.agents.revert(id), turn.id);
  undo.catch(() => undefined);
  await page.getByRole("alertdialog").filter({ hasText: "Undo turn 1?" }).getByRole("button", { name: "Undo turn" }).click();
  await page.getByRole("alertdialog").filter({ hasText: "Overwrite later edits?" }).locator(".confirm-cancel").click();
  assert.equal(await undo, false);
  assert.equal(await readFile(join(repo, "notes.txt"), "utf8"), "original\nedited by the agent\nand by the person\n");
  assert.ok(existsSync(join(repo, "made.txt")), "nothing is restored when one file can't be");
  undo = ext((qa, id) => qa.ctx.agents.revert(id), turn.id);
  undo.catch(() => undefined);
  await page.getByRole("alertdialog").filter({ hasText: "Undo turn 1?" }).getByRole("button", { name: "Undo turn" }).click();
  const overwrite = page.getByRole("alertdialog").filter({ hasText: "Overwrite later edits?" });
  await overwrite.getByText("1 file changed again after the turn: notes.txt.").waitFor();
  await overwrite.getByRole("button", { name: "Undo anyway" }).click();
  assert.equal(await undo, true);
  assert.equal(await readFile(join(repo, "notes.txt"), "utf8"), "original\n");
  assert.ok(!existsSync(join(repo, "made.txt")), "the file the turn made is deleted");
  assert.equal(git("status", "--porcelain", "--", "notes.txt", "made.txt").trim(), "");
  await embedded().getByRole("button", { name: "Turn 1: 2 files changed, undone" }).waitFor();
  await timeline.getByRole("button", { name: "Turn 1: 2 files changed, undone", exact: true }).waitFor();
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Files" }).click();
  assert.equal(await ext((qa, viewId) => qa.ctx.agents.turns(viewId)[0].reverted, agent), true);

  // The page bridge drives the same composer, never sends it, and hears this agent's turns.
  await until(async () => (await inPage(() => document.getElementById("mode").textContent)) === "bridge", "the page to connect");
  assert.deepEqual((await inPage(() => window.bridge.methods)).sort(), ["composer.attach", "composer.focus", "composer.setContext", "composer.setDraft"]);
  assert.deepEqual(await call("composer.setDraft", { text: "from the page" }), { result: null });
  assert.equal(await prompt().inputValue(), "from the page");
  assert.deepEqual(await call("composer.setContext", { key: "knob", label: "Knob: jump", text: "jump = 3" }), { result: null });
  await embedded().locator(".composer-context-chip", { hasText: "Knob: jump" }).waitFor();
  assert.deepEqual(await call("composer.attach", { capture: true, name: "lab.png" }), { result: null });
  await embedded().locator(".attachment-tile[title^='lab.png']").waitFor();
  assert.deepEqual(await call("composer.focus", {}), { result: null });
  await until(() => prompt().evaluate((element) => element === document.activeElement), "the prompt to have focus");
  assert.equal((await call("composer.send", {})).error.code, -32601, "the page can't send");
  assert.equal((await call("composer.setDraft", { text: 3 })).error.code, -32602);
  await embedded().getByRole("button", { name: "Remove Tab: feel" }).click();
  await ext((qa, t) => qa.ctx.commands.execute("agent.composer.send", t), target);
  await until(async () => (await finishedTurns()).length === 2, "the second turn to finish");
  const second = (await finishedTurns())[1];
  assert.deepEqual(second.changedFiles, []);
  assert.doesNotMatch((await prompts())[1], /Feel tab/, "a removed chip no longer goes");
  assert.match((await prompts())[1], /jump = 3/);
  await until(async () => (await inPage(() => window.qaEvents.map((event) => event.turn.id))).includes(second.id), "the page to hear the turn");
  await until(async () => (await inPage(() => window.qaEvents.filter((event) => event.turn.index === 2).map((event) => event.name))).join() === "agent.turn.started,agent.turn.finished", "the page to hear the turn start and finish");
  await shot("3-bridge");

  // Open in tab: the child becomes a tab, and the lab says so.
  await embedded().getByRole("button", { name: "Open in tab" }).click();
  await until(async () => (await page.getByRole("tab").count()) === 2, "the agent's tab");
  await until(async () => !(await saved()).views.find((view) => view.id === agent).parentViewId, "the agent to be a tab");
  await page.getByRole("tab", { name: "Lab", exact: true }).click();
  await embedded().getByText("Lab agent is open in its own tab.").waitFor();

  // A child closes with its parent; a view that became a tab stays.
  const terminal = await ext((qa) => qa.ctx.views.create({ type: "terminal", parentViewId: "lab" }));
  await until(async () => (await saved()).views.some((view) => view.id === terminal && view.parentViewId === "lab"), "the terminal child to be saved");
  await ext((qa) => qa.ctx.commands.execute("view.close", { workspaceId: "qa", viewId: "lab" }));
  await until(async () => !(await saved()).views.some((view) => view.id === terminal || view.id === "lab"), "the lab and its child to close");
  assert.ok((await saved()).views.some((view) => view.id === agent), "the agent opened in a tab stays");
  await shot("4-closed");

  assert.deepEqual(errors, []);
  console.log("Agent loop QA passed.");
} catch (error) {
  await shot("failure").catch(() => undefined);
  console.error(`Screenshots and state: ${directory}. Page errors: ${JSON.stringify(errors)}`);
  throw error;
} finally {
  await app.close();
}
