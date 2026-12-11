import {
  ProgressBar,
  Text,
  UNSTABLE_Toast as Toast,
  UNSTABLE_ToastContent as ToastContent,
  UNSTABLE_ToastRegion as ToastRegion,
  type QueuedToast,
} from "react-aria-components";
import { notificationQueue, useNotifications } from "../core/notifications";
import { Button, IconButton } from "./controls";
import { BellIcon, CheckIcon, CloseIcon, ExclamationIcon, WarningIcon } from "./icons";

const TONE_ICONS = { info: BellIcon, success: CheckIcon, warning: WarningIcon, error: ExclamationIcon };

/** One notification, drawn from what it says now: `update` changes it in place. */
function Notification({ toast }: { toast: QueuedToast<string> }) {
  const shown = useNotifications((state) => state[toast.content]);
  if (!shown) return null;
  const { title, body, progress, actions, tone = "info" } = shown;
  const ToneIcon = TONE_ICONS[tone];
  return <Toast toast={toast} className="wb-toast" data-tone={tone}>
    <span className="wb-toast-icon"><ToneIcon size={18} /></span>
    <ToastContent className="wb-toast-content">
      <Text slot="title" className="wb-toast-title">{title}</Text>
      {body && <Text slot="description" className="wb-toast-body">{body}</Text>}
      {progress !== undefined && <ProgressBar className="wb-toast-progress" aria-label={title}
        isIndeterminate={progress === "indeterminate"} value={progress === "indeterminate" ? undefined : Math.min(1, Math.max(0, progress)) * 100}>
        {({ percentage, isIndeterminate }) => <div className="wb-toast-progress-track">
          <div className="wb-toast-progress-fill" data-indeterminate={isIndeterminate || undefined} style={isIndeterminate ? undefined : { width: `${percentage ?? 0}%` }} />
        </div>}
      </ProgressBar>}
      {actions?.length ? <div className="wb-toast-actions">{actions.map((action) =>
        <Button key={action.label} onPress={() => { notificationQueue.close(toast.key); action.run(); }}>{action.label}</Button>)}</div> : null}
    </ToastContent>
    <IconButton slot="close" label="Dismiss" className="wb-toast-close"><CloseIcon size={14} /></IconButton>
  </Toast>;
}

/** Where notifications appear: the bottom-right corner, above the status bar. F6 moves focus into the region. */
export function Toasts() {
  return <ToastRegion queue={notificationQueue} className="wb-toasts" aria-label="Notifications">
    {({ toast }) => <Notification toast={toast} />}
  </ToastRegion>;
}
