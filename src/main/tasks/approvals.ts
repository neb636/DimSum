import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { TaskInfo } from "../../shared/task-types";

/** What the person agreed to run: the parts of a task that decide what runs and with which secrets. */
export interface ApprovedCommand {
  command: string[];
  cwd?: string;
  secrets: string[];
  /** The contents of the files the task runs, by path: see `taskFiles`. Absent when it covers none. */
  files?: Record<string, string>;
  /** Agents may start it themselves (`"agents": true`): turning that on asks again. */
  agents?: true;
}

interface StoredApprovals {
  version: 1;
  /** By repository folder, then by task id. */
  repositories: Record<string, Record<string, ApprovedCommand>>;
}

/** A task with the hashes of its files, as `taskFiles` gives them. */
export interface ReviewedTask { task: TaskInfo; files: Record<string, string> }

const approvedCommand = ({ task, files }: ReviewedTask): ApprovedCommand => ({
  command: task.command, ...(task.cwd ? { cwd: task.cwd } : {}), secrets: [...task.secrets].sort(), ...(Object.keys(files).length ? { files } : {}),
  ...(task.agents ? { agents: true as const } : {}),
});
const same = (a: ApprovedCommand, b: ApprovedCommand) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The tasks the person allowed, per repository: a task that is new, or whose command, folder, secrets, covered files or `agents`
 * changed since (a pull, a branch switch, an agent's edit), asks again before it runs. That holds for every layer: an agent in a
 * session can write `tasks.local.json` or `~/.dimsum/tasks.json` as easily as the checked-in file.
 */
export class TaskApprovals {
  private data: Promise<StoredApprovals> | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  /** Undefined when it may run; otherwise what was allowed before, if anything (to show what changed). */
  async pending(repository: string, reviewed: ReviewedTask): Promise<{ previous?: ApprovedCommand } | undefined> {
    const previous = (await this.load()).repositories[repository]?.[reviewed.task.id];
    if (previous && same(previous, approvedCommand(reviewed))) return undefined;
    return previous ? { previous } : {};
  }

  approve(repository: string, tasks: ReviewedTask[]): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => {
      const data = await this.load();
      const approvals = (data.repositories[repository] ??= {});
      for (const reviewed of tasks) approvals[reviewed.task.id] = approvedCommand(reviewed);
      const file = this.file();
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomUUID()}.next`;
      await fs.writeFile(temporary, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      try { await fs.rename(temporary, file); }
      catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error; }
    });
    this.writing = next;
    return next;
  }

  private load(): Promise<StoredApprovals> {
    this.data ??= fs.readFile(this.file(), "utf8").then((text) => {
      const parsed = JSON.parse(text) as Partial<StoredApprovals>;
      return parsed.version === 1 && parsed.repositories && typeof parsed.repositories === "object" ? { version: 1 as const, repositories: parsed.repositories } : { version: 1 as const, repositories: {} };
    }, () => ({ version: 1 as const, repositories: {} }));
    return this.data;
  }
}
