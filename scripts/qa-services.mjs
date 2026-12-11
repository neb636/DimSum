/* global window, fetch, URL, setTimeout */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { transform } from "esbuild";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for services and the page bridge, with no agent CLI and no model use. The service is a small `node`
// HTTP server; the page it serves uses the shipped page-bridge.ts client.
// - tasks.json: `${port}` only in a service, a service can't be run as a task.
// - Services: approval like a task's; starting state, then ready on an HTTP answer or a line of output; a failure with
//   its exit code; the same port across restarts; a worktree gets its own server on its own port; the person's LAN
//   question (declined, then accepted) restarts it on 0.0.0.0 with a LAN URL and a QR code in its run tab; the service
//   outlives a window reload, and stops after the grace period once nothing holds it.
// - Bridge: initialize (methods, events, context), the extension's method with a schema error, the app's methods only
//   when listed (and only the task ids listed), the run's question naming the page, events with a snapshot on
//   subscribe, file changes, a call from the extension to the page, notify, clipboard, save as, capture; a call before
//   initialize refused; outside DimSum the page finds no bridge.
// - Frame: capture, console errors, and the clipboard-write permission only for a preview that allows it.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-services-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const repo = join(directory, "repo");
const worktree = join(directory, "worktree");
const GRACE_MS = 3000;

