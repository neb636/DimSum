/** Values shorter than this aren't redacted: replacing every "1" or "yes" in the output would only garble it. */
const MINIMUM = 4;

/**
 * Takes a task's output as it arrives and replaces every secret value in it with `••••NAME`, before anything is shown,
 * logged or sent to a window. A value split across two chunks is caught too: output ending in the beginning of a
 * secret is held back until the next chunk (or the end) shows whether the rest follows.
 */
export class Redactor {
  private readonly secrets: [string, string][];
  private held = "";
  /** How many of the held characters were already shown, masked: they are never shown again, raw or masked. */
  private shown = 0;
  /** The most output held back for a match that runs on: a chain of overlapping secrets past it is shown masked. */
  private readonly holdLimit: number;

  constructor(values: Record<string, string>) {
    // Longest first, so where two start at the same place the span takes the longer one's name.
    // A terminal prints a newline as CR LF, so a value over several lines is looked for that way too.
    this.secrets = Object.entries(values).filter(([, value]) => value.length >= MINIMUM)
      .flatMap(([name, value]) => [...new Set([value, value.replace(/\r?\n/g, "\r\n")])].map((variant): [string, string] => [variant, `••••${name}`]))
      .sort((a, b) => b[0].length - a[0].length);
    this.holdLimit = Math.max(4096, 2 * (this.secrets[0]?.[0].length ?? 0));
  }

  push(chunk: string): string {
    if (!this.secrets.length) return chunk;
    const text = this.held + chunk;
    const spans = this.spans(text);
    // Hold back the raw end that may begin a secret the next chunk completes: judged before anything is replaced, so
    // a shorter secret inside a longer one can't give the longer one away. A span the cut would split is held whole,
    // unless that would hold more than the limit (overlapping matches that keep going): then it is shown masked up to
    // the cut, and the rest of it stays held, raw so a longer secret can still be recognised, but marked as shown.
    let cut = text.length - this.partialTail(text);
    let shownTo = 0;
    const split = spans.find(([start, end]) => start < cut && cut < end);
    if (split && text.length - split[0] <= this.holdLimit) cut = split[0];
    else if (split) shownTo = split[1];
    if (cut === 0) shownTo = Math.max(shownTo, this.shown);
    this.held = text.slice(cut);
    this.shown = Math.max(0, shownTo - cut);
    return this.render(text, spans, cut);
  }

  /** Whatever is held back, at the end of the output. */
  flush(): string {
    const text = this.held;
    const spans = this.spans(text);
    this.held = "";
    this.shown = 0;
    return this.render(text, spans, text.length);
  }

  /**
   * Where secrets appear in `text`, as [start, end, mask], in order, with the held characters already shown masked as
   * a span of their own. Overlapping spans (one secret inside or across another) merge into one, masked with the
   * longest secret's name, so no character of any of them shows.
   */
  private spans(text: string): [number, number, string][] {
    const found: [number, number, string][] = this.shown ? [[0, this.shown, ""]] : [];
    for (const [value, mask] of this.secrets) {
      for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) found.push([at, at + value.length, mask]);
    }
    found.sort((a, b) => a[0] - b[0] || b[1] - b[0] - (a[1] - a[0]));
    const spans: [number, number, string][] = [];
    for (const [start, end, mask] of found) {
      const last = spans.at(-1);
      if (last && start < last[1]) { last[1] = Math.max(last[1], end); last[2] ||= mask; } else spans.push([start, end, mask]);
    }
    return spans;
  }

  /** `text` up to `cut`, with its secrets masked; a span the cut runs through is masked too. */
  private render(text: string, spans: [number, number, string][], cut: number): string {
    let result = "";
    let from = 0;
    for (const [start, end, mask] of spans) {
      if (start >= cut) break;
      result += text.slice(from, start) + mask;
      from = Math.min(end, cut);
    }
    return result + text.slice(from, cut);
  }

  /** The length of the longest end of `text` that is the start of some secret. */
  private partialTail(text: string): number {
    let longest = 0;
    for (const [value] of this.secrets) {
      for (let length = Math.min(value.length - 1, text.length); length > longest; length--) {
        if (text.endsWith(value.slice(0, length))) { longest = length; break; }
      }
    }
    return longest;
  }
}
