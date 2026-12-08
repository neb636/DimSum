export const SESSION_TITLE_DRAFT_LIMIT = 8_000;

export function sessionTitleDraft(draft: string): string {
  const text = draft.trim();
  if (text.length <= SESSION_TITLE_DRAFT_LIMIT) return text;
  const gap = "\n[…]\n";
  const head = text.slice(0, 6_000).replace(/[\uD800-\uDBFF]$/u, "");
  const tail = text.slice(-(SESSION_TITLE_DRAFT_LIMIT - 6_000 - gap.length)).replace(/^[\uDC00-\uDFFF]/u, "");
  return head + gap + tail;
}
