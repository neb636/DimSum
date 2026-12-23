import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  BaseBranch, BaseBranches, CheckpointChange, DiffBase, ExistingWorktree, SearchMatch, SearchOptions, SearchResult, SourceControlAction, SourceControlBranchAction, SourceControlChange, SourceControlCommit,
  SourceControlCommitFile, SourceControlCommitFileContents, SourceControlHistory, SourceControlOperation, SourceControlStash, SourceControlStashAction, WorktreeDetails,
} from "../../shared/models";
import { executablePath } from "../executables";
import type { CheckoutHead, PendingChanges, ProviderStatus, SourceControlProvider } from "../source-control/source-control-provider";

const OUTPUT_LIMIT = 8 * 1024 * 1024;
const CHANGE_LIMIT = 5_000;
const SEARCH_MATCHES = 500;
const SEARCH_MS = 2_000;
// A slow or unreachable remote must not hold up starting a session.
const FETCH_MS = 10_000;
// A pull or push the person asked for and is watching; long enough for pre-push hooks, short enough that a stuck remote ends.
const NETWORK_MS = 5 * 60_000;
const COMMIT_FILE_LIMIT = 2 * 1024 * 1024;
const COMMIT_BODY_CHARS = 4_000;
const PATH_BATCH = 500;
const COMMIT_ID = /^[0-9a-f]{7,64}$/;
const LOG_FORMAT = ["%H", "%h", "%P", "%an", "%at", "%D", "%s", "%b"].join("%x1f") + "%x1e";
const GIT_ACTIONS: readonly SourceControlAction[] = ["sync", "pull", "pullRebase", "push", "fetch", "fetchPrune", "stageAll", "unstageAll", "discardAll", "undoLastCommit", "stash", "stashIncludeUntracked", "continueOperation", "abortOperation"];
// Enough to describe a change, without one large file crowding out the rest or spending the user's tokens.
const PENDING_READ_LIMIT = 4 * 1024 * 1024;
const PENDING_SUMMARY_CHARS = 16_000;
const PENDING_FILE_CHARS = 8_000;
const PENDING_TOTAL_CHARS = 48_000;
// Named in the summary, but their contents aren't sent to a model.
const SECRET_PATHSPECS = ["**/.env*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/.npmrc", "**/.netrc", "**/credentials.json", "**/id_rsa", "**/id_ed25519"].map((pattern) => `:(top,exclude,glob)${pattern}`);
const GIT_ENV = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
// Mirrors git-check-ref-format rules closely enough to reject anything git would; git re-checks below.
const BRANCH_PATTERN = /^(?!-)(?!.*(?:\.\.|\/\/|@\{|\\|\.lock(?:\/|$)|\/\.|\/$|\.$))[A-Za-z0-9._\-/]+$/;
// Files a new worktree needs that git doesn't carry, such as `.env`; read from the repository's top folder.
const WORKTREE_INCLUDE = ".worktreeinclude";
const COPY_CONCURRENCY = 16;
// Checkpoints are commits under a ref per checkout (so a worktree's own are pruned on their own), never on a branch.
const CHECKPOINT_REFS = "refs/dimsum/checkpoints";
const CHECKPOINTS_KEPT = 100;
const CHECKPOINT_FILE_LIMIT = 2 * 1024 * 1024;
const CHECKPOINT_IDENTITY = { GIT_AUTHOR_NAME: "DimSum", GIT_AUTHOR_EMAIL: "checkpoints@dimsum.invalid", GIT_COMMITTER_NAME: "DimSum", GIT_COMMITTER_EMAIL: "checkpoints@dimsum.invalid" };

function letterKind(code: string): SourceControlChange["kind"] {
  switch (code) {
    case "A": case "C": return "added";
    case "D": return "deleted";
    case "R": return "renamed";
    default: return "modified";
  }
}

/** Whether each folder of `relative` under `root` that exists is a real folder, not a symbolic link or a file. */
async function realFoldersUpTo(root: string, relative: string): Promise<boolean> {
  let folder = root;
  for (const part of relative === "." ? [] : relative.split("/")) {
    folder = path.join(folder, part);
    const entry = await lstat(folder).catch(() => undefined);
    if (!entry) return true;
    if (!entry.isDirectory()) return false;
  }
  return true;
}

/** Caps each file's section of a unified diff, then the whole. Lines inside a section always start with a diff marker. */
export function capDiff(diff: string, fileChars: number, totalChars: number): { diff: string; truncated: boolean } {
  let truncated = false;
  let result = "";
  for (const section of diff.split(/^(?=diff --git )/m)) {
    const capped = section.length > fileChars ? `${section.slice(0, fileChars)}\n[rest of this file's changes omitted]\n` : section;
    if (capped !== section) truncated = true;
    if (result.length + capped.length > totalChars) { truncated = true; break; }
    result += capped;
  }
  return { diff: result, truncated };
}

/** Parses `git status --porcelain=v2 --branch -z` output. */
export function parsePorcelainV2(output: string): ProviderStatus {
  const status: ProviderStatus = { ahead: 0, behind: 0, changes: [], truncated: false, hasRemote: false };
  const records = output.split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith("# branch.oid ")) {
      const oid = record.slice(13);
      if (oid !== "(initial)") status.head = oid;
    } else if (record.startsWith("# branch.head ")) {
      const head = record.slice(14);
      if (head !== "(detached)") status.branch = head;
    } else if (record.startsWith("# branch.upstream ")) {
      status.upstream = record.slice(18);
    } else if (record.startsWith("# branch.ab ")) {
      const [ahead, behind] = record.slice(12).split(" ");
      status.ahead = Math.abs(Number(ahead)) || 0;
      status.behind = Math.abs(Number(behind)) || 0;
    } else if (record.startsWith("1 ") || record.startsWith("2 ")) {
      const fields = record.split(" ");
      const [staged, unstaged] = fields[1];
      const ordinary = record.startsWith("1 ");
      const filePath = fields.slice(ordinary ? 8 : 9).join(" ");
      const change: SourceControlChange = { path: filePath, kind: letterKind(unstaged !== "." ? unstaged : staged), staged: staged !== ".", unstaged: unstaged !== "." };
      if (!ordinary) { change.originalPath = records[index + 1]; index += 1; }
      status.changes.push(change);
    } else if (record.startsWith("u ")) {
      status.changes.push({ path: record.split(" ").slice(10).join(" "), kind: "conflicted", staged: false, unstaged: true });
    } else if (record.startsWith("? ")) {
      status.changes.push({ path: record.slice(2), kind: "untracked", staged: false, unstaged: true });
    }
    if (status.changes.length >= CHANGE_LIMIT) { status.truncated = true; break; }
  }
  return status;
}

