// Quick commands: Settings ▸ Quick commands adds, edits, runs and deletes them; the file in ~/.dimsum is the source of
// truth (an edit from outside shows up, a broken file is reported and never overwritten); Manage Quick Commands… from
// the menu bar item opens the section; a folder that holds the home folder is never cleared; a shell command from the
// window is saved only after the native approval dialog (answered here by a stand-in) allows it.
import { _electron as electron } from "playwright";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { qaEnvironment, assertQaWindowVisibility } from "./qa-environment.mjs";

const directory = await mkdtemp(join(tmpdir(), "wb-quick-commands-"));
const shots = process.env.QA_SHOTS ?? join(directory, "shots");
await mkdir(shots, { recursive: true });
const home = join(directory, "dimsum-home");
const file = join(home, "quick-commands.json");
const clutter = join(directory, "screenshots");
await mkdir(join(clutter, "nested"), { recursive: true });
await writeFile(join(clutter, "one.png"), "1");
await writeFile(join(clutter, "nested", "two.png"), "2");
await writeFile(join(clutter, ".DS_Store"), "finder");
const work = join(directory, "work");
await mkdir(work);
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({ workspaces: [], personas: [], instructionOptions: [], layout: { rightCollapsed: true, leftCollapsed: false } }));

const missing = join(directory, "missing-cli");
const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CODEX_PATH: missing, WORKBENCH_CLAUDE_PATH: missing }) });
const until = async (check, label) => {
  for (let i = 0; i < 80; i++) { if (await check()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
};
const saved = async () => JSON.parse(await readFile(file, "utf8"));
try {
  // Cleared files are deleted rather than sent to the person's own Trash.
  await app.evaluate(({ shell }) => { const fs = process.mainModule.require("node:fs"); shell.trashItem = async (target) => fs.rmSync(target, { recursive: true }); });
  // The native approval dialog, answered by `globalThis.qaApprove` and counted.
  await app.evaluate(({ dialog }) => {
    globalThis.qaApprove = 1; globalThis.qaApprovals = [];
    dialog.showMessageBox = async (...args) => { const options = args.at(-1); globalThis.qaApprovals.push(options.detail); return { response: globalThis.qaApprove ? 0 : 1, checkboxChecked: false }; };
  });
  const approvals = () => app.evaluate(() => globalThis.qaApprovals.length);
  const page = await app.firstWindow(); await assertQaWindowVisibility(app);
  const errors = []; page.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1280, height: 820 });

  // The menu bar item's Manage Quick Commands… opens Settings on its section.
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("quick-commands:manage"));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("heading", { name: "Quick commands", level: 1 }).waitFor();
  await settings.getByText("No quick commands yet.").waitFor();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(shots, "01-empty.png") });

  // Add: clear a folder.
  await settings.getByRole("button", { name: "Add command" }).click();
  const form = page.getByRole("dialog", { name: "Add quick command" });
  await form.getByRole("radio", { name: "Clear folder" }).click().catch(() => form.getByRole("button", { name: "Clear folder" }).click());
  const save = form.getByRole("button", { name: "Save" });
  assert.equal(await save.isDisabled(), true, "nothing to save yet");
  await form.getByRole("textbox", { name: "Folder" }).fill("relative/path");
  await form.getByText("Use an absolute path, or start with ~/").waitFor();
  assert.equal(await save.isDisabled(), true, "a relative folder can't be saved");
  await form.getByRole("textbox", { name: "Folder" }).fill(clutter);
  await form.getByRole("textbox", { name: "Label" }).fill("Clear screenshots");
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, "02-add-clear-folder.png") });
  await save.click();
  await form.waitFor({ state: "detached" });
  await until(async () => existsSync(file) && (await saved()).commands.length === 1, "saved clear-folder command");
  assert.deepEqual((await saved()).commands[0], { id: (await saved()).commands[0].id, kind: "clear-folder", label: "Clear screenshots", folder: clutter });

  // Add: a shell command, in a working folder.
  await settings.getByRole("button", { name: "Add command" }).click();
  await form.getByRole("textbox", { name: "Command" }).fill("echo hello > made-by-quick-command.txt");
  await form.getByRole("textbox", { name: "Working folder" }).fill(work);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, "03-add-shell.png") });
  assert.equal(await approvals(), 0, "a folder clean-up needs no approval");
  // Declined: nothing is saved and the dialog says why.
  await app.evaluate(() => { globalThis.qaApprove = 0; });
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByText("Not saved: the command wasn't allowed.").waitFor();
  assert.equal((await saved()).commands.length, 1);
  assert.equal(await approvals(), 1);
  await app.evaluate(() => { globalThis.qaApprove = 1; });
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
  await until(async () => (await saved()).commands.length === 2, "saved shell command");
  await settings.getByText("echo hello > made-by-quick-command.txt", { exact: true }).waitFor().catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, "04-list.png") });

  // Run both.
  await settings.getByRole("button", { name: "Run Clear screenshots" }).click();
  await settings.getByText(`Moved 2 items from ${clutter} to the Trash.`).waitFor();
  assert.deepEqual(await readdir(clutter), [".DS_Store"], "contents cleared, Finder's file kept");
  await settings.getByRole("button", { name: "Run echo hello > made-by-quick-command.txt" }).click();
  await settings.getByText("Started echo hello > made-by-quick-command.txt.").waitFor();
  await until(() => existsSync(join(work, "made-by-quick-command.txt")), "shell command ran in its folder");
  assert.equal((await readFile(join(work, "made-by-quick-command.txt"), "utf8")).trim(), "hello");

  // Edit: a label replaces the command in the list and menu.
  await settings.getByRole("button", { name: "Edit echo hello > made-by-quick-command.txt" }).click();
  const edit = page.getByRole("dialog", { name: "Edit quick command" });
  await edit.getByRole("textbox", { name: "Label" }).fill("Say hello");
  await edit.getByRole("button", { name: "Save" }).click();
  await edit.waitFor({ state: "detached" });
  await settings.getByRole("button", { name: "Run Say hello" }).waitFor();
  assert.equal((await saved()).commands[1].label, "Say hello");
  assert.equal(await approvals(), 2, "a label change needs no new approval");

  // An edit from outside the app shows up; a folder holding the home folder is refused.
  const outside = await saved();
  outside.commands.push({ id: "home", kind: "clear-folder", label: "Clear home", folder: "~" });
  await writeFile(file, JSON.stringify(outside, null, 2));
  await settings.getByRole("button", { name: "Run Clear home" }).click();
  await settings.getByText("Won't clear ~: it holds your home folder.").waitFor();
  assert.ok(existsSync(homedir()));

  // Delete.
  await settings.getByRole("button", { name: "Delete Clear home" }).click();
  await until(async () => (await saved()).commands.length === 2, "deleted");

  // A broken file is reported, and the page won't save over it.
  await writeFile(file, "{ not json");
  await settings.getByText("Fix or remove the file to edit quick commands here.").waitFor();
  assert.equal(await settings.getByRole("button", { name: "Add command" }).isDisabled(), true);
  await page.screenshot({ path: join(shots, "05-broken-file.png") });
  assert.equal(await readFile(file, "utf8"), "{ not json");

  assert.deepEqual(errors, []);
  console.log(`Quick commands QA passed. Screenshots: ${shots}`);
} finally {
  await app.close();
}
