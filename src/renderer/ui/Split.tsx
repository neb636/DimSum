import { useId } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { SplitProps } from "@dimsum/sdk";

/** Two panes and a handle between them: `ctx.ui.Split`. The first pane's share comes from `size` and goes to `onResize`. */
export function Split({ orientation = "horizontal", size = 50, minSize = 15, onResize, children, label, className, style }: SplitProps) {
  const id = useId();
  const floor = Math.min(45, Math.max(0, minSize));
  const first = Math.min(100 - floor, Math.max(floor, size));
  return <Group orientation={orientation} className={`wb-split ${className ?? ""}`} style={style}
    onLayoutChanged={(layout) => {
      const next = layout[`${id}-first`];
      if (typeof next === "number" && Math.abs(next - first) > 0.1) onResize?.(next);
    }}>
    <Panel id={`${id}-first`} className="wb-split-pane" defaultSize={`${first}%`} minSize={`${floor}%`}>{children[0]}</Panel>
    <Separator className={`wb-split-handle is-${orientation}`} aria-label={label ?? "Resize"} />
    <Panel id={`${id}-second`} className="wb-split-pane" defaultSize={`${100 - first}%`} minSize={`${floor}%`}>{children[1]}</Panel>
  </Group>;
}
