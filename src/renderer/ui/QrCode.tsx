import { useMemo } from "react";
import qrcode from "qrcode-generator";

/** Modules of light border around the code, which readers need to find it. */
const QUIET_ZONE = 4;

/**
 * A QR code of `value`, such as a service's address on the local network for a phone or a tablet. It is always dark on
 * light (`--wb-qr-dark` on `--wb-qr-light`): many readers can't read it the other way round, so it ignores the theme.
 */
export function QrCode({ value, size = 160, label }: { value: string; size?: number; label?: string }) {
  const { path, extent } = useMemo(() => {
    const code = qrcode(0, "M");
    code.addData(value);
    code.make();
    const count = code.getModuleCount();
    let d = "";
    for (let row = 0; row < count; row++) for (let column = 0; column < count; column++) {
      if (code.isDark(row, column)) d += `M${column + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
    return { path: d, extent: count + QUIET_ZONE * 2 };
  }, [value]);
  return <svg className="wb-qr-code" role="img" aria-label={label ?? `QR code for ${value}`} width={size} height={size} viewBox={`0 0 ${extent} ${extent}`} shapeRendering="crispEdges">
    <rect width={extent} height={extent} fill="var(--wb-qr-light)" />
    <path d={path} fill="var(--wb-qr-dark)" />
  </svg>;
}
