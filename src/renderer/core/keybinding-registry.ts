import type { KeybindingDefinition } from "@dimsum/sdk";
import { registryChanged } from "./registry";

/** A default key, with the extension that gave it. */
export interface DefaultKeybinding extends KeybindingDefinition {
  owner: string;
}

/**
 * Default keys: what the app and extensions bind before the person's `keybindings.json` has its say. A workspace
 * extension's defaults apply in its own workspace only. Later registrations win a key, so an extension can take one
 * of the app's, and the person can always take it back.
 */
export class KeybindingRegistry {
  private readonly entries: { binding: DefaultKeybinding; scope?: string }[] = [];

  register(binding: DefaultKeybinding, scope?: string): () => void {
    const entry = { binding, scope };
    this.entries.push(entry);
    registryChanged();
    return () => {
      const index = this.entries.indexOf(entry);
      if (index < 0) return;
      this.entries.splice(index, 1);
      registryChanged();
    };
  }

  /** Global defaults, then those of workspace `scope`, each in the order it was registered. */
  defaults(scope?: string): DefaultKeybinding[] {
    return [...this.entries.filter((entry) => !entry.scope), ...this.entries.filter((entry) => entry.scope && entry.scope === scope)].map((entry) => entry.binding);
  }
}
