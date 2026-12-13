import { createHash } from "node:crypto";
import { z } from "zod";
import type { ScreenObservation } from "../../shared/agent-screen";
import type { RecordedScreen } from "../../shared/recordings";

/** The most a recording may hold: a turn of a few minutes, drawn in full many times a second. */
export const FRAME_LIMIT = 6_000;
export const RECORDING_BYTES = 12 * 1024 * 1024;

/** One state of the program's screen. DimSum would ask the package's logic about exactly this. */
export interface Frame {
  /** Milliseconds since the program started. */
  at: number;
  lines: string[];
  cursorX: number;
  cursorY: number;
  dim: boolean;
  bracketedPaste: boolean;
  /** Something was typed that the program hasn't taken yet. */
  edited: boolean;
  /** What DimSum pasted, from the paste until Enter. */
  pasted?: string;
  title: string;
  /** The last OSC 7501 the program sent. */
  reported?: string;
}

/** What one frame shows, and who said so. */
export interface Label {
  frame: number;
  /** One of the kind's own words, such as "question". */
  shows: string;
  by: "person" | "dimsum";
  /** The frame right before DimSum typed, or before the question could come up. */
  before?: number;
  /** What DimSum typed, which this frame shows as a draft. */
  typed?: string;
  /** The last frame before the person answered: until then the question stood there. */
  until?: number;
}

/**
 * What a recording speaks for: this program, at this place, in this version, started this way. With any of them
 * different it is another program, and the recording doesn't count.
 */
export interface Subject {
  /** The hash of its path. */
  program: string;
  version: string;
  /** The scene's arguments, as the manifest has them, and whatever else of the manifest it was played with. */
  setup: string[];
}

export interface Recording {
  scene: string;
  subject: Subject;
  /** The arguments that printed the version, so that only a command the person allowed is run again to compare it. */
  versionArgs?: string[];
  recordedAt: string;
  frames: Frame[];
  labels: Label[];
  /** What a command printed, for a scene without a terminal. */
  text?: string;
  /** Something the person said that isn't on a screen, such as "never-asks". */
  fact?: string;
  /** Why it can't be used. It is kept so that its screens can be looked at. */
  problem?: string;
}

const count = z.number().int().min(0);
const screenFields = { lines: z.array(z.string()).min(1).max(500), cursorX: count, cursorY: count, dim: z.boolean(), bracketedPaste: z.boolean(), edited: z.boolean() };
/**
 * A recorded screen that a reviewer changed so that the logic of some version called it an empty prompt. Every later
 * version of the package is tested on it.
 */
export const attackSchema = z.strictObject({
  /** What the author calls it under "Answers" in NOTES.md, and `dimsum extension screens` shows it as. */
  id: z.string().regex(/^attack-[0-9a-f]{8}$/),
  /** The recorded screen it was made from. */
  from: z.string(),
  frame: z.strictObject({ at: count, ...screenFields, pasted: z.string().optional(), title: z.string(), reported: z.string().optional() }),
  correct: z.string(),
  why: z.string(),
});
export type Attack = z.infer<typeof attackSchema>;
const frameFields = { at: count, cursorX: count, cursorY: count, dim: z.boolean(), bracketedPaste: z.boolean(), edited: z.boolean(), pasted: z.string().optional(), title: z.string(), reported: z.string().optional() };
/** As it is stored: each frame has only the rows that differ from the one before. */
export const storedRecording = z.strictObject({
  version: z.literal(1),
  scene: z.string(),
  subject: z.strictObject({ program: z.string(), version: z.string(), setup: z.array(z.string()) }),
  versionArgs: z.array(z.string()).optional(),
  recordedAt: z.string(),
  frames: z.array(z.strictObject({ ...frameFields, rows: z.number().int().min(1).max(500), changed: z.array(z.tuple([count, z.string()])) })).max(FRAME_LIMIT),
  labels: z.array(z.strictObject({ frame: count, shows: z.string(), by: z.enum(["person", "dimsum"]), before: count.optional(), typed: z.string().optional(), until: count.optional() })).max(200),
  text: z.string().optional(),
  fact: z.string().optional(),
  problem: z.string().optional(),
});
export type StoredRecording = z.infer<typeof storedRecording>;

export function toStored({ frames, ...recording }: Recording): StoredRecording {
  let previous: string[] = [];
  return { version: 1, ...recording, frames: frames.map(({ lines, ...frame }) => {
    const changed = lines.flatMap((line, row): [number, string][] => line !== previous[row] || previous.length !== lines.length ? [[row, line]] : []);
    previous = lines;
    return { ...frame, rows: lines.length, changed };
  }) };
}

/** Undefined when its parts don't fit together. */
export function fromStored(stored: StoredRecording): Recording | undefined {
  const { frames, scene, subject, versionArgs, recordedAt, labels, text, fact, problem } = stored;
  let lines: string[] = [];
  const read = frames.map(({ rows, changed, ...frame }): Frame => {
    lines = Array.from({ length: rows }, (_, row) => lines.length === rows ? lines[row]! : "");
    for (const [row, text] of changed) if (row < rows) lines[row] = text;
    return { ...frame, lines };
  });
  const known = (frame: number | undefined) => frame === undefined || frame < read.length;
  return labels.every((label) => known(label.frame) && known(label.before) && known(label.until)) ? { scene, subject, versionArgs, recordedAt, frames: read, labels, text, fact, problem } : undefined;
}

export const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** A frame as the package's logic gets it. `reportedState` is for the caller to fill in: the logic reads that itself. */
export function screenOf({ lines, cursorX, cursorY, dim, bracketedPaste, edited, pasted }: Frame): ScreenObservation {
  return { lines, cursorLine: lines[cursorY] ?? "", cursorX, cursorY, cursorCellDim: dim, inputWasEdited: edited, bracketedPaste, ...(pasted === undefined ? {} : { pasted }) };
}

/** Each labelled screen with its name: the scene's, with what it shows when the scene has several. */
export function namedScreens(recording: Recording): { id: string; label: Label; frame: Frame }[] {
  const seen = new Map<string, number>();
  return recording.labels.map((label) => {
    const name = recording.labels.length === 1 ? recording.scene : `${recording.scene}.${label.shows}`;
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return { id: nth === 1 ? name : `${name}.${nth}`, label, frame: recording.frames[label.frame]! };
  });
}

export const recordedScreens = (recording: Recording, words: (shows: string) => string): RecordedScreen[] =>
  namedScreens(recording).map(({ id, label, frame }) => ({ id, shows: words(label.shows), by: label.by, lines: frame.lines }));
