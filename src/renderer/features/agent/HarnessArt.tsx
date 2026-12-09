import type { ComponentType } from "react";
import { AgentIcon } from "../../ui/icons";

/** A harness's mark centred on a plain tile with a grey outline. */
export function HarnessArt({ mark: Mark = AgentIcon, size, className = "" }: { mark?: ComponentType<{ size?: number }>; size: number; className?: string }) {
  return <span className={`harness-art ${className}`} aria-hidden="true">
    <Mark size={size} />
  </span>;
}
