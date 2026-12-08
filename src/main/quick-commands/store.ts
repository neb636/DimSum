import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { assertInputBudget } from "../../shared/input-budget";
import { QUICK_COMMANDS_FILE, quickCommandsFileSchema, type QuickCommand, type QuickCommandsState } from "../../shared/quick-commands";
import { dimsumHome } from "../dimsum-home";

const READ_LIMIT = 256 * 1024;

export function quickCommandsPath(): string {
  return path.join(dimsumHome(), QUICK_COMMANDS_FILE);
}

/** The person's quick commands. A missing file is an empty list; one that can't be used is reported, never overwritten unasked. */
export async function readQuickCommands(): Promise<QuickCommandsState> {
  const file = quickCommandsPath();
  let text: string;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return { commands: [], path: file, error: "Not an ordinary file." };
    if (stat.size > READ_LIMIT) return { commands: [], path: file, error: "The file is larger than 256 KB." };
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { commands: [], path: file };
    return { commands: [], path: file, error: (error as Error).message };
  }
  try {
    const json: unknown = JSON.parse(text);
    assertInputBudget(json);
    const result = quickCommandsFileSchema.safeParse(json);
    if (result.success) return { commands: result.data.commands, path: file };
    const issue = result.error.issues[0];
    return { commands: [], path: file, error: `${issue.path.join(".") || "file"}: ${issue.message}` };
  } catch (error) {
    return { commands: [], path: file, error: (error as Error).message };
  }
}

let writing: Promise<unknown> = Promise.resolve();

/** Replaces the list, atomically. Saves run one at a time. */
export function writeQuickCommands(commands: QuickCommand[]): Promise<void> {
  const value = quickCommandsFileSchema.parse({ version: 1, commands });
  const text = `${JSON.stringify(value, null, 2)}\n`;
  // Never save what the reader would refuse: that would empty the menu until the file is fixed by hand.
  if (Buffer.byteLength(text, "utf8") > READ_LIMIT) return Promise.reject(new Error("Quick commands would be larger than 256 KB, so they weren't saved. Shorten or remove some."));
  const next = writing.catch(() => undefined).then(async () => {
    const file = quickCommandsPath();
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    // A fresh name, created exclusively: an existing file or symlink at that path can't redirect the write.
    const temporary = `${file}.${randomUUID()}.next`;
    await fs.writeFile(temporary, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try { await fs.rename(temporary, file); }
    catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error; }
  });
  writing = next;
  return next;
}
