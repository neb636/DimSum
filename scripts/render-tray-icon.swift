// Renders the menu bar item's picture from build/tray/trayTemplate.svg: 18 px and 36 px (@2x) template PNGs.
// macOS only (AppKit draws the SVG). Run after editing the SVG:
//   swift scripts/render-tray-icon.swift
// Draw with fills and strokes only: AppKit rasterizes SVG masks at low resolution.
import AppKit

let folder = URL(fileURLWithPath: "build/tray")
guard let image = NSImage(contentsOf: folder.appendingPathComponent("trayTemplate.svg")) else { fatalError("Can't read build/tray/trayTemplate.svg") }
for (name, pixels) in [("trayTemplate.png", 18), ("trayTemplate@2x.png", 36)] {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = NSSize(width: pixels, height: pixels)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.imageInterpolation = .high
  image.draw(in: NSRect(x: 0, y: 0, width: pixels, height: pixels), from: .zero, operation: .sourceOver, fraction: 1)
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
}
