import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  Button as AriaButton, ColorSwatch, ColorSwatchPicker, ColorSwatchPickerItem, Dialog, DialogTrigger, Input, Label, Menu, MenuItem, MenuTrigger, Popover,
  TextField, ToggleButton, Toolbar, Tooltip, TooltipTrigger, type ToggleButtonProps,
} from "react-aria-components";
import { IconButton } from "../controls";
import {
  ArrowIcon, ChevronDownIcon, CloseIcon, CropIcon, EllipseIcon, EraserIcon, GripIcon, LineIcon, LockIcon, PointerIcon, RectangleIcon, RedoIcon, ResizeIcon, ScribbleIcon, ShapesIcon, TextIcon, UndoIcon,
} from "../icons";
import { useGuardedTooltip } from "../use-guarded-tooltip";
import { withRatio, type Crop, type CropRatio } from "./crop";
import type { MarkupTool, ShapeKind } from "./markup";
import { draftSize, sizeDraft, type PictureSize, type SizeDraft } from "./picture-size";
import type { Markup } from "./use-markup";

export type Offset = { x: number; y: number };
const REST: Offset = { x: 0, y: 0 };
const EDGE = 8;

/** The dark bar under the picture. Its grip moves it out of the way; a double-click puts it back. */
export function ViewerBar({ offset, onMove, children }: { offset: Offset; onMove: (offset: Offset) => void; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: Offset; box: DOMRect }>(undefined);
  const move = (event: PointerEvent) => {
    if (!drag.current) return;
    const { x, y, from, box } = drag.current;
    const within = (delta: number, start: number, end: number, limit: number) => Math.min(Math.max(delta, EDGE - start), limit - EDGE - end);
    onMove({ x: from.x + within(event.clientX - x, box.left, box.right, window.innerWidth), y: from.y + within(event.clientY - y, box.top, box.bottom, window.innerHeight) });
  };
  return <div ref={bar} className="image-viewer-bar" style={{ translate: `calc(-50% + ${offset.x}px) ${offset.y}px` }}>
    <span className="image-viewer-grip" aria-hidden="true" onDoubleClick={() => onMove(REST)}
      onPointerDown={(event) => {
        if (event.button !== 0 || !bar.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, from: offset, box: bar.current.getBoundingClientRect() };
      }}
      onPointerMove={move} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}><GripIcon size={16} /></span>
    {children}
  </div>;
}

export function EditBar({ onMarkup, onCrop, onResize }: { onMarkup: () => void; onCrop: () => void; onResize: () => void }) {
  return <Toolbar aria-label="Edit image" className="image-viewer-tools">
    <AriaButton className="image-viewer-action" onPress={onMarkup}><ScribbleIcon size={17} />Markup</AriaButton>
    <AriaButton className="image-viewer-action" onPress={onCrop}><CropIcon size={17} />Crop</AriaButton>
    <AriaButton className="image-viewer-action" onPress={onResize}><ResizeIcon size={17} />Resize</AriaButton>
  </Toolbar>;
}

