import { create } from "zustand";
import type { AgentFeedItem } from "../../shared/models";

/** Each agent view's feed, oldest first (its running session's; a new session starts it again). */
export const useAgentFeeds = create<{ views: Record<string, AgentFeedItem[]> }>(() => ({ views: {} }));

/** Entries of a view's feed that are new or changed (by id), and the ids of those its session let go. */
export function recordAgentFeed(viewId: string, items: AgentFeedItem[], dropped: string[]): void {
  if (!items.length && !dropped.length) return;
  const changed = new Map(items.map((item) => [item.id, item]));
  const gone = new Set(dropped);
  const next = (useAgentFeeds.getState().views[viewId] ?? []).flatMap((item) => gone.has(item.id) ? [] : [changed.get(item.id) ?? item]);
  const known = new Set(next.map((item) => item.id));
  for (const item of changed.values()) if (!known.has(item.id) && !gone.has(item.id)) next.push(item);
  // By time; entries of the same moment stay in the order they came.
  next.sort((a, b) => a.at - b.at);
  useAgentFeeds.setState((state) => ({ views: { ...state.views, [viewId]: next } }));
}

/** The view's session is gone, and its feed with it. */
export function forgetAgentFeed(viewId: string): void {
  if (!useAgentFeeds.getState().views[viewId]) return;
  useAgentFeeds.setState((state) => { const views = { ...state.views }; delete views[viewId]; return { views }; });
}
