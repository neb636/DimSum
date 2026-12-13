import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { readPackage, type PackageSnapshot } from "./snapshot";

/**
 * The installed copies: `<store>/<package>/<digest>/`. A copy is written once and never edited, and it is read through
 * the same checks and hashed again every time, so one that was altered doesn't count.
 */
export class PackageStore {
  constructor(private readonly folder: () => string) {}

  private copy(name: string, digest: string): string { return path.join(this.folder(), name, digest); }

  async put(name: string, snapshot: PackageSnapshot): Promise<void> {
    if (await this.get(name, snapshot.digest)) return;
    const target = this.copy(name, snapshot.digest);
    const partial = `${target}.${randomUUID()}.partial`;
    await fs.mkdir(partial, { recursive: true, mode: 0o700 });
    try {
      for (const [file, text] of snapshot.files) await fs.writeFile(path.join(partial, file), text, { mode: 0o400, flag: "wx" });
      // Whatever is there isn't that version: `get` just said so.
      await fs.rm(target, { recursive: true, force: true });
      await fs.rename(partial, target);
    } catch (error) { await fs.rm(partial, { recursive: true, force: true }).catch(() => undefined); throw error; }
  }

  /** The copy, if it is there and still is what its name says. */
  async get(name: string, digest: string): Promise<PackageSnapshot | undefined> {
    const read = await readPackage(this.copy(name, digest), true).catch(() => undefined);
    return read?.snapshot?.digest === digest ? read.snapshot : undefined;
  }

  /** Deletes every other copy of the package. */
  async keep(name: string, digests: readonly (string | undefined)[]): Promise<void> {
    const base = path.join(this.folder(), name);
    for (const entry of await fs.readdir(base, { withFileTypes: true }).catch(() => []))
      if (entry.isDirectory() && !digests.includes(entry.name)) await fs.rm(path.join(base, entry.name), { recursive: true, force: true });
  }
}
