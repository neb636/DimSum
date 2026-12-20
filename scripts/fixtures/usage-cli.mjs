// Deterministic stand-in for both CLIs in session usage QA; no model calls.
// As Claude Code (given --settings) it runs its status line command with a session payload, as the real one does: once at
// the start (cost 0), then after each prompt. As Codex it keeps a rollout of its conversation, open while it runs it.
//   COST <n>    Claude: the session's cost so far, on a subscription
//   USE <model> <tier> <input> <cached> <output>   Codex: one request, its record written twice and in two pieces
//   SUBAGENT    Codex: a subagent's rollout, with one request by gpt-9-qa, and an automatic review's
//   LATE        Codex: a subagent's request, written a few seconds after the turn ends
//   QUIT        Codex: one more request, then exits at once
//   NEW         Codex: leaves the conversation, as /new does
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout } from "node:timers";

const argv = process.argv.slice(2);
if (argv[0] === "debug") {
  process.stdout.write(JSON.stringify({ models: [{ slug: "gpt-9-qa", display_name: "gpt-9-qa", visibility: "list", supported_reasoning_levels: [{ effort: "low" }] }] }));
  process.exit(0);
}
if (argv.includes("-p") || argv[0] === "exec" || argv.includes("app-server")) process.exit(1);
const inline = argv.indexOf("--settings");
const claude = inline >= 0;

function statusLine(payload) {
  const command = JSON.parse(argv[inline + 1]).statusLine?.command;
  if (!command) return;
  const { stdout } = spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: "fixture", ...payload }), encoding: "utf8" });
  appendFileSync(process.env.USAGE_QA_LOG, JSON.stringify({ statusLine: stdout }) + "\n");
}

const now = new Date();
const folder = join(process.env.CODEX_HOME ?? ".", "sessions", ...[now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")));
let thread, fd;
const entry = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), ordinal: 0, type, payload }) + "\n";
const rollout = (id, session, source) => {
  mkdirSync(folder, { recursive: true });
  const file = openSync(join(folder, `rollout-2026-12-13T10-00-00-${id}.jsonl`), "a");
  writeSync(file, entry("session_meta", { id, session_id: session, cwd: process.cwd(), source, model_provider: "openai" }));
  return file;
};
const record = (id, model, input, cached, output) => entry("token_usage_record", { thread_id: id, session_id: thread, response_id: randomUUID(), model,
  usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output } });
const settings = (tier) => entry("event_msg", { type: "thread_settings_applied", thread_settings: { model: "gpt-9-qa", model_provider_id: "openai", service_tier: tier } });

function codex(prompt) {
  if (prompt.includes("NEW")) { if (fd !== undefined) closeSync(fd); fd = undefined; thread = undefined; return; }
  if (fd === undefined) { thread = randomUUID(); fd = rollout(thread, thread, "cli"); }
  // What Codex records as a turn goes: the person's message, a command it ran, a file it changed, what it said.
  const item = (value) => entry("event_msg", { type: "item_completed", completed_at_ms: Date.now(), item: { id: randomUUID(), ...value } });
  writeSync(fd, item({ type: "UserMessage", content: [{ type: "text", text: prompt, text_elements: [] }] })
    + item({ type: "CommandExecution", command: ["/bin/zsh", "-lc", "rg usage src"], parsed_cmd: [{ type: "search", cmd: "rg usage src", query: "usage", path: "src" }], status: "completed", exit_code: 0 })
    + item({ type: "FileChange", status: "completed", changes: { [join(process.cwd(), "usage.md")]: { type: "update", unified_diff: "@@ -1 +1,2 @@\n one\n+two\n", move_path: null } } })
    + item({ type: "AgentMessage", content: [{ type: "Text", text: "Codex fixture reply" }], phase: "final_answer" }));
  const use = /USE (\S+) (\S+) (\d+) (\d+) (\d+)/.exec(prompt);
  if (use) {
    writeSync(fd, settings(use[2]));
    const line = record(thread, use[1], Number(use[3]), Number(use[4]), Number(use[5]));
    writeSync(fd, line + line.slice(0, 80));
    setTimeout(() => writeSync(fd, line.slice(80) + entry("event_msg", { type: "token_count", info: null, rate_limits: { plan_type: "plus" } })), 300);
  }
  if (prompt.includes("LATE")) {
    const id = randomUUID(), session = thread;
    setTimeout(() => {
      const file = rollout(id, session, { subagent: { thread_spawn: {} } });
      writeSync(file, settings("default") + record(id, "gpt-9-qa", 100_000, 0, 0));
      closeSync(file);
    }, 5000);
  }
  if (prompt.includes("QUIT")) { writeSync(fd, record(thread, "gpt-9-qa", 100_000, 0, 0)); process.exit(0); }
  if (prompt.includes("SUBAGENT")) {
    for (const [source, model] of [[{ subagent: { thread_spawn: {} } }, "gpt-9-qa"], [{ subagent: { other: "guardian" } }, "codex-auto-review"]]) {
      const id = randomUUID();
      const file = rollout(id, thread, source);
      writeSync(file, settings("default") + record(id, model, 1_000_000, 0, 0));
      closeSync(file);
    }
  }
}

if (argv[0] === "resume") {
  // The conversation that used the most, so QA knows which.
  const [name] = readdirSync(folder).filter((file) => file.endsWith(".jsonl")).sort((a, b) => readFileSync(join(folder, b)).length - readFileSync(join(folder, a)).length);
  thread = name.replace(/^rollout-.{19}-|\.jsonl$/g, "");
  fd = openSync(join(folder, name), "a");
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
const screen = (text) => process.stdout.write(`\x1b[2J\x1b[H\x1b[?2004h${claude ? "Claude fixture\r\n\r\n" : ""}${text}`);
const mark = claude ? "❯" : "›";
const ready = () => screen(`${mark} `);
ready();
if (claude) statusLine({ cost: { total_cost_usd: 0 } });
let pending = "", prompt = "";
process.stdin.on("data", (data) => {
  // eslint-disable-next-line no-control-regex
  pending += data.replace(/\x1b\[<\d+;\d+;\d+[Mm]/g, "");
  const start = pending.indexOf("\x1b[200~"), end = pending.indexOf("\x1b[201~");
  if (start >= 0 && end >= start) { prompt = pending.slice(start + 6, end); pending = pending.slice(end + 6); screen(`${mark} pasted draft`); }
  if (!pending.includes("\r") || !prompt) return;
  const sent = prompt;
  pending = ""; prompt = "";
  screen(claude ? "✻ Thinking… (esc to interrupt)\r\n❯ " : "• Working (esc to interrupt)\r\n› ");
  setTimeout(() => {
    if (claude) statusLine({ cost: { total_cost_usd: Number(/COST ([\d.]+)/.exec(sent)?.[1] ?? 0) }, rate_limits: { five_hour: { used_percentage: 1, resets_at: 4e9 } } });
    else codex(sent);
    ready();
  }, 600);
});
