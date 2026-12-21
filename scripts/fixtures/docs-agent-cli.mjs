// A stand-in agent CLI for the documentation's screenshots (scripts/docs-screenshots.mjs); no model calls, no network.
// It behaves like scripts/fixtures/claude-hooks-cli.mjs where DimSum looks (an empty "❯" input that takes a bracketed
// paste, the hooks it is given through --settings, a transcript kept as Claude Code keeps one when FIXTURE_TRANSCRIPT and
// CLAUDE_CONFIG_DIR are set), and draws a plain, generic conversation so a shot reads like real work:
//   a prompt that mentions "retry"  reads the upload client, edits it, adds src/upload/retry.ts, runs the tests, answers
//   anything else                    a short reply after a moment
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

// The model list and one-shot runs use -p; this fixture offers neither.
if (process.argv.includes("-p")) process.exit(1);

const argv = process.argv.slice(2);
const settings = argv.flatMap((arg, index) => (argv[index - 1] === "--settings" ? [arg] : []));
const merged = settings.length ? JSON.parse(settings.at(-1)) : {};
const model = argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : "default";

const conversation = ["--session-id", "--resume"].flatMap((flag) => argv.includes(flag) ? [argv[argv.indexOf(flag) + 1]] : [])[0];
const transcript = process.env.FIXTURE_TRANSCRIPT && process.env.CLAUDE_CONFIG_DIR
  ? join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"), `${conversation || "fixture"}.jsonl`) : undefined;
if (transcript) mkdirSync(join(transcript, ".."), { recursive: true });
let last = null;
const record = (type, content, extra = {}) => {
  if (!transcript) return;
  const uuid = randomUUID();
  appendFileSync(transcript, JSON.stringify({ parentUuid: last, isSidechain: false, type, uuid, timestamp: new Date().toISOString(), sessionId: "fixture", message: { role: type, content }, ...extra }) + "\n");
  last = uuid;
};
const said = (text) => record("assistant", [{ type: "text", text }]);
const used = (id, name, input) => record("assistant", [{ type: "tool_use", id, name, input }]);
const returned = (id, toolUseResult, content = "ok") => record("user", [{ type: "tool_result", tool_use_id: id, content }], { toolUseResult });

let chain = Promise.resolve();
const fire = (event, extra = {}) => {
  chain = chain.then(() => Promise.all((merged.hooks?.[event] ?? []).flatMap((group) => group.hooks).filter((hook) => hook.type === "command").map((hook) => new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", hook.command], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("exit", resolve);
    child.stdin.end(JSON.stringify({ session_id: "fixture", hook_event_name: event, cwd: process.cwd(), permission_mode: "default", ...(transcript ? { transcript_path: transcript } : {}), ...extra }));
  }))));
  return chain;
};

// The screen: a header, the conversation so far, and the input at the bottom.
const dim = (text) => `\x1b[2m${text}\x1b[22m`;
const bold = (text) => `\x1b[1m${text}\x1b[22m`;
const green = (text) => `\x1b[32m${text}\x1b[39m`;
const red = (text) => `\x1b[31m${text}\x1b[39m`;
const cyan = (text) => `\x1b[36m${text}\x1b[39m`;
const folder = process.cwd().split("/").at(-1);
const history = [];
let spinner = "";
const draw = () => {
  const lines = [`${bold("agent")} ${dim(`· ${folder} · ${model}`)}`, "", ...history];
  if (spinner) lines.push("", `${cyan("✻")} ${spinner}… ${dim("(esc to interrupt)")}`);
  lines.push("", "❯ ");
  process.stdout.write(`\x1b[2J\x1b[H\x1b[?2004h${lines.join("\r\n")}`);
};
const add = (...lines) => { history.push(...lines); draw(); };
const step = (name, detail, result) => add(`${green("●")} ${bold(name)}${dim("(")}${detail}${dim(")")}`, ...(result ? [`  ${dim("⎿")}  ${result}`] : []));

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
draw();
await fire("SessionStart", { source: "startup" });

const retryModule = `export interface RetryOptions {
  attempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const defaultRetry: RetryOptions = { attempts: 4, baseDelayMs: 250, maxDelayMs: 4_000 };

/** Exponential backoff with full jitter: the delay before attempt \`n\` (1-based). */
export function backoff(attempt: number, options: RetryOptions = defaultRetry): number {
  const ceiling = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(Math.random() * ceiling);
}

/** Whether a failed upload is worth trying again: network errors, 429 and 5xx. */
export function retryable(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const status = (error as { status?: number }).status;
  return status === 429 || (status !== undefined && status >= 500);
}
`;

