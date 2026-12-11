/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for what `ctx` offers beyond registries, with no agent CLI and no model use:
// - A view saves its own state (it survives an extension reload and reaches the saved profile), renames its tab and
//   publishes a live status, which goes when the extension reloads.
// - Commands: arguments are checked against a Standard Schema; the app's internal commands are refused, public ones run.
// - `window.workbench` throws inside an extension.
// - Files: bytes round-trip, stat, mkdir, update retries over a concurrent save, a stale write is refused, and a watch
//   reports files created, changed and deleted by someone else (here, this script).
// - Source control: status and a file's last committed text.
// - Notifications: progress, an action button, update and close.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-extension-api-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const repo = join(directory, "repo");
await mkdir(join(repo, ".dimsum", "extensions", "probe"), { recursive: true });
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
await writeFile(join(repo, "tracked.txt"), "committed\n");
execFileSync("git", ["-C", repo, "add", "tracked.txt"]);
execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start"]);
await writeFile(join(repo, "tracked.txt"), "changed\n");
await mkdir(join(repo, "assets"));

await writeFile(join(repo, ".dimsum", "extensions", "probe", "index.tsx"), `import { defineExtension, type StandardSchemaV1, type ViewComponentProps } from "@dimsum/sdk";

type Probe = Record<string, unknown> & { batches: unknown[] };
const probe = ((window as unknown as { probe?: Probe }).probe ??= { batches: [] });
const record = (key: string, value: unknown) => { probe[key] = value; };
const failure = (error: unknown) => error instanceof Error ? error.message : String(error);

// A Standard Schema written by hand, as any library's would be.
const sum: StandardSchemaV1<unknown, { a: number; b: number }> = { "~standard": { version: 1, vendor: "qa", validate: (value) => {
  const input = value as { a?: unknown; b?: unknown } | null;
  return typeof input?.a === "number" && typeof input.b === "number" ? { value: { a: input.a, b: input.b } } : { issues: [{ message: "must be a number", path: ["a"] }] };
} } };

const Icon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="10" fill="none" stroke="currentColor" /></svg>;

export default defineExtension({
  name: "Probe",
  activate(ctx) {
    function ProbeView({ view, setState, setTitle, setStatus }: ViewComponentProps) {
      const count = (view.state as { count?: number } | undefined)?.count ?? 0;
      return <div className="qa-probe">
        <p className="qa-count">Count {count}</p>
        <button type="button" onClick={() => setState({ count: count + 1 })}>Add one</button>
        <button type="button" onClick={() => setTitle("Renamed probe")}>Rename</button>
        <button type="button" onClick={() => setStatus({ label: "Probing", tone: "working" })}>Work</button>
        <button type="button" onClick={() => {
          const handle = ctx.notifications.show({ title: "Recording lines", body: "0 of 4", progress: 0, actions: [{ label: "Stop recording", run: () => record("stopped", true) }] });
          (window as unknown as { probeHandle?: unknown }).probeHandle = handle;
          setTimeout(() => handle.update({ body: "2 of 4", progress: 0.5 }), 100);
        }}>Notify</button>
        <button type="button" onClick={() => {
          // A lasting notification that finishes: given a timeout now, it goes by itself.
          const handle = (window as unknown as { probeHandle: { update: (patch: object) => void } }).probeHandle;
          handle.update({ body: "All 4 recorded", tone: "success", progress: undefined, actions: [], timeout: 5000 });
        }}>Finish</button>
        <button type="button" onClick={() => {
          ctx.notifications.show({ title: "New comment", body: "An informational message.", timeout: 0 });
          ctx.notifications.show({ title: "Build complete", body: "1 file changed.", tone: "success", timeout: 0, actions: [{ label: "Show output", run: () => undefined }] });
          ctx.notifications.show({ title: "Almost out of space", tone: "warning", timeout: 0 });
          ctx.notifications.show({ title: "Verify failed", body: "Exit code 1.", tone: "error", timeout: 0 });
        }}>Tones</button>
      </div>;
    }
    ctx.views.register({ id: "probe.view", label: "Probe", description: "QA view.", icon: Icon, component: ProbeView, listInSidebar: true });
    ctx.commands.register("probe.add", ({ a, b }) => a + b, { title: "Add", args: sum });

    void (async () => {
      record("sum", await ctx.commands.execute("probe.add", { a: 2, b: 3 }));
      record("badSum", await ctx.commands.execute("probe.add", { a: "two" }).then(() => "ran", failure));
      record("internal", await ctx.commands.execute("file.operate", {}).then(() => "ran", failure));
      record("publicCommand", await ctx.commands.execute("view.activate", { workspaceId: ctx.extension.workspaceId, viewId: "probe" }).then(() => "ran", failure));
      try { record("workbench", typeof window.workbench); } catch (error) { record("workbench", failure(error)); }

      const files = ctx.files!;
      await files.mkdir("out/deep/er");
      // Folders sharing a parent that doesn't exist yet, made at the same time.
      record("siblings", await Promise.all(Array.from({ length: 10 }, (_, index) => files.mkdir(\`together/shared/folder-\${index}\`))).then(() => "made", failure));
      const bytes = new Uint8Array([0, 1, 2, 250, 251, 252]);
      const saved = await files.writeBytes("out/deep/er/blob.bin", bytes, null);
      const back = await files.readBytes("out/deep/er/blob.bin");
      record("bytes", { saved: saved.ok, same: Array.from(back.bytes).join() === Array.from(bytes).join(), hash: saved.ok && saved.hash === back.hash });
      record("stale", (await files.writeBytes("out/deep/er/blob.bin", new Uint8Array([9]), "0".repeat(40))).ok);
      const stat = await files.stat("out/deep/er/blob.bin");
      record("stat", { kind: stat?.kind, size: stat?.size, hash: stat?.hash === back.hash, missing: await files.stat("nothing-here") });
      let attempts = 0;
      const updated = await files.update("knobs.txt", async (current) => {
        attempts++;
        // Someone else saves first: the change runs again on their version.
        if (attempts === 1) await files.write("knobs.txt", "jump: 1\\nother: agent\\n", null);
        return (current ?? "").replace(/jump: \\d+/, "jump: 7");
      });
      record("update", { attempts, changed: updated.changed, text: (await files.read("knobs.txt")).content });
      record("unchanged", (await files.update("knobs.txt", () => undefined)).changed);

      const status = await ctx.sourceControl!.status();
      record("sourceControl", { branch: status?.branch, changed: status?.changes.map((change) => change.path), original: await ctx.sourceControl!.original("tracked.txt") });

      ctx.files!.watch("assets/*.bin", (changes) => probe.batches.push(changes));
      record("ready", true);
    })().catch((error) => record("error", failure(error)));
  },
});
`);

