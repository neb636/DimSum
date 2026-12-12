export type PictureSize = { width: number; height: number };
/** Beyond these a canvas can't hold the picture, or the file grows past what a prompt takes. */
const MAX_SIDE = 10_000;
const MAX_PIXELS = 40_000_000;
/** The size typed so far, while it isn't a number yet or is out of range too. */
export type SizeDraft = { width: string; height: string };
export function draftSize({ width, height }: SizeDraft): PictureSize | undefined {
  const size = { width: Number(width), height: Number(height) };
  const fits = [size.width, size.height].every((side) => side >= 1 && side <= MAX_SIDE) && size.width * size.height <= MAX_PIXELS;
  return fits ? size : undefined;
}
export const sizeDraft = ({ width, height }: PictureSize): SizeDraft => ({ width: String(width), height: String(height) });
