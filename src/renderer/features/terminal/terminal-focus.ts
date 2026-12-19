/**
 * Puts the keyboard in a terminal that was just opened. What opened it (the command palette, a menu, a notification's
 * button) puts focus back where it was as it closes, which can come after the terminal is drawn: so the terminal is
 * asked now and once more when that has settled, unless a dialog has opened meanwhile. Returns cancel.
 */
export function focusTerminalWhenSettled(focus: () => void): () => void {
  const take = () => { if (!document.querySelector(".wb-modal-overlay, .settings-overlay")) focus(); };
  const frame = requestAnimationFrame(take);
  const timer = setTimeout(take, 250);
  return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
}