await mkdir(join(repo, ".dimsum", "extensions", "lab"), { recursive: true });
await mkdir(join(repo, "knobs"));
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
const server = ["node", "server.mjs", "--port", "${port}", "--host", "${host}"];
await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify({
  version: 1,
  tasks: {
    web: { kind: "service", label: "Lab server", command: [...server, "--delay", "600"], ready: { http: "/health" }, lan: true },
    logged: { kind: "service", label: "Logged", command: server, ready: { output: "Listening on \\d+" } },
    broken: { kind: "service", label: "Broken", command: ["node", "-e", "process.exit(4)", "${port}"] },
    "qa.echo": { label: "Echo", command: ["node", "-e", "console.log('echo ' + process.argv[1])", "${word}"], args: { word: { type: "string", pattern: "[a-z]+" } }, notify: "never" },
    "qa.other": { label: "Other", command: ["node", "-e", "0"], notify: "never" },
  },
}, null, 2));
await writeFile(join(repo, "server.mjs"), `import http from "node:http";
import { readFileSync } from "node:fs";
const arg = (name) => { const index = process.argv.indexOf("--" + name); return index < 0 ? undefined : process.argv[index + 1]; };
const port = Number(arg("port"));
const host = arg("host");
const page = readFileSync(new URL("./lab.html", import.meta.url));
const client = readFileSync(new URL("./page-bridge.js", import.meta.url));
process.on("SIGINT", () => process.exit(0));
setTimeout(() => http.createServer((request, response) => {
  if (request.url === "/health") { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ host, port })); return; }
  if (request.url === "/page-bridge.js") { response.writeHead(200, { "Content-Type": "text/javascript" }); response.end(client); return; }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(page);
}).listen(port, host, () => console.log("Listening on " + port)), Number(arg("delay") ?? 0));
`);
// The shipped client, compiled the way a page's own build (Vite, say) would.
const client = await transform(await readFile("src/page-bridge/page-bridge.ts", "utf8"), { loader: "ts", format: "esm", target: "es2022" });
await writeFile(join(repo, "page-bridge.js"), client.code);
await writeFile(join(repo, "lab.html"), `<!doctype html><meta charset="utf-8"><title>Lab</title>
<body style="font: 14px sans-serif"><h1>Lab</h1><p id="mode">connecting</p><button id="fs">Fullscreen</button><p id="fs-result"></p>
<script type="module">
import { connect } from "/page-bridge.js";
window.qaEvents = [];
const bridge = await connect({ client: { name: "qa-lab" } });
window.bridge = bridge;
document.getElementById("mode").textContent = bridge ? "bridge " + bridge.context.workspace.name : "standalone";
if (bridge) {
  bridge.handle("page.echo", (params) => ({ echoed: params }));
  // task.finished overlaps task.*: each listener still hears each event once.
  for (const name of ["task.*", "task.finished", "service.state", "files.changed"]) bridge.on(name, (data) => window.qaEvents.push({ name, data }));
}
window.callBridge = async (method, params) => {
  try { return { result: await bridge.call(method, params) }; }
  catch (error) { return { error: { code: error.code, message: error.message } }; }
};
window.clipboardPermission = () => navigator.permissions.query({ name: "clipboard-write" }).then((status) => status.state, (error) => "error " + error.message);
document.getElementById("fs").onclick = async () => {
  const result = document.getElementById("fs-result");
  try { await document.documentElement.requestFullscreen(); result.textContent = "fullscreen ok"; await document.exitFullscreen(); }
  catch (error) { result.textContent = "fullscreen refused"; }
};
// A second hello on protocol 1, calling before initialize: the app refuses until initialize is answered.
window.rawProbe = () => new Promise((resolve) => {
  const onConnect = (event) => {
    if (event.source !== parent || event.data?.dimsum !== "local-preview.connect") return;
    removeEventListener("message", onConnect);
    const port = event.ports[0];
    port.onmessage = ({ data }) => resolve(data);
    port.postMessage({ jsonrpc: "2.0", id: 7, method: "tasks.get", params: { runId: "x" } });
  };
  addEventListener("message", onConnect);
  parent.postMessage({ dimsum: "local-preview.hello", protocol: 1 }, "*");
});
console.error("qa-console-error " + location.port);
</script>`);
await writeFile(join(repo, ".dimsum", "extensions", "lab", "index.tsx"), `import { useState } from "react";
import { bridgeMethod, defineExtension, type StandardSchemaV1 } from "@dimsum/sdk";

const Icon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" /></svg>;
const knobs: StandardSchemaV1<unknown, { jump: number }> = { "~standard": { version: 1, vendor: "qa", validate: (value) =>
  typeof (value as { jump?: unknown } | null)?.jump === "number" ? { value: value as { jump: number } } : { issues: [{ message: "jump must be a number", path: ["jump"] }] } } };

export default defineExtension({
  name: "Lab",
  activate(ctx) {
    const qa = ((window as unknown as { qa?: Record<string, Record<string, unknown>> }).qa ??= {});
    const mine: Record<string, unknown> & { saved: unknown[]; connections: number } = { services: ctx.services, tasks: ctx.tasks, saved: [], connections: 0 };
    qa[ctx.extension.workspaceId!] = mine;
    function Lab() {
      const [shown, setShown] = useState(true);
      const [allow, setAllow] = useState(true);
      return <div style={{ display: "grid", gridTemplateRows: "auto 1fr", height: "100%" }}>
        <div>
          <button type="button" className="qa-hide" onClick={() => setShown((value) => !value)}>{shown ? "Hide" : "Show"}</button>
          <button type="button" className="qa-allow" onClick={() => setAllow((value) => !value)}>{allow ? "Without permissions" : "With permissions"}</button>
        </div>
        {shown && <ctx.ui.LocalPreview key={String(allow)} service="web" path="/#/lab" title={allow ? "Lab" : "Lab without permissions"}
          allow={allow ? ["fullscreen", "clipboard-write"] : undefined}
          bridge={{
            methods: { "lab.save": bridgeMethod(knobs, (params) => { mine.saved.push(params); return { saved: params.jump }; }) },
            host: ["tasks.run:qa.e*", "tasks.get", "notify", "preview.capture", "clipboard.writeText", "files.saveAs"],
            events: ["task.*", "service.state", "files.changed:knobs/*.json"],
            context: () => ({ tab: "feel" }),
          }}
          onConnect={(connection) => { mine.connection = connection; mine.connections++; }}
          onFrame={(frame) => { mine.frame = frame; }} />}
      </div>;
    }
    ctx.views.register({ id: "lab.view", label: "Lab", description: "QA lab.", icon: Icon, component: Lab });
  },
});
`);
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start"]);
execFileSync("git", ["-C", repo, "worktree", "add", "--quiet", "-b", "feature", worktree]);

