/**
 * Characters a person can't see, or that change how the text around them reads: control and format characters (which
 * hold the direction and zero-width ones), private and unassigned ones, unusual spaces, variation selectors and blank
 * letters. A tab and a line feed are allowed where a text has lines.
 */
const HIDDEN = /[^\P{C}\t\n]|[^\P{Z} ]|\p{Default_Ignorable_Code_Point}|\u2800/u;

/** The first hidden character, as its code point, with its line (from 1). */
export function hiddenCharacter(text: string): { code: string; line: number } | undefined {
  const match = HIDDEN.exec(text);
  if (!match) return undefined;
  return { code: `U+${match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`, line: text.slice(0, match.index).split("\n").length };
}

/** One line that shows exactly what it says. */
export function isPlainLine(text: string): boolean {
  return text.length > 0 && text === text.trim() && !/[\t\n]/.test(text) && !hiddenCharacter(text);
}

/** Text from a file name or a package, safe to put in a system dialog: one line, nothing hidden, bounded. */
export function forDialog(text: string, limit = 200): string {
  const shown = [...text].map((character) => (character === "\t" || character === "\n" || hiddenCharacter(character) ? "?" : character)).join("");
  return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown;
}

/** Text a package's logic made, without what can't be seen; line breaks and tabs become spaces. */
export function withoutHidden(text: string): string {
  return [...text].map((character) => (/[\t\n]/.test(character) ? " " : hiddenCharacter(character) ? "" : character)).join("");
}

/** Letters that look like Latin ones, after accents are gone and case is folded. Digits fold to the letter they pass for. */
const LOOKALIKES: Record<string, string> = {
  а: "a", в: "b", с: "c", ԁ: "d", е: "e", һ: "h", і: "l", ӏ: "l", ј: "j", к: "k", м: "m", н: "h", о: "o", р: "p", ѕ: "s", т: "t", ц: "u", ѵ: "v", ԝ: "w", х: "x", у: "y",
  α: "a", β: "b", ε: "e", η: "n", ι: "l", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", ϲ: "c", ı: "l", ɑ: "a", ɡ: "g",
  i: "l", "1": "l", "|": "l", "!": "l", "0": "o", "3": "e", "4": "a", "5": "s", $: "s", "@": "a",
};
const fold = (name: string) => [...name.normalize("NFKD").toLowerCase()].map((character) => LOOKALIKES[character] ?? character).join("").replace(/[^a-z0-9]/g, "");

/** The reserved name that `name` contains once case, accents, spacing and look-alike letters are folded away. */
export function mistakenFor(name: string, reserved: readonly string[]): string | undefined {
  const folded = fold(name);
  return reserved.find((item) => fold(item).length > 2 && folded.includes(fold(item)));
}

/** A name in two alphabets at once, such as a Latin word with a Cyrillic "о" in it. */
export function mixesAlphabets(name: string): boolean {
  return /\p{Script=Latin}/u.test(name) && /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(name);
}
