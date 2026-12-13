import type { AgentProviderSource } from "../shared/models";
import type { AgentProviderAdapter } from "./agent-provider";

/**
 * Every agent CLI the app can run now. The built-in ones are always there and come first; others can be added and
 * removed while the app runs. Consumers ask when they need to know rather than keep a copy. A session holds the adapter
 * it started with, so removing a provider never touches the sessions running in it.
 */
export class AgentProviderRegistry {
  private readonly added = new Map<string, AgentProviderAdapter>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly builtin: readonly AgentProviderAdapter[]) {}

  list(): AgentProviderAdapter[] {
    return [...this.builtin, ...this.added.values()];
  }

  get(id: string): AgentProviderAdapter | undefined {
    return this.builtin.find((provider) => provider.id === id) ?? this.added.get(id);
  }

  /** Decided by how the adapter got here, never by what it says about itself. */
  sourceOf(provider: AgentProviderAdapter): AgentProviderSource {
    return this.builtin.includes(provider) ? "builtin" : "extension";
  }

  /** Adds an extension's provider. An id in use is refused, so nothing can stand in for another provider. Returns remove. */
  add(provider: AgentProviderAdapter): () => void {
    if (this.get(provider.id)) throw new Error(`An agent provider with the id ${provider.id} already exists.`);
    this.added.set(provider.id, provider);
    this.changed();
    return () => {
      if (this.added.get(provider.id) !== provider) return;
      this.added.delete(provider.id);
      this.changed();
    };
  }

  /** Something a provider says about itself is different now, such as its note. */
  refreshed(provider: AgentProviderAdapter): void {
    if (this.get(provider.id) === provider) this.changed();
  }

  /** Runs after a provider was added or removed, or says something else about itself. Returns unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