await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [
    { id: "qa", name: "Services QA", path: repo, activeViewId: "lab", views: [{ id: "lab", workspaceId: "qa", type: "lab.view", title: "Lab", state: {} }] },
    { id: "wt", name: "feature", path: worktree, parentId: "qa", views: [] },
  ],
  activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
  layout: { leftCollapsed: false, rightCollapsed: false, rightPanel: "extensions" },
}));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_QA_SERVICE_GRACE_MS: String(GRACE_MS) }) });
let page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(15_000);
const errors = [];
const watchErrors = () => page.on("pageerror", (error) => errors.push(String(error)));
watchErrors();
const shot = async (name) => {
  await page.waitForTimeout(200);
  const bytes = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); });
  await writeFile(join(shots, `services-${name}.png`), Buffer.from(bytes));
};
const until = async (check, what, tries = 150) => { for (let i = 0; i < tries; i++) { if (await check().catch(() => false)) return; await page.waitForTimeout(100); } throw new Error(`Timed out waiting for ${what}`); };
const dialogs = () => app.evaluate(() => globalThis.qaDialogs);
const answer = (...responses) => app.evaluate((_electron, values) => { globalThis.qaAnswers.push(...values); }, responses);
const services = () => page.evaluate(() => window.workbench.services.list());
const serviceIn = async (root, id) => (await services()).find((item) => item.root === root && item.serviceId === id);
const runs = () => page.evaluate(() => window.workbench.tasks.list());
const run = async (id) => (await runs()).find((item) => item.id === id);
const finished = async (id) => { await until(async () => ["succeeded", "failed", "cancelled"].includes((await run(id))?.state), `run ${id} to end`); return run(id); };
const labFrame = () => page.frames().find((frame) => /^http:\/\/127\.0\.0\.1:\d+\/#\/lab$/.test(frame.url()));
const inPage = async (fn, arg) => { await until(async () => Boolean(labFrame()), "the lab frame"); return labFrame().evaluate(fn, arg); };
const call = (method, params) => inPage(([m, p]) => window.callBridge(m, p), [method, params]);
const pageEvents = () => inPage(() => window.qaEvents);
const failure = (promise) => promise.then(() => "ran", (error) => String(error.message ?? error));
const health = async (url) => (await fetch(new URL("/health", url))).json();
const hasLan = Object.values(networkInterfaces()).flat().some((item) => item && item.family === "IPv4" && !item.internal);

try {
  await app.evaluate(({ dialog }, saved) => {
    globalThis.qaDialogs = [];
    globalThis.qaAnswers = [];
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      globalThis.qaDialogs.push({ title: options.title, message: options.message, detail: options.detail });
      // Run and Share: yes (0) unless told otherwise. Anything else is the trust question: Trust (1).
      if (options.title === "Run task?" || options.title === "Share on your network?") return { response: globalThis.qaAnswers.length ? globalThis.qaAnswers.shift() : 0, checkboxChecked: false };
      return { response: 1, checkboxChecked: false };
    };
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved });
  }, join(directory, "saved.png"));
  await page.locator(".extensions-panel").getByRole("button", { name: "Trust workspace" }).click();

  // The service starts for the preview: asked like a new task, shown starting, then the page loads.
  await page.getByRole("status").filter({ hasText: /Starting Lab server|Waiting for you to allow Lab server/ }).waitFor();
  await shot("1-starting");
  await until(async () => (await serviceIn(repo, "web"))?.state === "ready", "the lab server to be ready");
  const web = await serviceIn(repo, "web");
  assert.match(web.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(web.lan, false);
  assert.equal(web.lanAllowed, true);
  assert.deepEqual(await health(web.url), { host: "127.0.0.1", port: web.port });
  const approval = (await dialogs()).find((item) => item.title === "Run task?");
  assert.match(approval.detail, new RegExp(`node server\\.mjs --port ${web.port} --host 127\\.0\\.0\\.1 --delay 600`));
  assert.match(approval.detail, /Asked by the extension workspace:lab/);
  const webRun = await run(web.runId);
  assert.equal(webRun.service, true);

  // The bridge: initialize, then the page's calls.
  await until(async () => (await inPage(() => document.getElementById("mode").textContent)) === "bridge Services QA", "the page to connect");
  await shot("2-ready");
  const hello = await inPage(() => ({ methods: window.bridge.methods, events: window.bridge.events, context: window.bridge.context }));
  assert.deepEqual(hello.methods.sort(), ["clipboard.writeText", "files.saveAs", "lab.save", "notify", "preview.capture", "tasks.get", "tasks.run"]);
  assert.deepEqual(hello.events, ["task.*", "service.state", "files.changed"]);
  assert.deepEqual(hello.context, { app: "dimsum", workspace: { name: "Services QA", branch: "main", worktree: false }, theme: hello.context.theme, extension: { tab: "feel" } });
  assert.ok(["light", "dark"].includes(hello.context.theme));
  assert.deepEqual(await call("lab.save", { jump: 2 }), { result: { saved: 2 } });
  assert.deepEqual(await page.evaluate(() => window.qa.qa.saved), [{ jump: 2 }]);
  const badParams = await call("lab.save", { jump: "high" });
  assert.equal(badParams.error.code, -32602);
  assert.match(badParams.error.message, /jump must be a number/);
  assert.equal((await call("composer.setDraft", { text: "hi" })).error.code, -32601, "an app method the extension didn't list");
  assert.equal((await call("tasks.run", { taskId: "qa.other" })).error.code, -32601, "a task outside the listed ids");
  assert.equal((await call("tasks.run", { taskId: 5 })).error.code, -32602);

  // Events: a state stream sends what it is now when subscribed.
  await until(async () => (await pageEvents()).some((event) => event.name === "service.state" && event.data.serviceId === "web" && event.data.state === "ready"), "the service snapshot");

  // A task the page asks for: the person is asked, naming the page, and the run's events reach the page.
  const echo = (await call("tasks.run", { taskId: "qa.echo", args: { word: "hello" } })).result;
  assert.equal(echo.startedBy.page, true);
  assert.equal((await finished(echo.id)).state, "succeeded");
  assert.match((await dialogs()).at(-1).detail, /Asked by the page shown by the extension workspace:lab/);
  await until(async () => (await pageEvents()).some((event) => event.name === "task.*" && event.data.id === echo.id && event.data.state === "succeeded"), "task.finished in the page");
  assert.equal((await call("tasks.get", { runId: echo.id })).result.state, "succeeded");
  await until(async () => (await pageEvents()).some((event) => event.name === "task.finished" && event.data.id === echo.id), "task.finished in the page");
  await page.waitForTimeout(300);
  const finishedHeard = (await pageEvents()).filter((event) => event.data?.id === echo.id && event.data.state === "succeeded").map((event) => event.name).sort();
  assert.deepEqual(finishedHeard, ["task.*", "task.finished"], "overlapping subscriptions deliver each event once per listener");

  // Files the page may hear about, and not others.
  await writeFile(join(repo, "knobs", "feel.json"), "{}");
  await writeFile(join(repo, "other.json"), "{}");
  await until(async () => (await pageEvents()).some((event) => event.name === "files.changed" && event.data.changed.includes("knobs/feel.json")), "files.changed in the page");
  assert.ok(!(await pageEvents()).some((event) => event.name === "files.changed" && event.data.changed.includes("other.json")));

  // The extension calls the page, and the page uses the app's methods.
  assert.deepEqual(await page.evaluate(() => window.qa.qa.connection.call("page.echo", { x: 1 })), { echoed: { x: 1 } });
  assert.equal(await page.evaluate(() => window.qa.qa.connection.protocol), 1);
  await call("notify", { title: "Saved from the lab", tone: "success" });
  await page.locator(".wb-toast", { hasText: "Saved from the lab" }).waitFor();
  await call("clipboard.writeText", { text: "copied from the lab" });
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), "copied from the lab");
  const pageShot = await inPage(async () => { const { result } = await window.callBridge("preview.capture"); return Array.from(result.png.slice(0, 8)); });
  assert.deepEqual(pageShot, [137, 80, 78, 71, 13, 10, 26, 10], "preview.capture returns a PNG");
  assert.deepEqual(await call("files.saveAs", { name: "../shot.png", data: "png bytes" }), { result: { saved: true } });
  assert.equal(await readFile(join(directory, "saved.png"), "utf8"), "png bytes");

  // The frame: a picture, the page's console errors, and a permission only this preview was allowed.
  const capture = await page.evaluate(async () => Array.from((await window.qa.qa.frame.capture()).slice(0, 4)));
  assert.deepEqual(capture, [137, 80, 78, 71]);
  const logged = await page.evaluate(() => window.qa.qa.frame.consoleErrors());
  assert.ok(logged.some((entry) => entry.message === `qa-console-error ${web.port}`), JSON.stringify(logged));
  assert.equal(await inPage(() => window.clipboardPermission()), "granted");

  // Outside DimSum (a plain window), the page finds no bridge and keeps its own behaviour.
  const standalone = await app.evaluate(async ({ BrowserWindow }, url) => {
    const window = new BrowserWindow({ show: false });
    try {
      await window.loadURL(url);
      await new Promise((resolve) => setTimeout(resolve, 800));
      return await window.webContents.executeJavaScript("document.getElementById('mode').textContent");
    } finally { window.destroy(); }
  }, web.url);
  assert.equal(standalone, "standalone");

  // Restart keeps the port; a new run starts.
  const restarted = await page.evaluate(() => window.qa.qa.services.restart("web"));
  assert.equal(restarted.port, web.port);
  assert.notEqual(restarted.runId, web.runId);
  await until(async () => (await serviceIn(repo, "web"))?.state === "ready", "the restarted server");
  assert.equal((await run(web.runId)).state, "cancelled");
  await until(async () => (await inPage(() => document.getElementById("mode").textContent)) === "bridge Services QA", "the page to reconnect after restart");

  // Without the permission (a preview that doesn't allow it): refused. The service is held across the remount.
  await page.locator(".qa-allow").click();
  await page.locator('iframe[title="Lab without permissions"]').waitFor();
  await until(async () => (await inPage(() => document.getElementById("mode").textContent)) === "bridge Services QA", "the page without permissions");
  assert.equal(await inPage(() => window.clipboardPermission()), "denied");
  assert.equal((await serviceIn(repo, "web")).runId, restarted.runId, "a remount within the grace period keeps the server");
  await page.locator(".qa-allow").click();
  await page.locator('iframe[title="Lab"]').waitFor();

  // The local network: declined, nothing changes; allowed, it restarts on 0.0.0.0 with a LAN URL and a QR code.
  if (hasLan) {
    await answer(1);
    const declined = await page.evaluate(() => window.qa.qa.services.setLan("web", true));
    assert.equal(declined.lan, false);
    assert.equal(declined.runId, restarted.runId);
    const shared = await page.evaluate(() => window.qa.qa.services.setLan("web", true));
    assert.equal(shared.lan, true);
    assert.match((await dialogs()).at(-1).detail, /Other devices on the same network/);
    await until(async () => (await serviceIn(repo, "web"))?.state === "ready", "the shared server");
    const sharedState = await serviceIn(repo, "web");
    assert.match(sharedState.lanUrl, new RegExp(`^http://\\d+\\.\\d+\\.\\d+\\.\\d+:${web.port}/$`));
    assert.equal((await health(sharedState.url)).host, "0.0.0.0");
    // Its run tab holds it, shows the address on the network with a QR code, and stops sharing it.
    await page.evaluate((runId) => window.qa.qa.tasks.open(runId), sharedState.runId);
    const tab = page.locator(".task-run-view");
    await tab.getByRole("img", { name: `QR code for ${sharedState.lanUrl}` }).waitFor();
    await tab.getByText(sharedState.lanUrl).waitFor();
    await shot("3-shared");
    await page.waitForTimeout(GRACE_MS + 500);
    assert.equal((await serviceIn(repo, "web"))?.runId, sharedState.runId, "the run tab holds the service");
    await tab.getByRole("button", { name: "Stop sharing on network" }).click();
    await until(async () => { const state = await serviceIn(repo, "web"); return state?.state === "ready" && !state.lan && state.runId !== sharedState.runId; }, "sharing to stop");
    assert.equal((await health((await serviceIn(repo, "web")).url)).host, "127.0.0.1");
    await tab.getByRole("button", { name: "Share on network…" }).waitFor();
    await page.getByRole("tab", { name: "Lab", exact: true }).click();
    await until(async () => (await inPage(() => document.getElementById("mode").textContent)) === "bridge Services QA", "the lab again");
    // Shared, then tasks.json stops allowing it: the next start is on this computer only.
    await page.evaluate(() => window.qa.qa.services.setLan("web", true));
    await until(async () => (await serviceIn(repo, "web"))?.lan === true && (await serviceIn(repo, "web")).state === "ready", "sharing again");
    const declared = await readFile(join(repo, ".dimsum", "tasks.json"), "utf8");
    const withoutLan = JSON.parse(declared);
    delete withoutLan.tasks.web.lan;
    await writeFile(join(repo, ".dimsum", "tasks.json"), JSON.stringify(withoutLan));
    const unshared = await page.evaluate(() => window.qa.qa.services.restart("web"));
    assert.equal(unshared.lan, false);
    assert.equal(unshared.lanAllowed, false);
    await until(async () => (await serviceIn(repo, "web"))?.state === "ready", "the server back on this computer");
    assert.equal((await health((await serviceIn(repo, "web")).url)).host, "127.0.0.1");
    await writeFile(join(repo, ".dimsum", "tasks.json"), declared);
  } else {
    assert.match(await failure(page.evaluate(() => window.qa.qa.services.setLan("web", true))), /isn't on a local network/);
  }

  // Output readiness, a failure, and a task call on a service.
  const logged2 = await page.evaluate((root) => window.workbench.services.acquire(root, "logged", { kind: "person" }), repo);
  await until(async () => (await serviceIn(repo, "logged"))?.state === "ready", "the logged service to be ready from its output");
  const broken = await page.evaluate((root) => window.workbench.services.acquire(root, "broken", { kind: "person" }), repo);
  await until(async () => (await serviceIn(repo, "broken"))?.state === "failed", "the broken service to fail");
  assert.equal((await serviceIn(repo, "broken")).error, "It exited with code 4.");
  assert.match(await failure(page.evaluate((root) => window.workbench.tasks.run(root, "web", {}, { kind: "person" }), repo)), /web is a service/);
  await page.evaluate((leases) => Promise.all(leases.map((lease) => window.workbench.services.release(lease.leaseId))), [logged2, broken]);

  // A worktree runs its own server, on its own port, under the repository's approval.
  const approvals = async () => (await dialogs()).filter((item) => item.title === "Run task?").length;
  const asked = await approvals();
  const there = await page.evaluate((root) => window.workbench.services.acquire(root, "web", { kind: "person" }), worktree);
  await until(async () => (await serviceIn(worktree, "web"))?.state === "ready", "the worktree's server");
  const thereState = await serviceIn(worktree, "web");
  assert.notEqual(thereState.port, (await serviceIn(repo, "web")).port);
  assert.equal(await approvals(), asked, "the repository's approval covers its worktrees");
  assert.equal((await run(thereState.runId)).root, worktree);
  await page.evaluate((leaseId) => window.workbench.services.release(leaseId), there.leaseId);

  // A definition error: `${port}` belongs to services.
  await writeFile(join(repo, ".dimsum", "tasks.local.json"), JSON.stringify({ version: 1, tasks: { "qa.port": { command: ["node", "${port}"] } } }));
  const definitions = await page.evaluate((root) => window.workbench.tasks.definitions(root), repo);
  assert.match(definitions.errors[0]?.error ?? "", /Only a service gets \$\{port\}/);

  // A call before initialize is refused (this replaces the page's connection, so it comes last for the page).
  const early = await inPage(() => window.rawProbe());
  assert.equal(early.error.code, -32002);

  // The service outlives a window reload, and stops after the grace period once nothing holds it.
  const beforeReload = (await serviceIn(repo, "web")).runId;
  await page.reload();
  watchErrors();
  await until(async () => (await serviceIn(repo, "web"))?.state === "ready" && (await serviceIn(repo, "web")).leases > 0, "the preview to hold the server again");
  assert.equal((await serviceIn(repo, "web")).runId, beforeReload, "a reload doesn't restart the server");
  await until(async () => (await inPage(() => document.getElementById("mode").textContent)) === "bridge Services QA", "the page after reload");
  await page.locator(".qa-hide").click();
  await page.waitForTimeout(GRACE_MS / 2);
  assert.equal((await serviceIn(repo, "web"))?.state, "ready", "still running within the grace period");
  await until(async () => !(await serviceIn(repo, "web")), "the server to stop after the grace period", 100);
  assert.equal((await run(beforeReload)).state, "cancelled");
  await until(async () => !(await serviceIn(worktree, "web")), "the worktree's server to stop", 100);
  await shot("3-stopped");

  assert.deepEqual(errors, []);
  console.log(`Services QA passed${hasLan ? "" : " (no local network: sharing checked only for its refusal)"}. Screenshots in ${shots}`);
} catch (error) {
  await shot("failure").catch(() => undefined);
  throw error;
} finally {
  await app.close();
}
