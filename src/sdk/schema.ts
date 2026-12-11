// Standard Schema (https://standardschema.dev): the interface zod, valibot, arktype and others implement, so the SDK
// can check values against an extension's schema without depending on one library. The type is copied from the spec
// (it is meant to be copied); `validate` below is a small pure helper around it.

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
