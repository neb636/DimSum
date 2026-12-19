// Standard Schema (https://standardschema.dev): the interface zod, valibot, arktype and others implement, so the SDK
// can check values against an extension's schema without depending on one library. The type is copied from the spec
// (it is meant to be copied); `validate` below is a small pure helper around it.

import { argsJsonSchema, checkArgs } from "../shared/args";
import type { TaskArgSpec, TaskArgValue } from "../shared/task-types";

/** The Standard Schema interface, version 1. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

// eslint-disable-next-line @typescript-eslint/no-namespace -- the spec's own shape, kept so its types line up exactly.
export declare namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>;
    readonly types?: Types<Input, Output> | undefined;
  }
  export type Result<Output> = SuccessResult<Output> | FailureResult;
  export interface SuccessResult<Output> { readonly value: Output; readonly issues?: undefined }
  export interface FailureResult { readonly issues: ReadonlyArray<Issue> }
  export interface Issue { readonly message: string; readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined }
  export interface PathSegment { readonly key: PropertyKey }
  export interface Types<Input = unknown, Output = Input> { readonly input: Input; readonly output: Output }
  export type InferInput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["input"];
  export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["output"];
}

/** Checks `value` against `schema`: the parsed value, or an Error listing what was wrong (`what` names the value). */
export async function validate<Output>(schema: StandardSchemaV1<unknown, Output>, value: unknown, what = "value"): Promise<Output> {
  const result = await schema["~standard"].validate(value);
  if (!result.issues) return result.value;
  const issues = result.issues.slice(0, 5).map((issue) => {
    const path = issue.path?.map((part) => String(typeof part === "object" ? part.key : part)).join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  throw new Error(`Invalid ${what}: ${issues.join("; ")}`);
}

/**
 * A command's arguments, declared the way `tasks.json` declares a task's: `{ scene: { type: "string" }, quality:
 * { type: "string", enum: ["draft", "final"], default: "draft" } }`. An argument without `default` or `optional` must
 * be given. The result goes in a command's `args`: calls are checked against it and defaults filled in, agents are
 * told the arguments as JSON Schema, and the command palette asks the person for the ones still missing. Needs no
 * schema library. `workspaceId` passes through undeclared, since every command a person runs is given it.
 */
export function commandArgs<TArgs = Record<string, TaskArgValue> & { workspaceId?: string }>(specs: Record<string, TaskArgSpec>): StandardSchemaV1<unknown, TArgs> {
  const jsonSchema = () => argsJsonSchema(specs);
  return {
    "~standard": {
      version: 1,
      vendor: "dimsum",
      validate: (value) => {
        if (value !== undefined && (typeof value !== "object" || value === null || Array.isArray(value))) return { issues: [{ message: "Arguments are an object." }] };
        const { workspaceId, ...given } = (value ?? {}) as Record<string, unknown>;
        const own = Object.hasOwn(specs, "workspaceId");
        try {
          const values = checkArgs("This command", specs, own ? { ...given, ...(workspaceId === undefined ? {} : { workspaceId }) } : given);
          return { value: (own || typeof workspaceId !== "string" ? values : { ...values, workspaceId }) as TArgs };
        } catch (error) {
          return { issues: [{ message: error instanceof Error ? error.message : String(error) }] };
        }
      },
      // Standard JSON Schema: what `dimsum command describe` shows agents and the palette reads.
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    } as StandardSchemaV1.Props<unknown, TArgs>,
  };
}
