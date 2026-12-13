import { setTimeout as sleep } from "node:timers/promises";
import type { AgentModelChoice } from "../shared/models";
import type { AgentProviderAdapter } from "./agent-provider";
import type { AgentProviderRegistry } from "./agent-provider-registry";
import { readCliOutput } from "./cli-output";
import { providerProgram } from "./executables";

const REFRESH_EVERY_MS = 30 * 60_000;
const EMPTY_RETRY_MS = 5_000;
// What a CLI lists becomes its launch arguments, so nothing that could read as a flag or break out of a quoted value.
// A slash separates a provider from its model (OpenCode's `provider/model`).
const MODEL_ID = /^[A-Za-z0-9][\w.:[\]/-]{0,99}$/;
const EFFORT = /^[a-z]{1,20}$/;

/** The models each CLI currently offers, read at startup and every 30 minutes. Kept in memory; until a read succeeds, the adapter's own list. */
export class AgentModelCatalogue {
  // By adapter rather than id: a provider that goes and comes back as a new version starts without the old one's list.
  private readonly fetched = new WeakMap<AgentProviderAdapter, AgentModelChoice[]>();
  /** The latest read of each provider, finished or not. */
  private readonly reads = new WeakMap<AgentProviderAdapter, { running: boolean; result: Promise<boolean> }>();
  private timer?: ReturnType<typeof setInterval>;
  private stopWatching?: () => void;

  constructor(private readonly providers: AgentProviderRegistry) {}

  modelsFor(provider: AgentProviderAdapter): AgentModelChoice[] | undefined {
    return this.fetched.get(provider) ?? provider.models;
  }

  /** `onChange` runs after a refresh that changed some provider's list. */
  start(onChange: () => void): void {
    const refresh = (providers = this.providers.list()) => void this.refresh(providers).then((changed) => { if (changed) onChange(); });
    refresh();
    this.timer = setInterval(refresh, REFRESH_EVERY_MS);
    this.stopWatching = this.providers.onChange(() => refresh(this.providers.list().filter((provider) => !this.reads.has(provider))));
  }

  stop(): void {
    clearInterval(this.timer);
    this.stopWatching?.();
  }

  /** Resolves true when a list changed. A read still running is joined rather than started again. */
  private async refresh(providers: AgentProviderAdapter[]): Promise<boolean> {
    const changes = await Promise.all(providers.map((provider) => {
      const last = this.reads.get(provider);
      if (last?.running) return last.result;
      const read = { running: true, result: this.read(provider).finally(() => { read.running = false; }) };
      this.reads.set(provider, read);
      return read.result;
    }));
    return changes.some(Boolean);
  }

  private async read(provider: AgentProviderAdapter): Promise<boolean> {
    const listing = provider.listModels;
    if (!listing) return false;
    const { program } = providerProgram(provider);
    if (!program) return false;
    const list = async () => listing.parse(await readCliOutput(program, listing))
      .filter((model) => MODEL_ID.test(model.id))
      .map((model) => ({ ...model, efforts: model.efforts.filter((effort) => EFFORT.test(effort)) }));
    try {
      let models = await list();
      // A CLI that loads its list in the background (OpenCode's service) can answer an empty one the first time.
      if (!models.length) { await sleep(EMPTY_RETRY_MS); models = await list(); }
      if (!models.length) return false;
      const changed = JSON.stringify(models) !== JSON.stringify(this.modelsFor(provider));
      this.fetched.set(provider, models);
      return changed;
    } catch {
      // Whatever it printed may include account details, so only the fact is logged.
      console.warn(`Could not read ${provider.label}'s model list; keeping the last one.`);
      return false;
    }
  }
}
