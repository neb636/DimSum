import { useEffect } from "react";
import { create } from "zustand";
import type { AgentProviderInfo } from "../../../shared/models";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { rememberAgentModels, rememberDefaultHarness } from "./agent-models";
import { cliAgentProvider } from "./cli-agent-provider";
import { providerMark } from "./provider-mark";

interface AgentProvidersState {
  /** What the main process offers now, built-in providers first; undefined until it has answered once. */
  items?: AgentProviderInfo[];
  error?: string;
  /** The last word on every provider seen since the window opened, by id, so one that went can still be named. */
  known: Record<string, AgentProviderInfo>;
}

/** The agent providers, kept current as extensions add and remove them and as their CLIs are installed. */
const useStore = create<AgentProvidersState>(() => ({ known: {} }));

/** This window's registrations of extension providers. The built-in ones register with the app and never go. */
const registered = new Map<string, { identity: string; unregister: () => void }>();
const identityOf = ({ label, icon, capabilities }: AgentProviderInfo) => JSON.stringify([label, icon, capabilities]);

function registerExtensionProviders(items: AgentProviderInfo[]): void {
  const wanted = new Map(items.filter((item) => item.source === "extension").map((item) => [item.id, item]));
  for (const [id, entry] of registered) {
    const item = wanted.get(id);
    if (item && identityOf(item) === entry.identity) continue;
    entry.unregister();
    registered.delete(id);
  }
  for (const item of wanted.values()) {
    if (registered.has(item.id)) continue;
    // An id this window already uses for something else: the provider stays out rather than take its place.
    if (services.sessions.get(item.id)) { console.error(`The agent provider ${item.id} can't be offered: its id is in use.`); continue; }
    const provider = { ...cliAgentProvider(item.id, item.label, item.icon && providerMark(item.icon)), capabilities: item.capabilities ?? { planning: false } };
    registered.set(item.id, { identity: identityOf(item), unregister: services.sessions.register(provider) });
  }
}

function keep(items: AgentProviderInfo[]): void {
  registerExtensionProviders(items);
  rememberAgentModels(items);
  rememberDefaultHarness(items);
  useStore.setState((state) => ({ items, error: undefined, known: { ...state.known, ...Object.fromEntries(items.map((item) => [item.id, item])) } }));
}

/** Asks the main process again, which looks for each CLI anew. Never rejects: `error` says what went wrong. */
async function refresh(): Promise<void> {
  try { keep(await window.workbench.agent.providers()); }
  catch (error) { useStore.setState({ error: errorMessage(error) }); }
}

let first: Promise<void> | undefined;
/** Follows the provider list for as long as the window is open. */
export function startAgentProviders(): void {
  if (first) return;
  window.workbench.agent.onProvidersChanged(keep);
  useWorkbenchStore.subscribe((state, previous) => {
    const { items } = useStore.getState();
    if (items && state.preferences !== previous.preferences) rememberDefaultHarness(items);
  });
  first = refresh();
}

/** Resolves once the list has been read, so extension providers are registered. */
export const agentProvidersReady = (): Promise<void> => first ?? Promise.resolve();

/** The provider list, read again when the caller mounts. */
export function useAgentProviders(): AgentProvidersState {
  useEffect(() => { void refresh(); }, []);
  return useStore();
}

/** The last word on a provider, also after it went; undefined when this window never saw it. */
export const knownAgentProvider = (id: string): AgentProviderInfo | undefined => useStore.getState().known[id];

/** What a provider is called, also after it went; its id when this window never saw it. */
export const agentProviderName = (id: string): string => services.sessions.get(id)?.label ?? useStore.getState().known[id]?.label ?? id;

/** Why a session can't start or resume in a provider that isn't there. Built-in providers always are. */
export const missingProviderReason = (id: string): string => `${agentProviderName(id)} isn't available: the extension that adds it is off or was removed.`;
