import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, clipboard, dialog, type WebContents } from "electron";
import { z } from "zod";
import { FRAME_PERMISSIONS, LOCAL_PREVIEW_IPC, localPreviewUrl, type ConsoleEntry, type FramePermission } from "../shared/local-preview";
import { handle } from "./ipc";

/**
 * What a window lets the local previews it shows do, beyond the sandbox: permissions granted to a frame's origin while
 * the extension's preview asks for them, a picture of a preview, its recent console errors, and saving a file or
 * copying text the page handed over. A page itself reaches none of this: its extension does, through the app's page.
 */

interface Grant { origin: string; allow: Set<FramePermission> }

const grants = new Map<number, Map<string, Grant>>();
const consoles = new Map<number, Map<string, ConsoleEntry[]>>();
const CONSOLE_LIMIT = 100;
const MESSAGE_LIMIT = 4000;
const FILE_LIMIT = 25 * 1024 * 1024;
const CLIPBOARD_LIMIT = 1024 * 1024;

/** Electron's permission names for what a preview can be allowed; autoplay needs no permission, only the frame's `allow`. */
const PERMISSIONS: Record<string, FramePermission> = { fullscreen: "fullscreen", "clipboard-sanitized-write": "clipboard-write" };

/** Whether a subframe of `contents` at `requestingUrl` was granted `permission` by the window's own page. */
export function previewPermission(contents: WebContents | null, permission: string, requestingUrl: string | undefined, isMainFrame: boolean): boolean {
  const wanted = PERMISSIONS[permission];
  if (!contents || isMainFrame || !wanted || !requestingUrl) return false;
  const url = localPreviewUrl(requestingUrl);
  if (!url) return false;
  for (const grant of grants.get(contents.id)?.values() ?? []) if (grant.origin === url.origin && grant.allow.has(wanted)) return true;
  return false;
}

/** Keeps the console errors of the frames (not the app's own document) the window shows. */
export function watchPreviewConsole(contents: WebContents): void {
  const id = contents.id;
  contents.on("console-message", (details) => {
    const { level, message, sourceId, lineNumber, frame } = details;
    if (level !== "error" || !frame || frame === contents.mainFrame) return;
    let origin: string;
    try { origin = frame.origin; } catch { return; }
    if (!localPreviewUrl(`${origin}/`)) return;
    let byOrigin = consoles.get(id);
    if (!byOrigin) consoles.set(id, byOrigin = new Map());
    const entries = byOrigin.get(origin) ?? [];
    entries.push({ message: message.slice(0, MESSAGE_LIMIT), ...(sourceId ? { source: sourceId } : {}), ...(lineNumber ? { line: lineNumber } : {}), at: Date.now() });
    byOrigin.set(origin, entries.slice(-CONSOLE_LIMIT));
  });
  contents.once("destroyed", () => forgetPreviews(id));
}

/** The window's page went away (reload, crash, close): its previews and their grants went with it. */
export function forgetPreviews(contentsId: number): void {
  grants.delete(contentsId);
  consoles.delete(contentsId);
}

const grantSchema = z.object({ origin: z.string().max(300), allow: z.array(z.enum(FRAME_PERMISSIONS)).max(FRAME_PERMISSIONS.length) });
const revokeSchema = z.object({ grantId: z.string().uuid() });
const captureSchema = z.object({ rect: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().positive(), height: z.number().finite().positive() }) });
const originSchema = z.object({ origin: z.string().max(300) });
const saveSchema = z.object({
  name: z.string().min(1).max(255),
  bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength <= FILE_LIMIT, "Files over 25 MB can't be saved."),
});
const clipboardSchema = z.object({ text: z.string().max(CLIPBOARD_LIMIT) });

/** A local preview's origin, or an error: nothing else is granted, captured or watched here. */
function previewOrigin(value: string): string {
  const url = localPreviewUrl(`${value}/`);
  if (!url || url.origin !== value) throw new Error(`${value} isn't a page served on this machine.`);
  return url.origin;
}

export function registerPreviews(): void {
  handle(LOCAL_PREVIEW_IPC.grant, (event, input) => {
    const { origin, allow } = grantSchema.parse(input);
    const grantId = randomUUID();
    let byWindow = grants.get(event.sender.id);
    if (!byWindow) grants.set(event.sender.id, byWindow = new Map());
    byWindow.set(grantId, { origin: previewOrigin(origin), allow: new Set(allow) });
    return grantId;
  });
  handle(LOCAL_PREVIEW_IPC.revoke, (event, input) => { grants.get(event.sender.id)?.delete(revokeSchema.parse(input).grantId); });
  handle(LOCAL_PREVIEW_IPC.capture, async (event, input) => {
    const { rect } = captureSchema.parse(input);
    const contents = event.sender;
    const window = BrowserWindow.fromWebContents(contents);
    if (!window) throw new Error("The preview isn't in a window.");
    // The page measures in CSS pixels; the capture takes the window's own, which differ by the page's zoom.
    const zoom = contents.getZoomFactor();
    const [width, height] = window.getContentSize();
    const x = Math.max(0, Math.floor(rect.x * zoom));
    const y = Math.max(0, Math.floor(rect.y * zoom));
    const area = { x, y, width: Math.min(width - x, Math.ceil(rect.width * zoom)), height: Math.min(height - y, Math.ceil(rect.height * zoom)) };
    if (area.width <= 0 || area.height <= 0) throw new Error("The preview isn't showing.");
    const image = await contents.capturePage(area);
    if (image.isEmpty()) throw new Error("The preview isn't showing.");
    return new Uint8Array(image.toPNG());
  });
  handle(LOCAL_PREVIEW_IPC.consoleErrors, (event, input) => [...consoles.get(event.sender.id)?.get(previewOrigin(originSchema.parse(input).origin)) ?? []]);
  handle(LOCAL_PREVIEW_IPC.saveAs, async (event, input) => {
    const { name, bytes } = saveSchema.parse(input);
    // Only a file name is suggested; the person picks where it goes.
    const suggested = path.basename(name.replace(/[\\/]/g, "_")).replace(/^\.+/, "") || "download";
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.SaveDialogOptions = { title: "Save file", defaultPath: path.join(app.getPath("downloads"), suggested) };
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return false;
    await fs.writeFile(filePath, bytes);
    return true;
  });
  handle(LOCAL_PREVIEW_IPC.writeClipboard, (_event, input) => { clipboard.writeText(clipboardSchema.parse(input).text); });
}
