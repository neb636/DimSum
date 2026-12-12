import { useRef, type PointerEvent, type RefObject } from "react";
import { createId } from "../../core/id";
import { fontSize, isDrawn, markBounds, markPath, movedMark, pictureUnit, strokeWidth, TEXT_FONT, type Mark, type Point } from "./markup";
import type { Markup } from "./use-markup";

/** Everything is an attribute here, never a class or a theme variable: this is also what the saved picture is drawn from. */
function MarkShape({ mark, unit }: { mark: Mark; unit: number }) {
  if (mark.kind === "text") return <TextShape mark={mark} unit={unit} fill={mark.color} />;
  return <path d={markPath(mark, unit)} fill="none" stroke={mark.color} strokeWidth={strokeWidth(mark.size, unit)} strokeLinecap="round" strokeLinejoin="round" />;
}

function TextShape({ mark, unit, ...attributes }: { mark: Mark & { kind: "text" }; unit: number; fill: string; pointerEvents?: "bounding-box"; "data-mark"?: string }) {
  const size = fontSize(mark.size, unit);
  return <text {...attributes} fontFamily={TEXT_FONT.family} fontWeight={TEXT_FONT.weight} fontSize={size} xmlSpace="preserve">
    {mark.text.split("\n").map((line, index) => <tspan key={index} x={mark.at.x} y={mark.at.y + size * (TEXT_FONT.baseline + index * TEXT_FONT.lineHeight)}>{line}</tspan>)}
  </text>;
}

type Gesture =
  | { kind: "draw"; mark: Exclude<Mark, { kind: "text" }> }
  | { kind: "move"; mark: Mark; start: Point; moved?: Mark }
  | { kind: "erase"; erased: Set<string> }
  | { kind: "type"; at: Point };

