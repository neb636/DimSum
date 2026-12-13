import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AGENT_GUIDE_FILE, APP_DIR, APP_NAME, EXTENSIONS_DIR, SDK_TYPES_DIR } from "../../shared/app-identity";
import type { PackageListing } from "../../shared/extension-packages";
import { dimsumHome, sdkFolder } from "../dimsum-home";
import { packageFolders } from "../extensions/catalog";
import type { ExtensionKind, KindAuthoring } from "./kinds";

// How a package's folder comes to be, and what an agent finds in it. Everything here is a draft like any other: nothing
// about having made the folder makes its contents count for more.

const extensionsFolder = () => path.join(dimsumHome(), EXTENSIONS_DIR);
const exists = (file: string) => fs.lstat(file).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });

/**
 * The folder of a package, by the path a window may be granted as a workspace: always one that really is right inside
 * `~/.dimsum/extensions/`, so never that folder itself, or what a link in it points to.
 */
export async function packageSource(name: string): Promise<string> {
  if (!(await packageFolders()).includes(name)) throw new Error("There is no such extension.");
  const folder = path.join(extensionsFolder(), name);
  if (path.dirname(await fs.realpath(folder)) !== await fs.realpath(extensionsFolder())) throw new Error(`${folder} is a link to another folder.`);
  return folder;
}

/** This name for a new folder, with a number when something else has it. */
export async function freeFolder(wanted: string): Promise<string> {
  for (let count = 1; count < 100; count++) {
    const name = count === 1 ? wanted : `${wanted}-${count}`;
    if (!await exists(path.join(extensionsFolder(), name))) return name;
  }
  throw new Error(`There are too many folders called ${wanted} in ~/${APP_DIR}/${EXTENSIONS_DIR}.`);
}

/** Writes a new package beside the others and puts it in place whole, so nothing ever sees half of one. */
export async function createPackage(name: string, files: Readonly<Record<string, string>>, kind: ExtensionKind): Promise<void> {
  // A name that starts with a dot is no extension's, so nothing looks at it before it is renamed.
  const building = path.join(extensionsFolder(), `.${name}.${randomUUID()}`);
  await fs.mkdir(building, { recursive: true });
  try {
    for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(building, file), text, { flag: "wx" });
    await writeKit(building, kind);
    if (await exists(path.join(extensionsFolder(), name))) throw new Error(`~/${APP_DIR}/${EXTENSIONS_DIR}/${name} already exists.`);
    await fs.rename(building, path.join(extensionsFolder(), name));
  } catch (error) {
    await fs.rm(building, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Puts this version of the guide, the types and the manifest's schema into a package's folder. None of it is part of the
 * package. Whatever was there is replaced, never followed: the folder is open to anyone who can write to it.
 */
export async function writeKit(folder: string, kind: ExtensionKind): Promise<void> {
  const { guide, types } = authoringOf(kind);
  const sdk = sdkFolder();
  const replace = async (name: string, text: string) => {
    const temporary = path.join(folder, `.${name}.${randomUUID()}.next`);
    await fs.writeFile(temporary, text, { flag: "wx" });
    try { await fs.rename(temporary, path.join(folder, name)); }
    catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error; }
  };
  await replace(AGENT_GUIDE_FILE, await fs.readFile(path.join(sdk, "reference", guide), "utf8"));
  const own = path.join(folder, SDK_TYPES_DIR);
  await fs.rm(own, { recursive: true, force: true });
  await fs.mkdir(own);
  for (const file of types.files) {
    await fs.mkdir(path.join(own, path.dirname(file)), { recursive: true });
    await fs.writeFile(path.join(own, file), await fs.readFile(path.join(sdk, "types", file)), { flag: "wx" });
  }
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  await fs.writeFile(path.join(own, "extension.schema.json"), json(z.toJSONSchema(kind.manifest, { unrepresentable: "any" })), { flag: "wx" });
  await fs.writeFile(path.join(own, "tsconfig.json"), json({
    compilerOptions: { target: "ES2022", lib: ["ES2022"], types: [], module: "ESNext", moduleResolution: "Bundler", strict: true, noEmit: true, skipLibCheck: true, paths: { [types.module]: [`./${types.files[0]}`] } },
    include: ["../*.ts"],
  }), { flag: "wx" });
}

function authoringOf(kind: ExtensionKind): KindAuthoring {
  if (!kind.authoring) throw new Error(`${APP_NAME} has no guide for building this kind of extension.`);
  return kind.authoring;
}

/**
 * A link the person typed, as one address without anything else in it. It goes into a prompt, so what could end the line
 * it stands in, or read as words after it, is refused, not cleaned up.
 */
export function documentationLink(text: string): string {
  const typed = text.trim();
  const refuse = (why: string) => new Error(`The documentation link ${why}.`);
  if (/\s/.test(typed)) throw refuse("must be one address, without spaces");
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`);
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) throw refuse("must be a web address, such as https://example.com/docs");
  if (url.username || url.password) throw refuse("has a user name or a password in it. Leave them out");
  if (url.href.length > 500 || !/^[!#-;=?-[\]_a-z~]+$/.test(url.href)) throw refuse("is too long, or has characters an address shouldn't have");
  return url.href;
}

const GUIDE = `Read ${AGENT_GUIDE_FILE} in this folder first, and follow it.`;

/** What to ask the agent for a package that was just made. `task` is the kind's own. */
export const firstPrompt = (task: string) => `${task}\n\nThis folder is the extension. ${GUIDE} It says what to write, how ${APP_NAME} records the program, and how to check your work.`;

const REVISE = "Ask me what to change. The version I allowed keeps running until a new one has passed everything.";
const NEXT: Record<PackageListing["state"], string> = {
  draft: "The checks found something. Run `dimsum extension check`, fix what it says, and go on from there.",
  "needs-recordings": "It passes the checks, and its program still has to be recorded. `dimsum extension status` lists the scenes.",
  "needs-tests": "Everything needed is recorded, but this version doesn't pass the tests on the recordings yet. Run `dimsum extension check`.",
  tested: "It passes its tests. Go through the list at the end of the guide, finish what is missing, then run `dimsum extension ready`.",
  "ready-for-review": "It is ready for its review, which I start. Ask me what to change before that: any change makes a new version.",
  reviewing: "It is being reviewed. Don't change its files until that is over. `dimsum extension status` says when.",
  "review-failed": "It failed its review. `dimsum extension status` lists what the reviewers found. They are other agents and can be wrong, so compare each finding with the recorded screens. "
    + "Fix the cause, or answer it in NOTES.md under \"## Answers\". Then run `dimsum extension check`, and `dimsum extension ready` once everything passes.",
  "needs-review": "It passes the checks. `dimsum extension status` says what is missing.",
  "waiting-for-approval": "It passed its review and waits for me to allow it. Ask me what to change: any change makes a new version, which is reviewed again.",
  on: REVISE, off: REVISE,
  failed: "The version I allowed couldn't start. `dimsum extension status` says why.",
  stopped: "The version I allowed stopped giving usable answers. `dimsum extension status` says why. Find out which screen it didn't understand.",
};

/**
 * What to ask the agent next. It names no finding itself: those hold words of reviewers and of the package, which the
 * agent reads as the output of a command, not as part of what the person asks.
 */
export const nextPrompt = ({ state, next }: PackageListing) => `Continue building the ${APP_NAME} extension in this folder. ${GUIDE}\n\n${NEXT[next ?? state]}`;
