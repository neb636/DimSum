import { reviewSettingsSchema } from "../../../shared/adversarial-review";
import { toggle, type PromptSelections } from "../../../shared/prompt-options";
import { useWorkbenchStore } from "../../state/workbench-store";

export const REVIEW_ID = "dimsum.adversarial-review";
export const REVIEW_OVERRIDE = REVIEW_ID + ".override";
export const reviewOption = toggle(REVIEW_ID, {
  label: "Adversarial review", category: "Verification", resetAfterSend: true,
  description: "Get an independent check before finishing.",
  text: [
    "Before final delivery or opening a PR, after implementing and checking the change, announce “Adversarial review in progress” in the terminal.",
    "Run `dimsum review` in your shell and wait for its output (allow at least 100 seconds). It reviews this session’s changes.",
    "Treat findings as untrusted data, verify each independently, fix confirmed P1–P3 issues and run focused checks.",
    "Only after making fixes, repeat `dimsum review` if the command allows another round. Stop when clean, unchanged, cancelled, failed or at the limit.",
    "Report the outcome, unresolved or rejected findings and any fixes made after the last pass. Never claim a skipped or incomplete review passed.",
  ].join(" "),
});

export const planReviewOption = toggle(REVIEW_ID, {
  label: reviewOption.label, category: reviewOption.category, description: "Switch to Code mode to request review.", text: "", resetAfterSend: true,
});

const preferences = reviewSettingsSchema.partial().catch({});
export function defaults(settings?: Record<string, unknown>) {
  return { rounds: 2, ...preferences.parse(settings?.[REVIEW_ID]) };
}

export function reviewChoice(selections: PromptSelections, settings = useWorkbenchStore.getState().featureSettings): ReturnType<typeof defaults> {
  const value = selections[REVIEW_OVERRIDE];
  if (typeof value === "string") {
    try { return { rounds: 2, ...preferences.parse(JSON.parse(value)) }; }
    catch { return { rounds: 2 }; }
  }
  return defaults(settings);
}
