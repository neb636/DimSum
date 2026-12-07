import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { CodeReview } from "../../shared/models";
import { executablePath } from "../executables";
import { ReviewUnavailable, type ReviewCandidate, type ReviewProvider, type ReviewRepository } from "../review/review-service";

const GH_MS = 15_000;
const OUTPUT_LIMIT = 1024 * 1024;
const LIMIT = 10;
// gh never asks anything, updates itself, or colours its output here.
const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_SPINNER_DISABLED: "1", NO_COLOR: "1" };
const MINUTE = 60_000;
const HOSTS_MS = MINUTE;

/** The fields used from the REST API's pull request list. */
interface GhPullRequest {
  number?: unknown;
  title?: unknown;
  state?: unknown;
  draft?: unknown;
  merged_at?: unknown;
  html_url?: unknown;
  head?: { sha?: unknown; user?: { login?: unknown } | null; repo?: { owner?: { login?: unknown } | null } | null } | null;
}

/** `owner/name` from a remote's address: an https or ssh URL, or scp-like `git@host:owner/name.git`. */
export function parseRemote(url: string): ReviewRepository | undefined {
  let host: string;
  let pathname: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(url);
  if (!url.includes("://") && scp) {
    [, host, pathname] = scp;
  } else {
    try {
      const parsed = new URL(url);
      if (!["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) return undefined;
      host = parsed.hostname;
      pathname = parsed.pathname;
    } catch { return undefined; }
  }
  const parts = pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "").split("/");
  if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part))) return undefined;
  host = host.toLowerCase();
  if (host === "ssh.github.com" || host === "www.github.com") host = "github.com";
  return { host, owner: parts[0], name: parts[1] };
}

/** github.com, and any GitHub Enterprise host gh is signed in to. */
let hosts: { at: number; value: Set<string> } | undefined;
function knownHosts(): Set<string> {
  if (hosts && Date.now() - hosts.at < HOSTS_MS) return hosts.value;
  const value = new Set(["github.com"]);
  const configDir = process.env.GH_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "gh");
  try {
    // hosts.yml's top-level keys are the host names.
    for (const match of readFileSync(path.join(configDir, "hosts.yml"), "utf8").matchAll(/^([A-Za-z0-9.-]+):\s*$/gm)) value.add(match[1].toLowerCase());
  } catch { /* gh isn't set up for any other host. */ }
  if (process.env.GH_HOST) value.add(process.env.GH_HOST.toLowerCase());
  hosts = { at: Date.now(), value };
  return value;
}

function state(pull: GhPullRequest): CodeReview["state"] | undefined {
  if (pull.state === "open") return pull.draft === true ? "draft" : "open";
  if (pull.state === "closed") return typeof pull.merged_at === "string" ? "merged" : "closed";
  return undefined;
}

/** Why gh failed, and when to try again: soon for a network problem, later for a limit or missing sign-in. */
function unavailable(message: string): ReviewUnavailable {
  const now = Date.now();
  if (/rate limit|HTTP 429|abuse detection/i.test(message)) return new ReviewUnavailable("GitHub is rate-limiting requests.", now + 15 * MINUTE);
  if (/auth login|not logged in|authentication|HTTP 401|bad credentials/i.test(message)) return new ReviewUnavailable("The GitHub CLI isn't signed in.", now + 10 * MINUTE);
  if (/could not resolve to a repository|HTTP 404/i.test(message)) return new ReviewUnavailable("GitHub doesn't know this repository.", now + 30 * MINUTE, "repository");
  return new ReviewUnavailable(message.slice(0, 500) || "The GitHub CLI failed.", now + 2 * MINUTE);
}

/** GitHub pull requests, through the person's own GitHub CLI (`gh`) and its sign-in. */
export class GitHubReviewProvider implements ReviewProvider {
  readonly id = "github";
  readonly label = "GitHub";

  constructor(private readonly executable = () => executablePath("gh")) {}

  repository(url: string): ReviewRepository | undefined {
    const repository = parseRemote(url);
    return repository && knownHosts().has(repository.host) ? repository : undefined;
  }

  async forBranch(repository: ReviewRepository, branch: string, headOwner: string): Promise<ReviewCandidate[]> {
    // The REST list filters by `owner:branch` before limiting, unlike `gh pr list --head`, which matches any owner.
    const query = new URLSearchParams({ head: `${headOwner}:${branch}`, state: "all", per_page: String(LIMIT) });
    const output = await this.gh(["api", "--method", "GET", "--hostname", repository.host, `repos/${repository.owner}/${repository.name}/pulls?${query}`]);
    let pulls: unknown;
    try { pulls = JSON.parse(output); } catch { throw unavailable("The GitHub CLI's answer wasn't understood."); }
    if (!Array.isArray(pulls)) return [];
    const candidates: ReviewCandidate[] = [];
    for (const pull of pulls as GhPullRequest[]) {
      const review = state(pull);
      if (!review || typeof pull.number !== "number" || typeof pull.title !== "string" || typeof pull.html_url !== "string" || !pull.html_url.startsWith("https://")) continue;
      // A deleted fork has no repository; its pull request is then nobody's checkout.
      const owner = pull.head?.repo?.owner?.login;
      candidates.push({
        provider: this.id, number: pull.number, title: pull.title.slice(0, 1000), state: review, url: pull.html_url,
        ...(typeof owner === "string" ? { headOwner: owner } : {}),
        ...(typeof pull.head?.sha === "string" ? { headCommit: pull.head.sha } : {}),
      });
    }
    return candidates;
  }

  /** Runs outside every workspace, naming the repository with `--repo`, so nothing in a checkout's git config runs. */
  private gh(args: string[]): Promise<string> {
    const executable = this.executable();
    if (!executable) return Promise.reject(new ReviewUnavailable("The GitHub CLI (gh) isn't installed.", Date.now() + 10 * MINUTE));
    return new Promise((resolve, reject) => {
      execFile(executable, args, { cwd: tmpdir(), timeout: GH_MS, maxBuffer: OUTPUT_LIMIT, env: { ...process.env, ...GH_ENV } }, (error, stdout, stderr) => {
        if (error) reject(unavailable(error.killed ? "The GitHub CLI took too long." : String(stderr || error.message).trim()));
        else resolve(stdout);
      });
    });
  }
}
