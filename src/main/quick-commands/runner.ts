import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { shell } from "electron";
import { quickCommandTitle, type QuickCommand, type QuickCommandResult } from "../../shared/quick-commands";

/** Finder's own bookkeeping, left in place so a cleared folder keeps its view settings and localized name. */
const KEEP = new Set([".DS_Store", ".localized"]);

export interface RunnerEvents {
  /** A shell command that was started exited unsuccessfully; `log` holds what it printed. */
  failed: (title: string, message: string, log: string) => void;
}

/** `~` and `~/…` become the home folder; the result must be an existing folder. */
async function directory(value: string): Promise<string> {
  const expanded = value === "~" ? os.homedir() : value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
  if (!path.isAbsolute(expanded)) throw new Error(`${value} isn't an absolute path.`);
  const real = await fs.realpath(expanded).catch(() => { throw new Error(`${value} doesn't exist.`); });
  if (!(await fs.stat(real)).isDirectory()) throw new Error(`${value} isn't a folder.`);
  return real;
}

/**
 * Starts a shell command in the person's login shell, in the background. It runs on its own (its own process group,
 * output to a log file), so it carries on if DimSum quits; a failure is reported through `events.failed`.
 */
async function runShell(command: Extract<QuickCommand, { kind: "shell" }>, logFolder: string, events: RunnerEvents): Promise<QuickCommandResult> {
  const cwd = await directory(command.cwd ?? "~");
  await fs.mkdir(logFolder, { recursive: true, mode: 0o700 });
  const log = path.join(logFolder, `${command.id.replace(/[^\w-]/g, "_")}.log`);
  const output = await fs.open(log, "w", 0o600);
  const title = quickCommandTitle(command);
  try {
    const child = spawn(process.env.SHELL || "/bin/zsh", ["-lc", command.command], { cwd, detached: true, stdio: ["ignore", output.fd, output.fd] });
    return await new Promise<QuickCommandResult>((resolve) => {
      child.once("error", (error) => resolve({ ok: false, message: `Couldn't start ${title}: ${error.message}` }));
      child.once("spawn", () => {
        child.unref();
        child.once("exit", (code, signal) => {
          if (code === 0) return;
          events.failed(title, code === null ? `Stopped by ${signal ?? "a signal"}.` : `Exited with code ${code}.`, log);
        });
        resolve({ ok: true, message: `Started ${title}.` });
      });
    });
  } finally {
    await output.close();
  }
}

/** Moves everything inside the folder to the Trash. Never the home folder, or a folder that holds it. */
async function clearFolder(command: Extract<QuickCommand, { kind: "clear-folder" }>): Promise<QuickCommandResult> {
  const folder = await directory(command.folder);
  const home = await fs.realpath(os.homedir());
  if (folder === path.parse(folder).root || folder === home || home.startsWith(`${folder}${path.sep}`)) {
    return { ok: false, message: `Won't clear ${command.folder}: it holds your home folder.` };
  }
  const entries = (await fs.readdir(folder)).filter((name) => !KEEP.has(name));
  let moved = 0;
  const failed: string[] = [];
  for (const name of entries) {
    try { await shell.trashItem(path.join(folder, name)); moved++; }
    catch { failed.push(name); }
  }
  if (failed.length) return { ok: false, message: `Moved ${moved} of ${entries.length} items to the Trash. Couldn't move ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}.` };
  if (!moved) return { ok: true, message: `${command.folder} is already empty.` };
  return { ok: true, message: `Moved ${moved} item${moved === 1 ? "" : "s"} from ${command.folder} to the Trash.` };
}

export async function runQuickCommand(command: QuickCommand, logFolder: string, events: RunnerEvents): Promise<QuickCommandResult> {
  try {
    return command.kind === "shell" ? await runShell(command, logFolder, events) : await clearFolder(command);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
