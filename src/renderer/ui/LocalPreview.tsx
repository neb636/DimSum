import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LocalPreviewConnection, LocalPreviewFrame, LocalPreviewProps } from "@dimsum/sdk";
import { LOCAL_PREVIEW_CONNECT, LOCAL_PREVIEW_HELLO, LOCAL_PREVIEW_PROTOCOL, localPreviewUrl } from "../../shared/local-preview";
import type { ServiceState } from "../../shared/task-types";
import { errorMessage } from "../core/errors";
import { useHeldService } from "../features/tasks/service-store";
import { useTaskRuns } from "../features/tasks/task-store";
import { openTaskRun } from "../features/tasks/task-views";
import { Button } from "./controls";
import { BridgeHost, type PreviewScope } from "./local-preview-bridge";

/**
 * A page served on this machine, in a sandboxed frame. It keeps its own origin (so its storage and modules work) but has
 * no preload and can't navigate the app; main also refuses any frame navigation off loopback. It gets a permission
 * (fullscreen, writing to the clipboard) only when the extension's `allow` lists it, and only for its own origin.
 *
 * The page connects by posting `{ dimsum: "local-preview.hello" }` to its parent. The app answers with
 * `{ dimsum: "local-preview.connect" }` and a MessagePort, so the page never needs to know the app's origin, and
 * nothing the page sends reaches the app except through that port. Each hello replaces the previous connection. A hello
 * with `protocol: 1` gets the page bridge (`local-preview-bridge.ts`) instead of plain messages.
 *
 * With `service`, the app holds that service while the preview is shown and draws its state until it is ready.
 */
export function LocalPreview(props: LocalPreviewProps & { scope?: PreviewScope }) {
  const { service: serviceId, scope } = props;
  const requester = useMemo(() => ({ kind: "extension" as const, id: scope?.extensionId ?? "builtin" }), [scope?.extensionId]);
  const held = useHeldService(serviceId ? scope?.root : undefined, serviceId, requester);
  if (serviceId) {
    if (!scope?.root) return <PreviewMessage {...props}>Only a workspace extension can show a service.</PreviewMessage>;
    const { service, error } = held;
    if (error) return <PreviewMessage {...props} alert>Couldn't start {serviceId}: {error}</PreviewMessage>;
    if (service?.state !== "ready" || !service.url) return <ServiceProgress {...props} service={service} serviceId={serviceId} scope={scope} />;
    return <Frame {...props} url={joinPath(service.url, props.path)} />;
  }
  if (!props.url) return <PreviewMessage {...props} alert>Give the preview a url or a service.</PreviewMessage>;
  return <Frame {...props} url={props.url} />;
}

