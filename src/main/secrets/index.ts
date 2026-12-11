import { BrowserWindow, dialog } from "electron";
import { promises as fs } from "node:fs";
import { SECRETS_IPC, secretDeleteSchema, secretSetSchema, secretsStatusRequestSchema } from "../../shared/tasks";
import type { SecretsStatus } from "../../shared/task-types";
import { handle } from "../ipc";
import { parseDotenv, type SecretStore } from "./secret-store";

const DOTENV_LIMIT = 256 * 1024;

export interface SecretsHost {
  /** A granted workspace folder, or a refusal. */
  resolve: (root: string) => Promise<string>;
  /** The repository folder a workspace folder belongs to: the same for its worktrees and its own checkout. */
  repository: (root: string) => Promise<string>;
  /** The secret names the workspace's tasks use, each with the tasks that use it. */
  declared: (root: string) => Promise<Map<string, string[]>>;
}

/**
 * The renderer's side of secrets: write-only. It learns names and whether each is set, saves a value the person typed
 * into the app's own masked field, deletes one, or imports from a dotenv file the person picks in a system dialog.
 * No channel returns a value.
 */
export function registerSecrets(store: SecretStore, host: SecretsHost): void {
  const repositoryOf = async (root: string) => { await host.resolve(root); return host.repository(root); };
  handle(SECRETS_IPC.status, async (_event, input): Promise<SecretsStatus> => {
    const { root } = secretsStatusRequestSchema.parse(input);
    const repository = await repositoryOf(root);
    const [declared, stored] = await Promise.all([host.declared(root).catch(() => new Map<string, string[]>()), store.names(repository)]);
    const set = new Set(stored);
    const names = [...new Set([...declared.keys(), ...stored])].sort();
    return { repository, available: store.available(), secrets: names.map((name) => ({ name, set: set.has(name), tasks: declared.get(name) ?? [] })) };
  });
  handle(SECRETS_IPC.set, async (_event, input) => {
    const { root, name, value } = secretSetSchema.parse(input);
    await store.set(await repositoryOf(root), name, value);
  });
  handle(SECRETS_IPC.delete, async (_event, input) => {
    const { root, name } = secretDeleteSchema.parse(input);
    await store.delete(await repositoryOf(root), name);
  });
  handle(SECRETS_IPC.importFile, async (event, input) => {
    const { root } = secretsStatusRequestSchema.parse(input);
    const repository = await repositoryOf(root);
    const declared = await host.declared(root);
    if (!declared.size) throw new Error("This workspace's tasks use no secrets, so there is nothing to import.");
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = { title: "Import secrets from a .env file", defaultPath: repository, buttonLabel: "Import", properties: ["openFile", "showHiddenFiles"] };
    const chosen = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const file = chosen.canceled ? undefined : chosen.filePaths[0];
    if (!file) return null;
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > DOTENV_LIMIT) throw new Error("Choose a .env file under 256 KB.");
    const values = parseDotenv(await fs.readFile(file, "utf8"));
    // Only what the tasks use: the rest of the file stays where it is.
    const imported = [...declared.keys()].filter((name) => values.get(name));
    for (const name of imported) await store.set(repository, name, values.get(name)!);
    return { imported, file };
  });
}
