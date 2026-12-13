import { z } from "zod";
import { APP_NAME, PACKAGE_MANIFEST_FILE } from "../../shared/app-identity";
import type { PackageFinding } from "../../shared/extension-packages";
import type { ExtensionKind } from "./kinds";
import { isPlainLine, mistakenFor, mixesAlphabets } from "./text";

/** One line of text a person reads: nothing hidden, no line breaks, no spaces around it. */
export const plainText = (limit: number) => z.string().max(limit).refine(isPlainLine, "must be one line of plain text");

/** A mark as data: the window draws the shapes, so no image or SVG document is ever parsed. */
const icon = z.strictObject({
  viewBox: z.string().regex(/^-?\d{1,5}(?:\.\d{1,3})? -?\d{1,5}(?:\.\d{1,3})? \d{1,5}(?:\.\d{1,3})? \d{1,5}(?:\.\d{1,3})?$/),
  paths: z.array(z.strictObject({
    d: z.string().regex(/^[MmZzLlHhVvCcSsQqTtAa0-9eE+\-., ]+$/),
    fill: z.string().regex(/^(?:currentColor|none|white|black|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/),
  })).min(1).max(12).refine((paths) => paths.reduce((size, path) => size + path.d.length, 0) <= 8 * 1024, "must be at most 8 KB in total"),
});

/**
 * The fields every manifest has. A kind builds its schema from them, strictly:
 * `z.strictObject({ ...manifestFields, kind: z.literal("…"), … })`.
 */
export const manifestFields = {
  manifestVersion: z.literal(1),
  kind: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  name: plainText(40),
  description: plainText(160),
  /** The file with the package's logic, for a kind that has any. */
  logic: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}\.ts$/).optional(),
  icon: icon.optional(),
};
const commonManifest = z.looseObject(manifestFields);
export type PackageManifest = z.infer<typeof commonManifest>;

export type ParsedManifest = { ok: true; manifest: PackageManifest; kind: ExtensionKind } | { ok: false; findings: PackageFinding[]; title?: string };

/**
 * The manifest as its kind understands it (P3 and P4). `reserved` are the names of what DimSum ships: a package that
 * could be mistaken for one is refused.
 */
export function parseManifest(text: string | undefined, kinds: ReadonlyMap<string, ExtensionKind>, reserved: readonly string[]): ParsedManifest {
  const refuse = (message: string, title?: string, check = "P3"): ParsedManifest => ({ ok: false, findings: [{ check, message, file: PACKAGE_MANIFEST_FILE }], title });
  if (text === undefined) return refuse("The package has no manifest.");
  let json: unknown;
  try { json = JSON.parse(text); }
  catch (error) { return refuse(`The manifest isn't JSON: ${(error as Error).message}`); }
  // What a reviewer reads must be what DimSum acts on: no key twice, no letter hidden behind an escape.
  if (JSON.stringify(json) !== text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, "$1")) return refuse("The manifest must be plain JSON: every key once, and no character written as an escape that doesn't need one.");
  const common = commonManifest.safeParse(json);
  if (!common.success) return refuse(issues(common.error));
  const title = common.data.name;
  const kind = kinds.get(common.data.kind);
  if (!kind) return refuse(`This version of ${APP_NAME} has no extensions of the kind "${common.data.kind}".`, title);
  const own = kind.manifest.safeParse(json);
  if (!own.success) return refuse(issues(own.error), title);
  if (mixesAlphabets(title)) return refuse("The name mixes letters of different alphabets.", undefined, "P4");
  const taken = mistakenFor(title, reserved);
  if (taken) return refuse(`The name could be mistaken for ${taken}.`, undefined, "P4");
  return { ok: true, manifest: own.data, kind };
}

function issues(error: z.ZodError): string {
  return error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`).join("; ");
}
