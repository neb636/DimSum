import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Button as AriaButton, Dialog, Menu, MenuItem, MenuTrigger, Modal, ModalOverlay, Popover, Slider, SliderThumb, SliderTrack } from "react-aria-components";
import { errorMessage } from "../../core/errors";
import { confirmDestructive } from "../confirm";
import { IconButton } from "../controls";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, DownloadIcon, FileIcon, FolderIcon, PicturesIcon } from "../icons";
import { renderPicture, SIZE_RANGE } from "./markup";
import { sizeLabel } from "../size-label";
import { wholeCrop, type Crop } from "./crop";
import { CropLayer } from "./CropLayer";
import { MarkupLayer } from "./MarkupLayer";
import { useMarkup } from "./use-markup";
import { draftSize, sizeDraft, type SizeDraft } from "./picture-size";
import { CropBar, EditBar, MarkupBar, ResizeBar, ViewerBar, type Offset } from "./ViewerBar";
import "./image-viewer.css";

export interface ViewerItem {
  id: string;
  name: string;
  /** Bytes. */
  size: number;
  /** Other files get a card with their name in place of a picture. */
  image: boolean;
}
/** Where the items are kept. The viewer knows nothing of it beyond this. */
export interface ViewerSource {
  /** The whole picture as a data URL; null when it is gone. */
  load: (id: string) => Promise<string | null>;
  open: (id: string) => Promise<void>;
  reveal: (id: string) => Promise<void>;
  saveCopy: (id: string) => Promise<unknown>;
  /** Puts an edited picture in the item's place and shows it there. Without this the viewer offers no editing. */
  replace?: (id: string, file: File) => Promise<void>;
}

type LoadedImage = { url: string; width: number; height: number };

async function loadImage(source: ViewerSource, id: string): Promise<LoadedImage> {
  const url = await source.load(id);
  if (!url) throw new Error("The stored picture is gone.");
  // Decoded before it shows, so the picture arrives whole and at its final size.
  const image = new Image();
  image.src = url;
  await image.decode();
  return { url, width: image.naturalWidth, height: image.naturalHeight };
}

/** The current picture, with its neighbors loaded ahead so the arrows don't wait. Everything goes when the viewer closes. */
function useLoadedImage(source: ViewerSource, items: ViewerItem[], index: number): LoadedImage | "failed" | undefined {
  const cache = useRef(new Map<string, Promise<LoadedImage>>());
  const [loaded, setLoaded] = useState<{ id: string; image: LoadedImage | "failed" }>();
  const { id, image } = items[index];
  useEffect(() => {
    let active = true;
    const near = [items[index], items[index + 1], items[index - 1]].filter((item) => item?.image).map((item) => item.id);
    for (const key of cache.current.keys()) if (!near.includes(key)) cache.current.delete(key);
    for (const key of near) if (!cache.current.has(key)) cache.current.set(key, loadImage(source, key));
    for (const key of near) cache.current.get(key)?.then(
      (result) => { if (active && key === id) setLoaded({ id, image: result }); },
      () => { if (active && key === id) setLoaded({ id, image: "failed" }); });
    return () => { active = false; };
  }, [source, items, index, id]);
  return image && loaded?.id === id ? loaded.image : undefined;
}

/** Room around a fitted picture for the controls floating over the stage; matches the stage's padding. */
const MARGIN = { x: 2 * 72, y: 56 + 76 };
const ZOOMS = [0.5, 1, 2, 4];
const ZOOM_LIMITS = { min: 0.1, max: 8 };
/** A small picture fills the window only this far: beyond it, fitting would just show blur. */
const MAX_FIT = 2;
/** What a vector picture without a set size is drawn at. */
const UNSIZED = { width: 640, height: 640 };
const percent = (zoom: number) => `${Math.round(zoom * 100)}%`;

const FILE_MANAGER: Partial<Record<string, string>> = { darwin: "Show in Finder", win32: "Show in File Explorer" };
const typesInto = (target: EventTarget) => target instanceof HTMLElement && Boolean(target.closest("input, textarea"));

/**
 * Pictures over the whole window: arrows between them, zoom, open, save a copy, and, when the source takes edits, markup,
 * cropping and resizing. `openId` names the item to show; the caller keeps it and the items.
 */
