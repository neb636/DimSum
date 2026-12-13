import { safeStorage } from "electron";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";

const READ_LIMIT = 4 * 1024 * 1024;

/** Written beside the file and renamed into place, readable only by this account. */
async function writePrivate(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.next`;
  await fs.writeFile(temporary, text, { mode: 0o600, flag: "wx" });
  try { await fs.rename(temporary, file); }
  catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error; }
}

/**
 * Marks what the person approved, so a file written by anything else counts for nothing. The key is kept encrypted by
 * the system's key store (`safeStorage`). This makes forging an approval harder; it isn't a boundary against a program
 * that has the person's full access (plans/generated-extensions/security-and-review.md, "Who could cause it").
 */
export class Seal {
  private key?: Promise<Buffer | undefined>;
  private creating?: Promise<Buffer>;

  constructor(private readonly file: () => string) {}

  /** Undefined when there is no key, or the system won't decrypt it now. Only a key that was read is remembered. */
  private load(): Promise<Buffer | undefined> {
    this.key ??= (async () => {
      const encrypted = await fs.readFile(this.file(), "utf8");
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
      const key = Buffer.from(result, "base64");
      return key.length === 32 ? key : undefined;
    })().catch(() => undefined).then((key) => { if (!key) this.key = undefined; return key; });
    return this.key;
  }

  async verify(purpose: string, text: string, seal: string): Promise<boolean> {
    const key = await this.load();
    if (!key) return false;
    const expected = mac(key, purpose, text);
    const given = Buffer.from(seal, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  async sign(purpose: string, text: string): Promise<string> {
    const key = await this.load() ?? await (this.creating ??= this.create().finally(() => { this.creating = undefined; }));
    return mac(key, purpose, text).toString("hex");
  }

  /** A new key, when there is none that can be read. Whatever an old one sealed has to be approved again. */
  private async create(): Promise<Buffer> {
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error("This system offers no encrypted storage, so an approval can't be kept.");
    const key = randomBytes(32);
    const encrypted = await safeStorage.encryptStringAsync(key.toString("base64"));
    await writePrivate(this.file(), encrypted.toString("base64"));
    this.key = Promise.resolve(key);
    return key;
  }
}

const mac = (key: Buffer, purpose: string, text: string) => createHmac("sha256", key).update(JSON.stringify([purpose, text])).digest();
const envelope = z.strictObject({ body: z.string(), seal: z.string() });

/** A JSON file that only counts with a valid seal for `purpose`, which keeps one file from standing in for another. */
export class SealedFile<T> {
  constructor(private readonly seal: Seal, private readonly file: string, private readonly purpose: string, private readonly schema: z.ZodType<T>, private readonly limit = READ_LIMIT) {}

  /** Undefined when it is missing, altered, sealed for something else, or not what it should hold. */
  async read(): Promise<T | undefined> {
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile() || stat.size > this.limit) return undefined;
      const { body, seal } = envelope.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
      return await this.seal.verify(this.purpose, body, seal) ? this.schema.parse(JSON.parse(body)) : undefined;
    } catch { return undefined; }
  }

  async write(value: T): Promise<void> {
    const body = JSON.stringify(value);
    await writePrivate(this.file, JSON.stringify({ body, seal: await this.seal.sign(this.purpose, body) }));
  }
}
