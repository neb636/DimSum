import { create } from "zustand";
import type { NotificationHandle } from "@dimsum/sdk";
import type { PackageFinding, PackageListing, PackageReview } from "../../../shared/extension-packages";
import { APP_NAME } from "../../../shared/app-identity";
import { showNotification } from "../../core/notifications";
import { errorMessage } from "../../core/errors";
import { useExtensionPackages } from "../../extensions/extension-packages";
import { continueBuilding } from "./build-session";
import { openSettings, useSettingsDialog } from "../settings/settings-dialog";

/** The package whose review Settings › Extensions shows, by its folder. */
export const useReviewPage = create<{ folder?: string }>(() => ({}));

export function openReview(folder: string): void {
  useReviewPage.setState({ folder });
  openSettings("extensions");
}

/** What is wrong, after where it is. */
export const findingText = ({ message, file, line }: PackageFinding) => `${file ? `${file}${line ? `:${line}` : ""}: ` : ""}${message}`;

/** Whether there is a review to start, to watch or to read. */
export const hasReview = ({ state, next, review }: PackageListing) => Boolean(review) || (next ?? state) === "ready-for-review";

export const REVIEW_RESULT: Record<PackageReview["state"], string> = {
  running: "Being reviewed", passed: "Passed its review", failed: "Failed its review",
  void: "The review doesn't count", incomplete: "The review isn't complete",
};
export const REVIEW_HELP: Record<PackageReview["state"], string> = {
  running: "Reviewers are being asked. You can close this and go on working.",
  passed: "Every criterion was met, no attack worked, and the reviewer found the flaw that was planted to test it.",
  failed: "This version can't be reviewed again or turned on. Continue building has the agent read what was found and fix it. The next version is reviewed from the start.",
  void: `${APP_NAME} had put a flaw into a copy of the extension, and the reviewer didn't notice. So nothing it said counts. You can start another review, with another reviewer too.`,
  incomplete: "Some passes gave no answer that counts. The same reviewer can be asked for those again, and what was answered is kept.",
};

/**
 * Says how a review ended: it takes minutes, and the person does something else meanwhile. Not while they look at that
 * review, and only until it is no longer what comes next, such as once the extension was allowed or changed.
 */
export function startReviewNotice(): () => void {
  const shown = new Map<string, { handle: NotificationHandle; about: string }>();
  const about = ({ state, next, review }: PackageListing) => JSON.stringify([next ?? state, review?.state]);
  const stop = useExtensionPackages.subscribe(({ items }, { items: before }) => {
    for (const [folder, notice] of shown) {
      const item = items.find((other) => other.folder === folder);
      if (!item || about(item) !== notice.about) notice.handle.close();
    }
    for (const item of items) {
      const { folder, title, review } = item;
      if (!review || review.state === "running" || before.find((other) => other.folder === folder)?.review?.state !== "running") continue;
      if (useSettingsDialog.getState().open && useReviewPage.getState().folder === folder && document.hasFocus()) continue;
      const handle = showNotification({
        title: `${title}: ${REVIEW_RESULT[review.state].toLowerCase()}`, tone: review.state === "passed" ? "success" : "warning", system: true,
        body: review.state === "passed" ? "It can run once you allow it." : REVIEW_HELP[review.state], actions: [
          { label: "Show review", run: () => openReview(folder) },
          ...(review.state === "failed" ? [{ label: "Continue building", run: () => { void continueBuilding(folder).catch((error: unknown) => { showNotification({ title: `${title} couldn't be opened`, body: errorMessage(error), tone: "error" }); }); } }] : []),
        ],
      }, () => { shown.delete(folder); });
      shown.set(folder, { handle, about: about(item) });
    }
  });
  return () => { stop(); for (const { handle } of shown.values()) handle.close(); };
}
