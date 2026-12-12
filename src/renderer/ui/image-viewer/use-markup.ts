import { useReducer, useState } from "react";
import { createId } from "../../core/id";
import { SIZE_RANGE, markupColors, type Mark, type MarkupTool, type Point } from "./markup";

type History = { past: Mark[][]; marks: Mark[]; future: Mark[][] };
type Step = { type: "commit"; marks: Mark[] } | { type: "undo" | "redo" | "reset" };
const EMPTY: History = { past: [], marks: [], future: [] };

function step({ past, marks, future }: History, action: Step): History {
  switch (action.type) {
    case "commit": return { past: [...past, marks], marks: action.marks, future: [] };
    case "undo": return past.length ? { past: past.slice(0, -1), marks: past[past.length - 1], future: [marks, ...future] } : { past, marks, future };
    case "redo": return future.length ? { past: [...past, marks], marks: future[0], future: future.slice(1) } : { past, marks, future };
    case "reset": return EMPTY;
  }
}

/** Text being typed on the picture; `id` when it rewrites a mark. */
export type Typing = { id?: string; at: Point; text: string; color: string; size: number };

/** The marks on one picture, their undo history, and the tool in hand. */
export function useMarkup() {
  const [history, dispatch] = useReducer(step, EMPTY);
  const [tool, pickTool] = useState<MarkupTool>("pen");
  const [colors] = useState(markupColors);
  const [color, pickColor] = useState(colors[0]);
  const [size, pickSize] = useState(SIZE_RANGE.initial);
  const [selected, setSelected] = useState<string>();
  const [typing, setTyping] = useState<Typing>();
  /** What a gesture under way (a stroke, a drag, the slider) shows before it is committed as one undo step. */
  const [preview, setPreview] = useState<Mark[]>();
  const { marks } = history;
  const selection = marks.find((mark) => mark.id === selected);
  const commit = (next: Mark[]) => { setPreview(undefined); dispatch({ type: "commit", marks: next }); };
  const restyled = (change: Partial<Pick<Mark, "color" | "size">>) => marks.map((mark) => mark.id === selected ? { ...mark, ...change } : mark);

  return {
    tool, color, colors, selected: selection?.id, typing, marks, shown: preview ?? marks,
    /** A selected mark's own size, so the slider shows and changes that. */
    size: (preview ?? marks).find((mark) => mark.id === selected)?.size ?? size,
    canUndo: history.past.length > 0, canRedo: history.future.length > 0,
    dirty: marks.length > 0 || Boolean(typing?.text.trim()),
    commit, setPreview, setTyping,
    select: (mark?: Mark) => { setSelected(mark?.id); if (mark) pickColor(mark.color); },
    setTool: (next: MarkupTool) => { pickTool(next); setSelected(undefined); },
    setColor: (next: string) => {
      pickColor(next);
      if (selection && selection.color !== next) commit(restyled({ color: next }));
    },
    previewSize: (next: number) => { pickSize(next); if (selection) setPreview(restyled({ size: next })); },
    commitSize: (next: number) => { pickSize(next); if (!selection || selection.size === next) setPreview(undefined); else commit(restyled({ size: next })); },
    removeSelected: () => { if (selection) { commit(marks.filter((mark) => mark.id !== selection.id)); setSelected(undefined); } },
    /** Turns what was typed into a mark; emptied text removes the mark it was rewriting. */
    finishTyping: () => {
      if (!typing) return;
      setTyping(undefined);
      const { id, text, ...rest } = typing;
      const before = marks.find((mark) => mark.id === id);
      if (!text.trim()) { if (before) commit(marks.filter((mark) => mark !== before)); return; }
      const mark: Mark = { ...rest, id: id ?? createId("mark"), kind: "text", text: text.trimEnd() };
      if (before && before.kind === "text" && before.text === mark.text) return;
      commit(before ? marks.map((item) => item === before ? mark : item) : [...marks, mark]);
    },
    undo: () => { setPreview(undefined); setTyping(undefined); dispatch({ type: "undo" }); },
    redo: () => { setPreview(undefined); setTyping(undefined); dispatch({ type: "redo" }); },
    reset: () => { dispatch({ type: "reset" }); setPreview(undefined); setTyping(undefined); setSelected(undefined); pickTool("pen"); },
  };
}
export type Markup = ReturnType<typeof useMarkup>;
