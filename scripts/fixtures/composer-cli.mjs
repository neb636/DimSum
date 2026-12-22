// Deterministic interactive CLI fixture for Electron composer QA; no model calls.
import { appendFileSync, existsSync } from "node:fs";
import { setTimeout } from "node:timers";

// One-shot mode as the internal AI service runs it: prompt on stdin, answer on stdout, no terminal.
// The model list is read with -p too, over stream-json; this fixture doesn't offer one for that protocol.
if (process.argv.includes("--input-format")) process.exit(1);
if (process.argv[2] === "exec" || process.argv[2] === "-p") {
  if (!process.env.COMPOSER_QA_ONE_SHOTS) process.exit(1);
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  appendFileSync(process.env.COMPOSER_QA_ONE_SHOTS, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), prompt: input }) + "\n");
  if (process.argv[2] === "-p" && input.includes("QA CLAUDE LIMIT")) {
    process.stderr.write("Plan usage limit reached.\n");
    process.exit(1);
  }
  if (input.startsWith("Write a short title for an agent session")) {
    const draft = JSON.parse(input.split("\n").at(-1));
    await new Promise((resolve) => setTimeout(resolve, draft.includes("SLOW TITLE") ? 4_000 : 1_600));
    const label = draft.match(/PR #(\d+)/)?.[1];
    process.stdout.write(draft.includes("INVALID TITLE") ? "Poor response\nAnother line\n" : `"Review PR #${label}"\n`);
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  process.stdout.write("```\nAdd QA notes\n```\n");
  process.exit(0);
}
// The model list the app reads at startup, the shape of `codex debug models`.
if (process.argv[2] === "debug" && process.argv[3] === "models") {
  const levels = (efforts) => efforts.map((effort) => ({ effort }));
  const model = (slug, efforts, visibility = "list") => ({ slug, display_name: slug, visibility, supported_reasoning_levels: levels(efforts) });
  process.stdout.write(JSON.stringify({ models: [
    model("gpt-6-astra", ["low", "medium", "high"]), model("gpt-6-luna", ["low", "medium", "high"]), model("qa-fresh-model", ["low", "high"]), model("qa-hidden-model", ["low"], "hide"),
  ] }));
  process.exit(0);
}

// `codex app-server` as the AI usage feature reads it: newline-delimited JSON-RPC answering account/rateLimits/read
// from the JSON in COMPOSER_QA_RATE_LIMITS (`{ result }` or `{ error }`), read afresh for every request.
if (process.argv.includes("app-server")) {
  const { readFileSync } = await import("node:fs");
  if (process.env.COMPOSER_QA_APP_SERVER) appendFileSync(process.env.COMPOSER_QA_APP_SERVER, JSON.stringify({ argv: process.argv.slice(2) }) + "\n");
  let buffer = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      if (message.method === "initialize") process.stdout.write(JSON.stringify({ id: message.id, result: { userAgent: "qa" } }) + "\n");
      if (message.method === "account/rateLimits/read") {
        const reply = JSON.parse(readFileSync(process.env.COMPOSER_QA_RATE_LIMITS, "utf8"));
        process.stdout.write(JSON.stringify({ id: message.id, ...(reply.error ? { error: { code: -32000, message: reply.error } } : { result: reply.result }) }) + "\n");
      }
    }
  }
  process.exit(0);
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
const screen = (text) => process.stdout.write(`\x1b[2J\x1b[H\x1b[?2004h${text}`);
const ready = () => screen(`${said}ERROR: Connection refused\r\n› ${plan ? "\r\n\r\n  Plan mode (⇧tab to cycle)\x1b[2;3H" : ""}`);
// What the last reply said, drawn above the input like a transcript.
let said = "";
// The CLI's own words in its empty input, with the cursor in front of them.
let hint = "";
const suggest = () => screen(hint);
let pending = "";
let prompt = "";
let plan = false;
let typedPlan = false;
// Model and effort arrive as launch arguments, like Codex: --model <id> -c model_reasoning_effort="<effort>".
const argv = process.argv.slice(2);
if (process.env.COMPOSER_QA_LAUNCHES) appendFileSync(process.env.COMPOSER_QA_LAUNCHES, JSON.stringify({ argv, cwd: process.cwd() }) + "\n");
// A conversation the CLI no longer has: it says so and exits, as the real ones do.
if (argv[0] === "resume" && existsSync(`${process.env.COMPOSER_QA_LOG}.no-conversations`)) {
  process.stdout.write("No conversation found\r\n");
  process.exit(1);
}
const model = argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : "";
const effort = argv.find((arg) => arg.startsWith("model_reasoning_effort="))?.match(/"(.*)"/)?.[1] ?? "";
ready();
process.stdin.on("data", (data) => {
  // With a hint showing, Shift+Tab only redraws, a letter replaces the hint, and deleting it brings the hint straight back.
  if (hint && ["\x1b[Z", "x", "\x7f"].includes(data)) { if (data === "x") screen("› x"); else suggest(); return; }
  if (data === "\x03") { hint = ""; pending = ""; prompt = ""; ready(); return; }
  // Ctrl+B: startup work that keeps the CLI busy with its input open.
  if (data === "\x02") { screen("• Working (esc to interrupt)\r\n› "); setTimeout(ready, 2500); return; }
  // Plan mode as Codex does it: /plan, Enter, and the footer shows the mode a moment later. Shift+Tab leaves it.
  if (data === "\x1b[Z") { plan = false; ready(); return; }
  if (data === "/plan") { typedPlan = true; screen("› /plan"); return; }
  if (typedPlan && data === "\r") { typedPlan = false; screen("› "); setTimeout(() => { plan = true; ready(); }, 400); return; }
  // Mouse reports from the window's terminal are not input to the editor.
  // eslint-disable-next-line no-control-regex
  pending += data.replace(/\x1b\[<\d+;\d+;\d+[Mm]/g, "");
  const start = pending.indexOf("\x1b[200~");
  const end = pending.indexOf("\x1b[201~");
  if (start >= 0 && end >= start) {
    hint = "";
    prompt = pending.slice(0, start) + pending.slice(start + 6, end);
    pending = pending.slice(end + 6);
    // AS TYPED: the draft drawn in full as Codex draws a paste under its collapse size, wrapped lines indented under
    // the prompt. A tall one puts "›" far above the cursor, or off the top of the screen.
    if (prompt.includes("AS TYPED")) {
      const width = (process.stdout.columns || 80) - 2;
      const rows = prompt.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${width}}`, "g")) ?? [""]);
      screen(rows.map((row, index) => (index ? "  " : "› ") + row).join("\r\n"));
    // SLOW PASTE: a CLI too busy to draw the paste for a few seconds.
    } else if (prompt.includes("SLOW PASTE")) setTimeout(() => screen(`${said}› pasted draft`), 3500);
    else screen(`${said}› pasted draft`);
  }
  if (pending.includes("\r") && prompt) {
    appendFileSync(process.env.COMPOSER_QA_LOG, JSON.stringify({ prompt, model, effort, plan, cwd: process.cwd() }) + "\n");
    const sent = prompt;
    pending = ""; prompt = "";
    // SAYS SIGN IN: a reply whose words are a question's ("sign in"), left in the transcript above the next draft.
    said = sent.includes("SAYS SIGN IN") ? "Recap: a clearer sign in the sidebar when a pull request is merged.\r\n" : "";
    setTimeout(() => {
      if (sent.includes("UNCERTAIN")) screen("Do you want to proceed?\r\n› Yes, proceed");
      // LATE: a hint the composer's rules don't know stays in the input past the confirmation deadline, then clears.
      // SUGGESTS: a dim suggestion in words DimSum has never seen. FRAMED: one that isn't dim, in the input's frame.
      // MISREAD: one that is neither, which reads as a draft.
      else if (sent.includes("SUGGESTS")) { hint = "› \x1b[2myes, sign in with the last row\x1b[22m\x1b[1;3H"; suggest(); }
      else if (sent.includes("FRAMED")) { hint = "─────\r\n› yes, add the last row\r\n─────\x1b[2;3H"; suggest(); }
      else if (sent.includes("MISREAD")) { hint = "› yes, add the last row\x1b[1;3H"; suggest(); }
      else if (sent.includes("LATE")) { screen("› Holding your message"); setTimeout(ready, 3000); }
      else ready();
    }, 700);
  }
});
