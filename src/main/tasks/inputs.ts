import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import type { TaskInfo } from "../../shared/task-types";
import { isInside } from "../workspace-files";
import { walkMatching } from "./outputs";

const FILE_LIMIT = 500;
const BYTE_LIMIT = 256 * 1024 * 1024;

async function hashFile(file: string): Promise<{ hash: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    size += (chunk as Buffer).length;
    hash.update(chunk as Buffer);
  }
  return { hash: hash.digest("hex"), size };
}

/** The parts of a command's tokens that may name a file: the token, and the value of `--name=value`. */
function candidates(command: string[]): string[] {
  const found: string[] = [];
  for (const token of command) {
    // A token filled in from an argument changes from run to run: the approval can't cover it.
    if (!token || token.includes("${")) continue;
    if (!token.startsWith("-")) found.push(token);
    const equals = token.indexOf("=");
    if (token.startsWith("-") && equals > 0 && equals < token.length - 1) found.push(token.slice(equals + 1));
  }
  return found;
}

/**
 * The files whose contents a task's approval covers, each with its SHA-256, by path relative to the workspace:
 * for a task that gets secrets, every token of its command that names a file in the workspace (`scripts/voice.mjs`,
 * `--config=voice.json`), and for any task the files its `inputs` match. Empty for a task with neither.
 *
 * The person approves what a task runs, not only its command line: without this, a script an agent rewrote after
 * the approval would get the task's secrets on its next run.
 */
export async function taskFiles(root: string, task: Pick<TaskInfo, "command" | "cwd" | "secrets" | "inputs">): Promise<Record<string, string>> {
  if (!task.secrets.length && !task.inputs.length) return {};
  const base = await fs.realpath(root);
  const folder = path.join(base, task.cwd ?? "");
  const files = new Map<string, string>();
  for (const token of task.secrets.length ? candidates(task.command) : []) {
    const absolute = path.resolve(folder, token);
    // Named inside the workspace; its contents count wherever a link leads, since those are what run.
    if (!isInside(absolute, base)) continue;
    // Not there (or not a file): not a file the task runs. Anything else (no permission) fails rather than vouch for it.
    let real: string;
    try { real = await fs.realpath(absolute); }
    catch (error) {
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw new Error(`Couldn't read ${token}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if ((await fs.stat(real)).isFile()) files.set(path.relative(base, absolute).split(path.sep).join("/"), real);
  }
  // Strict: links count by what they lead to (a module linked in runs like any other), and a walk that couldn't see
  // everything fails the run rather than vouching for what it missed.
  await walkMatching(base, task.inputs, async (relative) => {
    if (files.size <= FILE_LIMIT) files.set(relative, path.join(base, relative));
  }, { strict: true });
  if (files.size > FILE_LIMIT) throw new Error(`The task's inputs match more than ${FILE_LIMIT} files. Narrow them in tasks.json.`);
  // No prototype: every file name, `__proto__` included, is an own key (JSON keeps them so in the approvals file).
  const hashes: Record<string, string> = Object.create(null) as Record<string, string>;
  let total = 0;
  for (const relative of [...files.keys()].sort()) {
    const { hash, size } = await hashFile(files.get(relative)!);
    total += size;
    if (total > BYTE_LIMIT) throw new Error("The task's inputs add up to more than 256 MB. Narrow them in tasks.json.");
    hashes[relative] = hash;
  }
  return hashes;
}
