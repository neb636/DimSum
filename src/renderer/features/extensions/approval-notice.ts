import type { NotificationHandle } from "@dimsum/sdk";
import { useConfigLayers } from "../../core/config-layers";
import { showNotification } from "../../core/notifications";
import { useActiveExtensions } from "../../extensions/host";
import { installedFor, useInstalledExtensions } from "../../extensions/workspace-extensions";
import { openSettings } from "../settings/settings-dialog";

/**
 * Says when the person's own extensions wait to be allowed: at startup, so one that used to run by itself doesn't just
 * go missing, and when one changes. One notification names them all; closed, it comes back only for another extension.
 */
export function startApprovalNotice(): () => void {
  let shown: { handle: NotificationHandle; text: string } | undefined;
  let told = new Set<string>();
  const update = () => {
    const waiting = installedFor(undefined).filter((item) => item.approval);
    const names = waiting.map((item) => item.name);
    const fresh = waiting.some((item) => !told.has(item.key));
    told = new Set(waiting.map((item) => item.key));
    if (!waiting.length) { shown?.handle.close(); return; }
    const title = names.length === 1 ? `Allow "${names[0]}" to run?` : `${names.length} of your extensions wait for you`;
    const changed = waiting.every((item) => item.approval === "changed");
    const body = `${names.length === 1 ? "" : `${names.join(", ")}. `}${changed ? "Changed since you allowed it." : "DimSum asks before one of your own extensions runs, and again when it changes."}`;
    const text = `${title}\n${body}`;
    if (shown) { if (shown.text !== text) { shown.text = text; shown.handle.update({ title, body }); } return; }
    if (!fresh) return;
    const handle = showNotification({ title, body, tone: "warning", actions: [{ label: "Show extensions", run: () => openSettings("extensions") }] }, () => { shown = undefined; });
    shown = { handle, text };
  };
  const stops = [useInstalledExtensions.subscribe(update), useActiveExtensions.subscribe(update), useConfigLayers.subscribe(update)];
  update();
  return () => { for (const stop of stops) stop(); shown?.handle.close(); };
}
