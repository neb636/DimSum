// Settings: the full-window sheet, theme (light, dark, system), terminal and editor fonts, syntax themes, and composer menus.
import { _electron as electron } from "playwright";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { qaEnvironment, assertQaWindowVisibility } from "./qa-environment.mjs";

const directory = await mkdtemp(join(tmpdir(), "wb-settings-"));
const shots = process.env.QA_SHOTS ?? join(directory, "shots");
await mkdir(shots, { recursive: true });
const root = join(directory, "acme-api");
await mkdir(root);
await writeFile(join(root, "index.ts"), "export function greet(name: string) {\n  return `Hello, ${name}`;\n}\n");
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "acme-api", path: root, activeViewId: "agent", views: [
    { id: "agent", workspaceId: "qa", type: "agent", title: "Untitled", state: { autoTitle: true } },
    { id: "term", workspaceId: "qa", type: "terminal", title: "Terminal", state: { providerId: "terminal.local" } },
    { id: "file", workspaceId: "qa", type: "file", title: "index.ts", state: { root, path: "index.ts" } },
  ] }],
  activeWorkspaceId: "qa", layout: { rightCollapsed: true, leftCollapsed: false }, personas: [{ id: "p", name: "Concise", description: "Brief answers", instructions: "Be concise.", scope: "global" }], instructionOptions: [],
  // Saved while DimSum Dark was the only syntax theme: it opens in the new default, Gatito.
  preferences: { theme: "system", editor: { fontFamily: "system", fontSize: 13, syntaxTheme: "dimsum-dark" } },
}));
const missing = join(directory, "missing-cli");
const launch = () => electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CODEX_PATH: missing, WORKBENCH_CLAUDE_PATH: missing }) });
const saved = async () => JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8"));
const until = async (check, label) => {
  for (let i = 0; i < 50; i++) { if (await check()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
};

let app = await launch();
try {
  let page = await app.firstWindow(); await assertQaWindowVisibility(app);
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1280, height: 820 });
  // Playwright pins prefers-color-scheme to light; the window's own appearance has to show through.
  await page.emulateMedia({ colorScheme: null });
  const scheme = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const dark = () => page.evaluate(() => document.defaultView.matchMedia("(prefers-color-scheme: dark)").matches);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await page.waitForTimeout(80);
  await page.screenshot({ path: join(shots, "01-opening.png") });
  await dialog.getByRole("heading", { name: "General", level: 1 }).waitFor();
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(shots, "02-general.png") });
  const box = await page.locator(".settings-window").boundingBox();
  assert.ok(box.width > 1200 && box.height > 780, `fills the window: ${JSON.stringify(box)}`);

  // Appearance: dark, then system.
  await dialog.getByRole("tab", { name: "Appearance" }).click();
  await dialog.locator(".theme-option", { hasText: /^Light$/ }).click();
  await until(async () => (await scheme()) === "light" && !(await dark()), "light theme");
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, "03-appearance-light.png") });
  await dialog.locator(".theme-option", { hasText: /^Dark$/ }).click();
  await until(async () => (await scheme()) === "dark" && await dark(), "dark theme");
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, "04-appearance-dark.png") });

  // Syntax themes: Gatito by default, each sample in its own colours; Tokyo Night chosen.
  const rootTheme = () => page.evaluate(() => [document.documentElement.dataset.syntaxTheme, document.defaultView.getComputedStyle(document.documentElement).getPropertyValue("--wb-code-bg").trim()]);
  assert.deepEqual(await rootTheme(), ["gatito", "#242b2e"]);
  assert.equal(await dialog.locator(".syntax-option").count(), 7);
  assert.equal(await dialog.getByRole("radio", { name: /^Gatito/ }).isChecked(), true);
  const sampleBg = (name) => dialog.locator(".syntax-option", { hasText: name }).locator(".code-sample").evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).backgroundColor);
  assert.equal(await sampleBg("Dracula"), "rgb(40, 42, 54)");
  assert.equal(await sampleBg("Night Owl"), "rgb(1, 22, 39)");
  await dialog.locator(".syntax-option", { hasText: "Tokyo Night" }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(shots, "04b-syntax-themes.png") });
  await dialog.locator(".syntax-option", { hasText: "Tokyo Night" }).click();
  await until(async () => (await rootTheme())[0] === "tokyo-night", "tokyo night chosen");
  assert.equal((await rootTheme())[1], "#1a1b26");

  // Fonts: the terminal and editor follow.
  await dialog.getByRole("button", { name: /Terminal font$/ }).click();
  await page.getByRole("option", { name: "Menlo" }).click();
  await dialog.getByRole("button", { name: "Increase Terminal font size" }).click();
  await dialog.getByRole("button", { name: "Increase Terminal font size" }).click();
  await dialog.getByRole("textbox", { name: "Editor font size" }).fill("16");
  await dialog.getByRole("textbox", { name: "Editor font size" }).press("Enter");
  await page.waitForTimeout(300);
  await page.locator(".settings-scroll").evaluate((element) => element.scrollTo(0, 400));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, "05-appearance-fonts.png") });

  // Composer: hide the Persona dropdown.
  await dialog.getByRole("tab", { name: "Prompt composer" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, "06-composer.png") });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, "06-light.png") });
  await page.emulateMedia({ colorScheme: null });
  // Drag the existing option, keep one copy, and check that the preview can't affect a real draft.
  const elements = dialog.getByRole("complementary", { name: "Composer elements" });
  const preview = dialog.locator(".layout-preview");
  const pin = preview.getByRole("switch", { name: "Open PR" });
  await elements.locator(".layout-library-item", { hasText: "Open PR" }).locator(".layout-grip").dragTo(preview.locator(".layout-preview-bar"), { targetPosition: { x: 5, y: 8 } });
  await pin.waitFor({ state: "attached", timeout: 4000 });
  await elements.getByText("On by default in this layout").click();
  assert(await pin.isChecked());
  await dialog.getByRole("textbox", { name: "Preview draft" }).fill("Sample task");
  await dialog.locator(".layout-output summary").click();
  const output = dialog.locator(".layout-output pre");
  assert.equal((await output.innerText()).split("draft pull request").length, 2);
  await preview.getByText("Open PR").click();
  assert.equal(await output.innerText(), "Sample task");
  await dialog.getByRole("button", { name: "Move Open PR up" }).click();
  await dialog.getByRole("button", { name: "Undo layout change" }).click();
  await page.screenshot({ path: join(shots, "06-pinned.png") });
  await dialog.getByRole("button", { name: "Expand Instructions" }).click();
  await dialog.locator(".layout-row", { hasText: "Persona" }).locator(".prompt-switch").click();
  await dialog.getByRole("button", { name: "Collapse Instructions" }).click();
  await dialog.getByRole("button", { name: "acme-api", exact: true }).click();
  await dialog.locator(".layout-row", { hasText: "Open PR" }).locator(".prompt-switch").click();
  assert.equal(await pin.count(), 0);
  await dialog.getByRole("button", { name: "Use global layout" }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  assert(await pin.isChecked());
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, "07-composer-off.png") });
  // A new menu takes ownership of an existing instruction. Removing it restores the original option.
  await elements.getByRole("button", { name: "Dropdown menu" }).click();
  await elements.getByRole("textbox", { name: "Menu name" }).fill("Delivery");
  await elements.getByRole("button", { name: "Back to elements" }).click();
  const delivery = dialog.locator(".layout-row").getByRole("button", { name: /^Delivery/ });
  await elements.locator(".layout-library-item", { hasText: "Write report" }).locator(".layout-grip").dragTo(delivery);
  await preview.getByRole("button", { name: "Delivery" }).click();
  await page.getByText("Write report", { exact: true }).last().click();
  await page.keyboard.press("Escape");
  assert((await output.innerText()).includes("short report"));
  await delivery.click();
  await elements.getByRole("button", { name: /Remove menu/ }).click();
  await elements.getByRole("button", { name: "Toggle", exact: true }).click();
  await elements.getByRole("textbox", { name: "Label", exact: true }).fill("QA prefix");
  await elements.getByRole("button", { name: /After prompt/ }).click();
  await page.getByRole("option", { name: "Before prompt" }).click();
  await elements.getByRole("textbox", { name: "Prepended text" }).fill("Check this first.");
  await elements.getByText("On by default", { exact: true }).click();
  await elements.getByRole("button", { name: "Add instruction" }).click();
  await preview.getByRole("switch", { name: /QA prefix/ }).waitFor({ state: "attached" });
  assert((await output.innerText()).startsWith("Check this first.\n\nSample task"));
  await dialog.getByRole("button", { name: "Use global layout" }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await dialog.getByRole("tab", { name: "Personas" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, "08-personas.png") });
  await dialog.getByRole("tab", { name: "Instructions" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, "09-instructions.png") });
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "detached" });

  // Reopened from its button, Settings starts on General again, highlight included.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByRole("heading", { name: "General", level: 1 }).waitFor();
  await page.waitForTimeout(700);
  const pill = await dialog.locator(".settings-nav-pill").boundingBox();
  const general = await dialog.getByRole("tab", { name: "General" }).boundingBox();
  assert.ok(Math.abs(pill.y - general.y) < 1, `highlight on General: ${JSON.stringify({ pill, general })}`);
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "detached" });

  // The composer has the Instructions menu and the pinned switch. Persona has no menu of its own.
  await page.getByRole("button", { name: /^Instructions/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Persona/ }).count(), 0, "no persona menu");
  await page.screenshot({ path: join(shots, "10-app-dark.png") });

  assert(await page.getByRole("switch", { name: "Open PR" }).isChecked());
  await page.getByRole("button", { name: /^Instructions/ }).click();
  assert.equal(await page.locator(".prompt-menu-body").getByText("Open PR").count(), 0);
  assert.equal(await page.locator(".prompt-menu-body").getByText("Persona").count(), 0, "persona dropdown hidden");
  await page.keyboard.press("Escape");

  // Constrain the toolbar directly so the test does not depend on the window's minimum size.
  const toolbar = page.locator(".composer-toolbar");
  await toolbar.evaluate((element) => { element.style.maxWidth = "420px"; });
  await page.getByRole("button", { name: /More controls/ }).click();
  assert(await page.getByRole("dialog", { name: "More controls" }).getByRole("switch", { name: "Open PR" }).isChecked());
  await page.keyboard.press("Escape");
  await toolbar.evaluate((element) => { element.style.maxWidth = ""; });
  // Terminal and editor fonts.
  await page.getByRole("tab", { name: "Terminal" }).click();
  await page.locator(".xterm").waitFor();
  const terminalFont = await page.locator(".xterm-rows").first().evaluate((element) => [element.ownerDocument.defaultView.getComputedStyle(element).fontFamily, element.ownerDocument.defaultView.getComputedStyle(element).fontSize]);
  assert.match(terminalFont[0], /^"?Menlo/); assert.equal(terminalFont[1], "15px");
  await page.screenshot({ path: join(shots, "11-terminal.png") });
  await page.getByRole("tab", { name: "index.ts" }).click();
  await page.locator(".cm-content").waitFor();
  const editorFont = await page.locator(".cm-editor").evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).fontSize);
  assert.equal(editorFont, "16px");
  assert.equal(await page.locator(".cm-editor").evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).backgroundColor), "rgb(26, 27, 38)");
  await until(() => page.locator(".cm-line span").filter({ hasText: /^function$/ }).count().then(Boolean), "highlighted keyword");
  const keyword = await page.locator(".cm-line span").filter({ hasText: /^function$/ }).first().evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).color);
  assert.equal(keyword, "rgb(187, 154, 247)");
  await page.screenshot({ path: join(shots, "12-editor.png") });

  await until(async () => (await saved()).preferences?.terminal?.fontSize === 15, "preferences saved");
  const preferences = (await saved()).preferences;
  assert.deepEqual(preferences.composer.layout.filter((item) => !item.parent).map((item) => item.key), ["menu:instructions", "option:open-pr"]);
  assert.equal(preferences.composer.layout.find((item) => item.key === "option:dimsum.persona").hidden, true);
  assert.deepEqual(preferences.composer.repositories, {});
  const { composer, ...otherPreferences } = preferences;
  assert.deepEqual(composer.hiddenMenus, []);
  assert.deepEqual(otherPreferences, { theme: "dark", terminal: { fontFamily: "menlo", fontSize: 15 }, editor: { fontFamily: "system", fontSize: 16, syntaxTheme: "tokyo-night" }, automaticallyNameSessions: true, showPullRequests: true, showActivityOnSessionStart: true, disabledAgentProviders: [] });
  assert.deepEqual(errors, []);
  await app.close();

  // A restart opens in the saved theme, before the page loads.
  app = await launch();
  page = await app.firstWindow();
  await page.emulateMedia({ colorScheme: null });
  assert.equal(await scheme(), "dark");
  await page.getByRole("tab", { name: "Untitled" }).click();
  assert(await page.getByRole("switch", { name: "Open PR" }).isChecked());
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("tab", { name: "Appearance" }).click();
  await page.locator(".theme-option", { hasText: /^System$/ }).click();
  await until(async () => (await scheme()) === "system", "system theme");
  console.log(`Settings QA passed. Screenshots in ${shots}`);
} finally {
  await app.close();
}