/** The service's URL with the preview's path, query and fragment. */
function joinPath(base: string, path: string | undefined): string {
  if (!path) return base;
  const url = new URL(base);
  const extra = new URL(path, "http://placeholder");
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${extra.pathname.replace(/^\//, "")}`;
  url.search = extra.search;
  url.hash = extra.hash;
  return url.href;
}

function PreviewMessage({ className, style, children, alert }: Pick<LocalPreviewProps, "className" | "style"> & { children: ReactNode; alert?: boolean }) {
  return <div role={alert ? "alert" : "status"} className={["wb-local-preview-refused", className].filter(Boolean).join(" ")} style={style}>{children}</div>;
}

/** Starting, failed or stopped: what is going on, its output, and a way to start it again. */
function ServiceProgress({ service, serviceId, scope, className, style }: Omit<LocalPreviewProps, "service"> & { service?: ServiceState; serviceId: string; scope: PreviewScope }) {
  const run = useTaskRuns((state) => service?.runId ? state.runs[service.runId] : undefined);
  const [error, setError] = useState("");
  const label = service?.label ?? serviceId;
  const restart = () => {
    setError("");
    void window.workbench.services.restart(scope.root!, serviceId, { kind: "extension", id: scope.extensionId }).catch((failure: unknown) => setError(errorMessage(failure)));
  };
  const state = service?.state ?? "starting";
  const waiting = run?.state === "awaiting-approval";
  return <div role={state === "failed" ? "alert" : "status"} className={["wb-local-preview-service", className].filter(Boolean).join(" ")} style={style} data-state={state}>
    <p className="wb-local-preview-service-title">
      {state === "starting" ? (waiting ? `Waiting for you to allow ${label}…` : `Starting ${label}…`) : state === "failed" ? `${label} failed` : `${label} stopped`}
    </p>
    {(error || (state !== "starting" && service?.error)) && <p className="wb-local-preview-service-error">{error || service?.error}</p>}
    <div className="wb-local-preview-service-actions">
      {state !== "starting" && <Button onPress={restart}>Start again</Button>}
      {run && scope.workspaceId && <Button onPress={() => openTaskRun(scope.workspaceId!, run)}>Show output</Button>}
    </div>
  </div>;
}

function Frame(props: LocalPreviewProps & { url: string; scope?: PreviewScope }) {
  const { url, title, allow, className, style } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const [reloads, setReloads] = useState(0);
  // The latest callbacks, bridge and scope: connections outlive renders and read them when they need them.
  const latest = useRef(props);
  latest.current = props;
  const src = localPreviewUrl(url, window.location.origin)?.href;
  const origin = src ? new URL(src).origin : undefined;
  const allowed = [...new Set(allow ?? [])].sort().join(" ");

  // Permissions for this origin only, for as long as the frame shows it.
  useEffect(() => {
    if (!origin || !allowed) return undefined;
    let grantId: string | undefined;
    let gone = false;
    void window.workbench.previews.grant(origin, allowed.split(" ") as NonNullable<LocalPreviewProps["allow"]>).then((id) => {
      grantId = id;
      if (gone) window.workbench.previews.revoke(id);
    }, (error: unknown) => console.warn("Couldn't grant the preview its permissions:", error));
    return () => { gone = true; if (grantId) window.workbench.previews.revoke(grantId); };
  }, [origin, allowed]);

  // The frame, for the extension: a picture of it, its console errors, a reload.
  useEffect(() => {
    if (!origin) return undefined;
    const handle: LocalPreviewFrame = {
      capture: async () => {
        const element = frame.current;
        if (!element?.isConnected) throw new Error("The preview isn't showing.");
        const { x, y, width, height } = element.getBoundingClientRect();
        if (width < 1 || height < 1) throw new Error("The preview isn't showing.");
        return window.workbench.previews.capture({ x, y, width, height });
      },
      consoleErrors: () => window.workbench.previews.consoleErrors(origin),
      reload: () => setReloads((count) => count + 1),
    };
    frameHandles.set(frame, handle);
    latest.current.onFrame?.(handle);
    return () => { frameHandles.delete(frame); latest.current.onFrame?.(undefined); };
  }, [origin]);

  // Keyed on the frame being there, not on its URL: a change of only the fragment navigates within the same document,
  // which never says hello again, so the connection must outlive it. A page that does load anew says hello itself.
  const shown = Boolean(src);
  useEffect(() => {
    const element = frame.current;
    if (!shown || !element) return undefined;
    let port: MessagePort | undefined;
    let bridge: BridgeHost | undefined;
    const hello = (event: MessageEvent) => {
      const data = event.data as { dimsum?: unknown; protocol?: unknown } | null;
      if (event.source !== element.contentWindow || data?.dimsum !== LOCAL_PREVIEW_HELLO) return;
      // The page's real origin, so the port can only be delivered to the document that asked for it.
      if (!localPreviewUrl(`${event.origin}/`, window.location.origin)) return;
      port?.close();
      bridge?.dispose();
      bridge = undefined;
      const channel = new MessageChannel();
      const own = channel.port1;
      port = own;
      const protocol = data.protocol === LOCAL_PREVIEW_PROTOCOL ? LOCAL_PREVIEW_PROTOCOL : 0;
      let connection: LocalPreviewConnection;
      if (protocol) {
        bridge = new BridgeHost(own, () => latest.current.bridge, latest.current.scope ?? { extensionId: "builtin", notify: () => undefined }, () => frameHandles.get(frame));
        connection = bridge.connection;
      } else {
        own.onmessage = (message) => { if (port === own) latest.current.onMessage?.(message.data); };
        const refused = () => Promise.reject(new Error("This page says hello without the bridge: use post."));
        connection = { protocol: 0, post: (value) => { if (port === own) own.postMessage(value); }, call: refused, notify: () => undefined };
      }
      element.contentWindow?.postMessage({ dimsum: LOCAL_PREVIEW_CONNECT, ...(protocol ? { protocol } : {}) }, event.origin, [channel.port2]);
      latest.current.onConnect?.(connection);
    };
    window.addEventListener("message", hello);
    return () => {
      window.removeEventListener("message", hello);
      port?.close();
      bridge?.dispose();
      port = undefined;
    };
  }, [shown, reloads]);

  if (!src) {
    return <div role="alert" className={["wb-local-preview-refused", className].filter(Boolean).join(" ")} style={style}>
      Only pages served on this machine (http or https on 127.0.0.1 or localhost) can be shown here, not {url}.
    </div>;
  }
  return <iframe
    key={reloads}
    ref={frame}
    src={src}
    title={title}
    className={["wb-local-preview", className].filter(Boolean).join(" ")}
    style={style}
    // Scripts and its own origin, nothing else: no popups, no top navigation, no downloads. Permissions the extension
    // allowed are delegated here and granted by main for this origin only.
    sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock"
    allow={allowed ? allowed.split(" ").map((permission) => `${permission} ${origin}`).join("; ") : undefined}
    allowFullScreen={allowed.includes("fullscreen") || undefined}
    referrerPolicy="no-referrer"
  />;
}

/** The frame handle of each mounted frame, so the bridge's `preview.capture` uses the one it belongs to. */
const frameHandles = new WeakMap<object, LocalPreviewFrame>();
