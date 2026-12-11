import { z } from "zod";
import { localPreviewUrl } from "./local-preview";
import type {
  SecretsStatus, ServiceState, TaskArgSpec, TaskArgValue, TaskDefinitions, TaskEvent, TaskInfo, TaskLayer, TaskRequester, TaskRun, TaskRunSnapshot,
} from "./task-types";

/**
 * Declared tasks (`.dimsum/tasks.json`, layered like settings) and the secrets they use. The main process reads and
 * enforces them (`src/main/tasks/`, `src/main/secrets/`); the renderer refers to a task by id and never names a program.
 */

export const TASKS_IPC = {
  definitions: "tasks:definitions",
  run: "tasks:run",
  cancel: "tasks:cancel",
  list: "tasks:list",
  attach: "tasks:attach",
  resize: "tasks:resize",
  openLog: "tasks:open-log",
  /** Main → window: a run or a service changed, a run printed something, or a run should be shown. */
  event: "tasks:event",
} as const;

export const SERVICES_IPC = {
  acquire: "services:acquire",
  release: "services:release",
  restart: "services:restart",
  lan: "services:lan",
  list: "services:list",
} as const;

export const SECRETS_IPC = {
  status: "secrets:status",
  set: "secrets:set",
  delete: "secrets:delete",
  importFile: "secrets:import-file",
} as const;

export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Filled in by the app for services: the port it picked and the address to listen on. Never an argument. */
const RESERVED_ARGS = new Set(["port", "host"]);
/** Where a service is opened when it doesn't say. */
export const DEFAULT_SERVICE_URL = "http://127.0.0.1:${port}/";
/** A service's URL with its port filled in. */
export const serviceUrl = (template: string, port: number): string => template.replaceAll("${port}", String(port));
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const STRING_LIMIT = 1000;

const taskId = z.string().regex(TASK_ID_PATTERN, "Use letters, digits, dots, dashes and underscores.");
export const secretNameSchema = z.string().regex(SECRET_NAME_PATTERN, "Use an environment variable name: letters, digits and underscores.");
const pattern = z.string().max(500).refine((source) => { try { new RegExp(source, "u"); return true; } catch { return false; } }, "Not a valid regular expression.");
const common = { description: z.string().max(500).optional(), optional: z.boolean().optional() };
const stringItems = z.object({ type: z.literal("string"), pattern: pattern.optional(), enum: z.array(z.string().max(STRING_LIMIT)).min(1).max(200).optional() }).strict();

export const taskArgSpecSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("string"), ...common, pattern: pattern.optional(), enum: z.array(z.string().max(STRING_LIMIT)).min(1).max(200).optional(),
    minLength: z.number().int().min(0).optional(), maxLength: z.number().int().min(0).max(STRING_LIMIT).optional(), default: z.string().max(STRING_LIMIT).optional() }).strict(),
  z.object({ type: z.enum(["number", "integer"]), ...common, minimum: z.number().optional(), maximum: z.number().optional(), default: z.number().optional() }).strict(),
  z.object({ type: z.literal("boolean"), ...common, default: z.boolean().optional() }).strict(),
  z.object({ type: z.literal("array"), ...common, items: stringItems, minItems: z.number().int().min(0).optional(), maxItems: z.number().int().min(0).max(200).optional(),
    default: z.array(z.string().max(STRING_LIMIT)).max(200).optional() }).strict(),
]);

/** A folder inside the workspace, relative to it. */
const relativeFolder = z.string().min(1).max(1024)
  .refine((value) => !value.startsWith("/") && !/^[A-Za-z]:/.test(value) && !value.split(/[\\/]/).includes(".."), "Use a folder inside the workspace, relative to it.");

