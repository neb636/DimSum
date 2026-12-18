import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const profile = await mkdtemp(join(tmpdir(), "wb-file-drag-"));
const root = join(profile, "workspace");
await mkdir(join(root, "src/nested"), { recursive: true });
await mkdir(join(root, "archive"));
await writeFile(join(root, "src/alpha.txt"), "alpha\n");
await writeFile(join(root, "src/beta.txt"), "beta\n");
await writeFile(join(root, "archive/alpha.txt"), "existing\n");
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "File Drag QA", path: root, activeViewId: "alpha", views: [
    { id: "alpha", workspaceId: "qa", type: "file", title: "alpha.txt", state: { root, path: "src/alpha.txt" } },
  ] }],
  activeWorkspaceId: "qa",
  layout: { rightPanel: "files", rightCollapsed: false, leftCollapsed: false },
}));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: profile }) });
const page = await app.firstWindow();
page.setDefaultTimeout(8000);
const row = (path) => page.locator(`.file-tree-row[data-path="${path}"]`);
const tree = page.getByRole("treegrid", { name: "Files in File Drag QA" });
const fileView = (path) => page.getByRole("region", { name: `File ${path}`, exact: true });
const expectMissing = (path) => assert.rejects(readFile(join(root, path)), { code: "ENOENT" });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));

try {
  await assertQaWindowVisibility(app);
  await row("src/nested").waitFor();
  // An item selected with its ancestor stays in that folder when dropped on the root.
  await row("src/alpha.txt").click();
  await row("src").click({ modifiers: ["Meta"] });
  await page.locator('.file-tree-item[data-key="src"][data-selected]').waitFor();
  await page.locator('.file-tree-item[data-key="src/alpha.txt"][data-selected]').waitFor();
  await row("src/alpha.txt").dragTo(tree, { targetPosition: { x: 20, y: 400 } });
  await page.waitForTimeout(300);
  assert.equal(await readFile(join(root, "src/alpha.txt"), "utf8"), "alpha\n");
  await expectMissing("alpha.txt");
  await row("src").click({ modifiers: ["Meta"] });
  // Dropping onto a descendant, a file, or the current parent must leave the source in place.
  await row("src").dragTo(row("src/nested"));
  await row("src/alpha.txt").dragTo(row("src/beta.txt"));
  await row("src/alpha.txt").dragTo(row("src"));
  assert.equal(await readFile(join(root, "src/alpha.txt"), "utf8"), "alpha\n");
  await expectMissing("alpha.txt");

  // Dirty files keep their edits and original paths when a move is canceled.
  await page.locator(".cm-content").click();
  await page.keyboard.type("edited ");
  const dirtyDialog = page.waitForEvent("dialog");
  await row("src").dragTo(row("archive"), { noWaitAfter: true });
  await (await dirtyDialog).dismiss();
  await page.getByText("Canceled", { exact: true }).waitFor();
  assert.match(await page.locator(".cm-content").innerText(), /edited /);
  assert.equal(await readFile(join(root, "src/alpha.txt"), "utf8"), "alpha\n");
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Meta+s");
  await page.waitForFunction(() => document.querySelector(".code-footer")?.textContent.includes("Saved"));
  const edited = await readFile(join(root, "src/alpha.txt"), "utf8");
  assert.match(edited, /edited /);

  // An expanded folder and its open editor follow the move across Undo and Redo.
  await row("src").dragTo(row("archive"));
  await row("archive/src/alpha.txt").waitFor();
  await fileView("archive/src/alpha.txt").waitFor();
  assert.equal(await readFile(join(root, "archive/src/alpha.txt"), "utf8"), edited);
  await expectMissing("src/alpha.txt");
  for (const [action, path] of [["Undo Move", "src/alpha.txt"], ["Redo Move", "archive/src/alpha.txt"]]) {
    await row("archive").click({ button: "right" });
    await page.getByRole("menuitem", { name: action }).click();
    await row(path).waitFor();
    await fileView(path).waitFor();
  }

  // Move a selection to the root, then move it to a folder with an existing filename.
  await row("archive/src/alpha.txt").click();
  await row("archive/src/beta.txt").click({ modifiers: ["Meta"] });
  await row("archive/src/beta.txt").dragTo(tree, { targetPosition: { x: 20, y: 400 } });
  await row("alpha.txt").waitFor();
  await row("beta.txt").waitFor();
  await fileView("alpha.txt").waitFor();
  await page.locator('.file-tree-item[data-key="beta.txt"][draggable="true"]').waitFor();
  await row("beta.txt").dragTo(row("archive"));
  await page.getByRole("button", { name: "Keep Both", exact: true }).click();
  await row("archive/alpha copy.txt").waitFor();
  assert.equal(await readFile(join(root, "archive/alpha.txt"), "utf8"), "existing\n");
  assert.equal(await readFile(join(root, "archive/alpha copy.txt"), "utf8"), edited);
  assert.equal(await readFile(join(root, "archive/beta.txt"), "utf8"), "beta\n");
  await expectMissing("beta.txt");

  // The accessible drag control can move a file using the keyboard alone.
  await row("archive/beta.txt").click();
  await row("archive/beta.txt").locator(".file-tree-drag").press("Enter");
  const rootTarget = page.locator(".file-tree[data-drop-target]");
  for (let step = 0; step < 5 && !await rootTarget.count(); step++) await page.keyboard.press("ArrowDown");
  await rootTarget.waitFor();
  await page.keyboard.press("Enter");
  await row("beta.txt").waitFor();
  assert.equal(await readFile(join(root, "beta.txt"), "utf8"), "beta\n");
  await expectMissing("archive/beta.txt");
  assert.deepEqual(errors, []);
  console.log(`File drag QA passed. Artifacts: ${profile}`);
} catch (error) {
  await page.screenshot({ path: join(profile, "failure.png") });
  console.error(`File drag QA artifacts: ${profile}`);
  throw error;
} finally {
  await app.close();
}
