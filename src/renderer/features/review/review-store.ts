import type { CodeReview } from "../../../shared/models";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { getPreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";

const MINUTE = 60_000;

/**
 * How long to leave a checkout before asking again on a focus or a timer, by what it last had. A finished review stays
 * finished, so only a change to the checkout (or a refresh) asks about it again.
 */
const WAIT: Record<CodeReview["state"] | "none", number> = { open: MINUTE, draft: MINUTE, none: 5 * MINUTE, merged: Infinity, closed: Infinity };

/** When each checkout (by workspace id) was last asked about in this run. */
const asked = new Map<string, number>();
const asking = new Set<string>();

export const STATE_LABELS: Record<CodeReview["state"], string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

/**
 * Asks main for the pull request of a workspace's checkout and keeps the answer on the workspace. Checkouts are asked
 * about once per run, then no sooner than `WAIT` allows unless `now`. `refresh` also asks the host past main's cache.
 */
export async function lookUpReview(workspaceId: string, { now = false, refresh = false }: { now?: boolean; refresh?: boolean } = {}): Promise<void> {
  if (!getPreferences().showPullRequests || asking.has(workspaceId)) return;
  const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
  if (!workspace?.path || isFilesWorkspace(workspace)) return;
  const last = asked.get(workspaceId);
  if (!now && !refresh && last !== undefined && Date.now() - last < WAIT[workspace.review?.state ?? "none"]) return;
  asking.add(workspaceId);
  asked.set(workspaceId, Date.now());
  try {
    const lookup = await window.workbench.review.forCheckout(workspace.path, refresh);
    // Unknown (offline, signed out, rate-limited) keeps whatever was shown.
    if (lookup.known) useWorkbenchStore.getState().setWorkspaceReview(workspaceId, lookup.review);
  } catch {
    // The folder is gone or no longer allowed; the row keeps its last answer.
  } finally {
    asking.delete(workspaceId);
  }
}
