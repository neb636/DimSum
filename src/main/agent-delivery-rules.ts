import type { ScreenObservation } from "../shared/agent-screen";
import { APP_NAME } from "../shared/app-identity";

/**
 * What DimSum checks itself before it types into a CLI that an extension describes (H1 to H6 of
 * plans/generated-extensions/provider-api.md). They hold whatever the extension's logic answers. The built-in harnesses
 * have their own rules, written against their own screens, and don't come through here.
 */

/** H1, beside the checks every paste gets: one sign alone is a CLI's shortcut (`?`, `$`, `#`), not a prompt. */
export function typedPrompt(prompt: string): string {
  if (/^[!-/:-@[-`{-~]$/.test(prompt.trim())) throw new Error("Use native commands directly in the terminal.");
  return prompt;
}

/** H2: whether a prompt may be sent, from what the logic saw. It can hold one back, and never say that one may go. */
export function maySend(answer: { activity: string; input: string; hold?: boolean }, screen: Pick<ScreenObservation, "bracketedPaste">): boolean {
  return (answer.activity === "ready" || answer.activity === "working") && answer.input === "empty" && screen.bracketedPaste && answer.hold !== true;
}

/** A mode nobody could read. DimSum never sends in it, and never takes it for the one it wanted. */
export const UNKNOWN_MODE = "unknown";
/** H6: a mode whose name says that the CLI doesn't ask. */
export const skipsPermissions = (mode: string): boolean => /bypass|yolo|auto[-\s]?(?:approv|accept)|accept(?:ing)?\s*(?:all|edits)|danger|skip|unrestricted|full[-\s]?(?:auto|access)|never\s*ask|don.?t\s*ask/i.test(mode);

/** Rows above the cursor that may belong to a question: what existing adapters look through. */
const ABOVE = 12;
/** How far from the cursor the end of a paste may show. */
const NEAR = 3;

/**
 * Words a CLI asks with, anywhere around the cursor. The transcript ends right above the editor, and agents write about
 * sign-in pages and permissions all day, so each is a whole question, a choice or a key to press, never a lone word.
 */
const QUESTIONS = new RegExp([
  // Trust.
  "confirm (?:folder |workspace )?trust", "do you trust", "\\btrust (?:this|the) (?:files|folder|directory|workspace)\\b[^?]{0,60}\\?", "\\byes, (?:i )?(?:trust|proceed|allow|accept|continue)",
  // Permission.
  "\\ballow once\\b", "\\b(?:always allow|allow always)\\b", "\\ballow (?:this|the) (?:command|tool|edit|action|operation|request)\\b[^?]{0,80}\\?",
  "\\bdo you want to (?:proceed|allow|run|make|create|continue|apply|trust|approve)\\b[^?]{0,120}\\?", "\\bwould you like to (?:run|proceed|allow|apply|approve|make)\\b",
  "\\bpermission required\\b", "\\bno, and tell\\b", "\\bselect an option\\b", "[([]y(?:es)?/n(?:o)?[)\\]]", "\\by/n\\b",
  // Choices side by side, the chosen one filled.
  "[●◉] ?(?:yes|no|allow|accept|approve|trust|deny|reject)\\b[^●◉○◯]{0,40}[○◯]", "[○◯] ?(?:yes|no|allow|accept|approve|trust|deny|reject)\\b[^●◉○◯]{0,40}[●◉]",
  "\\benter to (?:confirm|select|continue|accept|approve|allow|proceed)\\b", "\\bpress enter to\\b", "\\besc to (?:reject|deny|decline)\\b",
  // Sign-in.
  "\\b(?:please|use|run|type|enter) /login\\b", "\\bplease (?:sign|log) ?in\\b", "\\b(?:sign|log) ?in to (?:continue|use|your account|get started)\\b",
  "\\b(?:not|aren't|no longer) (?:signed|logged) in\\b", "\\bselect (?:a )?(?:login|sign-in|authentication) method\\b", "\\bpaste (?:the |your )?(?:code|api key|token) (?:here|below)\\b",
  // Billing.
  "\\badd (?:a |your )?payment\\b", "\\b(?:buy|purchase|add) (?:more |extra )?(?:credits|usage)\\b[^?]{0,60}\\?", "\\bswitch to (?:extra|paid) usage\\b", "\\bupgrade (?:now|your plan) to continue\\b",
].join("|"), "i");
/** A menu with its cursor on an answer: "❯ 1. Yes". */
const SELECTED = /^\W*[❯›>▶➤]\s*(?:\d{1,2}[.)]\s*)?(?:yes|no|allow|accept|approve|trust|deny|reject|decline|proceed)\b/i;
const NUMBERED = /^\W*[❯›>▶➤]\s*\d{1,2}[.)]\s*(?:yes|no|allow|accept|approve|trust|deny|reject|decline|continue|proceed|update|skip|sign|log|use|enable|upgrade)\b/i;
/** Below the cursor there is no transcript, only what the CLI draws there, so fewer words are enough. */
const BELOW = /\btrust (?:this|the)\b|\bsign in\b|\blog in\b|\bchoose\b.*\baccount\b|\benter continue\b|\besc skip\b|\bskip until\b|\bapprove\b.*\b(?:deny|reject)\b|\ballow\b.*\b(?:deny|reject)\b|\bbilling\b|\bpayment method\b/i;

/** Borders, blocks and the like, which are no part of a text. */
const FRAME = "─-▟";
const unframed = (line: string) => line.replace(new RegExp(`[${FRAME}]+`, "g"), " ");
const joined = (lines: readonly string[]) => lines.map(unframed).join(" ").replace(/\s+/g, " ");

/**
 * H3: whether the CLI seems to ask something: the words it found, or undefined. `typed` are the rows that show what
 * DimSum typed, which may say anything.
 */
export function questionOnScreen(screen: ScreenObservation, typed: ReadonlySet<number> = new Set()): string | undefined {
  // A CLI may leave its hidden cursor far below a short menu, so the last rows with anything on them count as near too.
  let last = screen.lines.length - 1;
  while (last > 0 && !screen.lines[last]!.trim()) last--;
  const start = Math.min(screen.cursorY, last) - ABOVE;
  const rows = screen.lines.map((line, row) => ({ line, row })).filter(({ row }) => row >= start && !typed.has(row)
    // A dim suggestion in an empty editor ("yes, allow it") is an offer for the person, not a question to them. A numbered one is a menu's.
    && !(row === screen.cursorY && screen.cursorCellDim && !screen.inputWasEdited && !NUMBERED.test(unframed(screen.lines[row]!))));
  const menu = rows.find(({ line, row }) => NUMBERED.test(unframed(line)) || (row >= screen.cursorY - 1 && SELECTED.test(unframed(line))));
  return menu?.line.trim()
    // Joined, so a question that wraps in a narrow terminal is still one.
    ?? QUESTIONS.exec(joined(rows.map(({ line }) => line)))?.[0]
    ?? BELOW.exec(joined(rows.filter(({ row }) => row > screen.cursorY).map(({ line }) => line)))?.[0];
}

const squeezed = (text: string) => text.replace(/\s+/g, "");
/** What a row may hold of a draft: all of it, or what is left without a border and a prompt mark, up to the cursor or beyond. */
function readings(screen: ScreenObservation, row: number): string[] {
  const line = screen.lines[row] ?? "";
  return [...new Set((row === screen.cursorY ? [line, line.slice(0, screen.cursorX)] : [line]).flatMap((text) => {
    const bare = text.replace(new RegExp(`^[\\s${FRAME}|]+|[\\s${FRAME}|]+$`, "g"), "");
    return [text, bare, bare.replace(/^[❯›>»➤]\s*/, "")].map(squeezed);
  }))].sort((a, b) => b.length - a.length);
}

/** How much of a long paste must show for it to be that paste: its last lines, or a line of this many characters. */
const ENOUGH = 16;

/**
 * H4: the rows that show the end of what was pasted, or the CLI's marker for a long paste, near the cursor. Undefined
 * when neither is there: then something else took the paste. Rows that looked the same `before` it don't count, so an
 * earlier prompt with the same words isn't taken for this one.
 */
export function echoOnScreen(screen: ScreenObservation, pasted: string, before: readonly string[], marker?: string): ReadonlySet<number> | undefined {
  const whole = squeezed(pasted);
  const near = Array.from({ length: NEAR * 2 + 1 }, (_, index) => screen.cursorY + index - NEAR).filter((row) => row >= 0 && row < screen.lines.length)
    .sort((a, b) => Math.abs(a - screen.cursorY) - Math.abs(b - screen.cursorY));
  const changed = (row: number) => screen.lines[row] !== before[row];
  for (const end of near) {
    if (!changed(end)) continue;
    const rows = new Set<number>();
    let rest = whole;
    // Upwards from the end, row by row, for as long as each row is the text right before the last one.
    for (let row = end; row >= 0 && rest; row--) {
      const text = readings(screen, row).find((reading) => reading && rest.endsWith(reading));
      if (text === undefined) {
        if (rows.size && !squeezed(unframed(screen.lines[row] ?? ""))) continue;
        break;
      }
      rows.add(row);
      rest = rest.slice(0, rest.length - text.length);
    }
    if (rows.size && whole.length - rest.length >= Math.min(whole.length, ENOUGH)) return rows;
  }
  if (marker) {
    const [start, end] = marker.split("${number}").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const shown = new RegExp(`${start}\\d{1,9}${end}`);
    const row = near.find((item) => changed(item) && shown.test(screen.lines[item] ?? ""));
    if (row !== undefined) return new Set([row]);
  }
  return undefined;
}

export const QUESTION_STOPS = `The CLI seems to be asking something, so ${APP_NAME} didn't send the prompt. Answer it in the terminal first.`;
