import { useEffect, useRef } from "react";
import type { WidgetProps } from "../../core/widget-registry";
import type { CodeReview, Workspace } from "../../../shared/models";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { usePreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";
import { useViewStatuses } from "../../core/view-status";
import { MergedIcon, PullRequestClosedIcon, PullRequestDraftIcon, PullRequestIcon } from "../../ui/icons";
import { useSourceControlStatus } from "../source-control/source-control-store";
import { lookUpReview, STATE_LABELS } from "./review-store";

/** How often a checkout is asked about while one of its sessions works, or while it's active with an open pull request. */
const EVERY_MS = 30_000;
/** Past main's 5 s reuse of a refreshed answer, so a turn's second look reaches the host. */
const AFTER_TURN_MS = 6_000;
/** A push takes a moment to reach the host's pull request. */
const AFTER_PUSH_MS = 2_500;

/** GitHub's icon for each pull request state, coloured as GitHub colours it. */
const STATE_ICONS = { open: PullRequestIcon, draft: PullRequestDraftIcon, merged: MergedIcon, closed: PullRequestClosedIcon };

export function ReviewIcon({ review, size = 13 }: { review: CodeReview; size?: number }) {
  const Icon = STATE_ICONS[review.state];
  return <span className={`review-icon review-${review.state}`}><Icon size={size} /></span>;
}

/**
 * Keeps a sidebar row's pull request current, and names it on rows whose own name isn't the pull request's title.
 * Rendered only while the row is in the sidebar, so only shown checkouts are asked about: when they appear, when the
 * window is focused, when their branch or commit changes, after a push, when one of their sessions stops working (an
 * agent may just have opened or merged one), and on a timer while a session works or while active with an open one.
 */
export function WorkspacePullRequest({ workspaceId }: WidgetProps) {
  const workspace = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspaceId));
  const active = useWorkbenchStore((state) => state.activeWorkspaceId === workspaceId);
  const { showPullRequests } = usePreferences();
  const path = workspace && !isFilesWorkspace(workspace) ? workspace.path : undefined;
  const status = useSourceControlStatus(showPullRequests ? path : undefined, false)?.status;
  const review = showPullRequests ? workspace?.review : undefined;

  const previous = useRef<{ branch?: string; head?: string; upstream?: string; ahead: number } | undefined>(undefined);
  const branch = status?.branch;
  const head = status?.head;
  const upstream = status?.upstream;
  const ahead = status?.ahead ?? 0;
  const known = Boolean(status);
  useEffect(() => {
    if (!showPullRequests || !workspaceId || !known) return;
    const before = previous.current;
    previous.current = { branch, head, upstream, ahead };
    if (!before) { void lookUpReview(workspaceId); return; }
    if (before.branch === branch && before.head === head && before.upstream === upstream && before.ahead === ahead) return;
    // Pushed: the same commit is now on the remote, or the branch was just published. The host has news.
    const pushed = branch === before.branch && head === before.head && ((before.ahead > 0 && ahead === 0) || (!before.upstream && Boolean(upstream)));
    const timer = setTimeout(() => void lookUpReview(workspaceId, { now: true, refresh: pushed }), pushed ? AFTER_PUSH_MS : 0);
    return () => clearTimeout(timer);
  }, [showPullRequests, workspaceId, known, branch, head, upstream, ahead]);

  useEffect(() => {
    if (!showPullRequests || !workspaceId) return;
    const focused = () => void lookUpReview(workspaceId);
    window.addEventListener("focus", focused);
    return () => window.removeEventListener("focus", focused);
  }, [showPullRequests, workspaceId]);

  // Any view in this checkout that is working: an agent's turn, whatever its provider.
  const working = useViewStatuses((statuses) => Boolean(workspace?.views.some((view) => statuses[view.id]?.tone === "working")));
  const wasWorking = useRef(working);
  useEffect(() => {
    const stopped = wasWorking.current && !working;
    wasWorking.current = working;
    if (!showPullRequests || !workspaceId) return;
    if (stopped) {
      // A turn just ended: whatever it did to a pull request is on the host by now. Main reuses an answer up to 5 s old
      // even on a refresh, so a tick just before the agent opened one could answer for it: ask once more after that.
      void lookUpReview(workspaceId, { now: true, refresh: true });
      const again = setTimeout(() => void lookUpReview(workspaceId, { now: true, refresh: true }), AFTER_TURN_MS);
      return () => clearTimeout(again);
    }
    if (!working) return;
    // While it works it may push and open one, then keep going (waiting on a review, say); the row needn't wait for it.
    const timer = setInterval(() => void lookUpReview(workspaceId, { now: true }), EVERY_MS);
    return () => clearInterval(timer);
  }, [showPullRequests, workspaceId, working]);

  const open = review?.state === "open" || review?.state === "draft";
  useEffect(() => {
    if (!showPullRequests || !workspaceId || !active || !open || working) return;
    // Each tick asks (main's answers last less than a tick): waiting out the store's 30 s too would skip every other one.
    const timer = setInterval(() => { if (document.hasFocus()) void lookUpReview(workspaceId, { now: true }); }, EVERY_MS);
    return () => clearInterval(timer);
  }, [showPullRequests, workspaceId, active, open, working]);

  if (!review || !workspace) return null;
  // A worktree's row is already named after its pull request; Local and a lone repository keep their own names.
  const named = Boolean(workspace.parentId);
  return <span className={`workspace-review review-${review.state}`} title={`#${review.number} · ${STATE_LABELS[review.state]}\n${review.title}`}>
    #{review.number}{!named && <> {review.title}</>}
  </span>;
}

/** The checkout's pull request in the Source Control panel, opening it on its host. */
export function PullRequestLink({ workspace, root }: { workspace: Workspace; root: string }) {
  const { showPullRequests } = usePreferences();
  const review = showPullRequests && workspace.path === root ? workspace.review : undefined;
  if (!review) return null;
  return <a className="review-row" href={review.url} target="_blank" rel="noreferrer" title={`${review.title}\nOpen in the browser`}>
    <ReviewIcon review={review} size={14} />
    <span className="review-title">{review.title}</span>
    <small>#{review.number} · {STATE_LABELS[review.state]}</small>
  </a>;
}
