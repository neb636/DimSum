import type { PersonCommand } from "./command-registry";
import { promptInput, promptPick } from "./prompts";
import { services } from "./services";

interface Property { type?: string | string[]; enum?: unknown[]; description?: string; title?: string }

/**
 * Asks the person for the required arguments a command wasn't given, going by its arguments' JSON Schema: a choice for
 * an enum or a yes/no, a line of text for a string or a number. So one command, declared once, can be run by an agent
 * with its arguments, by a key with the arguments its binding carries, and from the palette with nothing at all.
 * Undefined when the person dismissed a question.
 */
async function completeArgs(command: PersonCommand, given: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const schema = command.args as { properties?: Record<string, Property>; required?: string[] } | undefined;
  const args = { ...given };
  for (const name of schema?.required ?? []) {
    if (name === "workspaceId" || args[name] !== undefined) continue;
    const property = schema?.properties?.[name] ?? {};
    const title = `${command.title}: ${property.title ?? name}`;
    const type = Array.isArray(property.type) ? property.type.find((item) => item !== "null") : property.type;
    if (property.enum?.length && property.enum.every((value) => typeof value === "string")) {
      const choice = await promptPick({ title, placeholder: property.description, items: (property.enum as string[]).map((value) => ({ id: value, title: value })) });
      if (!choice) return undefined;
      args[name] = choice.id;
    } else if (type === "boolean") {
      const choice = await promptPick({ title, placeholder: property.description, items: [{ id: "yes", title: "Yes" }, { id: "no", title: "No" }] });
      if (!choice) return undefined;
      args[name] = choice.id === "yes";
    } else if (type === "string") {
      const text = await promptInput({ title, description: property.description });
      if (text === undefined) return undefined;
      args[name] = text;
    } else if (type === "number" || type === "integer") {
      const text = await promptInput({ title, description: property.description, validate: (value) => value.trim() && Number.isFinite(Number(value)) ? undefined : "Type a number." });
      if (text === undefined) return undefined;
      args[name] = Number(text);
    } else {
      throw new Error(`${command.title} needs ${name}, which can't be asked for here. Give it in a key binding's args.`);
    }
  }
  return args;
}

/**
 * Runs a command the way a person does, from the command palette or a key: in the workspace on screen (`scope`), with
 * `args` from the key binding, asking for what is still missing.
 */
export async function runPersonCommand(id: string, args: Record<string, unknown> | undefined, scope: string | undefined): Promise<void> {
  const command = services.commands.personCommand(id, scope);
  if (!command) throw new Error(`There is no command ${id} to run here.`);
  const complete = await completeArgs(command, args ?? {});
  if (complete) await services.commands.executeForPerson(id, complete, scope);
}
