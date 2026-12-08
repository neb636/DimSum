import { z } from "zod";

/**
 * Quick commands: the person's own shell commands and housekeeping tasks, run from the menu bar item even when no
 * window is open. They live in `~/.dimsum/quick-commands.json` only: a workspace can never add one, so cloning a
 * repository can't put a command in the menu. The feature lives in `src/main/quick-commands/` and
 * `src/renderer/features/quick-commands/`; this file is what both sides share.
 */

export const QUICK_COMMANDS_FILE = "quick-commands.json";
export const QUICK_COMMAND_LIMIT = 50;

const id = z.string().min(1).max(100);
/** Shown in the menu bar item; when empty the command or folder stands in. */
const label = z.string().max(80).optional();
/** An absolute path, or one starting with `~/`. */
const folderPath = z.string().trim().min(1).max(4096).refine((value) => value === "~" || value.startsWith("~/") || value.startsWith("/"), "Use an absolute path, or start with ~/");

export const quickCommandSchema = z.discriminatedUnion("kind", [
  z.object({
    id,
    kind: z.literal("shell"),
    label,
    /** Run by the person's login shell (`$SHELL -lc`). */
    command: z.string().trim().min(1).max(4000),
    /** The working folder; the home folder when absent. */
    cwd: folderPath.optional(),
  }),
  z.object({
    id,
    kind: z.literal("clear-folder"),
    label,
    /** Everything inside it moves to the Trash; the folder itself stays. */
    folder: folderPath,
  }),
]);
export type QuickCommand = z.infer<typeof quickCommandSchema>;
export type QuickCommandKind = QuickCommand["kind"];

export const quickCommandsFileSchema = z.object({
  version: z.literal(1),
  commands: z.array(quickCommandSchema).max(QUICK_COMMAND_LIMIT)
    .refine((commands) => new Set(commands.map((command) => command.id)).size === commands.length, "Each command needs its own id"),
});
export type QuickCommandsFile = z.infer<typeof quickCommandsFileSchema>;

/** The file as last read: its commands, or why it couldn't be used (then the menu shows none). */
export interface QuickCommandsState {
  commands: QuickCommand[];
  path: string;
  error?: string;
}

export type QuickCommandResult = { ok: true; message: string } | { ok: false; message: string };

export const QUICK_COMMANDS_IPC = {
  read: "quick-commands:read",
  save: "quick-commands:save",
  run: "quick-commands:run",
  chooseFolder: "quick-commands:choose-folder",
  /** Main → window: open Settings ▸ Quick commands. The window sends it back once it listens. */
  manage: "quick-commands:manage",
} as const;

export const quickCommandRunSchema = z.object({ id });
export const quickCommandSaveSchema = z.object({ commands: z.array(quickCommandSchema).max(QUICK_COMMAND_LIMIT) });

export interface QuickCommandsApi {
  read: () => Promise<QuickCommandsState>;
  /** Replaces the whole list in `~/.dimsum/quick-commands.json`; returns the file as read back. */
  save: (commands: QuickCommand[]) => Promise<QuickCommandsState>;
  /** Runs a saved command by id. A shell command is only started: the result says so, and a failure is notified later. */
  run: (id: string) => Promise<QuickCommandResult>;
  /** Asks for a folder; null when none was chosen. */
  chooseFolder: (startIn?: string) => Promise<string | null>;
  /** The menu bar item's Manage Quick Commands…. Returns unsubscribe. */
  onManage: (listener: () => void) => () => void;
}

/** What the menu shows: the label, else the command's first line or the folder's name. */
export function quickCommandTitle(command: QuickCommand): string {
  const label = command.label?.trim();
  if (label) return label;
  if (command.kind === "shell") {
    const line = command.command.split("\n")[0].trim();
    return line.length > 40 ? `${line.slice(0, 39)}…` : line;
  }
  const name = command.folder.replace(/\/+$/, "").split("/").pop() || command.folder;
  return `Clear ${name}`;
}

/** The line under the title in Settings: what the command does. */
export function quickCommandSummary(command: QuickCommand): string {
  if (command.kind === "clear-folder") return `Move contents of ${command.folder} to the Trash`;
  return `${command.command.split("\n")[0]} · ${command.cwd ?? "~"}`;
}
