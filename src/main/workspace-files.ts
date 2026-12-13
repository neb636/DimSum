import { RegexSearch } from "./search-worker";
import { createHash } from "node:crypto";
import { promises as fs, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import type { FileBytes, FileContent, FileEntry, FileStat, FileWriteResult } from "../shared/models";
import { legacyWorktreeContainer, realOrResolved, worktreeContainer } from "./worktree-location";

const HIDDEN = new Set([".git", ".DS_Store"]);
const SKIP_WHEN_SEARCHING = new Set([".git", "node_modules"]);
const READ_LIMIT = 2 * 1024 * 1024;
const LIST_LIMIT = 5_000;
const WALK_LIMIT = 50_000;
const INDEX_TTL = 10_000;
const WRITE_LIMIT = 2 * 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
/** Whole files read or written as bytes (an extension's models, sounds, exported pictures). */
export const BYTES_LIMIT = 25 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon" };
// Build output and dependencies change by the thousand during installs and builds; nothing shows them live. Inside
// .git only what changes the status or branch: other worktrees' activity lands in .git/worktrees and objects.
const QUIET_FOLDERS = new Set(["node_modules", "dist", "dist-electron", "release", "test-results", "playwright-report", ".vite", ".cache"]);
const GIT_SIGNALS = /^\.git\/(HEAD|index|packed-refs|MERGE_HEAD|refs\/.*)$/;

/** The picture type for a file name, or undefined for anything that isn't a picture. */
export function imageType(file: string): string | undefined {
  return IMAGE_TYPES[file.slice(file.lastIndexOf(".") + 1).toLowerCase()];
}

export function contentHash(bytes: Buffer): string {
  return createHash("sha1").update(bytes).digest("hex");
}

/** True for a changed path (relative, portable) that the file and source-control views care about. */
export function isWatchedChange(changed: string): boolean {
  if (!changed) return true;
  if (changed.split("/").some((part) => part.startsWith(".workbench-transfer-"))) return false;
  if (changed === ".DS_Store" || changed.endsWith("/.DS_Store")) return false;
  if (changed === ".git" || changed.startsWith(".git/")) return GIT_SIGNALS.test(changed);
  return !changed.split("/").some((segment) => QUIET_FOLDERS.has(segment));
}

export function isInside(target: string, base: string): boolean {
  const relative = path.relative(base, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function toPortable(relative: string): string {
  return relative.split(path.sep).join("/");
}

/**
 * The directories the renderer may read from: workspace paths, each worktree by its exact path once it is created or
 * opened, and anything in an older `<workspace>-worktrees/` folder. Every file or source-control request names one of
 * these roots.
 */
export class WorkspaceRoots {
  private roots = new Set<string>();
  /**
   * Single files opened from outside every workspace (Finder, the dock, File ▸ Open File…). Each grants that one file,
   * never its folder: it is read, saved and watched as `<its folder>` + `<its name>`, and nothing else there.
   */
  private readonly files = new Set<string>();

  /** Grants only grow while the app runs: a file opened before the saved state loads stays granted after it does. */
  grantFiles(absolutes: string[]): void {
    for (const absolute of absolutes) this.files.add(path.resolve(absolute));
  }

  /** Every workspace folder open now. */
  list(): string[] {
    return [...this.roots];
  }

  /** True when `relative` names a granted file directly inside `root`. */
  isGrantedFile(root: string, relative: string): boolean {
    if (!root || path.isAbsolute(relative) || relative.includes("/") || relative.includes(path.sep)) return false;
    return this.files.has(path.resolve(root, relative));
  }

  /** True when some granted file lives directly in `root` (so that one file in it may be watched). */
  holdsGrantedFile(root: string): boolean {
    if (!root) return false;
    const folder = path.resolve(root);
    return [...this.files].some((file) => path.dirname(file) === folder);
  }

  /** Each worktree's repository folder, by the worktree's folder. */
  private parents = new Map<string, string>();

  /** The workspace folders, each with its repository's folder when it is a worktree of another workspace. */
  replace(entries: { path: string; parentPath?: string }[]): void {
    this.roots = new Set(entries.map((item) => path.resolve(item.path)));
    this.parents = new Map(entries.flatMap((item) => item.parentPath ? [[path.resolve(item.path), path.resolve(item.parentPath)] as const] : []));
  }

  /**
   * Where a workspace's personal (never committed) settings live: a worktree shares its repository's, since a fresh
   * checkout has none of its own. Any other root keeps its own.
   */
  personalRoot(root: string): string {
    const parent = this.parents.get(path.resolve(root));
    return parent && this.roots.has(parent) ? parent : root;
  }

  /**
   * The repository a folder is a worktree of when it sits in that repository's worktree folder (`~/dimsum/worktrees/…`,
   * or the older `<workspace>-worktrees/`), so its personal layer is known before anything reads it.
   */
  repositoryOf(folder: string): string | undefined {
    const container = path.dirname(path.resolve(folder));
    const real = path.dirname(realOrResolved(folder));
    const repository = [...this.roots].find((root) => legacyWorktreeContainer(root) === container || worktreeContainer(realOrResolved(root)) === real);
    return repository ? this.parents.get(repository) ?? repository : undefined;
  }

  /** `parentPath`: the repository folder when `root` is one of its worktrees. */
  add(root: string, parentPath?: string): void {
    this.roots.add(path.resolve(root));
    if (parentPath) this.parents.set(path.resolve(root), path.resolve(parentPath));
  }

  isAllowed(root: string): boolean {
    const requested = path.resolve(root);
    return [...this.roots].some((allowed) => requested === allowed || isInside(requested, legacyWorktreeContainer(allowed)));
  }

  async directory(requested: string): Promise<string> {
    const absolute = await fs.realpath(path.resolve(requested));
    for (const root of this.roots) {
      const base = await fs.realpath(root).catch(() => undefined);
      if (!base) continue;
      if (absolute === base || isInside(absolute, base)) return absolute;
      const container = await fs.realpath(legacyWorktreeContainer(root)).catch(() => undefined);
      if (container && isInside(absolute, container)) return absolute;
    }
    throw new Error("Terminal folder is outside a workspace.");
  }

  /** The innermost workspace root holding `folder` (a real path), named as the windows name it; undefined outside them all. */
  async rootOf(folder: string): Promise<string | undefined> {
    let best: { root: string; base: string } | undefined;
    for (const root of this.roots) {
      const base = await fs.realpath(root).catch(() => undefined);
      if (!base || (folder !== base && !isInside(folder, base))) continue;
      if (!best || base.length > best.base.length) best = { root, base };
    }
    return best?.root;
  }

  async resolve(root: string): Promise<string> {
    if (!this.isAllowed(root)) throw new Error("That folder is not part of a workspace.");
    return fs.realpath(path.resolve(root));
  }
}

export async function resolveInside(base: string, relative: string): Promise<string> {
  if (path.isAbsolute(relative)) throw new Error("Paths must be relative to the workspace.");
  const target = await fs.realpath(path.resolve(base, relative || "."));
  if (target !== base && !isInside(target, base)) throw new Error("Path is outside the workspace.");
  return target;
}

export function isGitPath(base: string, absolute: string): boolean {
  return toPortable(path.relative(base, absolute)).split("/")[0] === ".git";
}

/** A path that may not exist yet (a new file, a rename target): its folder must exist inside the base. */
export async function resolveNew(base: string, relative: string): Promise<string> {
  if (path.isAbsolute(relative)) throw new Error("Paths must be relative to the workspace.");
  const target = path.resolve(base, relative);
  const name = path.basename(target);
  if (!name || name === "." || name === ".." || name === ".git" || name.includes("\0")) throw new Error("That name can't be used.");
  const parent = await fs.realpath(path.dirname(target));
  if (parent !== base && !isInside(parent, base)) throw new Error("Path is outside the workspace.");
  const resolved = path.join(parent, name);
  if (isGitPath(base, resolved)) throw new Error("The workbench never changes .git.");
  return resolved;
}

/** An existing entry itself (a symlink stays the link, not its target): its folder must be inside the base. */
export async function resolveEntry(base: string, relative: string): Promise<string> {
  if (path.isAbsolute(relative)) throw new Error("Paths must be relative to the workspace.");
  const target = path.resolve(base, relative || ".");
  if (target === base) return base;
  const parent = await fs.realpath(path.dirname(target));
  if (parent !== base && !isInside(parent, base)) throw new Error("Path is outside the workspace.");
  const entry = path.join(parent, path.basename(target));
  await fs.lstat(entry);
  return entry;
}

/** The version on disk of a file too large or binary for `read`, for a conflict answer: its hash and size, no text. */
async function diskVersion(base: string, file: string): Promise<FileContent> {
  const bytes = await fs.readFile(file);
  return { path: toPortable(path.relative(base, file)), content: "", size: bytes.length, truncated: bytes.length > 0, binary: true, hash: contentHash(bytes) };
}

interface Watch {
  watcher: FSWatcher;
  listeners: Set<(paths: string[]) => void>;
  pending: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

export class WorkspaceFiles {
  private readonly indexes = new Map<string, { files: string[]; at: number }>();
  private readonly watches = new Map<string, Watch>();

  private readonly saving = new Map<string, Promise<FileWriteResult>>();

  /** `trashItem` moves a path to the system trash (Electron's shell.trashItem); tests pass their own. */
  constructor(
    private readonly roots: WorkspaceRoots,
    private readonly trashItem: (absolute: string) => Promise<void> = async () => { throw new Error("Trash is not available."); },
  ) {}

  async list(root: string, relative: string): Promise<FileEntry[]> {
    const base = await this.roots.resolve(root);
    const directory = await resolveInside(base, relative);
    const entries = (await fs.readdir(directory, { withFileTypes: true })).filter((entry) => !HIDDEN.has(entry.name) && !entry.name.startsWith(".workbench-transfer-")).slice(0, LIST_LIMIT);
    const listed = await Promise.all(entries.map(async (entry): Promise<FileEntry | undefined> => {
      const absolute = path.join(directory, entry.name);
      try {
        if (entry.isSymbolicLink()) await resolveInside(base, path.relative(base, absolute));
        const stats = await fs.stat(absolute);
        if (!stats.isFile() && !stats.isDirectory()) return undefined;
        return { name: entry.name, path: toPortable(path.relative(base, absolute)), kind: stats.isDirectory() ? "directory" : "file", size: stats.isFile() ? stats.size : 0 };
      } catch { return undefined; }
    }));
    return listed.filter((entry): entry is FileEntry => Boolean(entry)).sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.kind === "directory" ? -1 : 1);
  }

  /**
   * The folder a single-file request resolves against: a workspace root, or the folder of a file the person opened from
   * outside every workspace (granted one file at a time, so a sibling is refused).
   */
  private async fileBase(root: string, relative: string): Promise<string> {
    if (!this.roots.isAllowed(root) && this.roots.isGrantedFile(root, relative)) {
      // The grant is for that exact file: if it has since become a symlink (to a sibling, say), it no longer is.
      const granted = path.resolve(root, relative);
      const actual = await fs.realpath(granted).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return granted; throw error; });
      if (actual !== granted) throw new Error("That file is no longer the one that was opened.");
      return fs.realpath(path.resolve(root));
    }
    return this.roots.resolve(root);
  }

  async read(root: string, relative: string): Promise<FileContent> {
    const base = await this.fileBase(root, relative);
    const file = await resolveInside(base, relative);
    const stats = await fs.stat(file);
    if (!stats.isFile()) throw new Error("Only files can be opened.");
    const handle = await fs.open(file, "r");
    try {
      const buffer = Buffer.alloc(Math.min(stats.size, READ_LIMIT));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const bytes = buffer.subarray(0, bytesRead);
      const binary = bytes.subarray(0, 8000).includes(0);
      return { path: toPortable(path.relative(base, file)), content: binary ? "" : bytes.toString("utf8"), size: stats.size, truncated: stats.size > bytesRead, binary, hash: contentHash(bytes) };
    } finally { await handle.close(); }
  }

  /**
   * Saves text inside the root, only over the version that was opened (`expectedHash`; null for a file that must not
   * exist yet). When the file changed on disk since, nothing is written and the disk version comes back instead.
   */
  async write(root: string, relative: string, content: string, expectedHash: string | null): Promise<FileWriteResult> {
    // One save per file at a time: a second save waits, then finds the hash moved on and returns a conflict.
    const key = `${root}\0${relative}`;
    const previous = this.saving.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.writeNow(root, relative, Buffer.from(content, "utf8"), expectedHash, "text"));
    this.saving.set(key, next);
    try { return await next; } finally { if (this.saving.get(key) === next) this.saving.delete(key); }
  }

  /** Saves any bytes over the version with `expectedHash`, like `write`, for files up to 25 MB. */
  async writeBytes(root: string, relative: string, bytes: Uint8Array, expectedHash: string | null): Promise<FileWriteResult> {
    const key = `${root}\0${relative}`;
    const previous = this.saving.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.writeNow(root, relative, Buffer.from(bytes), expectedHash, "bytes"));
    this.saving.set(key, next);
    try { return await next; } finally { if (this.saving.get(key) === next) this.saving.delete(key); }
  }

  private async writeNow(root: string, relative: string, bytes: Buffer, expectedHash: string | null, kind: "text" | "bytes"): Promise<FileWriteResult> {
    const base = await this.fileBase(root, relative);
    const limit = kind === "text" ? WRITE_LIMIT : BYTES_LIMIT;
    const tooLarge = kind === "text" ? "Files over 2 MB can't be saved here." : "Files over 25 MB can't be saved here.";
    if (bytes.length > limit) throw new Error(tooLarge);
    if (kind === "text" && bytes.subarray(0, 8000).includes(0)) throw new Error("Only text files can be saved here.");
    let file: string;
    try { file = await resolveInside(base, relative); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      file = await resolveNew(base, relative);
    }
    if (isGitPath(base, file)) throw new Error("The workbench never changes .git.");
    const current = await fs.stat(file).then((stats) => stats, () => undefined);
    if (current && !current.isFile()) throw new Error("Only files can be saved.");
    if (current && current.size > limit) throw new Error(tooLarge);
    const disk = current ? await fs.readFile(file) : undefined;
    const onDisk = async () => kind === "text" ? this.read(root, relative) : diskVersion(base, file);
    if (disk ? contentHash(disk) !== expectedHash : expectedHash !== null) {
      return { ok: false, disk: disk ? await onDisk() : null };
    }
    if (kind === "text" && disk?.subarray(0, 8000).includes(0)) throw new Error("Only text files can be saved here.");
    // Write beside it, then rename: a crash never leaves half a file, and the mode stays.
    const temporary = `${file}.workbench-${process.pid}-${Date.now()}`;
    await fs.writeFile(temporary, bytes, current ? { mode: current.mode } : {});
    // Check again right before replacing it: an agent may have written while the new version was being written.
    const now = await fs.readFile(file).then((value) => contentHash(value), () => null);
    if (now !== (disk ? contentHash(disk) : null)) {
      await fs.rm(temporary, { force: true });
      return { ok: false, disk: now === null ? null : await onDisk() };
    }
    await fs.rename(temporary, file).catch(async (error: unknown) => { await fs.rm(temporary, { force: true }); throw error; });
    this.indexes.delete(base);
    return { ok: true, hash: contentHash(bytes) };
  }

  /** A whole file inside the root as bytes, with the hash a later `writeBytes` checks against. */
  async readBytes(root: string, relative: string): Promise<FileBytes> {
    const base = await this.fileBase(root, relative);
    const file = await resolveInside(base, relative);
    const stats = await fs.stat(file);
    if (!stats.isFile()) throw new Error("Only files can be opened.");
    if (stats.size > BYTES_LIMIT) throw new Error("Files over 25 MB can't be read here.");
    const bytes = await fs.readFile(file);
    return { path: toPortable(path.relative(base, file)), bytes: new Uint8Array(bytes), hash: contentHash(bytes) };
  }

  /**
   * What is at a path inside the root, or null when nothing is. Files up to 25 MB carry the hash `write` and
   * `writeBytes` check against; larger ones only their size and time.
   */
  async stat(root: string, relative: string): Promise<FileStat | null> {
    const base = await this.fileBase(root, relative);
    let file: string;
    try { file = await resolveInside(base, relative); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    const stats = await fs.stat(file);
    const kind = stats.isDirectory() ? "directory" : stats.isFile() ? "file" : undefined;
    if (!kind) return null;
    const hash = kind === "file" && stats.size <= BYTES_LIMIT ? contentHash(await fs.readFile(file)) : undefined;
    return { path: toPortable(path.relative(base, file)), kind, size: kind === "file" ? stats.size : 0, modified: stats.mtimeMs, ...(hash ? { hash } : {}) };
  }

  /** Creates a folder inside the root, with any missing folders above it. A folder that is already there is fine. */
  async mkdir(root: string, relative: string): Promise<void> {
    const base = await this.roots.resolve(root);
    const parts = toPortable(relative).split("/").filter((part) => part && part !== ".");
    if (!parts.length) throw new Error("Name the folder to create.");
    let current = "";
    // A folder that is there already, or that another call made meanwhile, is fine if it is a folder inside the root.
    const keep = async (folder: string) => {
      if (!(await fs.stat(path.join(base, folder))).isDirectory()) throw new Error(`${folder} is a file, not a folder.`);
      // Resolving it checks that a symlinked folder still leads somewhere inside the root.
      await resolveInside(base, folder);
    };
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (await fs.stat(path.join(base, current)).then(() => true, () => false)) { await keep(current); continue; }
      try { await fs.mkdir(await resolveNew(base, current)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        await keep(current);
      }
    }
    this.indexes.delete(base);
  }

  /** A picture inside the root as a data URL. */
  async image(root: string, relative: string): Promise<string> {
    const base = await this.fileBase(root, relative);
    const file = await resolveInside(base, relative);
    const type = imageType(file);
    if (!type) throw new Error("That file isn't a picture.");
    const stats = await fs.stat(file);
    if (!stats.isFile()) throw new Error("Only files can be opened.");
    if (stats.size > IMAGE_LIMIT) throw new Error("Pictures over 8 MB aren't shown.");
    return `data:${type};base64,${(await fs.readFile(file)).toString("base64")}`;
  }

  /** The paths in the list that are files inside the root. */
  async exists(root: string, paths: string[]): Promise<string[]> {
    const base = await this.roots.resolve(root);
    const found = await Promise.all(paths.map(async (relative) => {
      try { return (await fs.stat(await resolveInside(base, relative))).isFile() ? relative : undefined; } catch { return undefined; }
    }));
    return found.filter((item): item is string => Boolean(item));
  }

  async create(root: string, relative: string, kind: "file" | "directory"): Promise<void> {
    const base = await this.roots.resolve(root);
    const target = await resolveNew(base, relative);
    if (kind === "directory") await fs.mkdir(target);
    else await fs.writeFile(target, "", { flag: "wx" });
    this.indexes.delete(base);
  }

  async rename(root: string, from: string, to: string): Promise<void> {
    const base = await this.roots.resolve(root);
    const source = await resolveEntry(base, from);
    if (source === base) throw new Error("The workspace itself can't be renamed.");
    if (isGitPath(base, source)) throw new Error("The workbench never changes .git.");
    const target = await resolveNew(base, to);
    if (await fs.lstat(target).then(() => true, () => false)) throw new Error(`${to} already exists.`);
    await fs.rename(source, target);
    this.indexes.delete(base);
  }

  async trash(root: string, relative: string): Promise<void> {
    const base = await this.roots.resolve(root);
    const target = await resolveEntry(base, relative);
    if (target === base) throw new Error("The workspace itself can't be moved to the trash.");
    if (isGitPath(base, target)) throw new Error("The workbench never changes .git.");
    await this.trashItem(target);
    this.indexes.delete(base);
  }

  /** A validated display path, including a deleted entry whose ancestor still exists. */
  async absolutePath(root: string, relative: string): Promise<string> {
    const base = await this.fileBase(root, relative);
    if (path.isAbsolute(relative)) throw new Error("Paths must be relative to the workspace.");
    const target = path.resolve(base, relative);
    if (target !== base && !isInside(target, base)) throw new Error("Path is outside the workspace.");
    let ancestor = target;
    while (true) {
      try { await resolveInside(base, path.relative(base, ancestor)); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    return target;
  }

  /** The absolute path of something inside the root (to reveal it in the system file manager). */
  async locate(root: string, relative: string): Promise<string> {
    return resolveInside(await this.fileBase(root, relative), relative);
  }

  invalidate(): void { this.indexes.clear(); }

  async search(root: string, query: string, options: import("../shared/models").SearchOptions): Promise<import("../shared/models").SearchResult> {
    const base = await this.roots.resolve(root);
    const directory = options.directory ?? "";
    await resolveInside(base, directory);

    const needle = options.caseSensitive ? query : query.toLowerCase();
    const matches: import("../shared/models").SearchMatch[] = [];
    const start = Date.now();
    const expression = options.regex ? new RegexSearch(query, options.caseSensitive) : undefined;
    try {
      for (const file of await this.index(base)) {
        if (directory && !file.startsWith(`${directory}/`)) continue;
        if (Date.now() - start > 2000 || matches.length >= 500) return { matches, limited: true };
        const content = await this.read(root, file).catch(() => undefined);
        if (!content || content.binary || content.truncated) continue;
        const lines = content.content.split(/\r?\n/);
        const regexMatches = expression ? new Set(await expression.lines(lines)) : undefined;
        for (let i = 0; i < lines.length; i++) {
          if (regexMatches ? regexMatches.has(i) : (options.caseSensitive ? lines[i] : lines[i].toLowerCase()).includes(needle)) matches.push({ path: file, line: i + 1, text: lines[i] });
          if (matches.length >= 500) return { matches, limited: true };
        }
      }
      return { matches, limited: false };
    } finally { expression?.dispose(); }
  }

  async find(root: string, query: string, limit = 200): Promise<string[]> {
    const base = await this.roots.resolve(root);
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const files = await this.index(base);
    const scored: { file: string; score: number }[] = [];
    for (const file of files) {
      const score = matchScore(file.toLowerCase(), needle);
      if (score > 0) scored.push({ file, score });
    }
    return scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length).slice(0, limit).map((item) => item.file);
  }

  /**
   * Watches a workspace root; listeners for the same root share one recursive watcher. The folder of a file opened
   * from outside every workspace is watched only at its top level, and only its granted files are reported.
   */
  async watch(root: string, listener: (paths: string[]) => void): Promise<() => void> {
    const loose = !this.roots.isAllowed(root) && this.roots.holdsGrantedFile(root);
    const base = loose ? await fs.realpath(path.resolve(root)) : await this.roots.resolve(root);
    const key = loose ? `file:${base}` : base;
    let entry = this.watches.get(key);
    if (!entry) {
      const created: Watch = { listeners: new Set(), pending: new Set(), watcher: watch(base, { recursive: !loose }, (_type, name) => {
        const changed = name ? toPortable(String(name)) : "";
        if (loose ? !this.roots.isGrantedFile(root, changed) : !isWatchedChange(changed)) return;
        created.pending.add(changed.startsWith(".git/") ? ".git" : changed);
        this.indexes.delete(base);
        clearTimeout(created.timer);
        created.timer = setTimeout(() => {
          const paths = [...created.pending]; created.pending.clear();
          created.listeners.forEach((notify) => notify(paths));
        }, 150);
      }) };
      created.watcher.on("error", (error) => console.warn("Workspace watcher failed", String(error)));
      this.watches.set(key, created);
      entry = created;
    }
    const active = entry;
    active.listeners.add(listener);
    return () => {
      active.listeners.delete(listener);
      if (active.listeners.size) return;
      clearTimeout(active.timer); active.watcher.close(); this.watches.delete(key);
    };
  }

  private async index(base: string): Promise<string[]> {
    const cached = this.indexes.get(base);
    if (cached && Date.now() - cached.at < INDEX_TTL) return cached.files;
    const files: string[] = [];
    const queue = [base];
    let visited = 0;
    while (queue.length && files.length < WALK_LIMIT && visited++ < WALK_LIMIT) {
      const directory = queue.shift()!;
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (entry.name.startsWith(".workbench-transfer-") || SKIP_WHEN_SEARCHING.has(entry.name) || entry.name === ".DS_Store") continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) queue.push(absolute);
        else if (entry.isFile()) files.push(toPortable(path.relative(base, absolute)));
        if (files.length >= WALK_LIMIT) break;
      }
    }
    this.indexes.set(base, { files, at: Date.now() });
    return files;
  }
}

/** Ranks file-name matches above path matches above in-order character matches; zero means no match. */
export function matchScore(file: string, needle: string): number {
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (name === needle) return 1000;
  if (name.startsWith(needle)) return 800;
  if (name.includes(needle)) return 600;
  if (file.includes(needle)) return 400;
  let position = 0;
  for (const character of needle) {
    position = file.indexOf(character, position);
    if (position < 0) return 0;
    position += 1;
  }
  return 100;
}