/** A ring the size of the stroke with a dot of its color, as the pointer. */
function ringCursor(width: number, color: string): string {
  const ring = Math.min(Math.max(width, 9), 100);
  const box = ring + 4, middle = box / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}" fill="none"><circle cx="${middle}" cy="${middle}" r="${ring / 2}" stroke="white" stroke-width="3"/><circle cx="${middle}" cy="${middle}" r="${ring / 2}" stroke="black" stroke-width="1.2"/><circle cx="${middle}" cy="${middle}" r="1.5" fill="${color}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${middle} ${middle}, crosshair`;
}

/** The marks over the picture and the pointer gestures that make them. `scale` is screen pixels per picture pixel. */
export function MarkupLayer({ markup, width, height, scale, artwork }: {
  markup: Markup; width: number; height: number; scale: number;
  /** The marks alone, without selection or hit areas, for saving. */
  artwork: RefObject<SVGSVGElement | null>;
}) {
  const gesture = useRef<Gesture>(undefined);
  const unit = pictureUnit(width, height);
  const { tool, typing } = markup;
  const shown = markup.shown.filter((mark) => mark.id !== typing?.id);
  const selected = tool === "select" ? shown.find((mark) => mark.id === markup.selected) : undefined;
  const outline = selected && markBounds(selected, unit, scale);
  const picksMarks = tool === "select" || tool === "eraser" || tool === "text";

  const pointAt = (event: PointerEvent): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width * width, y: (event.clientY - box.top) / box.height * height };
  };
  const markAt = (event: PointerEvent): Mark | undefined => {
    // By position, not event.target: a captured pointer's events all go to the layer.
    const id = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-mark]")?.getAttribute("data-mark");
    return markup.marks.find((mark) => mark.id === id);
  };
  const rewrite = (mark: Mark & { kind: "text" }) => markup.setTyping({ id: mark.id, at: mark.at, text: mark.text, color: mark.color, size: mark.size });
  const erase = (event: PointerEvent, erased: Set<string>) => {
    const hit = markAt(event);
    if (!hit || erased.has(hit.id)) return;
    erased.add(hit.id);
    markup.setPreview(markup.marks.filter((mark) => !erased.has(mark.id)));
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    // While text is being typed, a press only finishes it: the editor commits as it loses focus.
    if (event.button !== 0 || typing) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = pointAt(event);
    if (tool === "select") {
      const mark = markAt(event);
      markup.select(mark);
      if (mark) gesture.current = { kind: "move", mark, start: at };
    } else if (tool === "eraser") {
      gesture.current = { kind: "erase", erased: new Set() };
      erase(event, gesture.current.erased);
    } else if (tool === "text") gesture.current = { kind: "type", at };
    else {
      const base = { id: createId("mark"), color: markup.color, size: markup.size };
      gesture.current = { kind: "draw", mark: tool === "pen" ? { ...base, kind: tool, points: [at] } : { ...base, kind: tool, from: at, to: at } };
      markup.setPreview([...markup.marks, gesture.current.mark]);
    }
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const active = gesture.current;
    if (!active) return;
    const at = pointAt(event);
    if (active.kind === "draw") {
      active.mark = active.mark.kind === "pen" ? { ...active.mark, points: [...active.mark.points, at] } : { ...active.mark, to: at };
      markup.setPreview([...markup.marks, active.mark]);
    } else if (active.kind === "move") {
      const moved = movedMark(active.mark, at.x - active.start.x, at.y - active.start.y);
      active.moved = moved;
      markup.setPreview(markup.marks.map((mark) => mark.id === moved.id ? moved : mark));
    } else if (active.kind === "erase") erase(event, active.erased);
  };
  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    const active = gesture.current;
    gesture.current = undefined;
    if (!active) return;
    if (active.kind === "draw") {
      if (isDrawn(active.mark, 4 / scale)) markup.commit([...markup.marks, active.mark]);
      else markup.setPreview(undefined);
    } else if (active.kind === "move") {
      const { moved } = active;
      if (moved) markup.commit(markup.marks.map((mark) => mark.id === moved.id ? moved : mark));
    } else if (active.kind === "erase") {
      if (active.erased.size) markup.commit(markup.marks.filter((mark) => !active.erased.has(mark.id)));
    } else {
      const mark = markAt(event);
      if (mark?.kind === "text") rewrite(mark);
      // The line is centered on the click.
      else markup.setTyping({ at: { x: active.at.x, y: active.at.y - fontSize(markup.size, unit) * 0.6 }, text: "", color: markup.color, size: markup.size });
    }
  };
  const cancel = () => { if (gesture.current) { gesture.current = undefined; markup.setPreview(undefined); } };

  const viewBox = `0 0 ${width} ${height}`;
  const editorSize = typing && fontSize(typing.size, unit) * scale;
  return <>
    <svg ref={artwork} className="image-viewer-marks" viewBox={viewBox} aria-hidden="true">
      {shown.map((mark) => <MarkShape key={mark.id} mark={mark} unit={unit} />)}
    </svg>
    <svg className="image-viewer-canvas" viewBox={viewBox} aria-hidden="true"
      style={{ cursor: tool === "select" ? "default" : tool === "text" ? "text" : ringCursor(tool === "eraser" ? 14 : strokeWidth(markup.size, unit) * scale, markup.color) }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={cancel}
      onDoubleClick={() => { if (selected?.kind === "text") rewrite(selected); }}>
      {/* Wider than what is drawn, so a thin line is still easy to pick. */}
      {picksMarks && shown.map((mark) => mark.kind === "text"
        ? <TextShape key={mark.id} mark={mark} unit={unit} data-mark={mark.id} fill="transparent" pointerEvents="bounding-box" />
        : <path key={mark.id} data-mark={mark.id} d={markPath(mark, unit)} fill="none" stroke="transparent" pointerEvents="stroke"
          strokeWidth={Math.max(strokeWidth(mark.size, unit), 14 / scale)} />)}
      {outline && <rect className="image-viewer-selection" x={outline.x - 4 / scale} y={outline.y - 4 / scale} width={outline.width + 8 / scale} height={outline.height + 8 / scale} rx={4 / scale} />}
    </svg>
    {typing && <textarea className="image-viewer-text" aria-label="Text" autoFocus rows={1} spellCheck={false} value={typing.text}
      style={{ left: typing.at.x * scale, top: typing.at.y * scale, color: typing.color, fontFamily: TEXT_FONT.family, fontWeight: TEXT_FONT.weight, fontSize: editorSize, lineHeight: TEXT_FONT.lineHeight }}
      onChange={(event) => markup.setTyping({ ...typing, text: event.currentTarget.value })}
      onBlur={markup.finishTyping}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) { event.preventDefault(); event.currentTarget.blur(); }
      }} />}
  </>;
}