async function retryTurn() {
  const client = join(process.cwd(), "src/upload/client.ts");
  const retry = join(process.cwd(), "src/upload/retry.ts");
  spinner = "Thinking"; draw();
  await wait(500);
  said("I'll look at how uploads are sent, then wrap each part in a retry with exponential backoff.");
  add("I'll look at how uploads are sent, then wrap each part in a retry with exponential backoff.", "");
  used("todo-1", "TodoWrite", { todos: [
    { content: "Read the upload client", status: "in_progress", activeForm: "Reading the upload client" },
    { content: "Add a retry helper with backoff", status: "pending", activeForm: "Adding a retry helper" },
    { content: "Run the tests", status: "pending", activeForm: "Running the tests" },
  ] });
  used("read-1", "Read", { file_path: client });
  returned("read-1", { type: "text", file: { filePath: client } });
  step("Read", "src/upload/client.ts", dim("Read 31 lines"));
  spinner = "Writing the retry helper"; draw();
  await wait(700);
  await fire("PreToolUse", { tool_name: "Write", tool_input: { file_path: retry } });
  used("write-1", "Write", { file_path: retry, content: retryModule });
  writeFileSync(retry, retryModule);
  returned("write-1", { type: "create", filePath: retry, content: retryModule, structuredPatch: [] });
  step("Write", "src/upload/retry.ts", dim(`Wrote ${retryModule.trimEnd().split("\n").length} lines`));
  await fire("PostToolUse", { tool_name: "Write" });
  await wait(500);
  const before = readFileSync(client, "utf8");
  const after = before
    .replace('import type { UploadPart } from "./types";', 'import type { UploadPart } from "./types";\nimport { backoff, defaultRetry, retryable } from "./retry";')
    .replace(/ {2}const response = await fetch\(url, \{ method: "PUT", body: part\.body \}\);\n {2}if \(!response\.ok\) throw new UploadError\(response\.status\);\n {2}return response\.headers\.get\("etag"\) \?\? "";/,
      `  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { method: "PUT", body: part.body });
      if (!response.ok) throw new UploadError(response.status);
      return response.headers.get("etag") ?? "";
    } catch (error) {
      if (attempt >= defaultRetry.attempts || !retryable(error)) throw error;
      await sleep(backoff(attempt));
    }
  }`)
    .replace("export class UploadError", "const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));\n\nexport class UploadError");
  await fire("PreToolUse", { tool_name: "Edit", tool_input: { file_path: client } });
  used("edit-1", "Edit", { file_path: client, old_string: "…", new_string: "…" });
  writeFileSync(client, after);
  const removed = before.split("\n").filter((line) => !after.split("\n").includes(line));
  const added = after.split("\n").filter((line) => !before.split("\n").includes(line));
  returned("edit-1", { type: "update", filePath: client, structuredPatch: [{ oldStart: 1, oldLines: 31, newStart: 1, newLines: 42, lines: [...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`)] }] });
  step("Update", "src/upload/client.ts", `${dim("Updated with")} ${green(`${added.length} additions`)} ${dim("and")} ${red(`${removed.length} removals`)}`);
  await fire("PostToolUse", { tool_name: "Edit" });
  spinner = "Running the tests"; draw();
  await wait(900);
  used("bash-1", "Bash", { command: "npm test -- upload", description: "Run the upload tests" });
  returned("bash-1", undefined, "14 passed");
  step("Bash", "npm test -- upload", `${green("✓")} 14 passed ${dim("(1.8s)")}`);
  used("todo-2", "TodoWrite", { todos: [
    { content: "Read the upload client", status: "completed", activeForm: "Reading the upload client" },
    { content: "Add a retry helper with backoff", status: "completed", activeForm: "Adding a retry helper" },
    { content: "Run the tests", status: "completed", activeForm: "Running the tests" },
  ] });
  await wait(400);
  const answer = "Uploads now retry each part up to **4 times** with exponential backoff and jitter.\n\n- `src/upload/retry.ts` holds the policy: `backoff()` and `retryable()` (network errors, 429 and 5xx).\n- `uploadPart()` in `client.ts` retries only what is worth retrying, and rethrows the last error.\n\nThe upload tests pass (14).";
  said(answer);
  spinner = "";
  add("", "Uploads now retry each part up to 4 times with exponential backoff and jitter.", "",
    `  • ${cyan("src/upload/retry.ts")} holds the policy: backoff() and retryable()`, "    (network errors, 429 and 5xx).",
    `  • uploadPart() in ${cyan("client.ts")} retries only what is worth retrying,`, "    and rethrows the last error.", "", "The upload tests pass (14).");
  await fire("Stop");
}

let pending = "", prompt = "", busy = false;
process.stdin.on("data", (data) => {
  if (data === "\x1b" || data === "\x03") { pending = ""; prompt = ""; spinner = ""; draw(); return; }
  // eslint-disable-next-line no-control-regex
  pending += data.replace(/\x1b\[<\d+;\d+;\d+[Mm]/g, "");
  const start = pending.indexOf("\x1b[200~");
  const end = pending.indexOf("\x1b[201~");
  if (start >= 0 && end >= start) {
    prompt = pending.slice(start + 6, end);
    pending = pending.slice(end + 6);
    process.stdout.write(prompt.split("\n")[0].slice(0, 60));
  }
  if (!pending.includes("\r") || !prompt || busy) return;
  const sent = prompt;
  pending = ""; prompt = "";
  record("user", sent, { origin: { kind: "human" }, promptSource: "typed" });
  // What was asked, without what the composer added around it (persona, instructions, attachment paths).
  const shown = sent.split("\n").find((line) => line.trim() && !line.startsWith("/") && !line.startsWith("[")) ?? sent;
  add(...(history.length ? [""] : []), `${dim("»")} ${shown.slice(0, 100)}`, "");
  busy = true;
  void fire("UserPromptSubmit", { prompt: sent }).then(async () => {
    if (/retry/i.test(sent)) await retryTurn();
    else {
      spinner = "Thinking"; draw();
      await wait(800);
      const reply = "Done. Let me know if you want me to keep going.";
      said(reply);
      spinner = "";
      add(reply);
      await fire("Stop");
    }
    busy = false;
  });
});