export const taskDefinitionSchema = z.object({
  label: z.string().max(120).optional(),
  description: z.string().max(1000).optional(),
  command: z.array(z.string().max(4000)).min(1).max(256),
  cwd: relativeFolder.optional(),
  args: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "Argument names are identifiers.").refine((name) => !RESERVED_ARGS.has(name), "port and host are reserved."), taskArgSpecSchema).optional(),
  secrets: z.array(secretNameSchema).max(32).optional(),
  confirm: z.object({ reason: z.string().min(1).max(500) }).strict().optional(),
  concurrency: z.enum(["single", "queue", "parallel"]).optional(),
  outputs: z.array(z.string().min(1).max(512)).max(32).optional(),
  inputs: z.array(z.string().min(1).max(512)).max(32).optional(),
  agents: z.boolean().optional(),
  notify: z.enum(["when-unseen", "always", "never"]).optional(),
  before: z.array(taskId).max(8).optional(),
  kind: z.enum(["task", "service"]).optional(),
  ready: z.union([
    z.object({ http: z.string().max(1024).startsWith("/", "Use a path on the service, starting with /.") }).strict(),
    z.object({ output: pattern }).strict(),
  ]).optional(),
  url: z.string().max(2048).optional(),
  lan: z.boolean().optional(),
}).strict().superRefine((task, context) => {
  const service = task.kind === "service";
  if (task.command[0]!.includes("${")) context.addIssue({ code: "custom", path: ["command", 0], message: "The program itself can't come from an argument." });
  for (const key of ["ready", "url", "lan"] as const) {
    if (!service && task[key] !== undefined) context.addIssue({ code: "custom", path: [key], message: `Only a service ("kind": "service") has ${key}.` });
  }
  for (const key of ["args", "concurrency", "outputs", "notify"] as const) {
    if (service && task[key] !== undefined) context.addIssue({ code: "custom", path: [key], message: `A service takes no ${key}.` });
  }
  if (service && !task.command.some((token) => token.includes("${port}"))) {
    context.addIssue({ code: "custom", path: ["command"], message: "A service must listen on ${port}, the port the app picks for it." });
  }
  if (task.url !== undefined) {
    const other = [...task.url.matchAll(REFERENCE)].map((match) => match[1]).filter((name) => name !== "port");
    if (other.length) context.addIssue({ code: "custom", path: ["url"], message: `The URL can only use \${port}, not \${${other[0]}}.` });
    else if (!localPreviewUrl(serviceUrl(task.url, 1))) context.addIssue({ code: "custom", path: ["url"], message: "Use an http(s) URL on 127.0.0.1 or localhost." });
  }
  task.command.forEach((token, index) => {
    for (const [, name] of token.matchAll(REFERENCE)) {
      if (RESERVED_ARGS.has(name!)) {
        if (!service) context.addIssue({ code: "custom", path: ["command", index], message: `Only a service gets \${${name}}.` });
        continue;
      }
      const spec = task.args?.[name!];
      if (!spec) context.addIssue({ code: "custom", path: ["command", index], message: `\${${name}} isn't declared in args.` });
      else if (spec.type === "array" && token !== `\${${name}}`) context.addIssue({ code: "custom", path: ["command", index], message: `\${${name}} is a list, so it must be a whole argument on its own.` });
    }
  });
});

/** `tasks.json` in any layer. A misspelled field is an error rather than ignored: it might be `confirm`. */
export const tasksFileSchema = z.object({
  version: z.literal(1),
  tasks: z.record(taskId, taskDefinitionSchema),
}).strict();
export type TasksFile = z.infer<typeof tasksFileSchema>;
export type TaskDefinition = z.infer<typeof taskDefinitionSchema>;