function ToolButton({ label, children, ...props }: ToggleButtonProps & { label: string; children: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  return <TooltipTrigger delay={500} {...useGuardedTooltip(ref)}>
    <ToggleButton {...props} ref={ref} aria-label={label} className="wb-icon-button image-viewer-tool">{children}</ToggleButton>
    <Tooltip className="wb-tooltip" offset={10}>{label}</Tooltip>
  </TooltipTrigger>;
}

const SHAPES: { id: ShapeKind; label: string; icon: typeof ArrowIcon }[] = [
  { id: "arrow", label: "Arrow", icon: ArrowIcon },
  { id: "rectangle", label: "Rectangle", icon: RectangleIcon },
  { id: "ellipse", label: "Ellipse", icon: EllipseIcon },
  { id: "line", label: "Line", icon: LineIcon },
];

function SaveAndClose({ canSave, saving, cancelLabel, onSave, onCancel }: { canSave: boolean; saving: boolean; cancelLabel: string; onSave: () => void; onCancel: () => void }) {
  return <>
    <AriaButton className="image-viewer-save" isDisabled={!canSave || saving} onPress={onSave}>{saving ? "Saving…" : "Save"}</AriaButton>
    <IconButton label={cancelLabel} className="image-viewer-tool" isDisabled={saving} onPress={onCancel}><CloseIcon size={18} /></IconButton>
  </>;
}

export function MarkupBar({ markup, saving, onSave, onCancel }: { markup: Markup; saving: boolean; onSave: () => void; onCancel: () => void }) {
  const [choosingColor, setChoosingColor] = useState(false);
  const shape = SHAPES.find((item) => item.id === markup.tool);
  const ShapeIcon = shape?.icon ?? ShapesIcon;
  const tool = (id: MarkupTool, label: string, icon: ReactNode) =>
    <ToolButton label={label} isSelected={markup.tool === id} onChange={() => markup.setTool(id)}>{icon}</ToolButton>;
  return <Toolbar aria-label="Markup" className="image-viewer-tools">
    {tool("select", "Select", <PointerIcon size={18} />)}
    {tool("pen", "Draw", <ScribbleIcon size={18} />)}
    {tool("text", "Text", <TextIcon size={18} />)}
    <MenuTrigger>
      <AriaButton className={`wb-icon-button image-viewer-tool ${shape ? "is-active" : ""}`} aria-label={shape ? `Shape: ${shape.label}` : "Shape"}><ShapeIcon size={18} /></AriaButton>
      <Popover className="wb-popover image-viewer-menu" placement="top" offset={12}>
        <Menu aria-label="Shape" selectionMode="single" selectedKeys={shape ? [shape.id] : []} onAction={(key) => markup.setTool(key as ShapeKind)}>
          {SHAPES.map(({ id, label, icon: Glyph }) => <MenuItem key={id} id={id} textValue={label}><Glyph size={15} /><span>{label}</span></MenuItem>)}
        </Menu>
      </Popover>
    </MenuTrigger>
    <DialogTrigger isOpen={choosingColor} onOpenChange={setChoosingColor}>
      <AriaButton className="wb-icon-button image-viewer-tool" aria-label="Color"><span className="image-viewer-ink" style={{ background: markup.color }} /></AriaButton>
      <Popover className="wb-popover image-viewer-menu" placement="top" offset={12}>
        <Dialog aria-label="Color" className="image-viewer-colors">
          <ColorSwatchPicker aria-label="Color" value={markup.color} onChange={(color) => { markup.setColor(color.toString("hex")); setChoosingColor(false); }}>
            {markup.colors.map((color) => <ColorSwatchPickerItem key={color} color={color} className="image-viewer-swatch"><ColorSwatch className="image-viewer-ink" /></ColorSwatchPickerItem>)}
          </ColorSwatchPicker>
        </Dialog>
      </Popover>
    </DialogTrigger>
    {tool("eraser", "Erase markup", <EraserIcon size={18} />)}
    <span className="image-viewer-divider" aria-hidden="true" />
    <IconButton label="Undo" className="image-viewer-tool" isDisabled={!markup.canUndo} onPress={markup.undo}><UndoIcon size={18} /></IconButton>
    <IconButton label="Redo" className="image-viewer-tool" isDisabled={!markup.canRedo} onPress={markup.redo}><RedoIcon size={18} /></IconButton>
    <SaveAndClose canSave={markup.dirty} saving={saving} cancelLabel="Cancel markup" onSave={onSave} onCancel={onCancel} />
  </Toolbar>;
}

const RATIOS: { id: CropRatio; label: string }[] = [
  { id: "free", label: "Freeform" }, { id: "original", label: "Original" }, { id: "1:1", label: "Square" },
  { id: "4:3", label: "4:3" }, { id: "3:4", label: "3:4" }, { id: "16:9", label: "16:9" }, { id: "9:16", label: "9:16" },
];

export function CropBar({ picture, crop, canSave, saving, onChange, onSave, onCancel }: {
  picture: PictureSize; crop: Crop; canSave: boolean; saving: boolean; onChange: (crop: Crop) => void; onSave: () => void; onCancel: () => void;
}) {
  const label = RATIOS.find((ratio) => ratio.id === crop.ratio)?.label;
  return <Toolbar aria-label="Crop" className="image-viewer-tools">
    <MenuTrigger>
      <AriaButton className="image-viewer-action" aria-label={`Proportions: ${label}`} isDisabled={saving}>{label}<ChevronDownIcon size={12} /></AriaButton>
      <Popover className="wb-popover image-viewer-menu is-narrow" placement="top" offset={12}>
        <Menu aria-label="Proportions" selectionMode="single" selectedKeys={[crop.ratio]} onAction={(key) => onChange(withRatio(crop, key as CropRatio, picture))}>
          {RATIOS.map((ratio) => <MenuItem key={ratio.id} id={ratio.id}>{ratio.label}</MenuItem>)}
        </Menu>
      </Popover>
    </MenuTrigger>
    <span className="image-viewer-divider" aria-hidden="true" />
    <span className="image-viewer-crop-size">{crop.box.width} × {crop.box.height}</span>
    <SaveAndClose canSave={canSave} saving={saving} cancelLabel="Cancel crop" onSave={onSave} onCancel={onCancel} />
  </Toolbar>;
}

const SCALES = [25, 50, 75];

/** Not a Toolbar: there, the arrow keys would leave a field instead of moving through its digits. */
export function ResizeBar({ original, draft, saving, onChange, onSave, onCancel }: {
  original: PictureSize; draft: SizeDraft; saving: boolean; onChange: (draft: SizeDraft) => void; onSave: () => void; onCancel: () => void;
}) {
  const [locked, setLocked] = useState(true);
  const size = draftSize(draft);
  const canSave = Boolean(size) && (size?.width !== original.width || size.height !== original.height);
  const scaled = (percent: number): PictureSize => ({ width: Math.max(1, Math.round(original.width * percent / 100)), height: Math.max(1, Math.round(original.height * percent / 100)) });
  const field = (side: "width" | "height", label: string) => {
    const other = side === "width" ? "height" : "width";
    return <TextField className="image-viewer-field" value={draft[side]} isInvalid={!size} isDisabled={saving}
      onChange={(value) => {
        const digits = value.replace(/\D/g, "").slice(0, 5);
        const follow = locked && Number(digits) ? String(Math.max(1, Math.round(Number(digits) * original[other] / original[side]))) : draft[other];
        onChange(side === "width" ? { width: digits, height: follow } : { width: follow, height: digits });
      }}
      onKeyDown={(event) => { if (event.key === "Enter" && canSave) onSave(); else event.continuePropagation(); }}>
      <Label>{label}</Label><Input inputMode="numeric" />
    </TextField>;
  };
  return <div role="group" aria-label="Resize" className="image-viewer-tools">
    {field("width", "Width")}
    <ToolButton label="Keep proportions" isSelected={locked} onChange={setLocked}><LockIcon size={15} /></ToolButton>
    {field("height", "Height")}
    <span className="image-viewer-divider" aria-hidden="true" />
    {SCALES.map((percent) => <AriaButton key={percent} className="image-viewer-action" isDisabled={saving} onPress={() => onChange(sizeDraft(scaled(percent)))}>{percent}%</AriaButton>)}
    <span className="image-viewer-divider" aria-hidden="true" />
    <SaveAndClose canSave={canSave} saving={saving} cancelLabel="Cancel resize" onSave={onSave} onCancel={onCancel} />
  </div>;
}
