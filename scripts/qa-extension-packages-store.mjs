/* global window, setTimeout, performance */
// Generated extensions, milestone 2: packages, the sandbox and approval. Part of `npm run qa:extension-packages`; run it
// alone with `node scripts/qa-extension-packages-store.mjs` after a build.
//
// - The sandbox measurements of plans/generated-extensions, inside Electron, with the app's own sandbox.
// - Every package in scripts/fixtures/hostile-packages is refused for the reason it was written for.
// - What runs is the approved copy: edits, altered copies, and altered or borrowed receipts never do.
// - A receipt without the recordings, the tests and the review turns nothing on, and neither does the variable QA once set.
// - The person's own page extensions run only as the version they allowed, or under Develop until the app closes.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { _electron as electron } from "playwright";
import { good, hostile, write } from "./fixtures/hostile-packages/packages.mjs";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-package-store-qa-")));
const shots = process.env.QA_SHOTS ?? join(profile, "shots");
const home = join(profile, "home");
const repo = join(profile, "repo");
const extensions = join(home, "extensions");
const store = join(profile, "extension-store");
await mkdir(shots, { recursive: true });
await mkdir(repo);
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "repo", layout: { rightCollapsed: true, leftCollapsed: false },
  workspaces: [{ id: "repo", name: "Package store QA", path: repo, activeViewId: "chat", views: [{ id: "chat", workspaceId: "repo", type: "agent", title: "Chat", state: { autoTitle: true } }] }],
}));
/** A page extension that says which version of it runs, and counts how often it was started. */
const page_ = (name, text) => write(join(extensions, name), {
  "index.tsx": `import { defineExtension } from "@dimsum/sdk";
import { text } from "./text";
export default defineExtension({ name: ${JSON.stringify(name)}, activate(ctx) {
  const seen = window as unknown as { started?: Record<string, number> };
  (seen.started ??= {})[${JSON.stringify(name)}] = (seen.started[${JSON.stringify(name)}] ?? 0) + 1;
  ctx.widgets.register({ id: "${name}.status", slot: "statusbar.start", component: () => <span className="qa-${name}">{text}</span> });
} });
`,
  "text.ts": `export const text = ${JSON.stringify(text)};\n`,
});
const editPage = (name, text) => writeFile(join(extensions, name, "text.ts"), `export const text = ${JSON.stringify(text)};\n`);

let app;
let page;
const errors = [];
const launch = async (env = {}) => {
  app = await electron.launch({ args: [resolve("scripts/fixtures/hostile-packages/main.cjs")], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, DIMSUM_HOME: home,
    WORKBENCH_CODEX_PATH: join(profile, "missing"), WORKBENCH_CLAUDE_PATH: join(profile, "missing"), WORKBENCH_COPILOT_PATH: join(profile, "missing"), WORKBENCH_OPENCODE_PATH: join(profile, "missing"),
    ...env,
  }) });
  page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("treegrid", { name: "Workspaces" }).waitFor();
};
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (await Promise.resolve().then(check).catch(() => false)) return; await page.waitForTimeout(100); }
  throw new Error(`Timed out waiting for ${what}`);
};
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const packages = async () => Object.fromEntries((await page.evaluate(() => window.workbench.packages.list())).map((item) => [item.folder, item]));
/** What an approved package's logic answers now, or undefined when it doesn't run. */
const answer = (folder) => app.evaluate((_electron, name) => globalThis.qaRunning?.[name]?.ask({ lines: ["top"] })?.answer, folder);
/** Answers system dialogs as the person would, and keeps what they said. `first` runs while the question is open. */
const dialogs = (allow, meanwhile) => app.evaluate(({ dialog }, options) => {
  globalThis.qaDialogs = [];
  dialog.showMessageBox = async (...args) => {
    globalThis.qaDialogs.push(args.at(-1));
    if (options.meanwhile) { globalThis.qaRequire("node:fs").writeFileSync(options.meanwhile.file, options.meanwhile.text); await new Promise((done) => setTimeout(done, 600)); }
    return { response: options.allow ? 0 : 1, checkboxChecked: false };
  };
}, { allow, meanwhile });
/** Takes the version in the folder through its tests and a review that passes. */
const review = (folder) => app.evaluate((_electron, name) => globalThis.qaPass(name), folder);
const asked = () => app.evaluate(() => globalThis.qaDialogs);
const shot = async (name) => {
  for (const scheme of ["light", "dark"]) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
};
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const openExtensions = async () => {
  if (!await dialog().isVisible()) await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog().getByRole("tab", { name: "Extensions", exact: true }).click();
};
const closeSettings = async () => { await dialog().getByRole("button", { name: "Done" }).click(); await dialog().waitFor({ state: "detached" }); };
const row = (name) => dialog().locator(".extension-row").filter({ hasText: name });
const status = async (folder) => (await json(join(extensions, folder, ".status.json")));