export function ImageViewer({ items, openId, isOpen, source, onShow, onClose }: {
  items: ViewerItem[]; openId: string; isOpen: boolean; source: ViewerSource; onShow: (id: string) => void; onClose: () => void;
}) {
  const index = items.findIndex((item) => item.id === openId);
  if (index < 0) return null;
  // The content handles Escape itself: during an edit it leaves the edit, not the viewer.
  return <ModalOverlay className="image-viewer-overlay" isOpen={isOpen} isKeyboardDismissDisabled>
    <Modal className="image-viewer">
      <ViewerContent items={items} index={index} source={source} onShow={onShow} onClose={onClose} />
    </Modal>
  </ModalOverlay>;
}

type Mode = "view" | "markup" | "crop" | "resize";

function ViewerContent({ items, index, source, onShow, onClose }: {
  items: ViewerItem[]; index: number; source: ViewerSource; onShow: (id: string) => void; onClose: () => void;
}) {
  const item = items[index];
  const result = useLoadedImage(source, items, index);
  const loaded = result === "failed" ? undefined : result;
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const artwork = useRef<SVGSVGElement>(null);
  const [room, setRoom] = useState({ width: window.innerWidth, height: window.innerHeight });
  // Zoom and editing belong to the item they began on: moving to another starts it afresh.
  const [zoomed, setZoomed] = useState<{ id: string; zoom: number }>();
  const [editing, setEditing] = useState<{ id: string; mode: Mode }>();
  const [draft, setDraft] = useState<SizeDraft>({ width: "", height: "" });
  const [crop, setCrop] = useState<Crop>();
  const [barOffset, setBarOffset] = useState<Offset>({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ id: string; text: string }>();
  const markup = useMarkup();

  const mode = editing?.id === item.id && loaded ? editing.mode : "view";
  const natural = loaded?.width && loaded.height ? { width: loaded.width, height: loaded.height } : undefined;
  // While resizing, the picture takes the typed proportions, so stretching it shows before it is saved.
  const size = (mode === "resize" ? draftSize(draft) : undefined) ?? natural ?? UNSIZED;
  const fit = Math.min(MAX_FIT, Math.max(0.01, Math.min((room.width - MARGIN.x) / size.width, (room.height - MARGIN.y) / size.height)));
  const zoom = zoomed?.id === item.id ? zoomed.zoom : undefined;
  const scale = zoom ?? fit;
  const cropped = Boolean(natural && crop && (crop.box.width !== natural.width || crop.box.height !== natural.height));

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setRoom({ width: element.offsetWidth, height: element.offsetHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Pinching (or ⌃ with the wheel) zooms around the pointer. React's wheel listeners are passive, so this one is added by hand.
  const anchor = useRef<{ x: number; y: number; left: number; top: number }>(undefined);
  useEffect(() => {
    const element = stage.current;
    if (!element || !loaded) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const box = frame.current?.getBoundingClientRect();
      if (box) anchor.current = { x: event.clientX, y: event.clientY, left: (event.clientX - box.left) / box.width, top: (event.clientY - box.top) / box.height };
      setZoomed((before) => {
        const from = before?.id === item.id ? before.zoom : fit;
        return { id: item.id, zoom: Math.min(Math.max(from * Math.exp(-event.deltaY * 0.01), ZOOM_LIMITS.min), ZOOM_LIMITS.max) };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [loaded, item.id, fit]);
  useLayoutEffect(() => {
    const point = anchor.current;
    const box = frame.current?.getBoundingClientRect();
    anchor.current = undefined;
    if (point && box) stage.current?.scrollBy(box.left + point.left * box.width - point.x, box.top + point.top * box.height - point.y);
  }, [scale]);

  // What had focus (an arrow, a bar, the text editor) may have just gone or been disabled, and then no key would reach the viewer.
  useEffect(() => {
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.matches(":disabled")) dialog.current?.focus();
  });

  const run = (action: () => Promise<unknown>) => {
    setError(undefined);
    void action().catch((problem: unknown) => setError({ id: item.id, text: errorMessage(problem) }));
  };
  const view = () => { markup.reset(); setEditing(undefined); setError(undefined); };
  /** Leaves an edit, asking first when marks would be lost. */
  const leave = (then: () => void) => {
    if (saving) return;
    if (mode !== "markup" || !markup.dirty) { then(); return; }
    void confirmDestructive({
      title: "Discard markup?", message: "The marks you drew haven’t been saved.", warning: "The image stays as it was before you marked it up.",
      subject: { icon: <PicturesIcon size={20} />, name: item.name }, confirmLabel: "Discard markup",
    }).then((confirmed) => { if (confirmed) then(); });
  };
  const edit = (next: Mode) => { if (!natural) return; markup.reset(); setDraft(sizeDraft(natural)); setCrop(wholeCrop(natural)); setError(undefined); setEditing({ id: item.id, mode: next }); };
  const go = (step: number) => { const next = items[index + step]; if (next) leave(() => { view(); onShow(next.id); }); };

  const save = () => run(async () => {
    const kept = mode === "crop" ? crop?.box : undefined;
    const target = mode === "resize" ? draftSize(draft) : kept ?? natural;
    if (!loaded || !target || !source.replace) return;
    setSaving(true);
    try {
      await source.replace(item.id, await renderPicture({ url: loaded.url, name: item.name, width: target.width, height: target.height, crop: kept, markup: mode === "markup" ? artwork.current : undefined }));
      view();
    } finally { setSaving(false); }
  });
  const copyImage = async () => {
    if (!loaded || !natural) return;
    const png = await renderPicture({ url: loaded.url, name: "image.png", ...natural });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Menus and popovers render elsewhere but their React events still pass through here.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "Escape") { event.preventDefault(); leave(mode === "view" ? onClose : view); return; }
    if (typesInto(event.target)) return;
    if (mode === "view") {
      if (event.altKey || event.metaKey || event.ctrlKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      event.preventDefault();
      go(event.key === "ArrowLeft" ? -1 : 1);
    } else if (mode === "markup" && !saving) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) markup.redo(); else markup.undo(); }
      else if ((event.key === "Backspace" || event.key === "Delete") && markup.selected) { event.preventDefault(); markup.removeSelected(); }
    }
  };
  /** A click on the veil around the picture closes the viewer, but never an edit under way. */
  const onStageClick = (event: MouseEvent) => { if (mode === "view" && !(event.target as Element).closest(".image-viewer-frame, .image-viewer-file")) onClose(); };

  const details = [natural ? `${natural.width} × ${natural.height}` : "", sizeLabel(item.size)].filter(Boolean).join(" · ");
  const revealLabel = FILE_MANAGER[window.workbench.platform] ?? "Show in file manager";
  const reveal = () => run(() => source.reveal(item.id));
  const problem = error?.id === item.id ? error.text : result === "failed" ? "Couldn’t load the image." : "";

  return <div className={`image-viewer-content is-${mode}`} onKeyDown={onKeyDown}>
    <Dialog ref={dialog} aria-label={`Preview of ${item.name}`} className="image-viewer-dialog">
      <div ref={stage} className="image-viewer-stage" onClick={onStageClick}>
        <div className="image-viewer-rest">
          {loaded ? <div ref={frame} key={item.id} className="image-viewer-frame" style={{ width: size.width * scale, height: size.height * scale }}>
            <img className="image-viewer-picture" src={loaded.url} alt={item.name} draggable={false} />
            {mode === "markup" && natural && <MarkupLayer markup={markup} {...natural} scale={scale} artwork={artwork} />}
            {mode === "crop" && natural && crop && <CropLayer crop={crop} picture={natural} scale={scale} disabled={saving} onChange={setCrop} onSave={() => { if (cropped) save(); }} />}
          </div>
            : !item.image || result === "failed" ? <div key={item.id} className="image-viewer-file"><FileIcon size={40} /><strong>{item.name}</strong><span>{sizeLabel(item.size)}</span></div>
              : <div className="image-viewer-loading" role="status">Loading…</div>}
        </div>
      </div>

      <div className={`image-viewer-controls is-start ${window.workbench.platform === "darwin" ? "has-traffic-lights" : ""}`}>
        <MenuTrigger>
          <AriaButton className="image-viewer-pill" aria-label={`${item.name}, ${index + 1} of ${items.length}`}>
            {item.image ? <PicturesIcon size={16} /> : <FileIcon size={16} />}{item.image ? "Image" : "File"}
            {items.length > 1 && <span className="image-viewer-count">{index + 1} of {items.length}</span>}<ChevronDownIcon size={12} />
          </AriaButton>
          <Popover className="wb-popover image-viewer-menu" placement="bottom start">
            <Menu aria-label="Attachments" selectionMode="single" selectedKeys={[item.id]} onAction={(key) => { if (key !== item.id) leave(() => { view(); onShow(String(key)); }); }}>
              {items.map((entry) => <MenuItem key={entry.id} id={entry.id} textValue={entry.name}>
                <div><span className="image-viewer-name">{entry.name}</span><small>{entry.id === item.id ? details : sizeLabel(entry.size)}</small></div>
              </MenuItem>)}
            </Menu>
          </Popover>
        </MenuTrigger>
      </div>

      <div className="image-viewer-controls is-end">
        {loaded && <MenuTrigger>
          <AriaButton className="image-viewer-pill" aria-label={`Zoom: ${zoom ? percent(zoom) : "Fit"}`}>{zoom ? percent(zoom) : "Fit"}<ChevronDownIcon size={12} /></AriaButton>
          <Popover className="wb-popover image-viewer-menu is-narrow" placement="bottom end">
            <Menu aria-label="Zoom" selectionMode="single" selectedKeys={[zoom ?? "fit"].map(String)} onAction={(key) => setZoomed(key === "fit" ? undefined : { id: item.id, zoom: Number(key) })}>
              {[<MenuItem key="fit" id="fit">Fit</MenuItem>, ...ZOOMS.map((value) => <MenuItem key={value} id={String(value)}>{percent(value)}</MenuItem>)]}
            </Menu>
          </Popover>
        </MenuTrigger>}
        {item.image ? <div className="image-viewer-split" role="group" aria-label="Open">
          <AriaButton className="image-viewer-pill" onPress={() => run(() => source.open(item.id))}>Open</AriaButton>
          <MenuTrigger>
            <AriaButton className="image-viewer-pill" aria-label="More ways to open"><ChevronDownIcon size={12} /></AriaButton>
            <Popover className="wb-popover image-viewer-menu" placement="bottom end">
              <Menu aria-label="Open" disabledKeys={natural ? [] : ["copy"]} onAction={(key) => {
                if (key === "open") run(() => source.open(item.id));
                else if (key === "reveal") reveal();
                else run(copyImage);
              }}>
                <MenuItem id="open">Open in default app</MenuItem>
                <MenuItem id="reveal">{revealLabel}</MenuItem>
                <MenuItem id="copy">Copy image</MenuItem>
              </Menu>
            </Popover>
          </MenuTrigger>
        </div> : <AriaButton className="image-viewer-pill" onPress={reveal}><FolderIcon size={15} />{revealLabel}</AriaButton>}
        <IconButton label="Save a copy" className="image-viewer-round" onPress={() => run(() => source.saveCopy(item.id))}><DownloadIcon size={16} /></IconButton>
        <IconButton label="Close preview" className="image-viewer-round" onPress={() => leave(onClose)}><CloseIcon size={18} /></IconButton>
      </div>

      {index > 0 && <IconButton label="Previous attachment" className="image-viewer-round image-viewer-step is-previous" onPress={() => go(-1)}><ChevronLeftIcon size={20} /></IconButton>}
      {index < items.length - 1 && <IconButton label="Next attachment" className="image-viewer-round image-viewer-step is-next" onPress={() => go(1)}><ChevronRightIcon size={20} /></IconButton>}

      {mode === "markup" && <Slider className="image-viewer-slider" orientation="vertical" aria-label="Size" minValue={SIZE_RANGE.min} maxValue={SIZE_RANGE.max}
        value={markup.size} onChange={(value) => markup.previewSize(value as number)} onChangeEnd={(value) => markup.commitSize(value as number)}>
        <SliderTrack className="image-viewer-track"><SliderThumb className="image-viewer-thumb" /></SliderTrack>
      </Slider>}
      {problem && <p className="image-viewer-problem" role="alert">{problem}</p>}
      {natural && source.replace && <ViewerBar offset={barOffset} onMove={setBarOffset}>
        {mode === "view" ? <EditBar onMarkup={() => edit("markup")} onCrop={() => edit("crop")} onResize={() => edit("resize")} />
          : mode === "markup" ? <MarkupBar markup={markup} saving={saving} onSave={save} onCancel={() => leave(view)} />
            : mode === "crop" && crop ? <CropBar picture={natural} crop={crop} canSave={cropped} saving={saving} onChange={setCrop} onSave={save} onCancel={() => leave(view)} />
            : <ResizeBar original={natural} draft={draft} saving={saving} onChange={setDraft} onSave={save} onCancel={() => leave(view)} />}
      </ViewerBar>}
    </Dialog>
  </div>;
}
