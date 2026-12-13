import type { ScreenObservation } from "./agent-screen";

// Helpers for reading a CLI's input editor, offered to the logic of agent CLI packages by `@dimsum/sdk/agent-provider`.
// They run inside each package. A change to what one answers changes every approved package, so it comes with a higher
// `rules` in src/main/extension-packages/kinds/agent-provider/index.ts.

/** The input editor the cursor is in. */
export interface Editor {
  /** What it holds, without the prompt mark and the indentation: "" only when it is one row with nothing in it. */
  text: string;
  /** The row with the prompt mark. 0 when the draft is taller than the terminal and the mark has scrolled away. */
  top: number;
  /** The row of the border below it, or the first row that is no longer part of it. */
  bottom: number;
}

/**
 * The editor around the cursor: a row that starts with `prompt`, more rows indented by two spaces, and a line of
 * `border` right above and below it when the CLI draws one. Looks only from the cursor outwards, so a prompt mark in the
 * transcript is never taken for it. Undefined when the cursor isn't in such an editor.
 */
export function editorAt(screen: ScreenObservation, { prompt, border }: { prompt: string; border?: string }): Editor | undefined {
  const { lines, cursorY } = screen;
  const ruled = (row: number) => {
    const line = (lines[row] ?? "").trimEnd();
    return border !== undefined && line.length >= border.length * 3 && line === border.repeat(Math.floor(line.length / border.length));
  };
  const inside = (row: number) => !(lines[row] ?? "").trim() || (lines[row] ?? "").startsWith("  ");
  let top = cursorY;
  while (top >= 0 && !(lines[top] ?? "").startsWith(prompt) && inside(top)) top--;
  let bottom = cursorY + 1;
  if (border === undefined) while (bottom < lines.length && (lines[bottom] ?? "").trim() && inside(bottom)) bottom++;
  else {
    while (bottom < lines.length && !ruled(bottom) && inside(bottom)) bottom++;
    if (!ruled(bottom)) return undefined;
  }
  if (top < 0) {
    // A draft taller than the terminal: every row above the cursor is part of it, and the cursor is at the paste's end.
    const end = (screen.pasted ?? "").trimEnd().split("\n").at(-1)?.trim() ?? "";
    const line = (lines[cursorY] ?? "").trim();
    return line && end.endsWith(line) ? { text: lines.slice(0, bottom).map((row) => row.trim()).join("\n"), top: 0, bottom } : undefined;
  }
  if (!(lines[top] ?? "").startsWith(prompt) || (border !== undefined && !ruled(top - 1))) return undefined;
  const first = (lines[top] ?? "").slice(prompt.length).trim();
  return { text: [first, ...lines.slice(top + 1, bottom).map((row) => row.trim())].join("\n"), top, bottom };
}

/** The last row that isn't blank, where most CLIs draw their footer; "" on a blank screen. */
export function lastLine(screen: ScreenObservation): string {
  return [...screen.lines].reverse().find((line) => line.trim()) ?? "";
}
