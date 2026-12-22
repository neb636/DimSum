import type { PromptItem } from "./activity-feed";

/** What a session's folder, view and CLI are, for the parts that open files, load pictures and fill the composer. */
export interface SessionScope {
  workspaceId: string;
  viewId: string;
  sessionId: string;
  root: string;
  reuse: (item: PromptItem) => void;
}
