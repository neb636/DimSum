import type { CodeReview } from "../../../shared/models";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { getPreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";

const MINUTE = 60_000;

/**
 * How long to leave a checkout before asking again on a focus or a timer, by what it last had. A finished review stays
 * finished, so only a change to the checkout (or a refresh) asks about it again.
 */
const WAIT: Record<CodeReview["state"] | "none", number> = { open: MINUTE / 2, draft: MINUTE / 2, none: 5 * MINUTE, merged: Infinity, closed: Infinity };

/** When each checkout (by workspace id) was last asked about in this run. */
const asked = new Map<string, number>();
const asking = new Set<string>();
/** A lookup asked for while one was running: it runs next, and the running one's answer is dropped as out of date. */
const queued = new Map<string, { refresh: boolean }>();

export const STATE_LABELS: Record<CodeReview["state"], string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

/**
 * Asks main for the pull request of a workspace's checkout and keeps the answer on the workspace. Checkouts are asked
 * about once per run, then no sooner than `WAIT` allows unless `now`. `refresh` also asks the host past main's cache.
 */
export async function lookUpReview(workspaceId: string, { now = false, refresh = false }: { now?: boolean; refresh?: boolean } = {}): Promise<void> {
  if (!getPreferences().showPullRequests) return;
  if (asking.has(workspaceId)) {
    // The checkout may have changed since the running lookup started; only one that must happen now waits its turn.
    if (now || refresh) queued.set(workspaceId, { refresh: refresh || Boolean(queued.get(workspaceId)?.refresh) });
    return;
  }
  const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
  if (!workspace?.path || isFilesWorkspace(workspace)) return;
  const last = asked.get(workspaceId);
  if (!now && !refresh && last !== undefined && Date.now() - last < WAIT[workspace.review?.state ?? "none"]) return;
  asking.add(workspaceId);
  asked.set(workspaceId, Date.now());
  try {
    const lookup = await window.workbench.review.forCheckout(workspace.path, refresh);
    // Unknown (offline, signed out, rate-limited) keeps whatever was shown, and a superseded answer isn't kept at all.
    if (lookup.known && !queued.has(workspaceId)) useWorkbenchStore.getState().setWorkspaceReview(workspaceId, lookup.review);
  } catch {
    // The folder is gone or no longer allowed; the row keeps its last answer.
  } finally {
    asking.delete(workspaceId);
  }
  const next = queued.get(workspaceId);
  if (next) {
    queued.delete(workspaceId);
    await lookUpReview(workspaceId, { now: true, refresh: next.refresh });
  }
}
