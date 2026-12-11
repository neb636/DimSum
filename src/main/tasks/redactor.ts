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

  constructor(values: Record<string, string>) {
    // Longest first, so a value containing another is replaced whole.
    // A terminal prints a newline as CR LF, so a value over several lines is looked for that way too.
    this.secrets = Object.entries(values).filter(([, value]) => value.length >= MINIMUM)
      .flatMap(([name, value]) => [...new Set([value, value.replace(/\r?\n/g, "\r\n")])].map((variant): [string, string] => [variant, `••••${name}`]))
      .sort((a, b) => b[0].length - a[0].length);
  }

  push(chunk: string): string {
    if (!this.secrets.length) return chunk;
    const text = this.replace(this.held + chunk);
    const keep = this.partialTail(text);
    this.held = text.slice(text.length - keep);
    return text.slice(0, text.length - keep);
  }

  /** Whatever is held back, at the end of the output. */
  flush(): string {
    const rest = this.held;
    this.held = "";
    return rest;
  }

  private replace(text: string): string {
    let result = text;
    for (const [value, mask] of this.secrets) if (result.includes(value)) result = result.split(value).join(mask);
    return result;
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
