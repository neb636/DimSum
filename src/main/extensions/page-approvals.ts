import path from "node:path";
import { z } from "zod";
import { APP_NAME } from "../../shared/app-identity";
import type { ApprovalNeeded, ExtensionListing } from "../../shared/dimsum";
import { dimsumHome } from "../dimsum-home";
import { askPerson, shortDigest } from "../extension-packages/approval";
import { SealedFile, type Seal } from "../extension-packages/seal";
import { forDialog } from "../extension-packages/text";
import type { ExtensionBundle } from "./bundler";

const approvalsSchema = z.strictObject({
  version: z.literal(1),
  /** By extension (its folder's name): the one version that may run, and the files it was built from. */
  extensions: z.record(z.string(), z.strictObject({ digest: z.string(), files: z.record(z.string(), z.string()), approvedAt: z.string() })),
});
type Approvals = z.infer<typeof approvalsSchema>;

/**
 * Which of the person's own page extensions may run. They run in the app's page with the app's access, and any agent
 * can write to `~/.dimsum/extensions/`, so each version needs the person's answer: the approval is for the hash of the
 * built script. Develop lets one extension's edits run without asking, and is forgotten when the app closes.
 */
export class PageApprovals {
  private readonly developing = new Set<string>();
  private readonly asking = new Map<string, Promise<boolean>>();
  private readonly file: () => SealedFile<Approvals>;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(file: () => string, seal: Seal) {
    this.file = () => new SealedFile(seal, file(), "page-extensions", approvalsSchema);
  }

  isDeveloping(name: string): boolean { return this.developing.has(name); }

  /** Undefined when this version may run. */
  async needed(name: string, { digest }: ExtensionBundle): Promise<ApprovalNeeded | undefined> {
    if (this.developing.has(name)) return undefined;
    const approved = await this.approved(name);
    return approved?.digest === digest ? undefined : approved ? "changed" : "new";
  }

  /** Asks the person to allow exactly `bundle`. An edit made while the question is open isn't covered by the answer. */
  request(listing: ExtensionListing, bundle: ExtensionBundle): Promise<boolean> {
    return this.once(`allow ${listing.name}`, async () => {
      const approved = await this.approved(listing.name);
      if (approved?.digest === bundle.digest) return true;
      const files = Object.keys(bundle.files);
      const allowed = await askPerson({
        title: "Allow extension?",
        message: `Allow ${approved ? "the changed version of " : ""}"${listing.name}" to run in ${APP_NAME}?`,
        detail: [
          folderOf(listing),
          approved ? changes(approved.files, bundle.files) : `Built from ${some(files)}.`,
          `It runs inside ${APP_NAME}, in every workspace, with the same access ${APP_NAME} has: your open workspaces, terminals and agent sessions. Only allow code you wrote or have read. An agent may have written it.`,
          `Version: ${shortDigest(bundle.digest)}. ${APP_NAME} asks again when it changes.`,
        ].join("\n\n"),
        allow: "Allow",
      });
      if (allowed) await this.approve(listing.name, bundle);
      return allowed;
    });
  }

  /** Turns Develop on, if the person agrees, or off. Resolves with whether it is on. */
  develop(listing: ExtensionListing, on: boolean): Promise<boolean> {
    if (!on) { this.developing.delete(listing.name); return Promise.resolve(false); }
    return this.once(`develop ${listing.name}`, async () => {
      if (this.developing.has(listing.name)) return true;
      const allowed = await askPerson({
        title: "Allow live edits?",
        message: `Run every edit to "${listing.name}" without asking?`,
        detail: [
          folderOf(listing),
          `Until ${APP_NAME} closes, whatever is saved to this extension runs at once, with the same access ${APP_NAME} has. That includes what agents save there. Turn this on only while you work on it.`,
          `Afterwards, ${APP_NAME} asks you to allow the version you ended up with.`,
        ].join("\n\n"),
        allow: "Allow live edits",
      });
      if (allowed) this.developing.add(listing.name);
      return allowed;
    });
  }

  /** One open question per extension and kind of question: asking again waits for the same answer. */
  private once(key: string, ask: () => Promise<boolean>): Promise<boolean> {
    const open = this.asking.get(key);
    if (open) return open;
    const request = ask().finally(() => this.asking.delete(key));
    this.asking.set(key, request);
    return request;
  }

  private async approved(name: string): Promise<Approvals["extensions"][string] | undefined> {
    const extensions = (await this.file().read())?.extensions;
    return extensions && Object.hasOwn(extensions, name) ? extensions[name] : undefined;
  }

  private approve(name: string, { digest, files }: ExtensionBundle): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => {
      const current = await this.file().read();
      await this.file().write({ version: 1, extensions: { ...current?.extensions, [name]: { digest, files, approvedAt: new Date().toISOString() } } });
    });
    this.writing = next;
    return next;
  }
}

const folderOf = (listing: ExtensionListing) => forDialog(path.join(dimsumHome(), path.dirname(listing.entry)), 500);
const some = (files: string[]) => `${files.slice(0, 6).map((file) => forDialog(file, 80)).join(", ")}${files.length > 6 ? ` and ${files.length - 6} more files` : ""}`;

function changes(before: Record<string, string>, now: Record<string, string>): string {
  const edited = Object.keys(now).filter((file) => Object.hasOwn(before, file) && before[file] !== now[file]);
  const added = Object.keys(now).filter((file) => !Object.hasOwn(before, file));
  const gone = Object.keys(before).filter((file) => !Object.hasOwn(now, file));
  const parts = [edited.length ? `edited ${some(edited)}` : "", added.length ? `new ${some(added)}` : "", gone.length ? `no longer used ${some(gone)}` : ""].filter(Boolean);
  // The same files can make another script: a setting beside them changed, or this version of the app builds differently.
  return parts.length ? `Changed since you allowed it: ${parts.join("; ")}.` : "Its files are the ones you allowed, but they are built differently now: a build setting or DimSum itself changed.";
}
