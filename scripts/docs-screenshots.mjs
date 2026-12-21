/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// The screenshots the documentation site (site/) shows, written to site/public/screenshots/ (or the folder given as the
// first argument, or DOCS_SHOTS). `npm run docs:screenshots` builds the app first.
//
// Nothing real runs: the agent is a stand-in CLI (scripts/fixtures/docs-agent-cli.mjs) answering as Claude Code would,
// Codex is the composer fixture, the other harnesses point at files that don't exist, plan usage comes from recorded
// replies, and every folder (profile, ~/.dimsum, worktrees, the agent's transcripts, HOME itself) is in a temporary
// folder. The person's own profile, ~/.dimsum and ~/.claude are never read or written.
//
// ONLY=name,name limits which shots are written (the steps still run in order).
const out = resolve(process.argv[2] ?? process.env.DOCS_SHOTS ?? "site/public/screenshots");
const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : undefined;
await mkdir(out, { recursive: true });

// A short, fixed folder, since some shots show where a workspace is. Only a folder this script made is ever replaced.
const directory = join(await realpath(tmpdir() === "/tmp" ? "/tmp" : "/private/tmp"), "dimsum-docs");
const marker = join(directory, ".dimsum-docs-screenshots");
if (existsSync(directory)) {
  if (!existsSync(marker)) throw new Error(`${directory} exists and wasn't made by this script; move it away first.`);
  await rm(directory, { recursive: true, force: true });
}
await mkdir(directory, { recursive: true });
await writeFile(marker, "");
const home = directory;
const profile = join(home, ".dimsum-profile");
const projects = home;
const repo = join(projects, "harbor");
const notes = join(projects, "field-notes");
const worktrees = join(home, "dimsum", "worktrees");
const claudeConfig = join(home, ".claude-fixture");
const codexHome = join(home, ".codex-fixture");
const fixtures = join(profile, "usage-fixtures");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
for (const folder of [profile, repo, notes, worktrees, claudeConfig, codexHome, fixtures]) await mkdir(folder, { recursive: true });

