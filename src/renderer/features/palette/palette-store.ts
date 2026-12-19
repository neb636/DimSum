import { create } from "zustand";

/** Whether the command palette is open. Opened by its key, the application menu, or the `commandPalette.open` command. */
export const usePalette = create<{ open: boolean }>(() => ({ open: false }));

/** The commands run from the palette lately, newest first: they lead the list before anything is typed. Kept while the app runs. */
const recent: string[] = [];
export const recentCommands = (): readonly string[] => recent;
export function noteCommandRun(id: string): void {
  const index = recent.indexOf(id);
  if (index >= 0) recent.splice(index, 1);
  recent.unshift(id);
  recent.length = Math.min(recent.length, 8);
}

/** Words of `query` all found in `text`; a higher score for a match at the start of the text or of a word. Undefined: no match. */
export function matchScore(query: string, text: string, more = ""): number | undefined {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const main = text.toLowerCase();
  const rest = more.toLowerCase();
  let score = 0;
  for (const word of words) {
    const at = main.indexOf(word);
    if (at === 0) score += 4;
    else if (at > 0 && /[\s:./_-]/.test(main.charAt(at - 1))) score += 3;
    else if (at > 0) score += 2;
    else if (rest.includes(word)) score += 1;
    else return undefined;
  }
  return score;
}