/** Parses `git grep -n -z` output: `path\0line\0text` per line. */
export function parseGrep(output: string, limit = SEARCH_MATCHES): SearchMatch[] {
  const matches: SearchMatch[] = [];
  for (const record of output.split("\n")) {
    if (!record) continue;
    const [file, line, ...rest] = record.split("\0");
    const number = Number(line);
    if (!file || !Number.isFinite(number)) continue;
    matches.push({ path: file, line: number, text: rest.join("\0").slice(0, 400) });
    if (matches.length >= limit) break;
  }
  return matches;
}

/** Parses `git for-each-ref` output with the format `%(refname)%00%(committerdate:unix)%00%(HEAD)`. */
export function parseBaseBranches(output: string): BaseBranch[] {
  const branches: BaseBranch[] = [];
  for (const line of output.split("\n")) {
    const [ref, updatedAt, head] = line.split("\0");
    if (!ref || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
    const local = ref.startsWith("refs/heads/");
    if (!local && !ref.startsWith("refs/remotes/")) continue;
    branches.push({ ref, name: ref.slice(local ? 11 : 13), kind: local ? "local" : "remote", updatedAt: Number(updatedAt) || 0, current: head === "*" });
  }
  return branches;
}

/** Parses `git log` output with `LOG_FORMAT`. */
export function parseLog(output: string): SourceControlCommit[] {
  const commits: SourceControlCommit[] = [];
  for (const record of output.split("\x1e")) {
    const [id, shortId, parents, author, date, refs, subject, body] = record.replace(/^\n/, "").split("\x1f");
    if (!id || subject === undefined) continue;
    commits.push({
      id, shortId, author, subject, date: Number(date) || 0, body: (body ?? "").trim().slice(0, COMMIT_BODY_CHARS),
      parents: parents ? parents.split(" ") : [],
      refs: refs ? refs.split(", ").map((ref) => ref.replace(/^HEAD -> |^tag: /, "")).filter((ref) => ref !== "HEAD") : [],
    });
  }
  return commits;
}

/** Parses `git diff-tree --name-status -z` output. Renames and copies carry two paths. */
export function parseNameStatus(output: string): SourceControlCommitFile[] {
  const files: SourceControlCommitFile[] = [];
  const fields = output.split("\0");
  for (let index = 0; index < fields.length - 1;) {
    const code = fields[index][0];
    if (code === "R" || code === "C") {
      files.push({ originalPath: fields[index + 1], path: fields[index + 2], kind: letterKind(code) });
      index += 3;
    } else {
      files.push({ path: fields[index + 1], kind: letterKind(code) });
      index += 2;
    }
  }
  return files;
}

/** Literal and relative to the repository's top, the way status reports paths. */
function pathspecs(paths: string[]): string[] {
  return paths.map((file) => {
    if (file.startsWith("/") || file.split("/").includes("..")) throw new Error("Paths must be relative to the repository.");
    return `:(top,literal)${file}`;
  });
}

/** Paths relative to the workspace folder, never leaving it. */
function relativePaths(paths: string[]): void {
  for (const file of paths) {
    if (!file || file.startsWith("/") || file.split(/[\\/]/).includes("..") || file.includes("\0")) throw new Error("Paths must be relative to the workspace.");
  }
}

function requireCommitId(id: string): void {
  if (!COMMIT_ID.test(id)) throw new Error("That is not a commit id.");
}

/** `git worktree list --porcelain -z`: NUL-separated attribute lines, each entry ended by an empty one. */
function parseWorktreeList(output: string): { path: string; branch?: string; bare: boolean; prunable: boolean; locked: boolean }[] {
  const entries: { path: string; branch?: string; bare: boolean; prunable: boolean; locked: boolean }[] = [];
  let current: (typeof entries)[number] | undefined;
  for (const line of output.split("\0")) {
    if (line.startsWith("worktree ")) entries.push(current = { path: line.slice(9), bare: false, prunable: false, locked: false });
    else if (!current) continue;
    else if (line.startsWith("branch ")) current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "bare") current.bare = true;
    else if (line === "prunable" || line.startsWith("prunable ")) current.prunable = true;
    else if (line === "locked" || line.startsWith("locked ")) current.locked = true;
  }
  return entries;
}

export function isValidBranchName(branch: string): boolean {
  return BRANCH_PATTERN.test(branch) && branch !== "@" && branch !== "HEAD";
}

export class GitSourceControlProvider implements SourceControlProvider {
  readonly id = "git";
  readonly label = "Git";
  readonly actions = GIT_ACTIONS;

  private readonly searches = new Map<string, ChildProcess>();

  constructor(private readonly executable = () => executablePath("git"), private readonly trusted: (root: string) => boolean = () => false) {}

