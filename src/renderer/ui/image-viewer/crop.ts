import type { Box } from "./markup";
import type { PictureSize } from "./picture-size";

/** The part of a picture being kept, in whole picture pixels, and the proportions it is held to. */
export type Crop = { box: Box; ratio: CropRatio };
export type CropRatio = "free" | "original" | "1:1" | "4:3" | "3:4" | "16:9" | "9:16";
/** Which edges a handle moves: -1 is the left or top one, 1 the right or bottom one, 0 neither. */
export type CropHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export const wholeCrop = ({ width, height }: PictureSize): Crop => ({ box: { x: 0, y: 0, width, height }, ratio: "free" });

/** Width over height; undefined when any proportions will do. */
function proportion(ratio: CropRatio, picture: PictureSize): number | undefined {
  if (ratio === "free") return undefined;
  if (ratio === "original") return picture.width / picture.height;
  const [width, height] = ratio.split(":").map(Number);
  return width / height;
}

/** Set proportions start from the largest area that has them, in the middle of the picture. */
export function withRatio(crop: Crop, ratio: CropRatio, picture: PictureSize): Crop {
  const wanted = proportion(ratio, picture);
  if (!wanted) return { ...crop, ratio };
  const width = clamp(Math.round(picture.height * wanted), 1, picture.width);
  const height = clamp(Math.round(picture.width / wanted), 1, picture.height);
  return { ratio, box: { x: Math.round((picture.width - width) / 2), y: Math.round((picture.height - height) / 2), width, height } };
}

export function movedCrop({ box, ratio }: Crop, dx: number, dy: number, picture: PictureSize): Crop {
  return { ratio, box: { ...box, x: clamp(Math.round(box.x + dx), 0, picture.width - box.width), y: clamp(Math.round(box.y + dy), 0, picture.height - box.height) } };
}

/** Moves the handle's edges and leaves the opposite ones in place. `least` is the shortest side allowed, in picture pixels. */
export function resizedCrop({ box, ratio }: Crop, handle: CropHandle, dx: number, dy: number, picture: PictureSize, least: number): Crop {
  const right = box.x + box.width, bottom = box.y + box.height;
  const room = { width: handle.x < 0 ? right : picture.width - box.x, height: handle.y < 0 ? bottom : picture.height - box.y };
  const wanted = proportion(ratio, picture);
  let width = box.width + dx * handle.x, height = box.height + dy * handle.y;
  if (wanted) {
    // The pointer is rarely on the diagonal: the side it pulled further, in or out, sets the size.
    const pulled = Math.abs(dx) >= Math.abs(dy) * wanted ? width : height * wanted;
    const widest = Math.min(room.width, room.height * wanted);
    width = clamp(pulled, Math.min(least * Math.max(1, wanted), widest), widest);
    height = width / wanted;
  }
  width = clamp(Math.round(width), Math.min(Math.ceil(least), box.width), room.width);
  height = clamp(Math.round(height), Math.min(Math.ceil(least), box.height), room.height);
  return { ratio, box: { x: handle.x < 0 ? right - width : box.x, y: handle.y < 0 ? bottom - height : box.y, width, height } };
}