// ── The demo repository ────────────────────────────────────────────────────────────────────────────────────────────
const files = {
  "README.md": `# Harbor

Harbor uploads large files to object storage in parts, resumes where it stopped, and shows progress as it goes.

![Harbor's upload queue](docs/queue.svg)

## Getting started

\`\`\`sh
npm install
npm run dev
\`\`\`

The app opens at \`http://localhost:5173\`. Drop a file on the window to start an upload.

## How an upload works

1. The file is split into **8 MB parts**.
2. Each part is sent with \`PUT\`, up to four at a time.
3. When every part is in, Harbor asks the server to join them.

| Setting | Default | Meaning |
| --- | --- | --- |
| \`partSize\` | 8 MB | How large each part is. |
| \`concurrency\` | 4 | Parts sent at the same time. |
| \`region\` | \`eu-west\` | Where files are stored. |

## Project layout

- \`src/upload/\` — the upload client and its types
- \`src/ui/\` — the queue and its components
- \`data/\` — regions and sample files for the tests
`,
  "docs/queue.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200" viewBox="0 0 640 200" font-family="-apple-system, sans-serif">
  <rect width="640" height="200" rx="14" fill="#1f2430"/>
  <text x="28" y="44" fill="#e6e8ee" font-size="18" font-weight="600">Uploads</text>
  <g font-size="14" fill="#c9ceda">
    <text x="28" y="88">site-backup.tar</text><rect x="220" y="76" width="360" height="10" rx="5" fill="#333a4a"/><rect x="220" y="76" width="300" height="10" rx="5" fill="#5b9cff"/>
    <text x="28" y="128">field-recording.wav</text><rect x="220" y="116" width="360" height="10" rx="5" fill="#333a4a"/><rect x="220" y="116" width="140" height="10" rx="5" fill="#5b9cff"/>
    <text x="28" y="168">render-final.mov</text><rect x="220" y="156" width="360" height="10" rx="5" fill="#333a4a"/><rect x="220" y="156" width="360" height="10" rx="5" fill="#46c98b"/>
  </g>
</svg>
`,
  "package.json": `${JSON.stringify({ name: "harbor", version: "0.4.0", private: true, type: "module",
    scripts: { dev: "vite", build: "node scripts/build.mjs", test: "vitest run" } }, null, 2)}\n`,
  "src/upload/types.ts": `export interface UploadPart {
  index: number;
  body: Blob;
}

export interface UploadPlan {
  key: string;
  partSize: number;
  parts: UploadPart[];
}
`,
  "src/upload/client.ts": `import type { UploadPart } from "./types";

/** Where each part of an upload is sent. */
export interface UploadTarget {
  url: (index: number) => string;
  concurrency: number;
}

/** Sends one part and returns the etag the server gave it. */
export async function uploadPart(target: UploadTarget, part: UploadPart): Promise<string> {
  const url = target.url(part.index);
  const response = await fetch(url, { method: "PUT", body: part.body });
  if (!response.ok) throw new UploadError(response.status);
  return response.headers.get("etag") ?? "";
}

/** Sends every part, a few at a time, in order of their index. */
export async function uploadAll(target: UploadTarget, parts: UploadPart[]): Promise<string[]> {
  const etags: string[] = new Array(parts.length);
  const queue = [...parts];
  const worker = async () => {
    for (let part = queue.shift(); part; part = queue.shift()) etags[part.index] = await uploadPart(target, part);
  };
  await Promise.all(Array.from({ length: target.concurrency }, worker));
  return etags;
}

export class UploadError extends Error {
  constructor(readonly status: number) { super(\`Upload failed with \${status}\`); }
}
`,
  "src/upload/client.test.ts": `import { describe, expect, it } from "vitest";
import { uploadAll } from "./client";

describe("uploadAll", () => {
  it("keeps the etags in part order", async () => {
    expect(await uploadAll(fakeTarget(), parts(3))).toEqual(["e0", "e1", "e2"]);
  });
});
`,
  "src/ui/theme.ts": `export const theme = {
  radius: 10,
  accent: "#5b9cff",
  success: "#46c98b",
  font: "-apple-system, BlinkMacSystemFont, sans-serif",
};
`,
  "src/ui/UploadRow.tsx": `import { theme } from "./theme";

export function UploadRow({ name, progress }: { name: string; progress: number }) {
  const done = progress >= 1;
  return (
    <li className="upload-row">
      <span>{name}</span>
      <progress value={progress} style={{ accentColor: done ? theme.success : theme.accent }} />
    </li>
  );
}
`,
  "src/main.ts": `import { mountQueue } from "./ui/queue";

mountQueue(document.querySelector("#app")!);
`,
  "data/regions.csv": "region,city,latency_ms,status\neu-west,Dublin,18,healthy\neu-central,Frankfurt,24,healthy\nus-east,Virginia,82,healthy\nus-west,Oregon,141,degraded\nap-south,Mumbai,163,healthy\n",
  "scripts/build.mjs": `const steps = ["Type checking", "Bundling the app", "Compressing assets", "Writing dist/"];
for (const [index, step] of steps.entries()) {
  process.stdout.write("\\u001b]9;4;1;" + Math.round(((index + 1) / steps.length) * 100) + "\\u0007");
  console.log("\\u001b[36m→\\u001b[39m " + step + "…");
  await new Promise((done) => setTimeout(done, 350));
}
console.log("");
console.log("  dist/index.html          0.6 kB");
console.log("  dist/assets/index.js   148.2 kB  gzip 47.9 kB");
console.log("  dist/assets/index.css    9.4 kB  gzip  2.7 kB");
console.log("");
console.log("\\u001b[32m✓\\u001b[39m Built harbor 0.4.0 in 1.4s");
`,
  ".gitignore": "node_modules/\ndist/\n.env\n",
  ".dimsum/.gitignore": "# Personal settings (.dimsum/*.local.*), extension status files and the SDK's types stay on this machine.\n*.local.*\n.status.json\n.sdk/\nnode_modules/\n",
  ".dimsum/tasks.json": `${JSON.stringify({ version: 1, tasks: {
    build: { label: "Build", description: "Builds the app into dist/.", command: ["node", "scripts/build.mjs"], outputs: ["dist/**"], agents: true },
    "deploy.preview": { label: "Deploy preview", description: "Uploads dist/ to a preview site.", command: ["node", "scripts/build.mjs"], secrets: ["HARBOR_DEPLOY_TOKEN", "SENTRY_AUTH_TOKEN"], before: ["build"], confirm: { reason: "Publishes a public preview." } },
    dev: { kind: "service", label: "Dev server", command: ["npx", "vite", "--port", "${port}", "--host", "${host}"], lan: true },
    repl: { kind: "terminal", label: "Node REPL", command: ["node"] },
  } }, null, 2)}\n`,
  ".dimsum/instructions.json": `${JSON.stringify({ version: 1, instructions: [
    { kind: "toggle", id: "harbor.run-tests", label: "Run the tests", category: "Verification", defaultOn: true, description: "Run npm test before finishing.", text: "Run `npm test` before you finish and report the result." },
    { kind: "select", id: "harbor.review", label: "Review depth", category: "Review", display: "segmented", defaultChoice: "normal", choices: [
      { id: "normal", label: "Normal", text: "" },
      { id: "deep", label: "Deep", text: "Review every changed line and list each risk you find." },
    ] },
  ] }, null, 2)}\n`,
  ".dimsum/extensions/regions/index.tsx": `import { useEffect, useState } from "react";
import { defineExtension, type FileViewerProps } from "@dimsum/sdk";

function Regions({ file }: FileViewerProps) {
  const [rows, setRows] = useState<string[][]>([]);
  useEffect(() => {
    const load = () => void file.read().then(({ content }) => setRows(content.trim().split("\\n").map((line) => line.split(","))));
    load();
    return file.onChange(load);
  }, [file]);
  const [head, ...body] = rows;
  const cell = { textAlign: "left" as const, padding: "8px 28px 8px 0", borderBottom: "1px solid var(--wb-code-border)" };
  return <table style={{ margin: 24, borderCollapse: "collapse", fontSize: 14 }}>
    <thead><tr>{head?.map((name) => <th key={name} style={{ ...cell, color: "var(--wb-code-muted)" }}>{name}</th>)}</tr></thead>
    <tbody>{body.map((row) => <tr key={row[0]}>{row.map((value, index) => <td key={index} style={cell}>{value}</td>)}</tr>)}</tbody>
  </table>;
}

export default defineExtension({
  name: "Region table",
  description: "Shows the regions CSV as a table.",
  activate(ctx) {
    ctx.fileViewers.register({ id: "regions.table", label: "Table", patterns: ["data/*.csv"], component: Regions });
  },
});
`,
};
for (const [path, content] of Object.entries(files)) {
  await mkdir(join(repo, path, ".."), { recursive: true });
  await writeFile(join(repo, path), content);
}
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const commit = (message, author, daysAgo) => {
  const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  execFileSync("git", ["-c", `user.name=${author}`, "-c", `user.email=${author.split(" ")[0].toLowerCase()}@example.com`, "commit", "--quiet", "-m", message],
    { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
};
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
git("add", "README.md", "package.json", ".gitignore", "src/main.ts", "src/upload/types.ts");
commit("Start Harbor", "Ana Souza", 21);
git("add", "src/upload", "src/ui/theme.ts");
commit("Upload files in parts", "Ana Souza", 14);
git("add", "src/ui", "docs", "data");
commit("Show each upload's progress", "Jonah Reyes", 6);
git("add", "scripts", ".dimsum");
commit("Add build task and region table", "Ana Souza", 2);

// Worktrees, as New worktree makes them, each with a conversation an agent had there.
const container = join(worktrees, `${basename(repo)}-${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`);
const worktree = (branch, folder) => { git("worktree", "add", "--quiet", "-b", branch, join(container, folder)); return join(container, folder); };
const darkMode = worktree("wb/dark-mode", "dark-mode");
const resume = worktree("wb/resumable-uploads", "resumable-uploads");
const flaky = worktree("wb/flaky-etag-test", "flaky-etag-test");
const oldSpike = worktree("wb/spike-streams", "spike-streams");
await writeFile(join(darkMode, "src/ui/theme.ts"), (await readFile(join(darkMode, "src/ui/theme.ts"), "utf8")).replace("};", "  dark: { background: \"#14161c\", text: \"#e6e8ee\" },\n};"));
const conversation = async (folder, id, title) => {
  const project = join(claudeConfig, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(project, { recursive: true });
  await writeFile(join(project, `${id}.jsonl`), `${JSON.stringify({ type: "user", message: { role: "user", content: title }, timestamp: new Date().toISOString() })}\n${JSON.stringify({ type: "ai-title", aiTitle: title, sessionId: id })}\n`);
};
await conversation(darkMode, "0d1a2b3c-0000-4000-8000-000000000001", "Add a dark theme to the queue");
await conversation(resume, "0d1a2b3c-0000-4000-8000-000000000002", "Resume uploads after a restart");
await conversation(flaky, "0d1a2b3c-0000-4000-8000-000000000003", "Fix the flaky etag test");
await conversation(oldSpike, "0d1a2b3c-0000-4000-8000-000000000004", "Try streaming parts from disk");

// Uncommitted work in the local checkout, as a person mid-change would have it.
await writeFile(join(repo, "src/ui/theme.ts"), (await readFile(join(repo, "src/ui/theme.ts"), "utf8")).replace("radius: 10,", "radius: 12,\n  spacing: 8,"));
await writeFile(join(repo, "README.md"), (await readFile(join(repo, "README.md"), "utf8")).replace("Drop a file on the window to start an upload.", "Drop a file on the window, or paste one, to start an upload."));
git("add", "README.md");

// A second workspace: a folder of notes, no Git.
await writeFile(join(notes, "readings.md"), "# This week's readings\n\n- Backoff and jitter\n- Content-addressed storage\n");

// A picture to attach: a mock of the queue with a bug in it.
const mock = join(home, "Desktop", "queue-bug.png");
await mkdir(join(home, "Desktop"), { recursive: true });

// ── The agent CLIs ─────────────────────────────────────────────────────────────────────────────────────────────────
const agent = join(home, "bin", "agent");
const codex = join(home, "bin", "codex");
await mkdir(join(home, "bin"));
await writeFile(agent, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/docs-agent-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await writeFile(codex, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/composer-cli.mjs"))} "$@"\n`, { mode: 0o755 });
const hours = (count) => Math.floor(Date.now() / 1000 + count * 3600);
await writeFile(join(fixtures, "claude.json"), JSON.stringify({ status: 200, body: {
  five_hour: { utilization: 34, resets_at: new Date(Date.now() + 2.6 * 3600_000).toISOString() },
  seven_day: { utilization: 58, resets_at: new Date(Date.now() + 61 * 3600_000).toISOString() },
} }));
const rateLimits = join(profile, "rate-limits.json");
await writeFile(rateLimits, JSON.stringify({ result: { rateLimits: {
  primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: hours(3.2) },
  secondary: { usedPercent: 41, windowDurationMins: 10080, resetsAt: hours(98) },
} } }));
await writeFile(join(home, ".zshrc"), "PROMPT='%F{cyan}%1~%f %# '\n");

// ── The app's saved state ──────────────────────────────────────────────────────────────────────────────────────────
const model = { "claude.cli": { model: "sonnet", effort: "medium" } };
const agentView = (workspaceId, id, title, extra = {}) => ({ id, workspaceId, type: "agent", title, state: { providerId: "claude.cli", runIn: { kind: "checkout" }, modelSettings: model, ...extra } });
const personas = [
  { id: "security", name: "Security reviewer", description: "Looks for injection, secrets and unsafe defaults.", instructions: "You are reviewing this change as a security engineer. Point out anything that could leak data or be abused, and say how to fix it.", scope: "global" },
  { id: "mentor", name: "Patient mentor", description: "Explains each step for someone new to the code.", instructions: "Explain what you change and why, as you would to a new teammate. Keep each explanation short.", scope: "global" },
  { id: "release", name: "Release captain", description: "Keeps changes small and shippable.", instructions: "Prefer the smallest change that fixes the problem. Call out anything that needs a migration or a release note.", scope: "workspace", workspaceId: "harbor" },
];
const state = (theme) => ({
  workspaces: [
    { id: "harbor", name: "harbor", path: repo, activeViewId: "retry", agentProviderId: "claude.cli", views: [
      agentView("harbor", "retry", "Add retry to the upload client"),
      agentView("harbor", "release", "Draft the 0.4 release notes"),
      { id: "terminal", workspaceId: "harbor", type: "terminal", title: "Terminal", state: { providerId: "terminal.local" } },
      { id: "client", workspaceId: "harbor", type: "file", title: "client.ts", state: { root: repo, path: "src/upload/client.ts" } },
    ] },
    { id: "dark", name: "wb/dark-mode", path: darkMode, parentId: "harbor", activeViewId: "dark-agent", views: [agentView("dark", "dark-agent", "Add a dark theme to the queue")] },
    { id: "resume", name: "wb/resumable-uploads", path: resume, parentId: "harbor", activeViewId: "resume-agent", views: [
      agentView("resume", "resume-agent", "Resume uploads after a restart"), agentView("resume", "resume-review", "Review the resume protocol"),
    ] },
    { id: "notes", name: "field-notes", path: notes, activeViewId: "notes-agent", views: [agentView("notes", "notes-agent", "Summarize this week's readings")] },
  ],
  activeWorkspaceId: "harbor", personas, instructionOptions: [], seededInstructionIds: [],
  layout: { leftCollapsed: false, rightCollapsed: false, rightPanel: "files" },
  defaultAgentProviderId: "claude.cli",
  preferences: { theme, terminal: { fontFamily: "system", fontSize: 13 }, editor: { fontFamily: "system", fontSize: 13, syntaxTheme: "gatito" },
    composer: { hiddenMenus: [] }, automaticallyNameSessions: false, showPullRequests: false, disabledAgentProviders: [] },
});
await writeFile(join(profile, "workbench-state.json"), JSON.stringify(state("dark")));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([repo]));
// Quick commands, as Settings writes them.
await mkdir(join(home, ".dimsum"), { recursive: true });
await writeFile(join(home, ".dimsum", "quick-commands.json"), `${JSON.stringify({ version: 1, commands: [
  { id: "harbor-dev", kind: "shell", label: "Start Harbor's dev server", command: "npm run dev", cwd: "~/harbor" },
  { id: "screenshots", kind: "clear-folder", label: "Clear screenshots", folder: "~/Desktop/Screenshots" },
] }, null, 2)}\n`);
await mkdir(join(home, "Desktop", "Screenshots"));

const env = qaEnvironment({
  HOME: home, SHELL: "/bin/zsh", WORKBENCH_USER_DATA_DIR: profile, DIMSUM_HOME: join(home, ".dimsum"), DIMSUM_WORKTREES: worktrees,
  WORKBENCH_CLAUDE_PATH: agent, WORKBENCH_CODEX_PATH: codex,
  WORKBENCH_COPILOT_PATH: join(home, "bin", "no-copilot"), WORKBENCH_OPENCODE_PATH: join(home, "bin", "no-opencode"),
  CLAUDE_CONFIG_DIR: claudeConfig, CODEX_HOME: codexHome, FIXTURE_TRANSCRIPT: "1", WORKBENCH_AI_USAGE_FIXTURES: fixtures,
  COMPOSER_QA_RATE_LIMITS: rateLimits, COMPOSER_QA_LOG: join(profile, "codex-prompts.jsonl"),
});
const launch = async () => {
  const app = await electron.launch({ args: ["."], env });
  const page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(15_000);
  await app.evaluate(({ BrowserWindow, dialog, Notification }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1440, 920);
    // System dialogs (a task's approval, trust) are answered here: the first button that goes ahead.
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      return { response: options.title === "Run task?" ? 0 : 1, checkboxChecked: false };
    };
    Notification.prototype.show = function show() {};
  });
  return { app, page };
};

let { app, page } = await launch();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
const written = [];
const shot = async (name) => {
  if (only && !only.has(name)) return;
  await page.waitForTimeout(400);
  const bytes = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const [width, height] = window.getContentSize();
    return (await window.capturePage()).resize({ width, height }).toPNG();
  });
  await writeFile(join(out, `${name}.png`), Buffer.from(bytes));
  written.push(name);
  console.log(`wrote ${name}.png`);
};
const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
const settings = () => page.getByRole("dialog", { name: "Settings" });
const openSettings = async (section) => {
  if (!await settings().isVisible().catch(() => false)) await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings().getByRole("tab", { name: section }).click();
  await page.waitForTimeout(300);
};
const closeSettings = async () => { await settings().getByRole("button", { name: "Done" }).click(); await settings().waitFor({ state: "detached" }); };
const escapeAll = async () => { for (let i = 0; i < 4; i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(120); } };

try {
  await prompt().waitFor();
  // The window is hidden, and a hidden window doesn't follow the app's appearance; the page is told it instead.
  await page.emulateMedia({ colorScheme: "dark" });
  const side = () => page.getByRole("complementary", { name: "Side panels" });
  const panel = (name) => page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name });
  await page.waitForTimeout(800);

  // ── A new session ──
  await shot("launcher");
  await page.getByRole("button", { name: /^Instructions/ }).click();
  await page.getByText("Reusable additions to your prompt").waitFor();
  await shot("instructions-menu");
  await page.keyboard.press("Escape");

  // ── A turn ──
  await prompt().fill("Add retry with exponential backoff to the upload client. Only retry network errors, 429 and 5xx, and keep the etags in part order.");
  await prompt().press("ControlOrMeta+Enter");
  await panel("Session activity").waitFor();
  await panel("Session activity").click();
  const timeline = side().getByRole("list", { name: "Session activity" });
  await timeline.getByText("Uploads now retry each part").waitFor({ timeout: 30_000 });
  await page.locator(".turn-changes").first().waitFor();
  await page.waitForTimeout(800);
  await prompt().fill("Now add a test that fails twice with a 503 and then succeeds.");
  await shot("workbench-dark");

  // The panel with the turn opened up: its steps and the files it changed.
  const group = timeline.locator(".activity-group").first();
  await group.locator(".activity-steps-summary").first().click();
  await group.getByRole("button", { name: /^Turn 1: \d+ files? changed/ }).click();
  await shot("session-activity");

  // What the turn changed, from the status strip.
  await page.locator(".turn-changes").first().click();
  await page.getByRole("dialog", { name: "Changes in turn 1" }).waitFor();
  await shot("turn-changes");
  await page.keyboard.press("Escape");

  // ── The composer, with a picture ──
  await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 960, height: 600 });
    const c = canvas.getContext("2d");
    c.fillStyle = "#f6f7fb"; c.fillRect(0, 0, 960, 600);
    c.fillStyle = "#ffffff"; c.fillRect(60, 60, 840, 480);
    c.strokeStyle = "#dde1ea"; c.lineWidth = 2; c.strokeRect(60, 60, 840, 480);
    c.fillStyle = "#1f2430"; c.font = "600 28px -apple-system, sans-serif"; c.fillText("Uploads", 100, 120);
    const rows = [["site-backup.tar", 0.82, "#5b9cff"], ["a-very-long-field-recording-from-the-coast.wav", 0.4, "#5b9cff"], ["render-final.mov", 1, "#46c98b"]];
    rows.forEach(([name, progress, color], index) => {
      const y = 200 + index * 110;
      c.fillStyle = "#3a4152"; c.font = "22px -apple-system, sans-serif"; c.fillText(name, 100, y);
      c.fillStyle = "#e7eaf1"; c.fillRect(420, y - 18, 420, 16);
      c.fillStyle = color; c.fillRect(420, y - 18, 420 * progress, 16);
    });
    window.qaPicture = canvas.toDataURL("image/png").split(",")[1];
  });
  await writeFile(mock, Buffer.from(await page.evaluate(() => window.qaPicture), "base64"));
  await page.locator(".composer-box input[type=file]").setInputFiles([mock]);
  await page.locator('.attachment-tile img[alt="queue-bug.png"]').waitFor();
  await prompt().fill("A long file name runs into its progress bar (see the screenshot). Truncate the name instead.");
  await shot("composer");

  // ── The picture viewer, with markup ──
  await page.getByRole("button", { name: "Preview queue-bug.png" }).click();
  await page.getByRole("dialog", { name: "Preview of queue-bug.png" }).waitFor();
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "Markup", exact: true }).click();
  const frame = await page.locator(".image-viewer-frame").boundingBox();
  const at = (x, y) => [frame.x + frame.width * x, frame.y + frame.height * y];
  const stroke = async (from, to) => {
    await page.mouse.move(...at(...from)); await page.mouse.down();
    await page.mouse.move(...at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2), { steps: 4 });
    await page.mouse.move(...at(...to), { steps: 4 }); await page.mouse.up();
  };
  await page.getByRole("button", { name: /^Shape/ }).click();
  await page.getByRole("menuitemradio", { name: "Rectangle" }).click();
  await stroke([0.08, 0.47], [0.9, 0.59]);
  await page.getByRole("button", { name: /^Shape/ }).click();
  await page.getByRole("menuitemradio", { name: "Arrow" }).click();
  await stroke([0.55, 0.85], [0.45, 0.62]);
  await shot("image-viewer");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  if (await page.getByRole("alertdialog").count()) await page.getByRole("alertdialog").getByRole("button").last().click();
  await page.keyboard.press("Escape");
  await page.locator(".image-viewer").waitFor({ state: "detached" });

  // ── The hero, in the light theme too ──
  await page.locator(".attachment-tile").first().hover();
  await page.getByRole("button", { name: "Remove queue-bug.png" }).click();
  await prompt().fill("Now add a test that fails twice with a 503 and then succeeds.");
  await group.locator(".activity-steps-summary").first().click();
  await group.getByRole("button", { name: /^Turn 1: \d+ files? changed/ }).click();
  await side().locator(".activity-scroll, [class*=scroll]").first().evaluate((element) => element.scrollTo(0, 0)).catch(() => undefined);
  await page.evaluate(() => window.workbench.app.setTheme("light"));
  await page.emulateMedia({ colorScheme: "light" });
  await shot("workbench-light");
  await page.evaluate(() => window.workbench.app.setTheme("dark"));
  await page.emulateMedia({ colorScheme: "dark" });

  // ── Files and the editor ──
  await page.getByRole("tab", { name: /client\.ts/ }).click();
  await panel("Files").click();
  const files = side();
  const expand = async (name) => { await files.getByText(name, { exact: true }).click(); await page.keyboard.press("ArrowRight"); await page.waitForTimeout(250); };
  await expand("src");
  await expand("upload");
  await expand("ui");
  await files.getByText("client.ts", { exact: true }).click();
  await page.locator(".cm-content").getByText("backoff", { exact: false }).first().waitFor();
  await shot("editor");

  await files.getByText("README.md", { exact: true }).click();
  await page.getByRole("tab", { name: /README\.md/ }).waitFor();
  await page.getByRole("radio", { name: "Preview", exact: true }).or(page.getByRole("button", { name: "Preview", exact: true })).first().click();
  await page.waitForTimeout(1200);
  await shot("markdown-preview");

  // ── Source control ──
  await panel("Source control").click();
  const scm = page.locator(".source-control-panel");
  await scm.getByRole("grid", { name: "Changes", exact: true }).getByRole("row", { name: /client\.ts/ }).click();
  await page.waitForTimeout(1200);
  await scm.getByRole("textbox", { name: "Commit message" }).fill("Retry failed upload parts with backoff");
  await shot("source-control");

  // ── A task run ──
  await page.keyboard.press("ControlOrMeta+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("searchbox").fill("run task");
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Run task" }).getByRole("option", { name: /^Build/ }).click();
  await page.locator(".task-run-view").waitFor();
  await page.locator(".task-run-view").getByText("Built harbor").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(600);
  await shot("task-run");

  // ── Worktrees ──
  const tree = () => page.getByRole("treegrid", { name: "Workspaces" });
  const harbor = () => tree().getByRole("row", { name: "harbor", exact: true }).first();
  await harbor().hover();
  await harbor().getByRole("button", { name: "New worktree" }).click();
  const newWorktree = page.getByRole("dialog", { name: /New worktree/ });
  await newWorktree.locator(".worktree-existing li").first().waitFor();
  await newWorktree.getByRole("textbox").first().fill("wb/upload-progress-names");
  await page.waitForTimeout(500);
  await shot("new-worktree");
  await page.keyboard.press("Escape");
  await harbor().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Manage Worktrees…" }).click();
  const manager = page.getByRole("dialog", { name: /^Worktrees of/ });
  await manager.getByRole("grid").getByRole("row").nth(3).waitFor();
  await page.waitForTimeout(500);
  await shot("manage-worktrees");
  await page.keyboard.press("Escape");
  await manager.waitFor({ state: "detached" });

  // ── Extensions ──
  await panel("Extensions").click();
  await side().getByText("Region table").first().waitFor();
  await shot("extensions-panel");

  // ── Plan usage and resources ──
  await page.getByRole("button", { name: /^AI usage/ }).click();
  const usage = page.getByRole("dialog", { name: "AI usage", exact: true });
  await usage.waitFor();
  await usage.getByRole("radio", { name: "Detailed" }).click();
  await page.waitForTimeout(400);
  await shot("ai-usage");
  await escapeAll();
  // A plain terminal too, so the Resource Manager lists more than the agent.
  await page.getByRole("tab", { name: /^Terminal/ }).click();
  await page.locator(".xterm-helper-textarea").last().waitFor({ state: "attached" });
  await page.waitForTimeout(1200);
  await page.locator(".xterm-helper-textarea").last().focus();
  await page.keyboard.type("git log --oneline");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Resource manager" }).click();
  const resources = page.getByRole("dialog", { name: "Resource manager" });
  await resources.getByRole("tab", { name: "Sessions" }).click();
  await page.waitForTimeout(800);
  await shot("resource-manager");
  await escapeAll();

  // ── Settings ──
  await openSettings("General");
  await shot("settings-general");
  await openSettings("Appearance");
  await shot("settings-appearance");
  await openSettings("AI providers");
  await shot("ai-providers");
  await openSettings("Secrets");
  await settings().getByRole("button", { name: "Set HARBOR_DEPLOY_TOKEN" }).click();
  const secret = page.getByRole("dialog", { name: "Set HARBOR_DEPLOY_TOKEN" });
  await secret.getByLabel("Value").fill("hbr_live_4f9c2e7a1d");
  await secret.getByRole("button", { name: "Save" }).click();
  await settings().getByRole("listitem").filter({ hasText: "HARBOR_DEPLOY_TOKEN" }).getByText("Set", { exact: true }).waitFor();
  await shot("secrets");
  await openSettings("Prompt composer");
  await settings().getByRole("tab", { name: "Personas" }).click();
  await page.waitForTimeout(300);
  await shot("personas-settings");
  await settings().getByRole("tab", { name: "Instructions" }).click();
  await page.waitForTimeout(300);
  await shot("instructions-settings");
  await openSettings("Quick commands");
  await shot("quick-commands");
  await closeSettings();

  console.log(`Screenshots in ${out}: ${written.join(", ")}`);
  if (errors.length) console.warn("Page errors:", errors);
} catch (error) {
  await writeFile(join(directory, "failure.png"), Buffer.from(await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG())));
  console.error(`Failed; see ${join(directory, "failure.png")}`);
  throw error;
} finally {
  await app.close();
}
