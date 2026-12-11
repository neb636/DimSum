import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { TaskInfo } from "../../shared/task-types";

/** What the person agreed to run: the parts of a task that decide what runs and with which secrets. */
export interface ApprovedCommand {
  command: string[];
  cwd?: string;
  secrets: string[];
}

interface StoredApprovals {
  version: 1;
  /** By repository folder, then by task id. */
  repositories: Record<string, Record<string, ApprovedCommand>>;
}

const approvedCommand = (task: TaskInfo): ApprovedCommand => ({ command: task.command, ...(task.cwd ? { cwd: task.cwd } : {}), secrets: [...task.secrets].sort() });
const same = (a: ApprovedCommand, b: ApprovedCommand) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The tasks the person allowed, per repository: a task that is new, or whose command, folder or secrets changed since
 * (a pull, a branch switch, an agent's edit), asks again before it runs. That holds for every layer: an agent in a
 * session can write `tasks.local.json` or `~/.dimsum/tasks.json` as easily as the checked-in file.
 */
export class TaskApprovals {
  private data: Promise<StoredApprovals> | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  /** Undefined when it may run; otherwise what was allowed before, if anything (to show what changed). */
  async pending(repository: string, task: TaskInfo): Promise<{ previous?: ApprovedCommand } | undefined> {
    const previous = (await this.load()).repositories[repository]?.[task.id];
    if (previous && same(previous, approvedCommand(task))) return undefined;
    return previous ? { previous } : {};
  }

  approve(repository: string, tasks: TaskInfo[]): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => {
      const data = await this.load();
      const approvals = (data.repositories[repository] ??= {});
      for (const task of tasks) approvals[task.id] = approvedCommand(task);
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
