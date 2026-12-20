import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * What an agent said, as sanitized HTML. Agents write Markdown. Nothing loads from it: a picture becomes its text, a
 * web link opens in the browser (the app's window-open handler), and any other link is left as plain text.
 */
export function replyHtml(text: string): string {
  const clean = DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: true, async: false }), {
    RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "form", "button", "textarea", "select", "video", "audio", "iframe"], FORBID_ATTR: ["style", "class", "id"],
  }) ?? document.createDocumentFragment();
  for (const image of clean.querySelectorAll("img")) image.replaceWith(image.alt || image.getAttribute("src") || "");
  for (const link of clean.querySelectorAll("a")) {
    if (/^https?:\/\//i.test(link.getAttribute("href") ?? "")) { link.setAttribute("target", "_blank"); link.setAttribute("rel", "noreferrer"); }
    else link.replaceWith(...link.childNodes);
  }
  const holder = document.createElement("div");
  holder.append(clean);
  return holder.innerHTML;
}