  async detect(root: string): Promise<boolean> {
    if (!this.executable()) return false;
    return (await this.git(root, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")).trim() === "true";
  }

  async status(root: string): Promise<ProviderStatus> {
    const [status, remotes, operation] = await Promise.all([
      this.git(root, ["-c", "core.quotePath=false", "status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"]).then(parsePorcelainV2),
      this.git(root, ["remote"]).catch(() => ""),
      this.operation(root).catch(() => undefined),
    ]);
    return { ...status, hasRemote: Boolean(remotes.trim()), ...(operation ? { operation } : {}) };
  }

  async commit(root: string, message: string, options: { stagedOnly?: boolean } = {}): Promise<{ commitId: string }> {
    return this.record(root, ["commit", "--quiet", "-m", message], options.stagedOnly);
  }

  async amend(root: string, message: string, options: { stagedOnly?: boolean } = {}): Promise<{ commitId: string }> {
    return this.record(root, ["commit", "--quiet", "--amend", "-m", message], options.stagedOnly);
  }

  private async record(root: string, commit: string[], stagedOnly = false): Promise<{ commitId: string }> {
    if ((await this.status(root)).changes.some((change) => change.kind === "conflicted")) throw new Error("Resolve the conflicts before committing.");
    if (!stagedOnly) await this.git(root, ["add", "--all"]);
    await this.git(root, commit);
    return { commitId: (await this.git(root, ["rev-parse", "HEAD"])).trim() };
  }

  /** Which operation is waiting on the person, from the marker files git keeps while one runs. */
  private async operation(root: string): Promise<SourceControlOperation | undefined> {
    const markers: [string, SourceControlOperation][] = [["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["MERGE_HEAD", "merge"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]];
    const paths = (await this.git(root, ["rev-parse", ...markers.flatMap(([name]) => ["--git-path", name])])).trim().split("\n");
    const found = await Promise.all(paths.map((marker) => access(path.resolve(root, marker)).then(() => true, () => false)));
    return markers[found.indexOf(true)]?.[1];
  }

  async run(root: string, action: SourceControlAction): Promise<void> {
    switch (action) {
      case "pull": return this.pull(root, false);
      case "pullRebase": return this.pull(root, true);
      case "push": return this.push(root);
      case "sync":
        if ((await this.status(root)).upstream) await this.pull(root, false);
        return this.push(root);
      case "fetch": await this.git(root, ["fetch", "--quiet"], NETWORK_MS); return;
      case "fetchPrune": await this.git(root, ["fetch", "--quiet", "--prune"], NETWORK_MS); return;
      case "stageAll": await this.git(root, ["add", "--all"]); return;
      case "unstageAll": await this.git(root, ["reset", "--quiet"]); return;
      case "discardAll": return this.discard(root, (await this.status(root)).changes.map((change) => change.path));
      case "undoLastCommit": return this.undoLastCommit(root);
      case "stash": await this.git(root, ["stash", "push", "--quiet"]); return;
      case "stashIncludeUntracked": await this.git(root, ["stash", "push", "--quiet", "--include-untracked"]); return;
      case "continueOperation": await this.git(root, [await this.requireOperation(root), "--continue"], 0, { GIT_EDITOR: "true" }); return;
      case "abortOperation": await this.git(root, [await this.requireOperation(root), "--abort"]); return;
    }
  }

  private async requireOperation(root: string): Promise<SourceControlOperation> {
    const operation = await this.operation(root);
    if (!operation) throw new Error("Nothing is in progress.");
    return operation;
  }

  /** The person's own pull settings win; without any, diverged branches merge instead of git refusing. Not quiet, so a conflict is explained. */
  private async pull(root: string, rebase: boolean): Promise<void> {
    const configured = await this.git(root, ["config", "--get-regexp", "^pull\\.(rebase|ff)$"]).catch(() => "");
    const mode = rebase ? ["--rebase"] : configured.trim() ? [] : ["--no-rebase"];
    await this.git(root, ["pull", "--no-edit", ...mode], NETWORK_MS);
  }

  /** A branch with no upstream is published to origin, or the only remote there is. */
  private async push(root: string): Promise<void> {
    const { branch, upstream } = await this.status(root);
    if (!branch) throw new Error("Switch to a branch before pushing.");
    if (upstream) { await this.git(root, ["push", "--quiet"], NETWORK_MS); return; }
    const remotes = (await this.git(root, ["remote"])).trim().split("\n").filter(Boolean);
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    if (!remote) throw new Error("This repository has no remote to publish to.");
    await this.git(root, ["push", "--quiet", "--set-upstream", remote, `HEAD:refs/heads/${branch}`], NETWORK_MS);
  }

  /** Keeps the commit's changes staged. The first commit has no parent to go back to. */
  private async undoLastCommit(root: string): Promise<void> {
    const parent = await this.parentOf(root, "HEAD");
    await this.git(root, parent ? ["reset", "--quiet", "--soft", parent] : ["update-ref", "-d", "HEAD"]);
  }

  private async parentOf(root: string, commit: string): Promise<string> {
    return (await this.git(root, ["rev-parse", "--verify", "--quiet", `${commit}^1`]).catch(() => "")).trim();
  }

  async stage(root: string, paths: string[]): Promise<void> {
    await this.inBatches(root, ["add", "--all", "--"], pathspecs(paths));
  }

  /** A staged rename has to give back both of its paths. */
  async unstage(root: string, paths: string[]): Promise<void> {
    const { changes } = await this.status(root);
    const originals = changes.filter((change) => change.originalPath && paths.includes(change.path)).map((change) => change.originalPath as string);
    await this.inBatches(root, ["reset", "--quiet", "--"], pathspecs([...paths, ...originals]));
  }

  /** Only touches files status still reports as changed, and leaves conflicts and staged content alone. */
  async discard(root: string, paths: string[]): Promise<void> {
    const wanted = new Set(paths);
    const changes = (await this.status(root)).changes.filter((change) => wanted.has(change.path) && change.unstaged && change.kind !== "conflicted");
    await this.inBatches(root, ["restore", "--worktree", "--"], pathspecs(changes.filter((change) => change.kind !== "untracked").map((change) => change.path)));
    await this.inBatches(root, ["clean", "--force", "--quiet", "--"], pathspecs(changes.filter((change) => change.kind === "untracked").map((change) => change.path)));
  }

  private async inBatches(root: string, command: string[], specs: string[]): Promise<void> {
    for (let start = 0; start < specs.length; start += PATH_BATCH) await this.git(root, [...command, ...specs.slice(start, start + PATH_BATCH)]);
  }

  async branchAction(root: string, action: SourceControlBranchAction, target: string): Promise<void> {
    if (action === "create") {
      if (!isValidBranchName(target)) throw new Error(`"${target}" is not a valid branch name.`);
      await this.git(root, ["check-ref-format", "--branch", target]);
      await this.git(root, ["switch", "--quiet", "-c", target]);
      return;
    }
    if (!/^refs\/(heads|remotes)\/./.test(target)) throw new Error("Choose a branch.");
    await this.git(root, ["show-ref", "--verify", "--quiet", target]).catch(() => { throw new Error("That branch no longer exists."); });
    if (action === "merge") await this.git(root, ["merge", "--no-edit", target]);
    else if (action === "rebase") await this.git(root, ["rebase", target]);
    else {
      if (!target.startsWith("refs/heads/")) throw new Error("Only local branches can be deleted here.");
      await this.git(root, ["branch", "--delete", "--", target.slice(11)]);
    }
  }

  /** The upstream is included so commits waiting to be pulled show; a branch whose upstream is gone falls back to HEAD alone. */
  async history(root: string, skip: number, limit: number): Promise<SourceControlHistory> {
    const log = (revisions: string[]) => this.git(root, ["log", `--format=${LOG_FORMAT}`, `--skip=${skip}`, `--max-count=${limit + 1}`, ...revisions, "--"]);
    const commits = parseLog(await log(["HEAD", "@{upstream}"]).catch(() => log(["HEAD"])));
    return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
  }

  /** Compared with the first parent, so a merge lists what it brought in. */
  async commitFiles(root: string, id: string): Promise<SourceControlCommitFile[]> {
    requireCommitId(id);
    const parent = await this.parentOf(root, id);
    const output = await this.git(root, ["diff-tree", "-r", "-M", "--no-commit-id", "--name-status", "-z", ...(parent ? [parent, id] : ["--root", id])]);
    return parseNameStatus(output).slice(0, CHANGE_LIMIT);
  }

  async commitFile(root: string, id: string, file: string, originalPath?: string): Promise<SourceControlCommitFileContents> {
    // "index" is what is staged, compared with HEAD.
    const staged = id === "index";
    if (!staged) requireCommitId(id);
    pathspecs(originalPath ? [file, originalPath] : [file]);
    const parent = staged ? "HEAD" : await this.parentOf(root, id);
    const read = (ref: string, name: string) => this.gitLimited(root, ["cat-file", "blob", `${ref}:${name}`], {}, COMMIT_FILE_LIMIT).catch(() => null);
    const [before, after] = await Promise.all([parent ? read(parent, originalPath ?? file) : null, read(staged ? "" : id, file)]);
    const sides = [before, after];
    return {
      before: before?.output ?? null, after: after?.output ?? null,
      binary: sides.some((side) => side?.output.includes("\0")),
      truncated: sides.some((side) => side?.limited),
    };
  }

  async revert(root: string, id: string): Promise<void> {
    requireCommitId(id);
    await this.git(root, ["revert", "--no-edit", id]);
  }

  async stashes(root: string): Promise<SourceControlStash[]> {
    const output = await this.git(root, ["stash", "list", "--format=%H%x1f%ct%x1f%gs"]);
    return output.split("\n").filter(Boolean).map((line) => {
      const [id, date, message] = line.split("\x1f");
      return { id, message, date: Number(date) || 0 };
    });
  }

  /** Stashes are addressed by commit because their positions shift when another worktree stashes. */
  async stashAction(root: string, action: SourceControlStashAction, id: string): Promise<void> {
    requireCommitId(id);
    const index = (await this.stashes(root)).findIndex((stash) => stash.id === id);
    if (index < 0) throw new Error("That stash no longer exists.");
    await this.git(root, ["stash", action, "--quiet", `stash@{${index}}`]);
  }

  async createWorktree(root: string, branch: string, target: string, base?: string): Promise<{ path: string; branch: string }> {
    if (!isValidBranchName(branch)) throw new Error(`"${branch}" is not a valid branch name.`);
    await this.git(root, ["check-ref-format", "--branch", branch]);
    if (base) await this.prepareBase(root, base);
    await mkdir(path.dirname(target), { recursive: true });
    // --no-track: the session's branch is its own work, not a local copy of the branch it started from.
    await this.git(root, ["worktree", "add", "--no-track", "-b", branch, "--", target, ...(base ? [base] : [])]);
    // The worktree is made either way; a file that didn't come over shouldn't undo it.
    if (this.trusted(root)) await this.copyWorktreeIncludes(root, target).catch((error) => console.warn("Could not copy the files .worktreeinclude names into the new worktree.", String(error)));
    return { path: target, branch };
  }

  /**
   * Copies the files the repository's `.worktreeinclude` names (gitignore syntax, the convention other worktree tools
   * share) into a new worktree: only ones git ignores, so a tracked or merely untracked file never comes over. Symbolic
   * links and files the worktree already has are left alone.
   */
  private async copyWorktreeIncludes(root: string, target: string): Promise<void> {
    const top = (await this.git(root, ["rev-parse", "--show-toplevel"])).trim();
    const includeFile = path.join(top, WORKTREE_INCLUDE);
    const include = await lstat(includeFile).catch(() => undefined);
    if (!include?.isFile()) return;
    const list = async (args: string[]) => (await this.git(top, ["ls-files", "-z", "--others", ...args])).split("\0").filter(Boolean);
    const [matched, notIgnored] = await Promise.all([
      list(["--ignored", `--exclude-from=${includeFile}`]),
      list(["--exclude-standard"]),
    ]);
    const visible = new Set(notIgnored);
    const files = matched.filter((file) => !visible.has(file) && !path.isAbsolute(file) && !file.split("/").includes(".."));
    let next = 0;
    const copyNext = async (): Promise<void> => {
      while (next < files.length) {
        const file = files[next++];
        const source = path.join(top, file);
        if (!(await lstat(source).catch(() => undefined))?.isFile()) continue;
        // The worktree's branch may track a symbolic link where the main checkout has a folder; following it would
        // put the file outside the worktree.
        if (!(await realFoldersUpTo(target, path.dirname(file)))) continue;
        const destination = path.join(target, file);
        await mkdir(path.dirname(destination), { recursive: true });
        await copyFile(source, destination, fsConstants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(COPY_CONCURRENCY, files.length) }, copyNext));
  }

  /** `git worktree list`, without this checkout, bare entries, or ones whose folder is gone. */
  async worktrees(root: string): Promise<ExistingWorktree[]> {
    return Promise.all((await this.otherCheckouts(root)).map(async ({ path: folder, branch }) =>
      ({ path: folder, ...(branch ? { branch } : {}), ...(await this.worktreeCreated(folder)) })));
  }

  /**
   * When `git worktree add` made the checkout: the first entry of its HEAD reflog, which that writes. Else when its
   * administrative folder was made.
   */
  private async worktreeCreated(worktree: string): Promise<{ createdAt?: number }> {
    const gitDir = await this.git(worktree, ["rev-parse", "--absolute-git-dir"]).then((output) => output.trim(), () => undefined);
    if (!gitDir) return {};
    const reflog = await readFile(path.join(gitDir, "logs", "HEAD"), "utf8").catch(() => "");
    const seconds = Number(reflog.split("\n", 1)[0].match(/> (\d+) [+-]\d{4}/)?.[1]);
    if (seconds > 0) return { createdAt: seconds * 1000 };
    const born = (await stat(gitDir).catch(() => undefined))?.birthtimeMs;
    return born ? { createdAt: born } : {};
  }

  private async otherCheckouts(root: string): Promise<{ path: string; branch?: string; locked: boolean }[]> {
    const here = await realpath(root);
    const entries = parseWorktreeList(await this.git(root, ["worktree", "list", "--porcelain", "-z"]));
    const listed = await Promise.all(entries.map(async (entry) => {
      if (entry.bare || entry.prunable) return undefined;
      const resolved = await realpath(entry.path).catch(() => undefined);
      return resolved && resolved !== here ? entry : undefined;
    }));
    const checkouts = listed.filter((entry) => entry !== undefined);
    await this.repairLinks(root, checkouts.map((entry) => entry.path));
    return checkouts;
  }

  /**
   * A linked checkout finds its repository through the `gitdir:` line of its `.git` file. When the repository's folder
   * is moved or renamed, that line still names the old place and every git command run in the checkout fails, though
   * the repository still lists it. `git worktree repair` points such checkouts at where the repository is now.
   */
  private async repairLinks(root: string, worktrees: string[]): Promise<void> {
    const broken = (await Promise.all(worktrees.map(async (worktree) => {
      const link = await readFile(path.join(worktree, ".git"), "utf8").catch(() => undefined);
      const gitDir = link?.match(/^gitdir: (.+)$/m)?.[1]?.trim();
      if (!gitDir) return undefined;
      const exists = await access(path.resolve(worktree, gitDir)).then(() => true, () => false);
      return exists ? undefined : worktree;
    }))).filter((worktree) => worktree !== undefined);
    if (broken.length) await this.git(root, ["worktree", "repair", "--", ...broken]).catch(() => undefined);
  }

  async worktreeDetails(root: string): Promise<WorktreeDetails[]> {
    return Promise.all((await this.otherCheckouts(root)).map(async ({ path: folder, branch, locked }) =>
      ({ path: folder, ...(branch ? { branch } : {}), locked, ...(await this.worktreeActivity(folder)), ...(await this.worktreeCreated(folder)) })));
  }

  /**
   * Uncommitted changes, and when the checkout was last worked in: the newest of its HEAD reflog (written on creation,
   * every commit and every checkout there) and its changed files' modification times.
   */
  private async worktreeActivity(worktree: string): Promise<{ changes: number; lastActivityAt: number }> {
    const [{ changes }, gitDir] = await Promise.all([this.status(worktree), this.git(worktree, ["rev-parse", "--absolute-git-dir"]).then((output) => output.trim())]);
    const modified = async (file: string) => (await stat(file).catch(() => undefined))?.mtimeMs ?? 0;
    const times = await Promise.all([
      modified(path.join(gitDir, "logs", "HEAD")),
      modified(path.join(gitDir, "HEAD")),
      // Enough to tell recent work from none; a checkout with thousands of changed files is plainly not abandoned.
      ...changes.slice(0, 200).map((change) => modified(path.join(worktree, change.path))),
    ]);
    return { changes: changes.length, lastActivityAt: Math.max(...times) };
  }

  async removeWorktree(root: string, worktree: string, force: boolean): Promise<void> {
    await this.git(root, ["worktree", "remove", ...(force ? ["--force"] : []), "--", worktree]);
  }

  /**
   * The checkout's HEAD reflog starts where `git worktree add` made it, from nothing (it may log a no-op reset there
   * too); every commit, reset or checkout since adds an entry. While that first entry is still there, none points
   * anywhere else or switched branches, HEAD is still where it started and there are no files git doesn't track
   * (ignored ones included, which `git worktree remove` would delete too) or tracked files status can't see (marked
   * skip-worktree or assume-unchanged), the checkout was never used. Its branch goes
   * too, only while it still points where it started.
   */
  async removeUnusedWorktree(root: string, worktree: string): Promise<boolean> {
    const gitDir = (await this.git(worktree, ["rev-parse", "--absolute-git-dir"])).trim();
    const entries = (await readFile(path.join(gitDir, "logs", "HEAD"), "utf8").catch(() => "")).split("\n").filter(Boolean)
      .map((line) => ({ from: line.split(" ")[0], to: line.split(" ")[1], message: line.split("\t")[1] ?? "" }));
    const created = entries[0]?.to;
    // An expired creation entry leaves a later one first, which doesn't start from nothing.
    if (!created || !/^0+$/.test(entries[0].from) || entries.some((entry) => entry.to !== created || entry.message.startsWith("checkout:"))) return false;
    const [head, branch, { changes }, ignored, tracked] = await Promise.all([
      this.git(worktree, ["rev-parse", "HEAD"]).then((output) => output.trim()),
      this.git(worktree, ["symbolic-ref", "-q", "HEAD"]).then((output) => output.trim(), () => ""),
      this.status(worktree),
      this.git(worktree, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]),
      // -v tags skip-worktree files "S" and assume-unchanged ones in lowercase: edits there don't show in status.
      this.git(worktree, ["ls-files", "-v", "-z"]),
    ]);
    const hidden = tracked.split("\0").some((entry) => entry && (entry[0] === "S" || entry[0] !== entry[0].toUpperCase()));
    if (head !== created || changes.length || ignored.length || hidden) return false;
    // Without --force, git itself still refuses a checkout that has changes after all.
    await this.git(root, ["worktree", "remove", "--", worktree]);
    if (branch.startsWith("refs/heads/")) await this.git(root, ["update-ref", "-d", branch, created]).catch(() => undefined);
    return true;
  }

  /** The ref comes from the renderer, so it must name an existing branch; one on origin is first brought up to date. */
  private async prepareBase(root: string, base: string): Promise<void> {
    if (!/^refs\/(heads|remotes)\/./.test(base)) throw new Error("Choose a branch to create the worktree from.");
    const originBranch = /^refs\/remotes\/origin\/(.+)$/.exec(base)?.[1];
    if (originBranch) await this.git(root, ["fetch", "--quiet", "origin", `+refs/heads/${originBranch}:${base}`], FETCH_MS).catch(() => undefined);
    const exists = await this.git(root, ["show-ref", "--verify", "--quiet", base]).then(() => true, () => false);
    if (!exists) throw new Error(`"${base.replace(/^refs\/(heads|remotes)\//, "")}" no longer exists. Choose another branch to create from.`);
  }

  async baseBranches(root: string, refresh = false): Promise<BaseBranches> {
    if (refresh) await this.git(root, ["fetch", "--quiet", "origin"], FETCH_MS).catch(() => undefined);
    const branches = parseBaseBranches(await this.git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(committerdate:unix)%00%(HEAD)", "refs/heads", "refs/remotes"]));
    const candidates = await this.defaultBranchCandidates(root);
    const preferred = candidates.map((name) => branches.find((branch) => branch.name === name)).find(Boolean);
    return { branches, defaultRef: (preferred ?? branches.find((branch) => branch.current))?.ref };
  }

  async branches(root: string): Promise<string[]> {
    return (await this.git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]))
      .trim().split("\n").filter((branch) => branch && !branch.endsWith("/HEAD"));
  }

  async checkout(root: string, branch: string): Promise<void> {
    if (!isValidBranchName(branch)) throw new Error("Invalid branch name.");
    if ((await this.status(root)).changes.length) throw new Error("Commit your changes or open a new worktree before switching branches.");
    // Remote refs become local tracking branches; local branches switch directly.
    const local = await this.git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
    await this.git(root, local ? ["switch", "--", branch] : ["switch", "--track", "--", branch]);
  }

  /**
   * A file's text at the last commit (`head`) or where this branch left the default branch (`default`: the merge base
   * with origin's HEAD, else main, else master). Null when it didn't exist there. The ref is never taken from the renderer.
   * The path is relative to `root` (the workspace), which may be below the repository's top.
   */
  async fileAt(root: string, file: string, base: DiffBase): Promise<string | null> {
    if (!file || file.startsWith("/") || file.split("/").includes("..")) throw new Error("Paths must be relative to the workspace.");
    let ref = "HEAD";
    if (base === "default") {
      ref = "";
      for (const candidate of await this.defaultBranchCandidates(root)) {
        ref = (await this.git(root, ["merge-base", "HEAD", candidate]).catch(() => "")).trim();
        if (ref) break;
      }
      if (!/^[0-9a-f]{7,64}$/.test(ref)) throw new Error("Could not find where this branch left the default branch.");
    }
    return this.git(root, ["show", `${ref}:./${file}`]).catch(() => null);
  }

  /**
   * Stages everything into a throwaway index and object store, exactly as `commit` would stage it for real (with `stagedOnly`, only what is already staged), so
   * untracked files, renames and a repository with no commits yet all come out right and the repository stays untouched.
   */
  async pendingChanges(root: string, stagedOnly = false): Promise<PendingChanges> {
    const gitPath = async (name: string) => path.resolve(root, (await this.git(root, ["rev-parse", "--git-path", name])).trim());
    const [index, objects] = await Promise.all([gitPath("index"), gitPath("objects")]);
    const scratch = await mkdtemp(path.join(tmpdir(), "workbench-pending-"));
    try {
      const scratchIndex = path.join(scratch, "index");
      const scratchObjects = path.join(scratch, "objects");
      await mkdir(scratchObjects);
      // A repository nothing was ever added to has no index yet. The copy keeps the index's time because git compares
      // against it to know which files to re-read: a newer time hides a same-size edit made just after the last `add`.
      await cp(index, scratchIndex, { preserveTimestamps: true }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
      const env = {
        GIT_INDEX_FILE: scratchIndex,
        GIT_OBJECT_DIRECTORY: scratchObjects,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: `"${objects.replace(/["\\]/g, "\\$&")}"`,
      };
      if (!stagedOnly) await this.git(root, ["add", "--all", "--", ":(top)", ...SECRET_PATHSPECS], 120_000, env);
      const diffArgs = ["-c", "core.quotePath=false", "diff", "--cached", "-M", "--no-ext-diff", "--no-textconv", "--no-color"];
      const fullSummary = (await this.git(root, [...diffArgs, "--stat=120"], 0, env)).trim();
      const read = await this.gitLimited(root, [...diffArgs, "--", ":(top)", ...SECRET_PATHSPECS], env, PENDING_READ_LIMIT);
      const capped = capDiff(read.output, PENDING_FILE_CHARS, PENDING_TOTAL_CHARS);
      const summary = fullSummary.slice(0, PENDING_SUMMARY_CHARS);
      return { summary, diff: capped.diff, truncated: read.limited || capped.truncated || summary !== fullSummary };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  /**
   * Snapshots the checkout the way `git stash -u` would see it, into a scratch index (so what is staged stays as it
   * is): every tracked and untracked file that isn't ignored. The tree becomes a commit kept by a ref of this
   * checkout's own; the oldest ones beyond the last hundred are let go.
   */
  async checkpoint(root: string): Promise<string> {
    const index = path.resolve(root, (await this.git(root, ["rev-parse", "--git-path", "index"])).trim());
    const scratch = await mkdtemp(path.join(tmpdir(), "dimsum-checkpoint-"));
    let commit: string;
    try {
      const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
      // With the index's own times, files git already knows unchanged aren't read again (see pendingChanges).
      await cp(index, env.GIT_INDEX_FILE, { preserveTimestamps: true }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
      await this.git(root, ["add", "--all", "--", ":(top)"], 120_000, env);
      const tree = (await this.git(root, ["write-tree"], 0, env)).trim();
      commit = (await this.git(root, ["commit-tree", "--no-gpg-sign", "-m", "DimSum checkpoint", tree], 0, CHECKPOINT_IDENTITY)).trim();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    requireCommitId(commit);
    const refs = await this.checkpointRefs(root);
    await this.git(root, ["update-ref", `${refs}/${String(Date.now()).padStart(15, "0")}-${commit.slice(0, 12)}`, commit]);
    void this.pruneCheckpoints(root, refs).catch(() => undefined);
    return commit;
  }

  async checkpointChanges(root: string, from: string, to: string): Promise<CheckpointChange[]> {
    requireCommitId(from); requireCommitId(to);
    // Run in the workspace folder, `--relative` keeps to it and names paths from it.
    const diff = (format: string) => this.git(root, ["-c", "core.quotePath=false", "diff-tree", "-r", "-z", "--no-renames", format, "--relative", from, to]);
    // Line counts are worth having, but never worth losing the list of files for.
    const [output, counts] = await Promise.all([diff("--name-status"), diff("--numstat").catch(() => "")]);
    // "added<TAB>removed<TAB>path", NUL-terminated; a file that isn't text has "-" for both.
    const lines = new Map(counts.split("\0").flatMap((entry): [string, { additions: number; deletions: number }][] => {
      const [added, removed, ...name] = entry.split("\t");
      return /^\d+$/.test(added ?? "") && /^\d+$/.test(removed ?? "") && name.length ? [[name.join("\t"), { additions: Number(added), deletions: Number(removed) }]] : [];
    }));
    return parseNameStatus(output).map(({ path: file, kind }) => ({ path: file, kind: kind === "added" || kind === "deleted" ? kind : "modified", ...lines.get(file) }));
  }

  async checkpointPatch(root: string, from: string, to: string, file: string): Promise<string | null> {
    requireCommitId(from); requireCommitId(to); relativePaths([file]);
    const patch = await this.gitLimited(root, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color",
      "--relative", "--unified=8", from, to, "--", `:(literal)${file}`], {}, 32_768);
    if (patch.limited || patch.output.includes("\0") || /^Binary files /m.test(patch.output)) return null;
    return patch.output;
  }

  async checkpointSearch(root: string, id: string, term: string): Promise<string> {
    requireCommitId(id);
    const result = await this.gitLimited(root, ["grep", "--no-color", "--no-textconv", "-n", "-I", "-F", "-e", term,
      id, "--", ".", ...SECRET_PATHSPECS.map((spec) => spec.replace("glob)", "glob,icase)"))], {}, 8000, true);
    return result.output.replaceAll(id + ":", "");
  }

  async checkpointFile(root: string, id: string, file: string): Promise<string | null> {
    requireCommitId(id);
    relativePaths([file]);
    const read = await this.gitLimited(root, ["cat-file", "blob", `${id}:./${file}`], {}, CHECKPOINT_FILE_LIMIT + 1).catch(() => null);
    if (!read || read.limited || read.output.length > CHECKPOINT_FILE_LIMIT || read.output.includes("\0")) return null;
    return read.output;
  }

  async restoreCheckpoint(root: string, from: string, to: string, paths: string[], force: boolean): Promise<{ restored: string[]; conflicts: string[] }> {
    requireCommitId(from); requireCommitId(to);
    relativePaths(paths);
    if (!paths.length) return { restored: [], conflicts: [] };
    // Whether the checkout records the executable bit, as git add (and so the snapshot) does.
    const modes = await this.git(root, ["config", "--type=bool", "--get", "core.fileMode"]).then((value) => value.trim() !== "false", () => true);
    const [before, after] = await Promise.all([this.treeEntries(root, from, paths, modes), this.treeEntries(root, to, paths, modes)]);
    // A changed file or mode, or a link or folder put there since the turn (in its place or above it), is a later edit.
    const now = await this.currentEntries(root, paths, modes);
    const conflicts = paths.filter((file) => now.get(file) !== after.get(file));
    if (conflicts.length && !force) return { restored: [], conflicts };
    const restore = paths.filter((file) => before.has(file));
    const remove = paths.filter((file) => !before.has(file));
    for (const file of remove) {
      // Never through a symbolic link to somewhere else.
      if (!await realFoldersUpTo(root, path.dirname(file))) throw new Error(`${file} is behind a link, so it wasn't removed.`);
      await rm(path.join(root, file), { force: true });
    }
    if (restore.length) {
      const scratch = await mkdtemp(path.join(tmpdir(), "dimsum-restore-"));
      try {
        // A scratch index holding the snapshot writes its files without touching what is staged.
        const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
        await this.git(root, ["read-tree", from], 0, env);
        for (let at = 0; at < restore.length; at += PATH_BATCH) {
          await this.git(root, ["checkout-index", "--force", "--", ...restore.slice(at, at + PATH_BATCH)], 0, env);
        }
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
    return { restored: paths, conflicts };
  }

  /** This checkout's checkpoint refs: one folder per checkout, named by its path. */
  private async checkpointRefs(root: string): Promise<string> {
    const top = (await this.git(root, ["rev-parse", "--show-toplevel"])).trim();
    return `${CHECKPOINT_REFS}/${createHash("sha256").update(await realpath(top)).digest("hex").slice(0, 16)}`;
  }

  private async pruneCheckpoints(root: string, refs: string): Promise<void> {
    const listed = (await this.git(root, ["for-each-ref", "--format=%(refname)", `${refs}/`])).split("\n").filter(Boolean).sort();
    const old = listed.slice(0, Math.max(0, listed.length - CHECKPOINTS_KEPT));
    if (old.length) await this.gitInput(root, ["update-ref", "--stdin"], old.map((ref) => `delete ${ref}\n`).join(""));
  }

  /**
   * What each path is in a snapshot, by path relative to `root`: `file:<blob>` (`:x` added when executable and the
   * checkout tracks modes), `link:<blob of its target>` or `other` (a submodule). Paths it doesn't have are left out.
   * Compared with `currentEntries`.
   */
  private async treeEntries(root: string, id: string, paths: string[], modes: boolean): Promise<Map<string, string>> {
    const entries = new Map<string, string>();
    for (let at = 0; at < paths.length; at += PATH_BATCH) {
      const output = await this.git(root, ["ls-tree", "-r", "-z", id, "--", ...paths.slice(at, at + PATH_BATCH).map((file) => `:(literal)${file}`)]);
      for (const record of output.split("\0")) {
        const tab = record.indexOf("\t");
        if (tab < 0) continue;
        const [mode, type, object] = record.slice(0, tab).split(" ");
        entries.set(record.slice(tab + 1), type !== "blob" ? "other" : mode === "120000" ? `link:${object}` : `file:${object}${modes && mode === "100755" ? ":x" : ""}`);
      }
    }
    return entries;
  }

  /**
   * What each path is now, as `treeEntries` writes it: a file as the blob it would be stored as (with the checkout's
   * filters) and whether it is executable, a symbolic link by its target, anything else (a folder) as `other`. A path
   * whose folder is now a link elsewhere is `other` too. Missing paths are left out.
   */
  private async currentEntries(root: string, paths: string[], modes: boolean): Promise<Map<string, string>> {
    const files: string[] = [];
    const executable = new Set<string>();
    const entries = new Map<string, string>();
    for (const file of paths) {
      if (!await realFoldersUpTo(root, path.dirname(file))) { entries.set(file, "other"); continue; }
      const stat = await lstat(path.join(root, file)).catch(() => undefined);
      if (!stat) continue;
      if (stat.isFile()) {
        files.push(file);
        if (modes && stat.mode & 0o100) executable.add(file);
      }
      else if (stat.isSymbolicLink()) {
        const target = await readlink(path.join(root, file), { encoding: "buffer" });
        entries.set(file, `link:${(await this.gitInput(root, ["hash-object", "--stdin"], target)).trim()}`);
      } else entries.set(file, "other");
    }
    for (let at = 0; at < files.length; at += PATH_BATCH) {
      const batch = files.slice(at, at + PATH_BATCH);
      const output = (await this.git(root, ["hash-object", "--", ...batch])).trim().split("\n");
      batch.forEach((file, index) => entries.set(file, `file:${output[index]}${executable.has(file) ? ":x" : ""}`));
    }
    return entries;
  }

  /** What git ignores, folded to the top folder (build output, node_modules), to dim in the file tree. */
  async ignored(root: string): Promise<string[]> {
    const output = await this.git(root, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]);
    return output.split("\0").filter(Boolean).map((entry) => entry.replace(/\/$/, "")).slice(0, 5_000);
  }

  /** `git grep` over tracked and untracked files (not ignored). One search per root at a time; capped in matches and time. */
  search(root: string, query: string, options: SearchOptions): Promise<SearchResult> {
    const executable = this.executable();
    if (!executable) return Promise.reject(new Error("Git was not found on this machine."));
    this.searches.get(root)?.kill();
    // The query follows -e so it is never read as an option.
    const args = ["-c", "core.quotePath=false", "grep", "-n", "-I", "--untracked", "--no-color", "-z",
      ...(options.caseSensitive ? [] : ["-i"]), options.regex ? "-E" : "-F", "-e", query, "--", options.directory ? `:(literal)${options.directory}` : "."];
    return new Promise((resolve, reject) => {
      let output = "";
      let limited = false;
      const child = execFile(executable, this.inspectionArgs(root, args), { cwd: root, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...GIT_ENV } }, (error) => {
        clearTimeout(timer);
        if (this.searches.get(root) === child) this.searches.delete(root);
        const matches = parseGrep(output);
        // Exit 1 = no matches; a kill = the time or match limit (or a newer search).
        if (error && (error as { code?: unknown }).code !== 1 && !child.killed) {
          reject(new Error(String(error.message).split("\n").at(-1) || "Search failed"));
          return;
        }
        resolve({ matches, limited: limited || matches.length >= SEARCH_MATCHES });
      });
      this.searches.set(root, child);
      const timer = setTimeout(() => { limited = true; child.kill(); }, SEARCH_MS);
      child.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if ((output.match(/\n/g)?.length ?? 0) >= SEARCH_MATCHES) { limited = true; child.kill(); }
      });
    });
  }

  /** The main checkout's folder, from the common git dir every worktree shares (a bare repository's is the dir itself). */
  async repository(root: string): Promise<string> {
    const common = await realpath(path.resolve(root, (await this.git(root, ["rev-parse", "--git-common-dir"])).trim()));
    return path.basename(common) === ".git" ? path.dirname(common) : common;
  }

  async head(root: string): Promise<CheckoutHead> {
    const [branch, commit] = await Promise.all([
      this.git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then((output) => output.trim(), () => ""),
      this.git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((output) => output.trim(), () => ""),
    ]);
    const head: CheckoutHead = {};
    if (branch) head.branch = branch;
    if (COMMIT_ID.test(commit)) head.commit = commit;
    if (branch) {
      // The remote and the name there, which can differ from the local branch's.
      const [remote, merge] = (await this.git(root, ["for-each-ref", "--format=%(upstream:remotename)%00%(upstream)", `refs/heads/${branch}`]).catch(() => "")).trim().split("\0");
      const prefix = `refs/remotes/${remote}/`;
      if (remote && merge?.startsWith(prefix)) head.upstream = { remote, branch: merge.slice(prefix.length) };
    }
    // Only a candidate that exists counts; the base picker's fallback to the current branch says nothing about it.
    for (const candidate of await this.defaultBranchCandidates(root)) {
      const ref = candidate.includes("/") ? `refs/remotes/${candidate}` : `refs/heads/${candidate}`;
      if (await this.git(root, ["show-ref", "--verify", "--quiet", ref]).then(() => true, () => false)) {
        head.defaultBranch = candidate.includes("/") ? candidate.slice(candidate.indexOf("/") + 1) : candidate;
        break;
      }
    }
    return head;
  }

  async remotes(root: string): Promise<{ name: string; url: string }[]> {
    const remotes: { name: string; url: string }[] = [];
    for (const line of (await this.git(root, ["remote", "-v"])).split("\n")) {
      const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
      if (match) remotes.push({ name: match[1], url: match[2] });
    }
    return remotes;
  }

  async isAncestor(root: string, ancestor: string, descendant: string): Promise<boolean> {
    if (!COMMIT_ID.test(ancestor) || !COMMIT_ID.test(descendant)) return false;
    return this.git(root, ["merge-base", "--is-ancestor", ancestor, descendant]).then(() => true, () => false);
  }

  /** origin's default branch when the remote says, then the usual names. */
  private async defaultBranchCandidates(root: string): Promise<string[]> {
    const remoteHead = (await this.git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")).trim();
    return [...new Set([remoteHead, "origin/main", "main", "origin/master", "master"].filter(Boolean))];
  }

  private inspectionArgs(root: string, args: string[]): string[] {
    return this.trusted(root) ? args : ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`, ...args];
  }

  private git(cwd: string, args: string[], timeout = 120_000, env: NodeJS.ProcessEnv = {}): Promise<string> {
    const executable = this.executable();
    if (!executable) return Promise.reject(new Error("Git was not found on this machine."));
    return new Promise((resolve, reject) => {
      execFile(executable, this.inspectionArgs(cwd, args), { cwd, timeout, maxBuffer: OUTPUT_LIMIT, env: { ...process.env, ...GIT_ENV, ...env } }, (error, stdout, stderr) => {
        // A conflict is reported on stdout, so a failure with nothing on stderr says why from there.
        if (error) reject(new Error(error.killed && timeout ? "Git took too long and was stopped." : String(stderr || stdout.slice(-2000) || error.message).trim()));
        else resolve(stdout);
      });
    });
  }

  /** `git` with `input` on its stdin. */
  private gitInput(cwd: string, args: string[], input: string | Buffer): Promise<string> {
    const executable = this.executable();
    if (!executable) return Promise.reject(new Error("Git was not found on this machine."));
    return new Promise((resolve, reject) => {
      const child = execFile(executable, this.inspectionArgs(cwd, args), { cwd, timeout: 60_000, maxBuffer: OUTPUT_LIMIT, env: { ...process.env, ...GIT_ENV } }, (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || error.message).trim()));
        else resolve(stdout);
      });
      child.stdin?.end(input);
    });
  }

  /** For output that can be any size: keeps the first `limit` bytes and stops git, where `git` would fail. */
  private gitLimited(cwd: string, args: string[], env: NodeJS.ProcessEnv, limit: number, allowNoMatch = false): Promise<{ output: string; limited: boolean }> {
    const executable = this.executable();
    if (!executable) return Promise.reject(new Error("Git was not found on this machine."));
    return new Promise((resolve, reject) => {
      const child = spawn(executable, this.inspectionArgs(cwd, args), { cwd, env: { ...process.env, ...GIT_ENV, ...env }, stdio: ["ignore", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let limited = false;
      let stderr = "";
      child.on("error", reject);
      child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-4096); });
      child.stdout.on("data", (chunk: Buffer) => {
        if (limited) return;
        chunks.push(chunk);
        bytes += chunk.length;
        if (bytes >= limit) { limited = true; child.kill(); }
      });
      child.on("close", (code) => {
        if (code !== 0 && !limited && !(allowNoMatch && code === 1)) reject(new Error(stderr.trim() || `git exited with code ${code}`));
        else resolve({ output: Buffer.concat(chunks).subarray(0, limit).toString("utf8"), limited });
      });
    });
  }
}
