import { create } from "zustand";
import type { AgentModelChoice, AgentModelSettings, AgentProviderInfo, Workspace } from "../../../shared/models";
import { repositoryOf } from "../../../shared/workspace-tree";
import { getPreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";

/** Models each provider's CLI currently offers, from discovery and its background refreshes. Not persisted. */
export const useAgentModels = create<Record<string, AgentModelChoice[]>>(() => ({}));

export function rememberAgentModels(providers: AgentProviderInfo[]): void {
  // Replaced, not merged: a provider that went takes its models along, so nothing offers to start it with another one.
  useAgentModels.setState(Object.fromEntries(providers.filter((item) => item.models?.length).map((item) => [item.id, item.models!])), true);
}

/**
 * The harness a view starts with until one is chosen: the one last chosen in its workspace when installed, else the
 * first installed. One that an extension adds is never picked for the person, only offered.
 */
export function defaultHarness(providers: AgentProviderInfo[], preferred?: string): string | undefined {
  const builtin = providers.filter((provider) => provider.source === "builtin");
  return (providers.find((provider) => provider.id === preferred && provider.available) ?? builtin.find((provider) => provider.available) ?? builtin[0])?.id;
}

/** Harnesses not turned off in Settings › AI providers, in discovery order. */
export function enabledHarnesses(providers: AgentProviderInfo[], disabled = getPreferences().disabledAgentProviders): AgentProviderInfo[] {
  return providers.filter((provider) => !disabled.includes(provider.id));
}

/** The first installed harness that is turned on, and every such one, from the last discovery. */
export const useDefaultHarness = create<{ id?: string; available: string[] }>(() => ({ available: [] }));

export function rememberDefaultHarness(providers: AgentProviderInfo[]): void {
  const enabled = enabledHarnesses(providers);
  useDefaultHarness.setState({ id: defaultHarness(enabled), available: enabled.filter((provider) => provider.available).map((provider) => provider.id) });
}

/** The harness last chosen in a workspace (kept on its repository), whether or not it is still installed. */
export function rememberedHarness(workspaces: readonly Workspace[], workspaceId: string | undefined): string | undefined {
  return repositoryOf(workspaces, workspaces.find((workspace) => workspace.id === workspaceId))?.agentProviderId;
}

/** The harness a new session in this workspace starts with, from the last discovery. */
export function workspaceHarness(workspaceId: string | undefined): string | undefined {
  const preferred = rememberedHarness(useWorkbenchStore.getState().workspaces, workspaceId);
  const { id, available } = useDefaultHarness.getState();
  return preferred && available.includes(preferred) ? preferred : id;
}

/**
 * The model and effort a new conversation launches with: the saved choice when the CLI still offers it, otherwise
 * null (nothing chosen).
 */
export function modelSettings(providerId: string, saved?: AgentModelSettings): AgentModelSettings | null {
  if (!saved) return null;
  const model = useAgentModels.getState()[providerId]?.find((choice) => choice.id === saved.model);
  if (!model) return null;
  const effort = saved.effort && model.efforts.includes(saved.effort) ? saved.effort : model.efforts.includes("medium") ? "medium" : model.efforts[0];
  return effort ? { model: model.id, effort } : { model: model.id };
}

/** A new conversation has to name its model whenever the harness offers any. */
export function needsModelChoice(providerId: string, saved?: AgentModelSettings): boolean {
  return Boolean(useAgentModels.getState()[providerId]?.length) && !modelSettings(providerId, saved);
}

export function modelLabel(providerId: string, settings: AgentModelSettings | null): string {
  if (!settings) return "the CLI's default model";
  const model = useAgentModels.getState()[providerId]?.find((choice) => choice.id === settings.model);
  return [model?.label ?? settings.model, settings.effort].filter(Boolean).join(" ");
}
