import type { ExtensionContext } from "@dimsum/sdk";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import type { TaskArgSpec, TaskArgValue, TaskInfo } from "../../../shared/task-types";
import { useWorkbenchStore } from "../../state/workbench-store";
import { rememberTaskRun } from "./task-store";
import { openTaskRun } from "./task-views";

/**
 * Asks for the arguments a task declares and wasn't given, each with its default filled in: a choice for an enum or a
 * yes/no, a line of text otherwise. An optional argument left empty is left out. Undefined when the person dismissed
 * a question. The main process checks the values again before anything runs.
 */
async function askTaskArgs(prompts: ExtensionContext["prompts"], task: TaskInfo, given: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const values: Record<string, unknown> = { ...given };
  for (const [name, spec] of Object.entries(task.args) as [string, TaskArgSpec][]) {
    if (values[name] !== undefined) continue;
    const title = `${task.label}: ${name}`;
    const note = [spec.description, spec.optional ? "Optional." : ""].filter(Boolean).join(" ") || undefined;
    let value: TaskArgValue | undefined;
    if (spec.type === "boolean") {
      const order = spec.default === false ? ["no", "yes"] : ["yes", "no"];
      const choice = await prompts.pick({ title, placeholder: note, items: order.map((id) => ({ id, title: id === "yes" ? "Yes" : "No" })) });
      if (!choice) return undefined;
      value = choice.id === "yes";
    } else if (spec.type === "string" && spec.enum) {
      const options = spec.default !== undefined ? [spec.default, ...spec.enum.filter((item) => item !== spec.default)] : spec.enum;
      const choice = await prompts.pick({ title, placeholder: note, items: options.map((item) => ({ id: item, title: item, subtitle: item === spec.default ? "default" : undefined })) });
      if (!choice) return undefined;
      value = choice.id;
    } else {
      const numeric = spec.type === "number" || spec.type === "integer";
      const text = await prompts.input({
        title, description: spec.type === "array" ? [note, "Separate several with commas."].filter(Boolean).join(" ") : note,
        value: spec.default === undefined ? "" : Array.isArray(spec.default) ? spec.default.join(", ") : String(spec.default),
        validate: (typed) => !typed.trim() ? (spec.optional ? undefined : "This task needs it.") : numeric && !Number.isFinite(Number(typed)) ? "Type a number." : undefined,
      });
      if (text === undefined) return undefined;
      if (!text.trim()) continue;
      value = numeric ? Number(text) : spec.type === "array" ? text.split(",").map((item) => item.trim()).filter(Boolean) : text;
    }
    values[name] = value;
  }
  return values;
}

/**
 * Run Task…: the person's own way to a declared task or terminal program, from the command palette, a key, or the
 * new-view menu. Without a task it asks which; without arguments it asks for them. A key binding names both
 * (`{ "command": "tasks.run", "args": { "taskId": "build" } }`) and runs it at once. The run still goes through the
 * main process's approval like any other.
 */
export function registerTaskCommands(ctx: ExtensionContext): void {
  ctx.commands.register<{ workspaceId?: string; taskId?: string; args?: Record<string, unknown> }>("tasks.run", async ({ workspaceId, taskId, args }) => {
    const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
    if (!workspace || isFilesWorkspace(workspace)) throw new Error("Open a workspace folder to run its tasks.");
    const { tasks, errors } = await window.workbench.tasks.definitions(workspace.path);
    // A service starts when something shows it, not by hand.
    const runnable = tasks.filter((task) => task.kind !== "service");
    let task = taskId === undefined ? undefined : runnable.find((item) => item.id === taskId);
    if (taskId !== undefined && !task) throw new Error(`There is no task ${taskId} in this workspace's tasks.json.`);
    if (!task) {
      if (!runnable.length) throw new Error(errors[0] ? `${errors[0].path} couldn't be read: ${errors[0].error}` : "This workspace declares no tasks. Add some to .dimsum/tasks.json.");
      const choice = await ctx.prompts.pick({
        title: "Run task", placeholder: "Choose a task or a terminal program…",
        items: runnable.map((item) => ({ id: item.id, title: item.label, subtitle: item.kind === "terminal" ? "terminal program" : undefined, detail: item.description ?? item.command.join(" "), keywords: [item.id] })),
      });
      task = choice && runnable.find((item) => item.id === choice.id);
      if (!task) return;
    }
    const values = await askTaskArgs(ctx.prompts, task, args ?? {});
    if (!values) return;
    const run = await window.workbench.tasks.run(workspace.path, task.id, values, { kind: "person" });
    rememberTaskRun(run);
    openTaskRun(workspace.id, run);
  }, { title: "Run Task…", category: "Tasks", description: "A task or a terminal program this workspace declares in tasks.json.", keywords: ["program", "terminal", "script", "repl"] });
}
