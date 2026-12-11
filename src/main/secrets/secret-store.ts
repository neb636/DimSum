import { safeStorage } from "electron";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

interface StoredSecrets {
  version: 1;
  /** By repository folder, then by name: each value encrypted with the system's storage (`safeStorage`), base64. */
  repositories: Record<string, Record<string, string>>;
}

const READ_LIMIT = 8 * 1024 * 1024;

/**
 * Secrets kept per repository, so every worktree and the repository's own checkout share them. Values are encrypted
 * with the system's key store (the macOS Keychain, DPAPI, libsecret) and are decrypted only to start a task that
 * names them: nothing here returns a value to the renderer.
 */
export class SecretStore {
  private data: Promise<StoredSecrets> | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  /** False when the system offers no encrypted storage; then nothing can be saved. */
  available(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  async names(repository: string): Promise<string[]> {
    return Object.keys((await this.load()).repositories[repository] ?? {}).sort();
  }

  async set(repository: string, name: string, value: string): Promise<void> {
    if (!this.available()) throw new Error("This system offers no encrypted storage, so secrets can't be saved.");
    const encrypted = safeStorage.encryptString(value).toString("base64");
    await this.change((data) => { (data.repositories[repository] ??= {})[name] = encrypted; });
  }

  async delete(repository: string, name: string): Promise<void> {
    await this.change((data) => {
      const secrets = data.repositories[repository];
      if (!secrets) return;
      delete secrets[name];
      if (!Object.keys(secrets).length) delete data.repositories[repository];
    });
  }

  /** The values of the names that are set; the rest are left out. Only for a task's environment. */
  async values(repository: string, names: string[]): Promise<Record<string, string>> {
    const stored = (await this.load()).repositories[repository] ?? {};
    const values: Record<string, string> = {};
    for (const name of names) {
      const encrypted = stored[name];
      if (encrypted === undefined) continue;
      try { values[name] = safeStorage.decryptString(Buffer.from(encrypted, "base64")); }
      catch { throw new Error(`${name} can't be decrypted on this system any more. Set it again in Settings ▸ Secrets.`); }
    }
    return values;
  }

  private load(): Promise<StoredSecrets> {
    this.data ??= (async () => {
      try {
        const stat = await fs.lstat(this.file());
        if (!stat.isFile() || stat.size > READ_LIMIT) throw new Error("The secrets file isn't usable.");
        const parsed = JSON.parse(await fs.readFile(this.file(), "utf8")) as Partial<StoredSecrets>;
        if (parsed.version !== 1 || !parsed.repositories || typeof parsed.repositories !== "object") throw new Error("The secrets file isn't usable.");
        return { version: 1, repositories: parsed.repositories };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, repositories: {} };
        throw error;
      }
    })();
    // A file that couldn't be read is tried again next time rather than replaced.
    this.data.catch(() => { this.data = undefined; });
    return this.data;
  }

  /** Changes are written one at a time, beside the file and renamed into place, readable only by this account. */
  private change(edit: (data: StoredSecrets) => void): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => {
      const data = await this.load();
      edit(data);
      const file = this.file();
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomUUID()}.next`;
      await fs.writeFile(temporary, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      try { await fs.rename(temporary, file); }
      catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error; }
    });
    this.writing = next;
    return next;
  }
}

/**
 * `KEY=value` lines as a dotenv file has them: `export ` is allowed, `#` starts a comment outside quotes, double quotes
 * understand `\n`, `\t`, `\"` and `\\`, single quotes are literal. Later lines win.
 */
export function parseDotenv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(lines[index]!);
    if (!match) continue;
    let value = match[2]!;
    const quote = value[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      // A quoted value may run over several lines. In double quotes, a backslash escapes the next character.
      const closing = (body: string) => {
        for (let at = 0; at < body.length; at++) {
          if (quote === '"' && body[at] === "\\") at++;
          else if (body[at] === quote) return at;
        }
        return -1;
      };
      let body = value.slice(1);
      while (closing(body) < 0 && index + 1 < lines.length) body += `\n${lines[++index]}`;
      const end = closing(body);
      value = end < 0 ? body : body.slice(0, end);
      // Only these escapes mean something; any other backslash is part of the value.
      const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };
      if (quote === '"') value = value.replace(/\\([nrt"\\])/g, (_, next: string) => escapes[next]!);
    } else {
      // As the dotenv package reads it: an unquoted value ends at `#`. A value with `#` in it is quoted.
      value = value.replace(/#.*$/, "").trim();
    }
    values.set(match[1]!, value);
  }
  return values;
}