const probeView = { id: "probe", workspaceId: "qa", type: "probe.view", title: "Probe", state: { count: 0 } };
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "API QA", path: repo, activeViewId: "probe", views: [probeView] }],
  activeWorkspaceId: "qa", personas: [], seededInstructionIds: [],
  layout: { leftCollapsed: false, rightCollapsed: false, rightPanel: "extensions" },
}));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory }) });
const page = await app.firstWindow();
await assertQaWindowVisibility(app);
page.setDefaultTimeout(10_000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const shot = async (name) => {
  await page.waitForTimeout(200);
  const bytes = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); });
  await writeFile(join(shots, `api-${name}.png`), Buffer.from(bytes));
};
const probe = (key) => page.evaluate((name) => window.probe?.[name], key);
const until = async (check, what) => { for (let i = 0; i < 100; i++) { if (await check().catch(() => false)) return; await page.waitForTimeout(100); } throw new Error(`Timed out waiting for ${what}`); };
const savedState = async () => JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8")).workspaces[0].views.find((view) => view.id === "probe");

try {
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  await page.locator(".extensions-panel").getByRole("button", { name: "Trust workspace" }).click();
  await page.locator(".qa-count", { hasText: "Count 0" }).waitFor();
  await until(async () => (await probe("ready")) || (await probe("error")), "the probe to finish");
  assert.equal(await probe("error"), undefined);

  // Commands.
  assert.equal(await probe("sum"), 5);
  assert.match(await probe("badSum"), /^Invalid arguments for probe\.add: a: must be a number$/);
  assert.match(await probe("internal"), /internal commands/);
  assert.equal(await probe("publicCommand"), "ran");
  assert.match(await probe("workbench"), /isn't available to extensions/);

  // Files and source control.
  assert.deepEqual(await probe("bytes"), { saved: true, same: true, hash: true });
  assert.equal(await probe("stale"), false, "a write over a version that isn't on disk is refused");
  assert.equal(await probe("siblings"), "made");
  assert.equal((await readdir(join(repo, "together", "shared"))).length, 10);
  assert.deepEqual(await probe("stat"), { kind: "file", size: 6, hash: true, missing: null });
  assert.deepEqual(await probe("update"), { attempts: 2, changed: true, text: "jump: 7\nother: agent\n" });
  assert.equal(await probe("unchanged"), false);
  assert.deepEqual(Buffer.from(await readFile(join(repo, "out", "deep", "er", "blob.bin"))), Buffer.from([0, 1, 2, 250, 251, 252]));
  const sourceControl = await probe("sourceControl");
  assert.equal(sourceControl.branch, "main");
  assert.ok(sourceControl.changed.includes("tracked.txt"));
  assert.equal(sourceControl.original, "committed\n");

  // A watch hears changes made by anyone else, and only those matching its patterns.
  await writeFile(join(repo, "assets", "model.bin"), "one");
  await writeFile(join(repo, "assets", "notes.txt"), "ignored");
  await until(async () => JSON.stringify(await probe("batches")).includes("assets/model.bin"), "a created file");
  await writeFile(join(repo, "assets", "model.bin"), "two");
  await page.waitForTimeout(400);
  await rm(join(repo, "assets", "model.bin"));
  await until(async () => (await probe("batches")).some((batch) => batch.deleted.includes("assets/model.bin")), "a deleted file");
  const batches = await probe("batches");
  assert.ok(batches.every((batch) => [...batch.changed, ...batch.deleted].every((path) => path === "assets/model.bin")), JSON.stringify(batches));
  assert.ok(batches.some((batch) => batch.changed.includes("assets/model.bin")));
  // More files at once than one existence check takes: every one is still reported.
  await page.evaluate(() => { window.probe.batches = []; });
  await Promise.all(Array.from({ length: 250 }, (_, index) => writeFile(join(repo, "assets", `bulk-${index}.bin`), "x")));
  await until(async () => new Set((await probe("batches")).flatMap((batch) => batch.changed)).size === 250, "250 created files");

  // View state, title and status.
  await page.locator(".qa-probe").getByRole("button", { name: "Add one", exact: true }).click();
  await page.locator(".qa-count", { hasText: "Count 1" }).waitFor();
  await until(async () => (await savedState()).state.count === 1, "the view's state to be saved");
  await page.locator(".qa-probe").getByRole("button", { name: "Rename", exact: true }).click();
  await until(async () => (await savedState()).title === "Renamed probe", "the new title to be saved");
  await page.locator(".qa-probe").getByRole("button", { name: "Work", exact: true }).click();
  const sidebar = page.getByRole("treegrid", { name: "Workspaces" });
  await sidebar.getByText("Probing").first().waitFor();

  // Notifications: progress, an update, then the action, which closes it.
  await page.locator(".qa-probe").getByRole("button", { name: "Notify", exact: true }).click();
  const toast = page.locator(".wb-toast", { hasText: "Recording lines" });
  await toast.waitFor();
  await toast.getByText("2 of 4").waitFor();
  await page.waitForFunction(() => document.querySelector(".wb-toast [role=progressbar]")?.getAttribute("aria-valuenow") === "50");
  await shot("1-notification");
  await toast.getByRole("button", { name: "Stop recording" }).click();
  await toast.waitFor({ state: "detached" });
  assert.equal(await probe("stopped"), true);
  await page.locator(".qa-probe").getByRole("button", { name: "Notify", exact: true }).click();
  await toast.getByText("2 of 4").waitFor();
  await page.locator(".qa-probe").getByRole("button", { name: "Finish", exact: true }).click();
  await toast.getByText("All 4 recorded").waitFor();
  // Move the pointer off it: React Aria pauses a toast's clock while it is hovered.
  await page.mouse.move(5, 5);
  await toast.waitFor({ state: "detached", timeout: 12_000 });

  // Every tone, in both appearances.
  await page.locator(".qa-probe").getByRole("button", { name: "Tones", exact: true }).click();
  const tones = page.locator(".wb-toast");
  await tones.filter({ hasText: "Verify failed" }).waitFor();
  assert.deepEqual((await tones.evaluateAll((items) => items.map((item) => item.dataset.tone))).sort(), ["error", "info", "success", "warning"]);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await shot(`1-notification-tones-${colorScheme}`);
  }
  await page.emulateMedia({ colorScheme: null });
  while (await tones.count()) await tones.first().getByRole("button", { name: "Dismiss" }).click();

  // A reload keeps the saved state and drops the status the old version published.
  await page.evaluate(() => { window.probe.ready = false; });
  const entry = join(repo, ".dimsum", "extensions", "probe", "index.tsx");
  await writeFile(entry, `${await readFile(entry, "utf8")}\n// touched\n`);
  await until(() => probe("ready"), "the probe to reload");
  await page.locator(".qa-count", { hasText: "Count 1" }).waitFor();
  await sidebar.getByText("Probing").waitFor({ state: "detached" });
  await shot("2-reloaded");

  assert.deepEqual(errors, []);
  console.log(`Extension API QA passed. Screenshots: ${shots}`);
} finally {
  await app.close();
}
