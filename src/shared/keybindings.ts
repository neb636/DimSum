import { z } from "zod";

/**
 * Keyboard shortcuts. A binding gives a key, or a sequence of keys, to a command. Defaults come from the app and from
 * extensions; `keybindings.json` (layered like settings: `~/.dimsum/`, `<workspace>/.dimsum/`, and its `.local` file)
 * adds to them, replaces them, or takes a key away. Everything here is pure, so the window, the settings page and the
 * main process (the application menu's accelerators) read a key the same way.
 *
 * A key is written as its modifiers and one key joined by `+` (`cmd+shift+p`), and a sequence as keys separated by a
 * space (`cmd+k cmd+s`). `mod` is ⌘ on macOS and Ctrl elsewhere.
 */

export const keybindingSchema = z.object({
  key: z.string().min(1).max(100),
  /** The command the key runs. `null` takes the key away from whatever a default or an earlier layer gave it. */
  command: z.string().min(1).max(200).nullable(),
  /** Passed to the command, beside the workspace on screen. */
  args: z.record(z.string(), z.unknown()).optional(),
}).strict();

/** `keybindings.json` in any layer. A key that can't be read is skipped and reported; the rest still apply. */
export const keybindingsFileSchema = z.object({
  version: z.literal(1),
  bindings: z.array(keybindingSchema).max(500),
}).strict();
export type KeybindingsFile = z.infer<typeof keybindingsFileSchema>;
export type KeybindingEntry = z.infer<typeof keybindingSchema>;

/** Where a binding comes from: the app or an extension (`default`), or one of the person's or workspace's files. */
export type KeybindingSource = "default" | "user" | "workspace" | "local";

export interface ResolvedKeybinding {
  /** The key in its canonical spelling (`ctrl+alt+shift+cmd+key`, sequences joined by a space). */
  key: string;
  command: string;
  args?: Record<string, unknown>;
  source: KeybindingSource;
  /** For a default: the extension that registered it. */
  owner?: string;
}

/** A binding that was left out, and why. */
export interface KeybindingProblem {
  source: KeybindingSource;
  key: string;
  command: string | null;
  message: string;
}

const MODIFIER_ORDER = ["ctrl", "alt", "shift", "cmd"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];
const MODIFIER_NAMES: Record<string, Modifier | "mod"> = {
  ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", shift: "shift",
  cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", win: "cmd", mod: "mod",
};
const KEY_ALIASES: Record<string, string> = { esc: "escape", return: "enter", del: "delete", spacebar: "space", pgup: "pageup", pgdn: "pagedown", ins: "insert" };
const NAMED_KEYS = new Set(["enter", "escape", "space", "tab", "backspace", "delete", "insert", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"]);
const PUNCTUATION = "-=[]\\;',./`";
const isFunctionKey = (key: string) => /^f([1-9]|1\d|2[0-4])$/.test(key);
const isKey = (key: string) => NAMED_KEYS.has(key) || isFunctionKey(key) || (key.length === 1 && (/[a-z0-9]/.test(key) || PUNCTUATION.includes(key)));

/** The most keys in one sequence. */
export const SEQUENCE_LIMIT = 4;

/**
 * Keys a checked-in `keybindings.json` may not take: the system's editing and window keys (copy, paste, undo, quit,
 * close, hide) and the terminal's control keys stay the person's, so opening a repository can't change what they do.
 * The person's own files may bind them.
 */
const PERSONAL_KEYS = new Set(["c", "v", "x", "a", "z", "q", "w", "h", "m", "d"].flatMap((key) => [`cmd+${key}`, `ctrl+${key}`, `shift+cmd+${key}`, `ctrl+shift+${key}`]));

function parseChord(text: string, mac: boolean): string | { error: string } {
  const parts = text.split("+");
  if (parts.some((part) => !part)) return { error: `"${text}" isn't a key: write modifiers and one key joined by +, and = for the plus key.` };
  const modifiers = new Set<Modifier>();
  for (const part of parts.slice(0, -1)) {
    const modifier = MODIFIER_NAMES[part];
    if (!modifier) return { error: `"${part}" isn't a modifier: use ctrl, alt, shift, cmd or mod.` };
    modifiers.add(modifier === "mod" ? (mac ? "cmd" : "ctrl") : modifier);
  }
  const last = parts.at(-1)!;
  const key = KEY_ALIASES[last] ?? last;
  if (MODIFIER_NAMES[key]) return { error: `"${text}" names only modifiers: end it with a key.` };
  if (!isKey(key)) return { error: `"${last}" isn't a key this app knows.` };
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key].join("+");
}

/**
 * A key as written, in its canonical spelling. The first key of a binding needs Ctrl, Alt or ⌘, or to be a function
 * key, so a binding can never swallow plain typing; the later keys of a sequence may be plain.
 */
export function parseKey(text: string, mac: boolean): { key: string } | { error: string } {
  const chords = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!chords.length) return { error: "The key is empty." };
  if (chords.length > SEQUENCE_LIMIT) return { error: `A sequence has at most ${SEQUENCE_LIMIT} keys.` };
  const parsed: string[] = [];
  for (const chord of chords) {
    const result = parseChord(chord, mac);
    if (typeof result !== "string") return result;
    parsed.push(result);
  }
  const first = parsed[0]!.split("+");
  if (!first.some((part) => part === "ctrl" || part === "alt" || part === "cmd") && !isFunctionKey(first.at(-1)!)) {
    return { error: `"${chords[0]}" would take over plain typing: start with ctrl, alt, cmd or mod, or use a function key.` };
  }
  return { key: parsed.join(" ") };
}

