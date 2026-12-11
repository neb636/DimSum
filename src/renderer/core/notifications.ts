import { create } from "zustand";
import { UNSTABLE_ToastQueue as ToastQueue } from "react-aria-components";
import type { NotificationHandle, NotificationOptions } from "@dimsum/sdk";

type Shown = Omit<NotificationOptions, "system">;

/** What each visible notification says now; `update` changes it in place. */
export const useNotifications = create<Record<string, Shown>>(() => ({}));

/** The queue the toast region draws. Its content is the notification's id in `useNotifications`. */
export const notificationQueue = new ToastQueue<string>({ maxVisibleToasts: 4 });

let next = 0;

/**
 * Shows a notification in the corner of the window. With `system`, it also goes to the system's notifications when
 * the window isn't in front, so long work that finishes while the person looked away still reaches them.
 */
export function showNotification(options: NotificationOptions, onClosed?: () => void): NotificationHandle {
  const id = `notification-${++next}`;
  const { system, ...shown } = options;
  useNotifications.setState({ [id]: shown });
  const lasting = options.progress !== undefined || Boolean(options.actions?.length);
  let closed = false;
  let requeueing = false;
  const forget = () => {
    if (requeueing) return;
    closed = true;
    useNotifications.setState((state) => { const rest = { ...state }; delete rest[id]; return rest; }, true);
    onClosed?.();
  };
  // The queue sets a toast's clock once, when it is added: a new timeout means adding it again.
  const enqueue = (timeout: number) => notificationQueue.add(id, { ...(timeout > 0 ? { timeout } : {}), onClose: forget });
  let key = enqueue(options.timeout ?? (lasting ? 0 : 6000));
  if (system && !document.hasFocus()) window.workbench.app.notify({ title: options.title, body: options.body });
  const close = () => { if (!closed) notificationQueue.close(key); };
  return {
    update: (patch) => {
      if (closed) return;
      useNotifications.setState((state) => ({ [id]: { ...state[id]!, ...patch } }));
      if (patch.timeout === undefined) return;
      requeueing = true;
      try { notificationQueue.close(key); } finally { requeueing = false; }
      key = enqueue(patch.timeout);
    },
    close,
    dispose: close,
  };
}
