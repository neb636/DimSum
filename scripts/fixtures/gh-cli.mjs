// A stand-in for the GitHub CLI's `gh api repos/<owner>/<repo>/pulls?head=<owner>:<branch>&state=all…`, for QA without
// the network. Answers come from GH_QA_PULLS (a JSON file mapping branch names to pull requests in the shape below);
// each call is appended to GH_QA_CALLS.
import { appendFileSync, readFileSync } from "node:fs";
import { URLSearchParams } from "node:url";

const args = process.argv.slice(2);
if (process.env.GH_QA_CALLS) appendFileSync(process.env.GH_QA_CALLS, `${JSON.stringify(args)}\n`);
const path = args.find((arg) => arg.startsWith("repos/"));
if (args[0] !== "api" || !path?.includes("/pulls?")) {
  process.stderr.write("unsupported in QA\n");
  process.exit(1);
}
const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
const [owner, branch] = (query.get("head") ?? "").split(/:(.*)/s);
const pulls = JSON.parse(readFileSync(process.env.GH_QA_PULLS, "utf8"))[branch] ?? [];
// As GitHub does: only the named owner's branch, then at most per_page of them.
process.stdout.write(JSON.stringify(pulls.filter((pull) => pull.owner === owner).slice(0, Number(query.get("per_page") ?? 30)).map((pull) => ({
  number: pull.number, title: pull.title, state: pull.state === "OPEN" ? "open" : "closed", draft: pull.draft ?? false,
  merged_at: pull.state === "MERGED" ? "2026-12-01T00:00:00Z" : null, html_url: pull.url,
  head: { sha: pull.headRefOid, user: { login: pull.owner }, repo: { owner: { login: pull.owner } } },
}))));