const CODE_KEYS: Record<string, string> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`",
};
const EVENT_KEYS: Record<string, string> = {
  Enter: "enter", Escape: "escape", " ": "space", Tab: "tab", Backspace: "backspace", Delete: "delete", Insert: "insert",
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown",
};

/** The part of a keyboard event a binding is matched on. */
export interface KeyPress { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }

/**
 * The key a press is, spelled as `parseKey` spells it; undefined for a modifier on its own. A letter is the one the
 * keyboard layout types. With Alt held, and for digits and punctuation, it is the key at that place on a US keyboard:
 * what those type depends on Shift and Alt, which are part of the binding already.
 */
export function keyOfPress(press: KeyPress): string | undefined {
  const named = EVENT_KEYS[press.key] ?? (/^F\d{1,2}$/.test(press.key) ? press.key.toLowerCase() : undefined);
  let key = named;
  if (!key && !press.altKey && /^[a-z]$/i.test(press.key)) key = press.key.toLowerCase();
  if (!key) {
    const letter = /^Key([A-Z])$/.exec(press.code)?.[1] ?? /^Digit(\d)$/.exec(press.code)?.[1];
    key = letter?.toLowerCase() ?? CODE_KEYS[press.code];
  }
  if (!key || !isKey(key)) return undefined;
  return [press.ctrlKey ? "ctrl" : "", press.altKey ? "alt" : "", press.shiftKey ? "shift" : "", press.metaKey ? "cmd" : "", key].filter(Boolean).join("+");
}

const startsSequence = (longer: string, shorter: string) => longer.startsWith(`${shorter} `);
/** Two canonical keys that can't both be bound: the same key, or one that starts the other's sequence. */
export const keysConflict = (a: string, b: string): boolean => a === b || startsSequence(a, b) || startsSequence(b, a);

/**
 * The bindings in force: the defaults, then each layer in turn. A later binding of a key replaces an earlier one, and
 * `command: null` takes the key away. A key can't be both a binding and the start of a sequence: the later one wins.
 */
export function resolveKeybindings(
  defaults: { key: string; command: string; args?: Record<string, unknown>; owner?: string }[],
  layers: { source: Exclude<KeybindingSource, "default">; bindings: KeybindingEntry[] }[],
  mac: boolean,
): { bindings: ResolvedKeybinding[]; problems: KeybindingProblem[] } {
  const byKey = new Map<string, ResolvedKeybinding>();
  const problems: KeybindingProblem[] = [];
  const place = (source: KeybindingSource, entry: KeybindingEntry & { owner?: string }) => {
    const parsed = parseKey(entry.key, mac);
    if ("error" in parsed) { problems.push({ source, key: entry.key, command: entry.command, message: parsed.error }); return; }
    if (source === "workspace" && PERSONAL_KEYS.has(parsed.key.split(" ")[0]!)) {
      problems.push({ source, key: entry.key, command: entry.command, message: "A workspace's shared file can't change this key. Bind it in your own keybindings.json if you want it." });
      return;
    }
    for (const existing of [...byKey.keys()]) {
      if (keysConflict(existing, parsed.key)) byKey.delete(existing);
    }
    if (entry.command !== null) byKey.set(parsed.key, { key: parsed.key, command: entry.command, source, ...(entry.args ? { args: entry.args } : {}), ...(entry.owner ? { owner: entry.owner } : {}) });
  };
  for (const entry of defaults) place("default", entry);
  for (const layer of layers) for (const entry of layer.bindings) place(layer.source, entry);
  return { bindings: [...byKey.values()], problems };
}

const MAC_SYMBOLS: Record<string, string> = {
  ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", enter: "↩", escape: "⎋", space: "Space", tab: "⇥", backspace: "⌫", delete: "⌦",
  up: "↑", down: "↓", left: "←", right: "→", pageup: "⇞", pagedown: "⇟", home: "↖", end: "↘",
};
const OTHER_NAMES: Record<string, string> = {
  ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Win", enter: "Enter", escape: "Esc", space: "Space", tab: "Tab", backspace: "Backspace", delete: "Delete",
  insert: "Insert", up: "Up", down: "Down", left: "Left", right: "Right", pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End",
};
const keyLabel = (key: string) => key.length === 1 || isFunctionKey(key) ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);

/** A canonical key as people read it: `⇧⌘P` on macOS, `Ctrl+Shift+P` elsewhere; sequences keep their space. */
export function formatKey(key: string, mac: boolean): string {
  return key.split(" ").map((chord) => {
    const parts = chord.split("+");
    return mac ? parts.map((part) => MAC_SYMBOLS[part] ?? keyLabel(part)).join("") : parts.map((part) => OTHER_NAMES[part] ?? keyLabel(part)).join("+");
  }).join(" ");
}

const ACCELERATOR_KEYS: Record<string, string> = {
  ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Cmd", enter: "Enter", escape: "Esc", space: "Space", tab: "Tab", backspace: "Backspace", delete: "Delete",
  insert: "Insert", up: "Up", down: "Down", left: "Left", right: "Right", pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End",
};

/** What the application menu's accelerators may be: only what `acceleratorOf` writes. */
export const ACCELERATOR_PATTERN = /^(?:(?:Ctrl|Alt|Shift|Cmd)\+){0,4}(?:[A-Z0-9]|F\d{1,2}|Enter|Esc|Space|Tab|Backspace|Delete|Insert|Up|Down|Left|Right|PageUp|PageDown|Home|End|[-=[\]\\;',./`])$/;

/** A single key as the application menu writes it; undefined for a sequence, which a menu can't show. */
export function acceleratorOf(key: string): string | undefined {
  if (key.includes(" ")) return undefined;
  return key.split("+").map((part) => ACCELERATOR_KEYS[part] ?? part.toUpperCase()).join("+");
}