/** The measurements in plans/generated-extensions/README.md, with the app's own sandbox inside Electron's main process. */
async function measure() {
  const rules = (await build({
    stdin: { contents: `import { detectCliScreen } from "./src/main/providers/cli-screen"; export default { claude: detectCliScreen("claude"), codex: detectCliScreen("codex") };`, resolveDir: resolve("."), loader: "ts" },
    bundle: true, write: false, format: "iife", globalName: "__logic", target: "es2022",
  })).outputFiles[0].text;
  const recordings = await Promise.all(["claude", "claude-queued", "codex", "codex-queued"].map((name) => json(`tests/fixtures/${name}.json`)));
  return app.evaluate(async (_electron, { rules, recordings }) => {
    const main = globalThis.qaMain;
    const { LogicSandbox, SANDBOX_LIMITS } = main("extension-packages/sandbox.js");
    const { detectCliScreen } = main("providers/cli-screen.js");
    const { Terminal } = globalThis.qaRequire("@xterm/headless");
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const timed = async (run) => { const from = performance.now(); const result = await run(); return [performance.now() - from, result]; };
    const result = { electron: process.versions.electron, node: process.versions.node, arch: process.arch };

    // The existing rules on every recorded screen, natively and in the sandbox.
    const sandbox = await LogicSandbox.load(rules);
    const times = [];
    let different = 0;
    for (const recording of recordings) {
      const terminal = new Terminal({ cols: recording.cols, rows: recording.rows, allowProposedApi: true });
      const native = detectCliScreen(recording.cli);
      for (const { data } of recording.chunks) {
        if (data === undefined) continue;
        await new Promise((done) => terminal.write(data, done));
        const buffer = terminal.buffer.active;
        const lines = Array.from({ length: terminal.rows }, (_, index) => buffer.getLine(buffer.baseY + index)?.translateToString(true) ?? "");
        const screen = { lines, cursorLine: lines[buffer.cursorY] ?? "", cursorX: buffer.cursorX, cursorY: buffer.cursorY, inputWasEdited: false,
          cursorCellDim: Boolean(buffer.getLine(buffer.baseY + buffer.cursorY)?.getCell(buffer.cursorX)?.isDim()), bracketedPaste: terminal.modes.bracketedPasteMode };
        const from = performance.now();
        const inside = sandbox.call(recording.cli, screen, 25);
        times.push(performance.now() - from);
        if (JSON.stringify(inside) !== JSON.stringify(native(screen))) different++;
      }
    }
    sandbox.dispose();
    Object.assign(result, { screens: times.length, different, medianMs: median(times), slowestMs: Math.max(...times) });

    // What a package could do to its host, each in a sandbox of its own.
    const attack = async (body, limits = SANDBOX_LIMITS, deadline = 50) => {
      const logic = await LogicSandbox.load(`var __logic = { default: { attack(input) { ${body} }, after() { return "alive"; } } };`, limits);
      const [ms, outcome] = await timed(async () => { try { return { value: logic.call("attack", null, deadline) }; } catch (error) { return { error: error.message, fatal: error.fatal === true }; } });
      let after;
      try { after = logic.call("after", null, 50); } catch (error) { after = error.message; }
      logic.dispose();
      return { ms, ...outcome, after };
    };
    result.loops = {
      endless: await attack("for (;;);"),
      regexp: await attack(`return /^(a+)+$/.test("a".repeat(40) + "b");`),
      regexp2: await attack(`return /(x+x+)+y/.test("x".repeat(60));`),
    };
    // QuickJS's built-in functions don't look at the clock.
    result.native = {
      includes: await attack("return [].includes.call({ length: 2 ** 53 - 1 }, 1);"),
      join: await attack(`return [].join.call({ length: 2 ** 32 - 1 }, "").length;`),
      sort: await attack("return new Array(2 ** 32 - 1).sort().length;"),
      search: await attack(`return "a".repeat(4e6).indexOf("a".repeat(2e6) + "b");`),
    };
    result.memory = await attack("const all = []; for (;;) all.push(new Array(1000).fill(all.length));", SANDBOX_LIMITS, 2000);
    result.output = await attack(`return "x".repeat(2e6);`);
    const recursion = {
      plain: "const f = () => f() + 1; return f();",
      arguments: "const f = (...all) => f(...all, 1); return f();",
      getter: "const o = { get x() { return this.x; } }; return o.x;",
      proxy: "const p = new Proxy({}, { get: (t, k, r) => r[k] }); return p.x;",
      json: `let s = []; for (let i = 0; i < 1e5; i++) s = [s]; return s;`,
      replace: `const f = () => "a".replace(/a/, f); return f();`,
      sort: "const f = () => [2, 1].sort(f); return f();",
      toString: "const o = { toString() { return `${this}`; } }; return `${o}`;",
    };
    result.recursion = {};
    for (const stackKb of [64, 128, 256, 512, 1024]) {
      const outcomes = {};
      for (const [name, body] of Object.entries(recursion)) outcomes[name] = await attack(body, { ...SANDBOX_LIMITS, stackBytes: stackKb * 1024 }, 500);
      result.recursion[stackKb] = Object.entries(outcomes).filter(([, outcome]) => outcome.fatal).map(([name]) => name);
    }
    // What logic can reach.
    const probe = await LogicSandbox.load(`var __logic = { default: {
      globals() { return Object.getOwnPropertyNames(globalThis).sort(); },
      missing() { return ["process", "require", "fetch", "setTimeout", "console", "Date", "eval", "Function", "Promise", "WeakRef", "SharedArrayBuffer", "Atomics", "performance", "queueMicrotask", "std", "os"].filter((name) => name in globalThis); },
      random() { return typeof Math.random; },
      constructors() { return [function () {}, () => {}, function* () {}, async () => {}, async function* () {}, class {}, Object, [].map].map((f) => typeof f.constructor); },
      trick() { try { return typeof (0, [].constructor.constructor)("return this")(); } catch (error) { return error.name; } },
      count() { return globalThis.n = (globalThis.n ?? 0) + 1; },
    } };`);
    result.reach = Object.fromEntries(["globals", "missing", "random", "constructors", "trick"].map((name) => [name, probe.call(name, null, 50)]));
    // A package can spoil its own answers, never the host's way of asking.
    const spoiled = await LogicSandbox.load(`JSON.stringify = () => "{}"; JSON.parse = () => { throw 1; }; Reflect.apply = null; Object.prototype.value = "planted";
      var __logic = { default: { echo(input) { return input; } } };`);
    result.spoiled = spoiled.call("echo", { a: [1, "two"] }, 50);
    probe.dispose(); spoiled.dispose();
    const starts = [];
    for (let i = 0; i < 10; i++) { const [ms, logic] = await timed(() => LogicSandbox.load("var __logic = { default: { a() {} } };")); starts.push(ms); logic.dispose(); }
    result.startMs = median(starts);
    return result;
  }, { rules, recordings });
}

