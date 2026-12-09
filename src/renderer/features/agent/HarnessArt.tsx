import type { ComponentType } from "react";
import { AgentIcon } from "../../ui/icons";

/**
 * A harness's mark on a soft glow of its own colours: a blurred, enlarged copy of the mark sits behind the crisp one,
 * so every harness gets its tint from its mark rather than from a colour of ours.
 */
export function HarnessArt({ mark: Mark = AgentIcon, size, className = "" }: { mark?: ComponentType<{ size?: number }>; size: number; className?: string }) {
  return <span className={`harness-art ${className}`} aria-hidden="true">
    <span className="harness-art-glow"><Mark size={size * 1.6} /></span>
    <span className="harness-art-mark"><Mark size={size} /></span>
  </span>;
}
