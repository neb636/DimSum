/**
 * Program status: a program running in one of the app's terminals says what it is doing by printing
 * `ESC ] 7501 ; state=working : progress=40 : msg=<base64> ST`, and its tab shows it. The sequence is the one other
 * terminals and agent CLIs already use (OSC 7501), so a script written for them lights up here too.
 *
 * What a program prints is untrusted: it is cut to size, control characters are refused, and it only ever becomes a
 * status label. Each report replaces the last one.
 */

export type ProgramState = "working" | "idle" | "done" | "blocked" | "error";

export interface ProgramStatus {
  state: ProgramState;
  /** Why a blocked program waits: for a permission, an answer, or a sign-in. */
  kind?: "permission" | "question" | "auth";
  /** 0 to 100. */
  progress?: number;
  /** A few words on what it is doing or waiting for. */
  message?: string;
}

/** The most bytes of one report that are read; a longer one is ignored. */
const REPORT_LIMIT = 4096;
const MESSAGE_LIMIT = 200;
const STATES = new Set<string>(["working", "idle", "done", "blocked", "error"]);
const KINDS = new Set<string>(["permission", "question", "auth"]);

function decode(base64: string): string | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return undefined;
  try {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // A status line is one line of text: anything that could move the cursor or start another sequence is refused.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return undefined;
    return text.trim().slice(0, MESSAGE_LIMIT) || undefined;
  } catch { return undefined; }
}

/**
 * Reads the payload of one OSC 7501 report. `null`: the program cleared its status (`state=clear`). Undefined: not a
 * report this app understands, so the status stays as it was.
 */
export function parseProgramStatus(payload: string): ProgramStatus | null | undefined {
  if (payload.length > REPORT_LIMIT) return undefined;
  const fields = new Map<string, string>();
  for (const part of payload.split(":")) {
    const cut = part.indexOf("=");
    if (cut > 0) fields.set(part.slice(0, cut).trim(), part.slice(cut + 1).trim());
  }
  const state = fields.get("state");
  if (state === "clear") return null;
  if (!state || !STATES.has(state)) return undefined;
  const status: ProgramStatus = { state: state as ProgramState };
  const kind = fields.get("kind");
  if (state === "blocked" && kind && KINDS.has(kind)) status.kind = kind as ProgramStatus["kind"];
  const progress = fields.get("progress");
  if (progress !== undefined && /^\d{1,3}$/.test(progress)) status.progress = Math.min(100, Number(progress));
  const message = fields.get("msg");
  const decoded = message === undefined ? undefined : decode(message);
  if (decoded) status.message = decoded;
  return status;
}

/** A status that only makes sense while the program runs is dropped when it exits; `done` and `error` stay. */
export const outlivesProgram = (status: ProgramStatus): boolean => status.state === "done" || status.state === "error";
