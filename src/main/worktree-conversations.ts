import type { AgentProviderAdapter } from "./agent-provider";
import type { ExistingWorktree, SavedConversation } from "../shared/models";

// Enough to recognize a worktree by; the rest are older detours.
const TITLES = 3;

/**
 * Whether any provider has a conversation in one of `folders` (the same checkout by its listed and real path). A
 * provider that can't tell, or fails, counts as having one, so nothing is deleted on its account.
 */
export async function hasConversations(providers: readonly AgentProviderAdapter[], folders: string[]): Promise<boolean> {
  const found = await Promise.all(providers.flatMap((provider) => folders.map((folder) =>
    provider.hasConversations ? provider.hasConversations(folder).catch(() => true) : Promise.resolve(Boolean(provider.conversationTitles)))));
  return found.some(Boolean);
}

/**
 * Adds to each worktree what the agents' conversations there were called, from every provider that can tell. Only
 * reads the CLIs' own files; a provider that fails adds nothing.
 */
export async function withConversations<T extends ExistingWorktree>(providers: readonly AgentProviderAdapter[], worktrees: T[]): Promise<T[]> {
  return Promise.all(worktrees.map(async (worktree) => {
    const found = (await Promise.all(providers.map((provider) => provider.conversationTitles?.(worktree.path).catch(() => []) ?? []))).flat();
    const titles = [...new Set(found.sort((a, b) => b.at - a.at).map((item) => item.title))].slice(0, TITLES);
    return titles.length ? { ...worktree, conversations: titles } : worktree;
  }));
}

/**
 * Every conversation any provider saved in one of `folders` (the same checkout by its listed and real path), newest
 * first. Only reads the CLIs' own files; a provider that fails adds nothing.
 */
export async function conversationsIn(providers: readonly AgentProviderAdapter[], folders: string[]): Promise<SavedConversation[]> {
  const found = (await Promise.all(providers.flatMap((provider) => folders.map(async (folder) =>
    (await provider.conversations?.(folder).catch(() => []) ?? []).map((item) => ({ ...item, providerId: provider.id })))))).flat();
  const seen = new Set<string>();
  return found.sort((a, b) => b.at - a.at).filter((item) => {
    const key = `${item.providerId}\n${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
