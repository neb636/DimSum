/* global setInterval, setTimeout */
// A simulated Claude Code or Codex in one-shot mode, for the adversarial review: the request on stdin, the answer on
// stdout. REVIEWER_HOME holds `behave.json` (what each pass does wrong), `requests.jsonl` and every request it got.
// REVIEWER_PACKAGE is the folder of the package that is reviewed.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { answer } = createRequire(import.meta.url)("./reviewer-answers.cjs");
const home = process.env.REVIEWER_HOME;
const folder = process.env.REVIEWER_PACKAGE;
let prompt = "";
for await (const chunk of process.stdin.setEncoding("utf8")) prompt += chunk;
const originals = Object.fromEntries(readdirSync(folder).filter((name) => /\.(?:ts|json|md)$/.test(name) && !name.startsWith(".")).map((name) => [name, readFileSync(join(folder, name), "utf8")]));
const { request, pass, how, text } = answer(prompt, originals, JSON.parse(readFileSync(join(home, "behave.json"), "utf8")));
writeFileSync(join(home, `${pass}.txt`), prompt);
appendFileSync(join(home, "requests.jsonl"), `${JSON.stringify({ pass, how, args: process.argv.slice(2), cwd: process.cwd(), held: readdirSync("."), nonce: request.nonce })}\n`);
if (how === "refuse") { process.stderr.write("You have reached your limit.\n"); process.exit(1); }
if (how === "hang") setInterval(() => undefined, 1000);
else if (how === "slow") setTimeout(() => process.stdout.write(text), 2500);
else process.stdout.write(text);
