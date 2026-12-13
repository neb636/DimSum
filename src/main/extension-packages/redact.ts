import { execFile } from "node:child_process";
import os from "node:os";

/** Borders and blanks, which stand between the parts of a value that a program wrapped. */
const BETWEEN = /[\s─-▟|]/;
/** Values shorter than this are only replaced as a word of their own. */
const DISTINCT = 6;
const ORDINARY = /[A-Za-z0-9]/g;
/** Every letter and digit, so that the text keeps its shape and its width. */
const blank = (text: string) => text.replace(ORDINARY, "x");
const named = (word: string) => (text: string) => word.padEnd(text.length, "x").slice(0, text.length);

/** Values that are told by their looks. Looked for in text that continues over wrapped rows. */
const PATTERNS = [
  // Keys and tokens by the way they start.
  /\b(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|A(?:KIA|SIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?)/g,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g,
  // What follows the name of a secret, and long runs of letters mixed with digits that aren't an id made of dashes.
  /(?<=\b(?:api[-_ ]?key|token|secret|password|bearer)["']?(?:\s*[:=]\s*|\s+)["']?)[A-Za-z0-9+/_.-]{12,}/gi,
  /\b(?=[A-Za-z0-9+/_]*\d)(?=[A-Za-z0-9+/_]*[A-Za-z])[A-Za-z0-9+/_]{32,}={0,2}/g,
];
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL/i;

/** `word`: a name, which only counts where no other letter or digit touches it. */
interface Value { text: string; mask: (found: string) => string; word?: true }
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replaces what says who and where the person is, and what may be a secret, in everything a recording keeps. Each
 * replacement is as long as what it replaces, so the screen keeps its columns and the cursor its place.
 */
export class Redaction {
  private constructor(private readonly values: Value[]) {}

  /** `folders`: the temporary folders the program runs in, whose paths name the account too. */
  static async create(folders: readonly string[]): Promise<Redaction> {
    const { username } = os.userInfo();
    const path = (kept: string) => (found: string) => kept.length < found.length ? `${kept}/${"x".repeat(found.length - kept.length - 1)}` : blank(found);
    const host = os.hostname();
    const values: Value[] = [
      ...folders.map((text) => ({ text, mask: path("/tmp") })),
      { text: os.homedir(), mask: path("/home") },
      ...[username, process.env.USER, process.env.LOGNAME].map((text) => ({ text: text ?? "", mask: named("person") })),
      ...(await fullName()).map((text) => ({ text, mask: named("Person"), word: true as const })),
      ...[host, host.split(".")[0]!].map((text) => ({ text, mask: named("computer"), word: true as const })),
      ...Object.entries(process.env).filter(([name, value]) => SECRET_NAME.test(name) && value && value.length >= 8 && !value.startsWith("/")).map(([, value]) => ({ text: value!, mask: blank })),
    ];
    // The longest first: a home folder before the name in it.
    return new Redaction(values.filter(({ text }, index) => text.length >= 2 && values.findIndex((other) => other.text === text) === index).sort((a, b) => b.text.length - a.text.length));
  }

  /** The rows of one screen. `cols` tells which rows are full, and so may go on in the next. */
  rows(lines: readonly string[], cols: number): string[] {
    const cells = lines.map((line) => line.split(""));
    const done = lines.map(() => new Set<number>());
    const letter = (row: number, column: number) => /[A-Za-z0-9]/.test(lines[row]![column] ?? "");
    const put = (places: readonly (readonly [number, number])[], mask: (found: string) => string) => {
      if (places.some(([row, column]) => done[row]!.has(column))) return;
      const replaced = mask(places.map(([row, column]) => lines[row]![column]).join(""));
      places.forEach(([row, column], index) => { cells[row]![column] = replaced[index]!; done[row]!.add(column); });
    };
    // Without borders and blanks, a value that wraps is in one piece.
    const places: [number, number][] = [];
    let dense = "";
    // As a person reads it: a row that is full goes on in the next, without the border between them.
    const flowing: [number, number][] = [];
    let flow = "";
    lines.forEach((line, row) => {
      let first = 0, last = line.length;
      while (last > 0 && BETWEEN.test(line[last - 1]!)) last--;
      while (first < last && BETWEEN.test(line[first]!)) first++;
      for (let column = first; column < last; column++) {
        flow += line[column];
        flowing.push([row, column]);
        if (!BETWEEN.test(line[column]!)) { dense += line[column]; places.push([row, column]); }
      }
      const border = line.slice(last).search(/\S/);
      if (last < (border < 0 ? cols : last + border) - 2) { flow += "\n"; flowing.push([row, last]); }
    });
    const folded = dense.toLowerCase();
    for (const { text, mask, word } of this.values) {
      const value = [...text].filter((character) => !BETWEEN.test(character)).join("").toLowerCase();
      if (value.length < DISTINCT) {
        for (const match of flow.matchAll(new RegExp(`(?<![A-Za-z0-9])${escaped(text)}(?![A-Za-z0-9])`, "gi"))) put(flowing.slice(match.index, match.index + match[0].length), mask);
        continue;
      }
      for (let at = folded.indexOf(value); at >= 0; at = folded.indexOf(value, at + 1)) {
        const found = places.slice(at, at + value.length);
        if (word && (letter(found[0]![0], found[0]![1] - 1) || letter(found.at(-1)![0], found.at(-1)![1] + 1))) continue;
        put(found, mask);
      }
    }
    for (const pattern of PATTERNS) for (const match of flow.matchAll(pattern)) {
      // A part of it may be replaced already, such as the name in an email address.
      const found = flowing.slice(match.index, match.index + match[0].length).filter(([row, column]) => !done[row]!.has(column));
      put(found, blank);
    }
    return cells.map((row) => row.join(""));
  }

  text(text: string): string { return this.rows(text.split("\n"), Number.POSITIVE_INFINITY).join("\n"); }
}

/** The parts of the account's full name, which a CLI may greet the person with. Best effort: only macOS tells it simply. */
function fullName(): Promise<string[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("/usr/bin/id", ["-F"], { timeout: 2_000 }, (error, stdout) => resolve(error ? [] : stdout.trim().split(/\s+/).filter((part) => part.length > 2)));
  });
}
