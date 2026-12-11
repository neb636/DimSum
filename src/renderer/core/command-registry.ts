import { validate, type CommandHandler, type CommandOptions } from "@dimsum/sdk";
import type { AgentCommandInfo } from "../../shared/agent-commands";
import { Registry } from "./registry";

export type { CommandHandler } from "@dimsum/sdk";

/**
 * The app's commands that user and workspace extensions may run: the ones the SDK guide documents. The rest are the
 * app's own wiring (file operations, sessions, workspaces) and may change; an extension that needs one asks for it to
 * be made public here, with its arguments documented.
 */
export const PUBLIC_APP_COMMANDS = new Set([
  "settings.open", "view.create", "view.activate", "view.close", "file.open", "worktree.new", "worktree.manage",
  "agent.composer.attach", "agent.composer.attachBytes", "agent.composer.setDraft", "agent.composer.setContext", "agent.composer.focus", "agent.composer.send",
]);

/** Who registered a command: the app (its own features and built-in extensions) or a user or workspace extension. */
export type CommandOwner = "app" | "extension";

interface CommandEntry {
  id: string;
  handler: CommandHandler;
  options?: CommandOptions;
  owner: CommandOwner;
}

/**
 * Commands by id. A workspace extension's commands belong to its workspace: `execute` finds them when its arguments
 * name that workspace (`{ workspaceId }`), which every workbench command does, or when the caller passes its scope.
 */
export class CommandRegistry {
  private readonly handlers = new Registry<CommandEntry>();

  register<TArgs = unknown, TResult = unknown>(id: string, handler: CommandHandler<TArgs, TResult>, scope?: string,
    options?: CommandOptions<TArgs>, owner: CommandOwner = "app"): () => void {
    try { return this.handlers.register({ id, handler: handler as CommandHandler, options: options as CommandOptions | undefined, owner }, scope); }
    catch { throw new Error(`Command already exists: ${id}`); }
  }

  /**
   * Runs a command. Arguments are checked against its schema first. `caller` "extension" (a user or workspace
   * extension) may run other extensions' commands and the app's public ones, not the app's internal wiring.
   */
  async execute<TResult = unknown>(id: string, args?: unknown, scope?: string, caller: CommandOwner = "app"): Promise<TResult> {
    const entry = this.handlers.get(id, scopeOf(args) ?? scope);
    if (!entry) throw new Error(`Unknown command: ${id}`);
    if (caller === "extension" && entry.owner === "app" && !PUBLIC_APP_COMMANDS.has(id)) {
      throw new Error(`${id} is one of the app's internal commands, which extensions can't run. The guide lists the ones they can.`);
    }
    const checked = entry.options?.args ? await validate(entry.options.args, args, `arguments for ${id}`) : args;
    return entry.handler(checked) as TResult;
  }

  /** The commands offered to agent sessions in workspace `scope` (`agents: true`): its own and the global ones. */
  agentCommands(scope: string): AgentCommandInfo[] {
    return this.handlers.list(scope).filter((entry) => entry.options?.agents).map((entry) => ({
      id: entry.id, title: entry.options?.title, description: entry.options?.description, args: entry.options?.args && jsonSchemaOf(entry.options.args),
    })).sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * Runs a command for an agent session in workspace `scope`: only one offered to agents, found in that workspace (or
   * globally) whatever its arguments name, with its arguments checked against its schema.
   */
  async executeForAgent(id: string, args: unknown, scope: string): Promise<unknown> {
    const entry = this.handlers.get(id, scope);
    if (!entry?.options?.agents) throw new Error(`There is no command ${id} for agents in this workspace. Run dimsum command list.`);
    const checked = entry.options.args ? await validate(entry.options.args, args, `arguments for ${id}`) : args;
    return entry.handler(checked);
  }

  has(id: string, scope?: string): boolean {
    return Boolean(this.handlers.get(id, scope));
  }
}

function scopeOf(args: unknown): string | undefined {
  const workspaceId = (args as { workspaceId?: unknown } | null | undefined)?.workspaceId;
  return typeof workspaceId === "string" ? workspaceId : undefined;
}

/** A Standard Schema's input as JSON Schema, when it implements Standard JSON Schema (zod 4 does); else undefined. */
function jsonSchemaOf(schema: unknown): unknown {
  const standard = (schema as { "~standard"?: { jsonSchema?: { input?: (options: { target: string }) => unknown } } })["~standard"];
  try { return standard?.jsonSchema?.input?.({ target: "draft-2020-12" }); } catch { return undefined; }
}
