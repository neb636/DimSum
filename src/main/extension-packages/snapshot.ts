import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { AGENT_GUIDE_FILE, PACKAGE_MANIFEST_FILE } from "../../shared/app-identity";
import type { PackageFinding } from "../../shared/extension-packages";
import { hiddenCharacter } from "./text";

/** P1: a reviewer must be able to read all of a package. The largest built-in adapter is about 17 KB. The size holds for each file, and for all logic together. */
const FILE_LIMIT = 20;
const BYTE_LIMIT = 64 * 1024;
/** P2: a line a person can read without scrolling. A manifest's icon is path data, which can't be broken into lines. */
const LINE_LIMIT = 200;
const MANIFEST_LINE_LIMIT = 1_000;
/** P2: a run no name, word or address reaches: data that can't be read. */
const ENCODED = /[A-Za-z0-9+/=_]{100,}|(?:\\x[0-9a-fA-F]{2}){12,}|(?:\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})){12,}/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A package's files at one moment, named by what they contain. Every step after this one reads only this. */
export interface PackageSnapshot {
  /** SHA-256 of the sorted list of names, sizes and file hashes. */
  digest: string;
  files: ReadonlyMap<string, string>;
}

/**
 * What isn't part of the package, and so is never copied or read: the guide, and everything whose name starts with a dot.
 * That is the SDK's types and the status file, which DimSum puts there, and what others leave in a folder people and
 * agents work in, such as Finder or a harness that keeps a project's settings. No file of a package has such a name.
 */
function isBeside(name: string): boolean {
  return name === AGENT_GUIDE_FILE || name.startsWith(".");
}

/**
 * Reads a package folder, refusing anything that isn't an ordinary, readable text file right inside it (P1 and P2).
 * There is a snapshot only when nothing was found. `installed`: a copy in the store, where no other file belongs.
 */
export async function readPackage(folder: string, installed = false): Promise<{ snapshot: PackageSnapshot } | { snapshot?: undefined; findings: PackageFinding[] }> {
  const findings: PackageFinding[] = [];
  const refuse = (message: string, file?: string, line?: number, check = "P1") => { findings.push({ check, message, ...(file ? { file } : {}), ...(line ? { line } : {}) }); };
  const root = await fs.lstat(folder);
  if (!root.isDirectory()) return { findings: [{ check: "P1", message: "The package isn't a folder." }] };
  const entries = (await fs.readdir(folder, { withFileTypes: true })).filter((entry) => installed || !isBeside(entry.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  if (entries.length > FILE_LIMIT) return { findings: [{ check: "P1", message: `The package has ${entries.length} files. At most ${FILE_LIMIT} are allowed.` }] };
  const files = new Map<string, string>();
  const hashes: [string, number, string][] = [];
  let logic = 0;
  for (const entry of entries) {
    const name = entry.name;
    const shown = JSON.stringify(name).slice(1, -1);
    if (entry.isSymbolicLink()) { refuse("Links aren't allowed: a package contains its own files.", shown); continue; }
    if (!entry.isFile()) { refuse("Only files are allowed, right inside the package's folder.", shown); continue; }
    if (!FILE_NAME.test(name)) { refuse("File names use letters, digits, dots, dashes and underscores.", shown); continue; }
    const read = await readFile(path.join(folder, name));
    if ("problem" in read) { refuse(read.problem, name); continue; }
    if (name.endsWith(".ts")) logic += read.bytes.length;
    if (logic > BYTE_LIMIT) { refuse(`The logic is larger than ${BYTE_LIMIT / 1024} KB in total.`); break; }
    let text: string;
    // `ignoreBOM` keeps a byte order mark in the text, where it counts as the hidden character it is.
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(read.bytes); }
    catch { refuse("The file isn't UTF-8 text.", name, undefined, "P2"); continue; }
    const hidden = hiddenCharacter(text);
    if (hidden) refuse(`The file has a character that can't be seen (${hidden.code}).`, name, hidden.line, "P2");
    const limit = name === PACKAGE_MANIFEST_FILE ? MANIFEST_LINE_LIMIT : LINE_LIMIT;
    const lines = text.split("\n");
    const long = lines.findIndex((line) => line.length > limit);
    if (long >= 0) refuse(`The line is longer than ${limit} characters.`, name, long + 1, "P2");
    const encoded = lines.findIndex((line) => ENCODED.test(line));
    if (encoded >= 0) refuse("The line has a long encoded string. A reviewer must be able to read everything.", name, encoded + 1, "P2");
    files.set(name, text);
    hashes.push([name, read.bytes.length, createHash("sha256").update(read.bytes).digest("hex")]);
  }
  return findings.length ? { findings } : { snapshot: { digest: createHash("sha256").update(JSON.stringify(hashes)).digest("hex"), files } };
}

/** Opens without following a link or waiting on a pipe, and judges the file it opened, not the name it had before. */
async function readFile(file: string): Promise<{ bytes: Buffer } | { problem: string }> {
  let handle: fs.FileHandle;
  try { handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) { return { problem: `The file can't be read (${(error as NodeJS.ErrnoException).code ?? "unknown"}).` }; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { problem: "Only ordinary files are allowed." };
    // Another name for a file somewhere else, which would bring that file's contents into the package.
    if (stat.nlink > 1) return { problem: "Hard links aren't allowed: a package contains its own files." };
    const buffer = Buffer.alloc(BYTE_LIMIT + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      length += bytesRead;
      if (!bytesRead || length === buffer.length) break;
    }
    if (length > BYTE_LIMIT) return { problem: `The file is larger than ${BYTE_LIMIT / 1024} KB.` };
    return { bytes: buffer.subarray(0, length) };
  } finally { await handle.close(); }
}
