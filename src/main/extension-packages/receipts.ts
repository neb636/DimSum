import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { SealedFile, type Seal } from "./seal";

const receiptSchema = z.strictObject({
  version: z.literal(2),
  /** The package's folder name. */
  package: z.string(),
  /** The copy that was approved. */
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  kind: z.string(),
  /** The version of the kind's rules it was judged by. */
  rules: z.number().int(),
  /** Where its program was, for a kind that runs one. Anywhere else, the person is asked again. */
  program: z.string().optional(),
  /** The recordings it passed the tests on, and what they leave out. */
  evidence: z.strictObject({ digest: z.string(), notTested: z.array(z.string()) }).optional(),
  /** The review it passed: every criterion in it was answered with a pass, and the planted flaw was found. */
  review: z.strictObject({
    reviewer: z.strictObject({ id: z.string(), label: z.string(), model: z.string(), effort: z.string().optional() }),
    builder: z.string().optional(),
    criteria: z.array(z.string()),
    passes: z.number().int(), notes: z.number().int(), endedAt: z.string(),
  }).optional(),
  approvedAt: z.string(),
});
/** That the person approved one version of one package, and what it had passed by then. Version 1 knew no review, and counts for nothing. */
export type Receipt = z.infer<typeof receiptSchema>;

const RECEIPT_FILE = "receipt.json";

/** The receipts, each beside the copies it speaks for: `<store>/<package>/receipt.json`. */
export class Receipts {
  constructor(private readonly store: () => string, private readonly seal: Seal) {}

  private file(name: string): SealedFile<Receipt> {
    return new SealedFile(this.seal, path.join(this.store(), name, RECEIPT_FILE), `package-receipt:${name}`, receiptSchema);
  }

  async read(name: string): Promise<Receipt | undefined> {
    const receipt = await this.file(name).read();
    return receipt?.package === name ? receipt : undefined;
  }

  write(receipt: Receipt): Promise<void> {
    return this.file(receipt.package).write(receipt);
  }

  /** Whether there is a receipt at all, even one that doesn't count now. */
  exists(name: string): Promise<boolean> {
    return fs.lstat(path.join(this.store(), name, RECEIPT_FILE)).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT");
  }

  /** The packages that were ever approved here, whether or not their receipt still counts. Throws when it can't tell. */
  async known(): Promise<string[]> {
    const entries = await fs.readdir(this.store(), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const found = await Promise.all(names.map((name) => this.exists(name)));
    return names.filter((_, index) => found[index]);
  }
}
