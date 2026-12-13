import type { ComponentType } from "react";
import type { AgentProviderIcon } from "../../../shared/models";

/** Draws a provider's mark from its shapes. */
export function providerMark(icon: AgentProviderIcon): ComponentType<{ size?: number }> {
  return function ProviderMark({ size = 16 }) {
    return <svg width={size} height={size} viewBox={icon.viewBox} aria-hidden="true">
      {icon.paths.map((path, index) => <path key={index} d={path.d} fill={path.fill} />)}
    </svg>;
  };
}
