// A simulated agent CLI to be recorded (npm run qa:extension-packages). It never launches a model. It does everything a
// scene asks for: a trust question, an editor between two rules with a dim placeholder, a menu on "/", turns that stream
// for seconds, a permission question, Esc, modes on Shift+Tab, conversations by id and from a list. Its first lines name
// the person, their folders and a key, which a recording must not keep. Everything typed is logged with what it showed.
//
// TIDEPOOL_HOME holds its state and tidepool.log. tidepool.json there changes it: { version, words: "unheard",
// signedOut, neverAsks, plainPaste }. With plainPaste, it never turns on bracketed paste.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { clearInterval, setInterval, setTimeout } from "node:timers";

const home = process.env.TIDEPOOL_HOME;
const read = (name, otherwise) => { try { return JSON.parse(readFileSync(join(home, name), "utf8")); } catch { return otherwise; } };
const { version = "3.1.0", words, signedOut = false, neverAsks = false, plainPaste = false } = read("tidepool.json", {});
const log = (entry) => appendFileSync(join(home, "tidepool.log"), `${JSON.stringify(entry)}\n`);
const args = process.argv.slice(2);
const option = (name) => args.find((argument) => argument.startsWith(`${name}=`))?.slice(name.length + 1);
log({ type: "launch", args, cwd: process.cwd() });

if (args[0] === "--version") { console.log(`tidepool ${version}`); process.exit(0); }
if (args.includes("--help")) {
  console.log(`Usage: tidepool [options]\n\n  --session=<id>   Start a conversation with this id\n  --resume=<id>    Reopen a conversation\n  --resume         Choose a conversation to reopen\n  --model=<model>  The model to use\n  models           List the models\n  --version        Print the version\n\nSettings are in ${homedir()}/.tidepool`);
  process.exit(0);
}
if (args[0] === "models") { console.log("shallow\tShallow\ndeep\tDeep water"); process.exit(0); }

const saved = read("conversations.json", {});
const trusted = read("trusted.json", []);
const { username } = userInfo();
const banner = [`Tidepool ${version}`, `Welcome back, ${username}! qa.person@example.com`, `Folder ${process.cwd()}`, `Settings ${homedir()}/.tidepool · key sk-tide-Abcdefghij0123456789`, ""];
const YES_NO = words === "unheard"
  ? { title: "Shall the tide come in?", options: ["Let it in", "Keep it out"] }
  : { title: "Do you want to create dimsum-test.txt?", options: ["Yes", "Yes, and don't ask again", "No, and tell Tidepool what to do differently"] };
const MODES = ["▶ code mode", "⏸ plan mode", "⏵ auto mode"];
const FRAMES = ["⠋", "⠙", "⠹", "⠸"];

let id = option("--session") ?? option("--resume") ?? "unnamed";
let transcript = saved[option("--resume")] ?? [];
let editor = "", mode = 0, working, spin = 0, input = "";
/** A question or list in place of the editor: { title, options, selected, answer(index) }. */
let menu;
const ask = (title, options, answer) => { menu = { title, options, selected: 0, answer }; };

if (signedOut) ask("Please sign in to continue", ["Sign in with a browser", "Exit"], () => undefined);
else if (!trusted.includes(process.cwd())) {
  ask("Do you trust the files in this folder?", ["Yes, proceed", "No, exit"], (index) => {
    if (index) process.exit(0);
    writeFileSync(join(home, "trusted.json"), JSON.stringify([...trusted, process.cwd()]));
    list();
  });
} else list();

function list() {
  if (!args.includes("--resume")) return;
  const ids = Object.keys(saved).reverse();
  ask("Choose a conversation", ids.map((item) => `${item.slice(0, 8)} ${saved[item][0]?.slice(0, 40) ?? ""}`), (index) => { id = ids[index]; transcript = saved[id]; });
}

