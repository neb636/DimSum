// A local preview is a web page served on this machine (a game's or a site's development server) that an extension
// shows inside one of its views. Main checks every frame navigation with it; the renderer checks the URL it is given.
// The page bridge's constants and the IPC for frame permissions, capture and console errors are here too.
// Pure: no Electron, React or Node.

const HOSTS = new Set(["127.0.0.1", "localhost"]);

/** The CSP `frame-src` sources that match `localPreviewUrl`. CSP has no syntax for IPv6 literals, so `[::1]` is left out. */
export const LOCAL_PREVIEW_FRAME_SOURCES = ["http", "https"].flatMap((scheme) => [...HOSTS].map((host) => `${scheme}://${host}:*`)).join(" ");

/** What the page posts to its parent to ask for a connection, and what the app answers with (the port in `ports[0]`). */
export const LOCAL_PREVIEW_HELLO = "local-preview.hello";
export const LOCAL_PREVIEW_CONNECT = "local-preview.connect";

/**
 * The URL when it may be shown as a local preview: http(s) on 127.0.0.1 or localhost, without credentials, and never
 * the app's own origin (in development the app itself is served from loopback, and a frame of it would be same-origin
 * with the app).
 */
export function localPreviewUrl(value: string, appOrigin?: string): URL | undefined {
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (!HOSTS.has(url.hostname) || url.username || url.password) return undefined;
  if (appOrigin && url.origin === appOrigin) return undefined;
  return url;
}

/**
 * The page bridge's version. A hello that carries `protocol: 1` gets the bridge: JSON-RPC 2.0 over the port, opened
 * by the page's `initialize`. A hello without one keeps the plain messages of the first version.
 */
export const LOCAL_PREVIEW_PROTOCOL = 1;

/** What a preview's page may be allowed to use, each only when the extension asks for it. */
export const FRAME_PERMISSIONS = ["autoplay", "fullscreen", "clipboard-write"] as const;
export type FramePermission = (typeof FRAME_PERMISSIONS)[number];

/** JSON-RPC error codes the bridge answers with. */
export const BRIDGE_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** A call before `initialize` returned. */
  notInitialized: -32002,
  /** The method ran and failed (its handler threw, the person declined, a task couldn't start). */
  failed: -32000,
} as const;

/** The app's methods an extension can offer its page, by name; the ones marked take a `:<glob>` limit on task ids. */
export const BRIDGE_HOST_METHODS = ["tasks.run", "tasks.get", "tasks.cancel", "clipboard.writeText", "files.saveAs", "notify", "preview.capture",
  "composer.setDraft", "composer.setContext", "composer.attach", "composer.focus"] as const;
export const BRIDGE_LIMITED_METHODS: readonly string[] = ["tasks.run", "tasks.cancel"];
/** Events an extension can forward to its page; `files.changed` takes `:<glob>` limits on the paths watched. */
export const BRIDGE_EVENTS = ["task.started", "task.progress", "task.output", "task.finished", "service.state", "files.changed",
  "agent.turn.started", "agent.turn.waiting", "agent.turn.finished"] as const;

/** A console error a previewed page logged (an uncaught exception included). */
export interface ConsoleEntry {
  message: string;
  /** The script it came from, and the line. */
  source?: string;
  line?: number;
  /** When, in ms since the epoch. */
  at: number;
}

export const LOCAL_PREVIEW_IPC = {
  grant: "previews:grant",
  revoke: "previews:revoke",
  capture: "previews:capture",
  consoleErrors: "previews:console-errors",
  saveAs: "previews:save-as",
  writeClipboard: "previews:write-clipboard",
} as const;

/** What the window may do for the local previews it shows. */
export interface PreviewsApi {
  /** Lets frames of `origin` in this window use these permissions until revoked (or the window reloads). Returns the grant's id. */
  grant: (origin: string, allow: FramePermission[]) => Promise<string>;
  revoke: (grantId: string) => void;
  /** A picture of part of this window (a preview's frame, in CSS pixels) as PNG. */
  capture: (rect: { x: number; y: number; width: number; height: number }) => Promise<Uint8Array>;
  /** The recent console errors of frames of `origin` in this window, oldest first. */
  consoleErrors: (origin: string) => Promise<ConsoleEntry[]>;
  /** Asks the person where to save a file (the system's save dialog). True when it was saved. */
  saveAs: (name: string, bytes: Uint8Array) => Promise<boolean>;
  writeClipboard: (text: string) => Promise<void>;
}
