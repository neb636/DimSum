# Attachments and pictures

Give the agent files with your prompt: a screenshot of a bug, a design, a log. DimSum copies each file into your profile and gives the agent access to it, and you can mark up, crop or resize a picture before it goes.

## Attaching files

Add files to the composer in any of these ways:

- the **+** (**Attach files**) button;
- dragging files onto the composer;
- pasting a screenshot.

A prompt can carry up to 10 files of up to 25 MB each. Each one shows as a tile above the draft; hover a tile and select its × to remove it.

Attachments are copied into your DimSum profile (`attachments/<view>/`), so editing or deleting the original later doesn't change what the agent sees. Claude Code is given the attachment folder when it starts. The other CLIs read attachments with their own permissions, and may ask in their terminal the first time. Remove the copies for closed views in [Settings ▸ General](/configure/settings#general).

## The picture viewer

Click a picture to open it over the whole window.

![A screenshot open in the picture viewer, with an arrow and a box drawn on it](/screenshots/image-viewer.png)

Use the arrows at the sides, or <kbd>←</kbd> and <kbd>→</kbd>, to go through every attachment on the prompt. Files that aren't pictures show their name and size. From the top corners you can:

- pick an attachment from the **Image** menu, which also shows its dimensions and file size;
- zoom with the **Fit** menu or by pinching;
- **Open** the picture in its default app, show it in Finder or copy it;
- save a copy somewhere else.

Press <kbd>Esc</kbd> to close the viewer. Pictures in [the session overview](/guide/session-activity), the ones you sent and the ones the agent looked at, open in the same viewer.

## Editing a picture

The bar under the picture has three tools.

### Markup

Draw, add text, arrows, lines, rectangles and ellipses, or erase marks. The slider on the left sets the size.

With **Select**, drag a mark to move it, double-click text to rewrite it, or press <kbd>⌫</kbd> to remove it. <kbd>⌘</kbd><kbd>Z</kbd> undoes.

### Crop

Drag the corners or edges to choose what to keep, and drag inside the area to move it. The menu in the bar holds it to a square, the original proportions or another ratio.

| Key | Action |
| --- | --- |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Move the area by a pixel |
| <kbd>⇧</kbd> with an arrow | Resize the area by a pixel |
| <kbd>↵</kbd> | Save the crop |

### Resize

Type a width or a height, or pick 25%, 50% or 75%. Turn off the lock to change the proportions.

### Saving

**Save** puts the edited copy on the prompt in place of the picture. The file you attached isn't changed. PNG, JPEG and WebP pictures keep their format; others, such as GIF and SVG, are saved as a still PNG.

Press <kbd>Esc</kbd> to leave an edit without saving it, and again to close the viewer.

::: tip Smaller pictures, cheaper prompts
A full-resolution Retina screenshot costs the model more to read than it usually needs. Crop to what matters, or resize to 50%, before you send.
:::