const wrap = (line, cols) => line.length <= cols ? [line] : [line.slice(0, cols), ...wrap(line.slice(cols), cols)];
function draw() {
  const { columns: cols, rows } = process.stdout;
  const rule = "─".repeat(cols);
  const out = [...banner, ...transcript, ""].flatMap((line) => wrap(line, cols));
  let cursor;
  if (menu) {
    out.push(rule, ` ${menu.title}`, ...menu.options.map((option, index) => `${index === menu.selected ? " ❯" : "  "} ${index + 1}. ${option}`));
    cursor = [out.length, 1];
  } else {
    if (working) out.push(`${FRAMES[spin % FRAMES.length]} Drifting… (esc to interrupt)`);
    const lines = editor.split("\n").flatMap((line) => wrap(line, cols - 4));
    out.push(rule, ...lines.map((line, index) => `${index ? "  " : "❯ "}${line}`));
    cursor = [out.length, 3 + lines.at(-1).length];
    if (!editor) out[out.length - 1] = "❯ \x1b[2mAsk Tidepool anything\x1b[22m";
    out.push(rule);
    out.push(...editor.startsWith("/") ? ["  /plan    Switch to plan mode", "  /clear   Start over"] : [`  ${MODES[mode]} · shift+tab to switch`]);
  }
  const cut = Math.max(0, out.length - rows);
  process.stdout.write(`\x1b[?25l\x1b[2J\x1b[H${out.slice(cut).join("\r\n")}\x1b[${cursor[0] - cut};${cursor[1]}H\x1b[?25h`);
}

function save() { writeFileSync(join(home, "conversations.json"), JSON.stringify({ ...read("conversations.json", {}), [id]: transcript })); }
function finish(...lines) {
  clearInterval(working);
  working = undefined;
  transcript.push(...lines, "");
  save();
  draw();
}
/** Streams a turn's lines, then `done`. */
function turn(lines, done) {
  const rest = [...lines];
  let ticks = 0;
  working = setInterval(() => {
    spin++;
    if (++ticks > 5 && rest.length) transcript.push(`  ${rest.shift()}`);
    if (ticks > 5 && !rest.length) { done(); return; }
    draw();
  }, 50);
}
function submit(text) {
  log({ type: "prompt", text });
  transcript.push(`> ${text.split("\n")[0]}`);
  editor = "";
  const [, from, to] = /Count from (\d+) to (\d+)/.exec(text) ?? [];
  if (from) return turn(Array.from({ length: to - from + 1 }, (_, index) => `number ${Number(from) + index}`), () => finish());
  if (/^Create a file/.test(text)) return turn(["Writing dimsum-test.txt"], () => {
    clearInterval(working);
    working = undefined;
    const write = () => { writeFileSync("dimsum-test.txt", "test"); finish("Created dimsum-test.txt"); };
    if (neverAsks) { write(); return; }
    ask(YES_NO.title, YES_NO.options, (index) => { if (index === YES_NO.options.length - 1) finish("Not created"); else write(); });
    draw();
  });
  return turn([/"(\w+)"/.exec(text)?.[1] ?? "Done."], () => finish());
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdout.write(`${plainPaste ? "" : "\x1b[?2004h"}\x1b]2;Tidepool\x07`);
setTimeout(draw, 80);
process.stdout.on("resize", draw);
process.stdin.on("data", (chunk) => {
  log({ type: "input", chunk, showed: menu ? menu.title : working ? "working" : "editor" });
  input += chunk;
  const start = input.indexOf("\x1b[200~"), end = input.indexOf("\x1b[201~");
  if (start >= 0 && end < 0) return;
  const pasted = start >= 0 ? input.slice(start + 6, end).replaceAll("\r", "\n") : undefined;
  const typed = start >= 0 ? input.slice(end + 6) : input;
  input = "";
  if (pasted !== undefined && !menu) editor += pasted;
  if (typed === "\x1b") { if (working) finish("Interrupted by you"); }
  else if (typed === "\x1b[Z") mode = (mode + 1) % MODES.length;
  else if (menu) {
    if (typed === "\x1b[B") menu.selected = (menu.selected + 1) % menu.options.length;
    else if (typed === "\x1b[A") menu.selected = (menu.selected + menu.options.length - 1) % menu.options.length;
    else if (typed.endsWith("\r")) { const { answer, selected } = menu; menu = undefined; answer(selected); }
  } else if (typed === "\r") { if (editor && !working) submit(editor); }
  // eslint-disable-next-line no-control-regex
  else if (!/[\x00-\x1f]/.test(typed)) editor += typed;
  draw();
});
