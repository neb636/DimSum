// Declared arguments: the small part of JSON Schema a task's `args` and a command's `commandArgs` are written in.
// Pure (no Node, DOM or schema library), so the SDK can build on it.
import type { TaskArgSpec, TaskArgValue } from "./task-types";

export const STRING_LIMIT = 1000;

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

/** Checks values against the declarations and fills in defaults. `owner` names whose they are. Throws with a readable message. */
export function checkArgs(owner: string, specs: Record<string, TaskArgSpec>, given: Record<string, unknown>): Record<string, TaskArgValue> {
  const unknown = Object.keys(given).filter((name) => !Object.hasOwn(specs, name));
  if (unknown.length) throw new Error(`${owner} has no argument ${unknown.join(", ")}.`);
  const values: Record<string, TaskArgValue> = {};
  for (const [name, spec] of Object.entries(specs)) {
    const value = given[name] ?? spec.default;
    if (value === undefined || value === null) {
      if (!spec.optional) throw new Error(`${owner} needs ${name}.`);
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

/** The declarations as a JSON Schema object: an argument without `default` or `optional` is required. */
export function argsJsonSchema(specs: Record<string, TaskArgSpec>): { type: "object"; properties: Record<string, unknown>; required: string[] } {
  const properties: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(specs)) properties[name] = Object.fromEntries(Object.entries(spec).filter(([key]) => key !== "optional"));
  return { type: "object", properties, required: Object.entries(specs).filter(([, spec]) => !spec.optional && spec.default === undefined).map(([name]) => name) };
}
