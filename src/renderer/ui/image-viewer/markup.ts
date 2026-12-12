/** Markup on a picture: marks in the picture's own pixels, so they land the same at any zoom and in the saved file. */
export type Point = { x: number; y: number };
export type ShapeKind = "rectangle" | "ellipse" | "arrow" | "line";
export type MarkupTool = "select" | "pen" | "text" | "eraser" | ShapeKind;
/** `size` is the slider's value; a stroke's width and a text's height both follow from it. */
export type Mark = { id: string; color: string; size: number } & (
  | { kind: "pen"; points: Point[] }
  | { kind: ShapeKind; from: Point; to: Point }
  | { kind: "text"; at: Point; text: string });
export type Box = { x: number; y: number; width: number; height: number };

export const SIZE_RANGE = { min: 1, max: 40, initial: 5 };
export const TEXT_FONT = { family: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif", weight: 600, lineHeight: 1.2, baseline: 0.97 };
const INKS = ["red", "orange", "yellow", "green", "blue", "purple", "black", "white"];

/** The theme's markup colors as literal values: they are written into the saved picture. */
export function markupColors(): string[] {
  const style = getComputedStyle(document.documentElement);
  return INKS.map((name) => style.getPropertyValue(`--wb-markup-${name}`).trim());
}

/** Sizes scale with the picture, so a stroke looks as heavy on a small screenshot as on a large photo. */
export const pictureUnit = (width: number, height: number) => Math.max(width, height) / 1000;
export const strokeWidth = (size: number, unit: number) => size * unit;
export const fontSize = (size: number, unit: number) => (10 + size * 2.4) * unit;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The outline a pen stroke or shape is drawn along. */
export function markPath(mark: Exclude<Mark, { kind: "text" }>, unit: number): string {
  if (mark.kind === "pen") {
    const [first, ...rest] = mark.points;
    // A dot: a line too short to see, which its round caps make visible.
    if (!rest.length) return `M${first.x} ${first.y}l0.01 0`;
    const last = rest[rest.length - 1];
    // Curves between the midpoints, so a quick stroke isn't a row of corners.
    const curves = rest.slice(0, -1).map((point, index) => `Q${point.x} ${point.y} ${(point.x + rest[index + 1].x) / 2} ${(point.y + rest[index + 1].y) / 2}`);
    return `M${first.x} ${first.y}${curves.join("")}L${last.x} ${last.y}`;
  }
  const { from, to } = mark;
  if (mark.kind === "rectangle") return `M${from.x} ${from.y}H${to.x}V${to.y}H${from.x}Z`;
  if (mark.kind === "ellipse") {
    const rx = Math.abs(to.x - from.x) / 2, ry = Math.abs(to.y - from.y) / 2;
    const left = Math.min(from.x, to.x), y = (from.y + to.y) / 2;
    return `M${left} ${y}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;
  }
  const line = `M${from.x} ${from.y}L${to.x} ${to.y}`;
  if (mark.kind === "line") return line;
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const head = Math.min(strokeWidth(mark.size, unit) * 2 + 14 * unit, distance(from, to));
  const barb = (turn: number) => `${to.x - head * Math.cos(angle + turn)} ${to.y - head * Math.sin(angle + turn)}`;
  return `${line}M${barb(0.5)}L${to.x} ${to.y}L${barb(-0.5)}`;
}

let measuring: CanvasRenderingContext2D | null | undefined;
function textWidth(line: string, size: number): number {
  measuring ??= document.createElement("canvas").getContext("2d");
  if (!measuring) return line.length * size * 0.6;
  measuring.font = `${TEXT_FONT.weight} ${size}px ${TEXT_FONT.family}`;
  return measuring.measureText(line).width;
}

/** `scale` is the zoom: a system font spaces its letters by the size they show at, so text is measured at that size. */
export function markBounds(mark: Mark, unit: number, scale: number): Box {
  if (mark.kind === "text") {
    const size = fontSize(mark.size, unit);
    const lines = mark.text.split("\n");
    return { ...mark.at, width: Math.max(...lines.map((line) => textWidth(line, size * scale))) / scale, height: lines.length * size * TEXT_FONT.lineHeight };
  }
  const points = mark.kind === "pen" ? mark.points : [mark.from, mark.to];
  const xs = points.map((point) => point.x), ys = points.map((point) => point.y);
  const pad = strokeWidth(mark.size, unit) / 2;
  const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
  return { x, y, width: Math.max(...xs) + pad - x, height: Math.max(...ys) + pad - y };
}

export function movedMark(mark: Mark, dx: number, dy: number): Mark {
  const move = ({ x, y }: Point): Point => ({ x: x + dx, y: y + dy });
  if (mark.kind === "pen") return { ...mark, points: mark.points.map(move) };
  if (mark.kind === "text") return { ...mark, at: move(mark.at) };
  return { ...mark, from: move(mark.from), to: move(mark.to) };
}

/** A click with a shape tool leaves nothing: `reach` is how far, in picture pixels, a drag must go to count. */
export const isDrawn = (mark: Mark, reach: number) => !("from" in mark) || distance(mark.from, mark.to) >= reach;

/** The formats a canvas can write; a picture in any other is saved as PNG. */
const WRITABLE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

async function decoded(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** Draws the picture, or the part of it in `crop`, at the given size with its markup on top, as a file named after the original. */
export async function renderPicture({ url, name, width, height, crop, markup }: {
  url: string; name: string; width: number; height: number; crop?: Box; markup?: SVGSVGElement | null;
}): Promise<File> {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The picture couldn’t be drawn.");
  context.imageSmoothingQuality = "high";
  const picture = await decoded(url);
  if (crop) context.drawImage(picture, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  else context.drawImage(picture, 0, 0, width, height);
  if (markup) {
    const copy = markup.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    copy.setAttribute("width", String(width));
    copy.setAttribute("height", String(height));
    const source = new XMLSerializer().serializeToString(copy);
    context.drawImage(await decoded(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`), 0, 0, width, height);
  }
  const dot = name.lastIndexOf(".");
  const type = WRITABLE[name.slice(dot + 1).toLowerCase()];
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type ?? "image/png", 0.92));
  if (!blob) throw new Error("The picture is too large to save.");
  return new File([blob], type ? name : `${dot > 0 ? name.slice(0, dot) : name}.png`, { type: blob.type });
}