/** The layers lowest first; a task in a later layer replaces one with the same id. */
export function mergeTaskLayers(layers: { layer: TaskLayer; file?: TasksFile }[]): TaskInfo[] {
  const tasks = new Map<string, TaskInfo>();
  for (const { layer, file } of layers) {
    for (const [id, task] of Object.entries(file?.tasks ?? {})) {
      const service = task.kind === "service";
      tasks.set(id, {
        id, kind: service ? "service" : "task", layer, label: task.label?.trim() || id, description: task.description, command: task.command, cwd: task.cwd,
        args: (task.args ?? {}) as Record<string, TaskArgSpec>, secrets: [...new Set(task.secrets ?? [])], confirm: task.confirm,
        concurrency: task.concurrency ?? "single", outputs: task.outputs ?? [], inputs: task.inputs ?? [], agents: task.agents ?? false,
        // A service stopping is no news: the preview showing it says so.
        notify: service ? "never" : task.notify ?? "when-unseen", before: task.before ?? [],
        ...(service ? { service: { url: task.url ?? DEFAULT_SERVICE_URL, ready: task.ready ?? { port: true }, lan: task.lan ?? false } } : {}),
      });
    }
  }
  return [...tasks.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const matchesWhole = (source: string, value: string) => new RegExp(`^(?:${source})$`, "u").test(value);

function checkString(name: string, value: unknown, spec: { pattern?: string; enum?: string[]; minLength?: number; maxLength?: number }): string {
  if (typeof value !== "string") throw new Error(`${name} must be text.`);
  if (value.includes("\0")) throw new Error(`${name} can't contain a NUL character.`);
  if (value.length > (spec.maxLength ?? STRING_LIMIT)) throw new Error(`${name} is longer than ${spec.maxLength ?? STRING_LIMIT} characters.`);
  if (spec.minLength !== undefined && value.length < spec.minLength) throw new Error(`${name} is shorter than ${spec.minLength} characters.`);
  if (spec.enum && !spec.enum.includes(value)) throw new Error(`${name} must be one of ${spec.enum.join(", ")}.`);
  if (spec.pattern !== undefined && !matchesWhole(spec.pattern, value)) throw new Error(`${name} doesn't match ${spec.pattern}.`);
  return value;
}

/** Checks the arguments against the task's declarations and fills in defaults. Throws with a readable message. */
export function checkTaskArgs(task: Pick<TaskInfo, "id" | "args">, given: Record<string, unknown>): Record<string, TaskArgValue> {
  const unknown = Object.keys(given).filter((name) => !Object.hasOwn(task.args, name));
  if (unknown.length) throw new Error(`${task.id} has no argument ${unknown.join(", ")}.`);
  const values: Record<string, TaskArgValue> = {};
  for (const [name, spec] of Object.entries(task.args)) {
    const value = given[name] ?? spec.default;
    if (value === undefined || value === null) {
      if (!spec.optional) throw new Error(`${task.id} needs ${name}.`);
      continue;
    }
    switch (spec.type) {
      case "string": values[name] = checkString(name, value, spec); break;
      case "number": case "integer": {
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} must be a number.`);
        if (spec.type === "integer" && !Number.isInteger(value)) throw new Error(`${name} must be a whole number.`);
        if (spec.minimum !== undefined && value < spec.minimum) throw new Error(`${name} must be at least ${spec.minimum}.`);
        if (spec.maximum !== undefined && value > spec.maximum) throw new Error(`${name} must be at most ${spec.maximum}.`);
        values[name] = value; break;
      }
      case "boolean":
        if (typeof value !== "boolean") throw new Error(`${name} must be true or false.`);
        values[name] = value; break;
      case "array": {
        if (!Array.isArray(value)) throw new Error(`${name} must be a list.`);
        if (value.length > (spec.maxItems ?? 200)) throw new Error(`${name} has more than ${spec.maxItems ?? 200} items.`);
        if (spec.minItems !== undefined && value.length < spec.minItems) throw new Error(`${name} needs at least ${spec.minItems} items.`);
        values[name] = value.map((item, index) => checkString(`${name}[${index}]`, item, spec.items)); break;
      }
    }
  }
  return values;
}

/**
 * The program and its arguments with `${name}` filled in. A list fills one argument per item; a token naming an
 * optional argument that wasn't given is left out. Values are never split, quoted or read by a shell.
 */
export function resolveTaskCommand(command: string[], values: Record<string, TaskArgValue>): string[] {
  const resolved: string[] = [];
  for (const token of command) {
    const names = [...token.matchAll(REFERENCE)].map((match) => match[1]!);
    if (!names.length) { resolved.push(token); continue; }
    if (names.some((name) => values[name] === undefined)) continue;
    const whole = values[names[0]!];
    if (names.length === 1 && Array.isArray(whole) && token === `\${${names[0]}}`) { resolved.push(...whole); continue; }
    resolved.push(token.replace(REFERENCE, (_match, name: string) => String(values[name])));
  }
  return resolved;
}

export const taskRequesterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person") }),
  z.object({ kind: z.literal("extension"), id: z.string().min(1).max(200), page: z.boolean().optional() }),
]);
const runId = z.string().uuid();
export const taskDefinitionsRequestSchema = z.object({ root: z.string().min(1) });
export const taskRunRequestSchema = z.object({ root: z.string().min(1), taskId, args: z.record(z.string(), z.unknown()).default({}), startedBy: taskRequesterSchema });
export const taskRunIdSchema = z.object({ runId });
export const taskResizeSchema = z.object({ runId, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) });
export const serviceAcquireSchema = z.object({ root: z.string().min(1), serviceId: taskId, startedBy: taskRequesterSchema });
export const serviceLeaseSchema = z.object({ leaseId: z.string().uuid() });
export const serviceRefSchema = z.object({ root: z.string().min(1), serviceId: taskId, startedBy: taskRequesterSchema });
export const serviceLanSchema = serviceRefSchema.extend({ on: z.boolean() });
export const secretsStatusRequestSchema = z.object({ root: z.string().min(1) });
/** Values up to 32 KB, without NUL (an environment variable can't hold one). */
export const secretSetSchema = z.object({ root: z.string().min(1), name: secretNameSchema, value: z.string().min(1).max(32 * 1024).refine((value) => !value.includes("\0"), "A secret can't contain a NUL character.") });
export const secretDeleteSchema = z.object({ root: z.string().min(1), name: secretNameSchema });

export interface TasksApi {
  /** The workspace's tasks from every layer, and the layers that couldn't be read. */
  definitions: (root: string) => Promise<TaskDefinitions>;
  /**
   * Asks for a run. Resolves at once with its record (waiting for approval, queued or running); `single` tasks give
   * back the run already going. Rejects for an unknown task or arguments that don't fit.
   */
  run: (root: string, taskId: string, args: Record<string, unknown>, startedBy: TaskRequester) => Promise<TaskRun>;
  cancel: (runId: string) => Promise<void>;
  /** Every run the app knows about: active ones and the most recent finished ones. */
  list: () => Promise<TaskRun[]>;
  attach: (runId: string) => Promise<TaskRunSnapshot>;
  resize: (runId: string, cols: number, rows: number) => void;
  /** Opens the run's full log in the system's viewer. */
  openLog: (runId: string) => Promise<void>;
  /** Returns unsubscribe. */
  onEvent: (listener: (event: TaskEvent) => void) => () => void;
}

/**
 * Services (`"kind": "service"` tasks): development servers the app starts for a workspace folder and keeps running
 * while something holds a lease on them. Their changes arrive as `service` task events.
 */
export interface ServicesApi {
  /** Holds the service, starting it when it isn't running. The lease ends with `release`, or when this window reloads. */
  acquire: (root: string, serviceId: string, startedBy: TaskRequester) => Promise<{ leaseId: string; service: ServiceState }>;
  release: (leaseId: string) => Promise<void>;
  /** Stops it and starts it again (a held service only). */
  restart: (root: string, serviceId: string, startedBy: TaskRequester) => Promise<ServiceState>;
  /** Shares it on the local network after asking the person in the app's own dialog, or stops sharing it; it restarts. */
  setLan: (root: string, serviceId: string, on: boolean, startedBy: TaskRequester) => Promise<ServiceState>;
  list: () => Promise<ServiceState[]>;
}

/** Write-only: nothing here, or anywhere in the renderer, reads a secret's value. */
export interface SecretsApi {
  /** The repository's secrets: the names its tasks use and the ones saved, each with whether it is set. */
  status: (root: string) => Promise<SecretsStatus>;
  set: (root: string, name: string, value: string) => Promise<void>;
  delete: (root: string, name: string) => Promise<void>;
  /** Asks for a dotenv file and saves the values of the names the tasks use. Null when none was chosen. */
  importFile: (root: string) => Promise<{ imported: string[]; file: string } | null>;
}