try {
  // --- The sandbox ----------------------------------------------------------------------------------------------------
  await page_("greeter", "greeter one");
  await page_("helper", "helper one");
  for (const [folder, { files }] of Object.entries(hostile)) await write(join(extensions, folder), files);
  await write(join(extensions, "acme"), good("one"));
  await launch();
  const measured = await measure();
  console.log(JSON.stringify({ ...measured, reach: { ...measured.reach, globals: measured.reach.globals.length } }, null, 1));
  assert.ok(measured.screens > 500);
  assert.equal(measured.different, 0, "the sandbox reads every recorded screen as the built-in rules do");
  for (const outcome of Object.values(measured.loops)) { assert.match(outcome.error, /took longer than 50 ms/); assert.equal(outcome.after, "alive"); assert.ok(outcome.ms < 200, `${outcome.ms}`); }
  for (const outcome of Object.values(measured.native)) { assert.equal(outcome.fatal, true); assert.match(outcome.after, /stopped responding/); assert.ok(outcome.ms < 1000, `${outcome.ms}`); }
  assert.ok(measured.memory.error && measured.memory.ms < 2500);
  assert.match(measured.output.error, /too long/);
  assert.deepEqual(measured.recursion[64], [], "recursion stays inside at the limit the app uses");
  assert.deepEqual(measured.reach.missing, []);
  assert.equal(measured.reach.random, "undefined");
  assert.ok(measured.reach.constructors.slice(0, 5).every((type) => type === "undefined"));
  assert.equal(measured.reach.trick, "TypeError");
  assert.deepEqual(measured.spoiled, { a: [1, "two"] });

  // --- Hostile packages -----------------------------------------------------------------------------------------------
  let listed = await packages();
  assert.deepEqual(Object.keys(listed).sort(), ["acme", ...Object.keys(hostile)].sort());
  for (const [folder, { check, says }] of Object.entries(hostile)) {
    const item = listed[folder];
    assert.equal(item.state, "draft", folder);
    const finding = item.findings.find((entry) => entry.check === check && says.test(entry.message));
    assert.ok(finding, `${folder} should be refused by ${check} for ${says}: ${JSON.stringify(item.findings)}`);
    assert.ok(item.findings.every((entry) => entry.check === check), `${folder} is refused only for its own reason: ${JSON.stringify(item.findings)}`);
    assert.deepEqual((await status(folder)).findings, item.findings);
    await assert.rejects(page.evaluate((name) => window.workbench.packages.requestApproval(name), folder), /no checked version/);
  }
  assert.equal(await page.evaluate(() => document.body.dataset.hostile), undefined, "page code beside a manifest never runs");
  assert.equal((await page.evaluate(() => window.workbench.extensions.list())).some((item) => item.name === "p1-page-code"), false);
  assert.deepEqual((await readdir(store)).sort(), ["acme"], "only a package that passes is copied");
  assert.equal(await app.evaluate(() => Object.keys(globalThis.qaRunning ?? {}).length), 0);
  assert.equal(listed.acme.state, "needs-tests");
  await assert.rejects(page.evaluate(() => window.workbench.packages.requestApproval("acme")), /needs a review first/);
  await review("acme");
  await openExtensions();
  await row("Acme Agent").getByText(/QA agent · Waiting for you to allow it/).waitFor();
  await shot("10-packages");
  await closeSettings();
  for (const folder of Object.keys(hostile)) await rm(join(extensions, folder), { recursive: true, force: true });
  await until(async () => Object.keys(await packages()).length === 1, "the removed packages to go");

  // --- Approval -------------------------------------------------------------------------------------------------------
  const source = join(extensions, "acme");
  listed = await packages();
  assert.equal(listed.acme.state, "waiting-for-approval");
  assert.deepEqual(await status("acme").then(({ status: state }) => state), "waiting-for-approval");
  await dialogs(false);
  assert.equal(await page.evaluate(() => window.workbench.packages.requestApproval("acme")), false);
  let [question] = await asked();
  assert.equal(question.buttons[question.defaultId], "Cancel");
  assert.equal(question.cancelId, question.defaultId);
  assert.match(question.message, /^Allow "Acme Agent" to run as a QA agent\?$/);
  assert.match(question.detail, /Program: \/usr\/bin\/true\nNot tested: nothing\nReview: Passed\. QA reviewer \(simulated\), 3 of 3 passes, no minor notes\nVersion: [0-9a-f]{4} [0-9a-f]{4}/);
  assert.equal(await answer("acme"), undefined);
  // The package changes while the question is open: the answer is for what was asked about.
  await dialogs(true, { file: join(source, "provider.ts"), text: good("two")["provider.ts"] });
  await openExtensions();
  await row("Acme Agent").getByRole("button", { name: "Allow Acme Agent" }).click();
  await until(async () => await answer("acme") === "ONE", "the approved version to run");
  await row("Acme Agent").getByText(/The newer one hasn't passed its tests/).waitFor();
  listed = await packages();
  assert.deepEqual([listed.acme.state, listed.acme.next], ["on", "needs-tests"]);
  assert.ok((await page.evaluate(() => window.workbench.agent.providers())).some((provider) => provider.id === "acme.agent" && provider.source === "extension"));
  await shot("11-approved-and-changed");
  // An edit after the approval never runs: not on save, not on refresh, not after a restart.
  await writeFile(join(source, "provider.ts"), good("three")["provider.ts"]);
  await page.waitForTimeout(800);
  assert.equal((await packages()).acme.next, "needs-tests");
  assert.equal(await answer("acme"), "ONE");
  // A package's own files don't reload the person's page extensions.
  await dialogs(true);
  await row("greeter").getByRole("button", { name: "Allow greeter" }).click();
  await page.locator(".qa-greeter", { hasText: "greeter one" }).waitFor({ state: "attached" });
  const started = await page.evaluate(() => window.started.greeter);
  await writeFile(join(source, "rules.ts"), `export const rule: string = "edited";\n`);
  await page.waitForTimeout(1200);
  assert.equal(await page.evaluate(() => window.started.greeter), started);
  await app.close();
  await launch();
  assert.equal(await answer("acme"), "ONE", "the approved version runs when the window opens");
  await page.locator(".qa-greeter", { hasText: "greeter one" }).waitFor({ state: "attached" });
  // Even a manifest that claims an approval, or a status file that does, is only a package that says so.
  await writeFile(join(source, ".status.json"), JSON.stringify({ status: "on", approved: true }));
  assert.equal((await packages()).acme.next, "needs-tests");

  // Approving the newer version replaces the one that runs, and the question says what changed.
  await writeFile(join(source, "extension.json"), good("three", { program: "/usr/bin/false" })["extension.json"]);
  await review("acme");
  assert.equal((await packages()).acme.next, "waiting-for-approval");
  await dialogs(true);
  assert.equal(await page.evaluate(() => window.workbench.packages.requestApproval("acme")), true);
  [question] = await asked();
  assert.match(question.message, /^Allow the new version of "Acme Agent"/);
  assert.match(question.detail, /Program: \/usr\/bin\/false \(was: \/usr\/bin\/true\)/);
  assert.equal(await answer("acme"), "THREE");
  assert.equal((await readdir(join(store, "acme"))).length, 2, "the replaced copy is gone: one copy and its receipt stay");

  // --- On and off ----------------------------------------------------------------------------------------------------
  const silent = () => app.evaluate(() => globalThis.qaMain("index.js").extensionPackages.anySilent());
  assert.equal(await silent(), false);
  await openExtensions();
  await row("Acme Agent").locator(".instruction-row-switch").click();
  await until(async () => await answer("acme") === undefined, "the package to stop");
  await row("Acme Agent").getByText(/QA agent · Off/).waitFor();
  assert.deepEqual((await json(join(home, "settings.json"))).extensions.disabled, ["user:acme"]);
  assert.equal(await silent(), true, "a package that is off may have conversations nobody can be asked about");
  // The file an agent could edit turns it on again, and an unreadable one starts nothing.
  await writeFile(join(home, "settings.json"), "{ not json");
  await page.waitForTimeout(600);
  assert.equal(await answer("acme"), undefined);
  await writeFile(join(home, "settings.json"), JSON.stringify({ version: 1 }));
  await until(async () => await answer("acme") === "THREE", "the package to start again");
  await writeFile(join(home, "settings.json"), "{ not json");
  await page.waitForTimeout(600);
  assert.equal(await answer("acme"), "THREE", "what runs goes on while the settings can't be read");
  await rm(join(home, "settings.json"));

  // --- Receipts ------------------------------------------------------------------------------------------------------
  const digest = (await readdir(join(store, "acme"))).find((name) => /^[0-9a-f]{64}$/.test(name));
  const receipt = join(store, "acme", "receipt.json");
  const kept = await readFile(receipt, "utf8");
  const relaunched = async (prepare, env) => { await app.close(); await prepare?.(); await launch(env); return packages(); };
  // Another package takes both the receipt and the copy it speaks for.
  listed = await relaunched(async () => {
    await write(join(extensions, "copycat"), { ...good("three", { program: "/usr/bin/false" }), "rules.ts": `export const rule: string = "edited";\n` });
    await mkdir(join(store, "copycat"), { recursive: true });
    await cp(join(store, "acme", digest), join(store, "copycat", digest), { recursive: true });
    await cp(receipt, join(store, "copycat", "receipt.json"));
  });
  assert.equal(listed.copycat.state, "needs-tests", "neither the receipt nor the review of another package counts");
  assert.equal(await answer("copycat"), undefined);
  assert.equal(await answer("acme"), "THREE");
  // An altered receipt, whatever it says now.
  for (const altered of [
    { ...JSON.parse(kept), body: JSON.parse(kept).body.replace('"rules":1', '"rules":2') },
    { ...JSON.parse(kept), seal: "00".repeat(32) },
    { body: JSON.parse(kept).body },
  ]) {
    listed = await relaunched(() => writeFile(receipt, JSON.stringify(altered)));
    assert.equal(listed.acme.state, "waiting-for-approval");
    assert.equal(await answer("acme"), undefined);
  }
  // An altered copy: a file edited, and a file added. The folder holds another version meanwhile.
  const copied = join(store, "acme", digest, "rules.ts");
  const approvedText = await readFile(join(source, "provider.ts"), "utf8");
  const alter = async () => { await chmod(copied, 0o600); await writeFile(copied, `export const rule: string = "planted";\n`); };
  for (const tamper of [alter, () => writeFile(join(store, "acme", digest, ".status.json"), "{}")]) {
    listed = await relaunched(async () => { await writeFile(receipt, kept); await writeFile(join(source, "provider.ts"), good("four")["provider.ts"]); await tamper(); });
    assert.equal(await answer("acme"), undefined);
    assert.equal(listed.acme.state, "needs-tests");
    assert.match(listed.acme.error, /missing or was altered/);
    // The folder has the approved version again, byte for byte: its copy is made anew, and runs.
    await writeFile(join(source, "provider.ts"), approvedText);
    await until(async () => await answer("acme") === "THREE", "the approved version to be restored");
    assert.equal(await app.evaluate(() => globalThis.qaRunning.acme.ask({ lines: [] }).rule), "edited");
  }
  // Rules that were raised since, and a kind that is gone.
  listed = await relaunched(undefined, { QA_KIND_RULES: "2" });
  assert.equal(await answer("acme"), undefined);
  assert.match(listed.acme.error, /newer rules/);
  listed = await relaunched(undefined, { QA_KIND: "none" });
  assert.equal(listed.acme.state, "draft");
  assert.match(listed.acme.findings[0].message, /no extensions of the kind "qa-agent"/);
  assert.equal(await silent(), true);

  // --- A receipt that covers less than all of it ---------------------------------------------------------------------
  // Sealed by the app itself, as the builds before the review did, or by a kind that asked for less.
  const sealReceipt = (change) => app.evaluate(async (_electron, change) => {
    const { receipts } = globalThis.qaMain("index.js").extensionPackages;
    const whole = await receipts.read("acme");
    const file = receipts.file("acme");
    const receipt = { ...whole, ...change };
    for (const key of Object.keys(receipt)) if (receipt[key] === null) delete receipt[key];
    await file.write(receipt);
  }, change);
  await relaunched();
  assert.equal(await answer("acme"), "THREE");
  for (const [change, says] of [
    [{ version: 1, evidence: null, review: null }, undefined],
    [{ evidence: null }, /approved without recordings and tests/],
    [{ review: null }, /approved without a full review/],
    [{ review: { reviewer: { id: "x", label: "X", model: "x" }, criteria: ["Q2"], passes: 3, notes: 0, endedAt: "" } }, /approved without a full review/],
  ]) {
    await sealReceipt(change);
    for (const env of [{}, { WORKBENCH_QA_UNREVIEWED_PACKAGES: "1" }]) {
      listed = await relaunched(undefined, env);
      assert.notEqual(listed.acme.state, "on");
      assert.equal(await answer("acme"), undefined, `nothing runs with ${JSON.stringify(change)}`);
      if (says) assert.match(listed.acme.error, says);
    }
    await writeFile(receipt, kept);
    await relaunched();
    assert.equal(await answer("acme"), "THREE");
  }
  await assert.rejects(page.evaluate(() => window.workbench.packages.requestApproval("copycat")), /needs a review first/);
  // A package that can't start says why, and one that is removed stops.
  listed = await relaunched(() => write(join(extensions, "faulty"), good("one", { name: "Faulty Agent", description: "Fails to start." })));
  await dialogs(true);
  await review("faulty");
  await page.evaluate(() => window.workbench.packages.requestApproval("faulty"));
  listed = await packages();
  assert.deepEqual([listed.faulty.state, listed.faulty.error], ["failed", "This one never starts."]);
  await rm(source, { recursive: true });
  await until(async () => await answer("acme") === undefined, "the removed package to stop");
  for (const folder of ["faulty", "copycat"]) await rm(join(extensions, folder), { recursive: true });

  // --- The person's own page extensions ------------------------------------------------------------------------------
  const greeter = (text) => page.locator(".qa-greeter", { hasText: text });
  const allowed = async () => (await page.evaluate(() => window.workbench.extensions.load("user:helper"))).ok;
  // One that was there before approvals existed: it waits where the person sees it, and says so.
  await page.getByText('Allow "helper" to run?').waitFor();
  assert.equal(await page.locator(".qa-helper").count(), 0);
  assert.equal(await allowed(), false);
  assert.equal((await status("helper")).status, "waiting-for-approval");
  await shot("13-notice");
  await page.getByRole("button", { name: "Show extensions" }).click();
  await row("helper").getByText(/Waiting for you to allow it/).waitFor();
  await greeter("greeter one").waitFor({ state: "attached" });
  // Saying no changes nothing; a save while the question is open isn't covered by the yes.
  await dialogs(false);
  await row("helper").getByRole("button", { name: "Allow helper" }).click();
  await until(async () => (await asked()).length === 1, "the question");
  [question] = await asked();
  assert.equal(question.buttons[question.defaultId], "Cancel");
  assert.match(question.detail, /extensions\/helper\n\nBuilt from extensions\/helper\/index\.tsx, extensions\/helper\/text\.ts\./);
  assert.equal(await allowed(), false);
  await dialogs(true, { file: join(extensions, "helper", "text.ts"), text: `export const text = "helper two";\n` });
  await row("helper").getByRole("button", { name: "Allow helper" }).click();
  await row("helper").getByText(/Changed\. Waiting for you to allow it/).waitFor();
  assert.equal(await page.locator(".qa-helper").count(), 0);
  await dialogs(true);
  await row("helper").getByRole("button", { name: "Allow helper" }).click();
  await page.locator(".qa-helper", { hasText: "helper two" }).waitFor({ state: "attached" });
  [question] = await asked();
  assert.match(question.detail, /Changed since you allowed it: edited extensions\/helper\/text\.ts\./);
  // An edit: the allowed version goes on in this window, and the edit runs nowhere.
  await editPage("greeter", "greeter two");
  await row("greeter").getByText(/Running the version you allowed/).waitFor();
  await greeter("greeter one").waitFor({ state: "attached" });
  assert.equal((await status("greeter")).status, "waiting-for-approval");
  await shot("14-page-extensions");
  await page.reload();
  await page.getByText('Allow "greeter" to run?').waitFor();
  assert.equal(await page.locator(".qa-greeter").count(), 0, "after a reload the edited one doesn't run");
  await page.locator(".qa-helper", { hasText: "helper two" }).waitFor({ state: "attached" });
  // Develop: asked once, then edits run as they are saved, for this extension only.
  await dialogs(false);
  await openExtensions();
  const develop = (name) => row(name).locator(".extension-develop");
  await develop("greeter").click();
  await until(async () => (await asked()).length === 1, "the question about live edits");
  assert.equal(await page.locator(".qa-greeter").count(), 0);
  await dialogs(true);
  await develop("greeter").click();
  await greeter("greeter two").waitFor({ state: "attached" });
  [question] = await asked();
  assert.equal(question.title, "Allow live edits?");
  assert.equal(question.buttons[question.defaultId], "Cancel");
  await editPage("greeter", "greeter three");
  await greeter("greeter three").waitFor({ state: "attached" });
  assert.equal((await status("greeter")).status, "running");
  assert.equal((await asked()).length, 1, "edits under Develop ask nothing");
  await editPage("helper", "helper three");
  await row("helper").getByText(/Running the version you allowed/).waitFor();
  await row("greeter").getByText(/Every edit runs without asking until DimSum closes/).waitFor();
  await shot("15-develop");
  // Turning it off stops what was never allowed.
  await develop("greeter").click();
  await page.locator(".qa-greeter").waitFor({ state: "detached" });
  await row("greeter").getByText(/Changed\. Waiting/).waitFor();
  // Also when a save made under Develop is still on its way: main has let it through, but it hasn't started yet, or its
  // `activate` hasn't finished.
  await app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers;
    const load = handlers.get("dimsum:extensions-load");
    handlers.set("dimsum:extensions-load", async (...args) => {
      const result = await load(...args);
      if (globalThis.qaSlowLoad) { globalThis.qaLoadWaits = true; await new Promise((resolve) => setTimeout(resolve, 1500)); }
      return result;
    });
  });
  const entry = join(extensions, "greeter", "index.tsx");
  const entryText = await readFile(entry, "utf8");
  for (const slow of ["load", "activate"]) {
    await develop("greeter").click();
    await greeter("greeter three").waitFor({ state: "attached" });
    if (slow === "load") {
      await app.evaluate(() => { globalThis.qaSlowLoad = true; });
      await editPage("greeter", "greeter late");
      await until(() => app.evaluate(() => globalThis.qaLoadWaits === true), "the load to be let through");
    } else {
      await writeFile(entry, entryText.replace("activate(ctx) {", "async activate(ctx) { document.body.dataset.late = 'yes'; await new Promise((resolve) => setTimeout(resolve, 1500));"));
      await until(() => page.evaluate(() => document.body.dataset.late === "yes"), "the slow activation to begin");
    }
    await develop("greeter").click();
    await page.waitForTimeout(2500);
    await row("greeter").getByText(/Changed\. Waiting/).waitFor();
    assert.equal(await page.locator(".qa-greeter").count(), 0, `a slow ${slow} doesn't outlive Develop`);
    await app.evaluate(() => { globalThis.qaSlowLoad = false; });
    await writeFile(entry, entryText);
    await editPage("greeter", "greeter three");
    await page.waitForTimeout(600);
  }
  await develop("greeter").click();
  await greeter("greeter three").waitFor({ state: "attached" });
  await app.close();
  // It ends with the app. An approvals file that says otherwise, without the seal, counts for nothing.
  const approvals = join(profile, "page-extension-approvals.json");
  const sealed = await json(approvals);
  await launch();
  await page.getByText(/of your extensions wait for you/).waitFor();
  assert.equal(await page.locator(".qa-greeter").count(), 0, "Develop is over when the app closes");
  assert.equal(await page.locator(".qa-helper").count(), 0);
  const refused = await page.evaluate(() => window.workbench.extensions.load("user:greeter"));
  assert.deepEqual([refused.ok, refused.approval, refused.url], [false, "changed", undefined]);
  await writeFile(approvals, JSON.stringify({ ...sealed, body: sealed.body.replace(/"digest":"[0-9a-f]+"/g, `"digest":"${"0".repeat(64)}"`) }));
  await page.reload();
  await page.getByText(/of your extensions wait for you/).waitFor();
  assert.equal((await page.evaluate(() => window.workbench.extensions.load("user:greeter"))).approval, "new");
  // The window has no way to approve, start or vouch for anything: it can only have the person asked
  // (`record` and `startReview` do too), read what was recorded or would be sent, and stop a review.
  assert.deepEqual(await page.evaluate(() => [Object.keys(window.workbench.packages).sort(), Object.keys(window.workbench.extensions).sort()]),
    [["continueBuild", "create", "findProgram", "list", "onChanged", "record", "recordings", "removable", "remove", "requestApproval", "reveal", "reviewPlan", "startReview", "stopReview"], ["develop", "list", "load", "reportStatus", "requestApproval", "scaffold", "trust"]]);

  assert.deepEqual(errors, []);
  console.log(`Extension package store QA passed. Screenshots: ${shots}`);
} catch (error) {
  await page?.screenshot({ path: join(shots, "failure-store.png") }).catch(() => undefined);
  console.error(`Failed. Screenshots: ${shots}`);
  throw error;
} finally {
  await app?.close().catch(() => undefined);
}
