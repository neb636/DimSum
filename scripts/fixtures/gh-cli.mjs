// A stand-in for the GitHub CLI's `gh pr list --repo … --head=<branch> --json …`, for QA without the network.
// Answers come from GH_QA_PULLS (a JSON file mapping branch names to pull requests); each call is appended to GH_QA_CALLS.
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.GH_QA_CALLS) appendFileSync(process.env.GH_QA_CALLS, `${JSON.stringify(args)}\n`);
if (args[0] !== "pr" || args[1] !== "list") {
  process.stderr.write("unsupported in QA\n");
  process.exit(1);
}
const head = args.find((arg) => arg.startsWith("--head="))?.slice(7);
const pulls = JSON.parse(readFileSync(process.env.GH_QA_PULLS, "utf8"));
process.stdout.write(JSON.stringify(head ? pulls[head] ?? [] : []));
