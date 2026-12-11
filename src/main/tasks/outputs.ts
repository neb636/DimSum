import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import { globMatcher } from "../../shared/glob";

/** Each matching file's modification time and size, by path relative to the root. */
export type OutputSnapshot = Map<string, string>;

const WALK_LIMIT = 50_000;
const CHANGED_LIMIT = 1_000;
/** Never looked into, unless a pattern starts inside one. */
const SKIPPED = new Set([".git", "node_modules"]);

/** A path that isn't there, or isn't a folder: it holds no matches. */
const absent = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
const unreadable = (relative: string, error: unknown) =>
  new Error(`Couldn't read ${relative || "the workspace folder"}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });

/** The folder a pattern can only match below: its leading segments without wildcards ("" for "*.mp3", which matches anywhere). */
function base(pattern: string): string {
  const parts = pattern.replace(/^\.\//, "").split("/");
  if (parts.length === 1) return "";
  const fixed: string[] = [];
  for (const part of parts.slice(0, -1)) {
    if (/[*?{]/.test(part) || part === "..") break;
    fixed.push(part);
  }
  return fixed.join("/");
}

/**
 * Calls `visit` with each file matching the patterns, by path relative to the root. Only the folders the patterns can
 * match in are walked, and `.git` and `node_modules` only when a pattern starts inside one.
 *
 * `strict` is for callers that vouch for every match (an approval's fingerprint): symbolic links are followed (to a
 * file: visited when it matches; to a folder: walked under the link's own path, unless it leads back into a folder it
 * is inside), and a walk that would be partial (too many entries, a folder that can't be read) throws instead.
 */
export async function walkMatching(root: string, patterns: string[], visit: (relative: string) => Promise<void>, options: { strict?: boolean } = {}): Promise<void> {
  if (!patterns.length) return;
  const matches = globMatcher(patterns);
  const bases = [...new Set(patterns.map(base))].sort();
  const roots = bases.filter((folder, index) => !bases.slice(0, index).some((outer) => outer === "" || folder.startsWith(`${outer}/`)));
  const strict = Boolean(options.strict);
  let seen = 0;
  const tooMany = () => new Error(`The patterns ${patterns.join(", ")} reach more than ${WALK_LIMIT} files and folders. Narrow them.`);
  /** `ancestors`: the real folders this one is inside, so only a link back up is cut (another alias of a folder is walked). */
  const walk = async (relative: string, ancestors: Set<string>): Promise<void> => {
    if (seen >= WALK_LIMIT) { if (strict) throw tooMany(); return; }
    let inside = ancestors;
    if (strict) {
      let real: string;
      try { real = await fs.realpath(path.join(root, relative)); }
      catch (error) { if (absent(error)) return; throw unreadable(relative, error); }
      if (ancestors.has(real)) return;
      inside = new Set(ancestors).add(real);
    }
    let entries: Dirent[];
    try { entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }); }
    catch (error) {
      if (strict && !absent(error)) throw unreadable(relative, error);
      return;
    }
    for (const entry of entries) {
      if (++seen > WALK_LIMIT) { if (strict) throw tooMany(); return; }
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      let target: Pick<Dirent, "isDirectory" | "isFile"> | undefined = entry;
      if (strict && entry.isSymbolicLink()) {
        // A link to nothing runs nothing; one whose target can't be looked at might.
        try { target = await fs.stat(path.join(root, child)); }
        catch (error) { if (!absent(error) && (error as NodeJS.ErrnoException).code !== "ELOOP") throw unreadable(child, error); target = undefined; }
      }
      if (target?.isDirectory()) {
        // Skipped unless a pattern starts in it, even one whose walk another pattern's covers.
        if (!SKIPPED.has(entry.name) || bases.some((folder) => folder === child || folder.startsWith(`${child}/`))) await walk(child, inside);
      } else if (target?.isFile() && matches(child)) await visit(child);
    }
  };
  for (const folder of roots) await walk(folder, new Set());
}

/**
 * The files matching a task's `outputs`, recorded when it starts and again when it ends, so the run can say which it
 * created, changed or deleted without the task's help.
 */
export async function snapshotOutputs(root: string, patterns: string[]): Promise<OutputSnapshot> {
  const snapshot: OutputSnapshot = new Map();
  await walkMatching(root, patterns, async (child) => {
    const stat = await fs.stat(path.join(root, child)).catch(() => undefined);
    if (stat) snapshot.set(child, `${stat.mtimeMs}:${stat.size}`);
  });
  return snapshot;
}

/** Paths that appeared, changed or went between two snapshots, sorted, at most 1,000. */
export function changedOutputs(before: OutputSnapshot, after: OutputSnapshot): string[] {
  const changed = [...after].filter(([file, stamp]) => before.get(file) !== stamp).map(([file]) => file);
  const deleted = [...before.keys()].filter((file) => !after.has(file));
  return [...changed, ...deleted].sort().slice(0, CHANGED_LIMIT);
}
