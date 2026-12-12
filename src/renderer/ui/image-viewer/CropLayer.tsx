import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { movedCrop, resizedCrop, type Crop, type CropHandle } from "./crop";
import type { PictureSize } from "./picture-size";

/** Corners last, so they win where a small area brings the handles together. */
const EDGES: CropHandle[] = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
const CORNERS: CropHandle[] = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: 1, y: 1 }];
/** The shortest side dragging leaves, in screen pixels, so the handles stay apart. */
const LEAST = 24;
const ARROWS: Partial<Record<string, [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const cursorFor = ({ x, y }: CropHandle) => !x ? "ns-resize" : !y ? "ew-resize" : x === y ? "nwse-resize" : "nesw-resize";
const percent = (part: number, whole: number) => `${part / whole * 100}%`;

/** The area to keep, over the dimmed picture. `scale` is screen pixels per picture pixel. */
export function CropLayer({ crop, picture, scale, disabled, onChange, onSave }: {
  crop: Crop; picture: PictureSize; scale: number; disabled: boolean; onChange: (crop: Crop) => void; onSave: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: Crop; x: number; y: number; handle?: CropHandle }>(undefined);
  // The arrow keys work right away.
  useEffect(() => area.current?.focus({ preventScroll: true }), []);

  const pointAt = (event: PointerEvent) => {
    const box = layer.current?.getBoundingClientRect();
    return { x: (event.clientX - (box?.left ?? 0)) / scale, y: (event.clientY - (box?.top ?? 0)) / scale };
  };
  const begin = (event: PointerEvent, handle?: CropHandle) => {
    event.stopPropagation();
    if (event.button !== 0 || disabled || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: crop, ...pointAt(event), handle };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag.current || disabled) return;
    const { start, x, y, handle } = drag.current;
    const at = pointAt(event);
    onChange(handle ? resizedCrop(start, handle, at.x - x, at.y - y, picture, LEAST / scale) : movedCrop(start, at.x - x, at.y - y, picture));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled || drag.current || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter") { event.preventDefault(); onSave(); return; }
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    if (!event.shiftKey) { onChange(movedCrop(crop, ...arrow, picture)); return; }
    // With set proportions the side the key doesn't name follows, so shrinking has to pull both.
    const [dx, dy] = arrow;
    const both = crop.ratio !== "free" && dx + dy < 0;
    onChange(resizedCrop(crop, { x: 1, y: 1 }, both ? -1 : dx, both ? -1 : dy, picture, 1));
  };

  const { box, ratio } = crop;
  const place = { left: percent(box.x, picture.width), top: percent(box.y, picture.height), width: percent(box.width, picture.width), height: percent(box.height, picture.height) };
  return <div ref={layer} className="image-viewer-crop" onPointerMove={onPointerMove}
    onPointerUp={() => { drag.current = undefined; }}
    onPointerCancel={() => { if (drag.current) onChange(drag.current.start); drag.current = undefined; }}>
    <div className="image-viewer-crop-shade" aria-hidden="true"><div style={place} /></div>
    <div ref={area} className="image-viewer-crop-area" style={place} role="group" tabIndex={0}
      aria-label={`Crop area, ${box.width} by ${box.height} at ${box.x}, ${box.y}`} aria-description="Arrow keys move it. With Shift they resize it."
      onPointerDown={(event) => begin(event)} onKeyDown={onKeyDown}>
      {[...(ratio === "free" ? EDGES : []), ...CORNERS].map((handle) => <span key={`${handle.x} ${handle.y}`} className="image-viewer-crop-handle" aria-hidden="true"
        style={{ left: percent(handle.x + 1, 2), top: percent(handle.y + 1, 2), cursor: cursorFor(handle) }} onPointerDown={(event) => begin(event, handle)} />)}
    </div>
  </div>;
}
