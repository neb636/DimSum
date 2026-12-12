import { useContextMenu } from "../../ui/ContextMenu";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { PromptAttachment } from "../../../shared/models";
import { MAX_ATTACHMENT_BYTES } from "../../../shared/prompt-attachments";
import { IconButton } from "../../ui/controls";
import { CloseIcon, ExpandIcon, FileIcon } from "../../ui/icons";
import { ImageViewer, type ViewerSource } from "../../ui/image-viewer/ImageViewer";
import { sizeLabel } from "../../ui/size-label";

/** "report.final.pdf" as ["report.final", "PDF"]: the kind stays readable when the name is cut off. */
function nameParts(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot + 1).toUpperCase()] : [name, ""];
}

function AttachmentTile({ viewId, attachment, onRemove, onPreview }: { viewId: string; attachment: PromptAttachment; onRemove: () => void; onPreview: () => void }) {
  const menu = useContextMenu("Attachment actions");
  const actions = [{ id: "copy", label: "Copy Filename", run: () => navigator.clipboard.writeText(attachment.name) }, { id: "remove", label: "Remove Attachment", destructive: true, run: onRemove }];
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  useEffect(() => {
    if (!attachment.image) return;
    let active = true;
    void window.workbench.attachments.thumbnail(viewId, attachment.id).then((url) => { if (active) setThumbnail(url); }).catch(() => undefined);
    return () => { active = false; };
  }, [viewId, attachment.id, attachment.image]);
  const [stem, kind] = nameParts(attachment.name);
  // With a thumbnail the button below is the tab stop; the tile only takes focus back from its context menu.
  return <li tabIndex={thumbnail ? -1 : 0} {...menu.bind(() => actions)} className="attachment-tile" title={`${attachment.name} · ${sizeLabel(attachment.size)}`}>
    {thumbnail
      ? <AriaButton className="attachment-preview-trigger" aria-label={`Preview ${attachment.name}`} onPress={onPreview}>
        <img src={thumbnail} alt={attachment.name} draggable={false} onError={() => setThumbnail(null)} />
        <span className="attachment-preview-hint"><ExpandIcon size={14} /></span>
      </AriaButton>
      : <div className="attachment-file"><FileIcon size={17} /><span className="attachment-stem">{stem}</span>{kind && <span className="attachment-kind">{kind}</span>}</div>}
    {menu.overlay}
    {menu.overflow(actions, attachment.name)}
    <IconButton label={`Remove ${attachment.name}`} className="attachment-remove" onPress={onRemove}><CloseIcon size={12} /></IconButton>
  </li>;
}

/** The files going with the prompt, plus a placeholder for each one still being stored. A picture opens in the viewer. */
export function ComposerAttachments({ viewId, attachments, pending, onRemove, onReplace }: {
  viewId: string;
  attachments: PromptAttachment[];
  pending: number;
  onRemove: (id: string) => void;
  /** Puts an edited copy in an attachment's place on the prompt. */
  onReplace: (id: string, attachment: PromptAttachment) => Promise<unknown>;
}) {
  /** `edited` is the copy about to take the shown attachment's place, followed as soon as it is on the prompt. */
  const [viewing, setViewing] = useState<{ id: string; edited?: string; open: boolean }>();
  const replace = useRef(onReplace);
  useEffect(() => { replace.current = onReplace; });
  const source = useMemo<ViewerSource>(() => {
    const { attachments: stored } = window.workbench;
    return {
      load: (id) => stored.image(viewId, id),
      open: (id) => stored.open(viewId, id),
      reveal: (id) => stored.reveal(viewId, id),
      saveCopy: (id) => stored.saveCopy(viewId, id),
      replace: async (id, file) => {
        if (file.size > MAX_ATTACHMENT_BYTES) throw new Error(`The edited image is over ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB. Make it smaller with Resize.`);
        const saved = await stored.save(viewId, file.name, new Uint8Array(await file.arrayBuffer()));
        setViewing({ id, edited: saved.id, open: true });
        await replace.current(id, saved);
      },
    };
  }, [viewId]);
  if (!attachments.length && !pending) return null;
  const shown = attachments.find((item) => item.id === viewing?.edited) ?? attachments.find((item) => item.id === viewing?.id);
  return <>
    <ul className="composer-attachments" aria-label={`Attachments: ${attachments.length}`}>
      {attachments.map((attachment) => <AttachmentTile key={attachment.id} viewId={viewId} attachment={attachment}
        onRemove={() => onRemove(attachment.id)} onPreview={() => setViewing({ id: attachment.id, open: true })} />)}
      {Array.from({ length: pending }, (_, index) => <li key={index} className="attachment-tile is-pending" aria-hidden="true" />)}
    </ul>
    {viewing && shown && <ImageViewer items={attachments} openId={shown.id} isOpen={viewing.open} source={source}
      onShow={(id) => setViewing({ id, open: true })} onClose={() => setViewing({ id: shown.id, open: false })} />}
  </>;
}
