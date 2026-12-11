import { promises as fs } from "node:fs";
import path from "node:path";
import { globMatcher } from "../../shared/glob";

/** Each matching file's modification time and size, by path relative to the root. */
export type OutputSnapshot = Map<string, string>;

const WALK_LIMIT = 50_000;
const CHANGED_LIMIT = 1_000;
/** Never looked into, unless a pattern starts inside one. */
const SKIPPED = new Set([".git", "node_modules"]);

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
 * The files matching a task's `outputs`, recorded when it starts and again when it ends, so the run can say which it
 * created, changed or deleted without the task's help. Only the folders the patterns can match in are walked.
 */
export async function snapshotOutputs(root: string, patterns: string[]): Promise<OutputSnapshot> {
  const snapshot: OutputSnapshot = new Map();
  if (!patterns.length) return snapshot;
  const matches = globMatcher(patterns);
  const bases = [...new Set(patterns.map(base))].sort();
  const roots = bases.filter((folder, index) => !bases.slice(0, index).some((outer) => outer === "" || folder.startsWith(`${outer}/`)));
  let seen = 0;
  const walk = async (relative: string): Promise<void> => {
    if (seen >= WALK_LIMIT) return;
    const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (++seen > WALK_LIMIT) return;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) await walk(child);
      } else if (entry.isFile() && matches(child)) {
        const stat = await fs.stat(path.join(root, child)).catch(() => undefined);
        if (stat) snapshot.set(child, `${stat.mtimeMs}:${stat.size}`);
      }
    }
  };
  for (const folder of roots) await walk(folder);
  return snapshot;
}

/** Paths that appeared, changed or went between two snapshots, sorted, at most 1,000. */
export function changedOutputs(before: OutputSnapshot, after: OutputSnapshot): string[] {
  const changed = [...after].filter(([file, stamp]) => before.get(file) !== stamp).map(([file]) => file);
  const deleted = [...before.keys()].filter((file) => !after.has(file));
  return [...changed, ...deleted].sort().slice(0, CHANGED_LIMIT);
}
