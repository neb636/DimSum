import type { PackageFinding } from "../../../../shared/extension-packages";
import { declaredArguments } from "./arguments";
import type { AgentProviderManifest } from "./manifest";

export const NOTES_FILE = "NOTES.md";
const REQUIRED = ["CLI", "Arguments", "Screen rules", "Not tested"];

/** P8: the notes have their headings, each once and with something under it, and say what every argument does. */
export function noteFindings(notes: string | undefined, manifest: AgentProviderManifest): PackageFinding[] {
  const finding = (message: string): PackageFinding => ({ check: "P8", message, file: NOTES_FILE });
  if (notes === undefined) return [finding(`The package needs ${NOTES_FILE}, with the headings ${REQUIRED.map((name) => `"## ${name}"`).join(", ")}.`)];
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of notes.split("\n")) {
    const name = /^## (.+?)\s*$/.exec(line)?.[1];
    if (name === undefined) { current?.push(line); continue; }
    if (sections.has(name)) return [finding(`"## ${name}" is there twice.`)];
    sections.set(name, current = []);
  }
  const missing = REQUIRED.filter((name) => !sections.get(name)?.some((line) => line.trim()));
  if (missing.length) return missing.map((name) => finding(`The notes have nothing under "## ${name}".`));
  const explained = sections.get("Arguments")!.join("\n");
  // As a word of its own: "--model" isn't explained by a line about "--model-dir".
  const unexplained = declaredArguments(manifest).filter((argument) => !new RegExp(`(?<![\\w-])${argument.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(explained));
  return unexplained.map((argument) => finding(`"## Arguments" doesn't say what ${argument} does.`));
}
