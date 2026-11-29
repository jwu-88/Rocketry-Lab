import AppKit
import Foundation

func render(_ image: NSImage, size: Int, to url: URL) throws {
    guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: size,
        pixelsHigh: size,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { throw NSError(domain: "RocketryLabIcon", code: 1) }

    NSGraphicsContext.saveGraphicsState()
    guard let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
        NSGraphicsContext.restoreGraphicsState()
        throw NSError(domain: "RocketryLabIcon", code: 2)
    }
    NSGraphicsContext.current = context
    context.imageInterpolation = .high
    context.cgContext.interpolationQuality = .high
    image.draw(
        in: NSRect(x: 0, y: 0, width: size, height: size),
        from: NSRect(origin: .zero, size: image.size),
        operation: .copy,
        fraction: 1
    )
    context.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()

    guard let png = bitmap.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "RocketryLabIcon", code: 3)
    }
    try png.write(to: url, options: .atomic)
}

let arguments = CommandLine.arguments
guard arguments.count == 4,
      let darkIcon = NSImage(contentsOfFile: arguments[1]),
      let lightIcon = NSImage(contentsOfFile: arguments[2]) else {
    fputs("Usage: render-icons.swift dark.svg light.svg output-directory\n", stderr)
    exit(1)
}

let output = URL(fileURLWithPath: arguments[3], isDirectory: true)
for size in [16, 24, 32, 48, 64, 128, 256, 512, 1024] {
    try render(darkIcon, size: size, to: output.appendingPathComponent("\(size)x\(size).png"))
}
try render(darkIcon, size: 512, to: output.appendingPathComponent("rocketry-lab-512.png"))
try render(darkIcon, size: 512, to: output.appendingPathComponent("rocketry-lab-dark.png"))
try render(lightIcon, size: 512, to: output.appendingPathComponent("rocketry-lab-light.png"))
try render(darkIcon, size: 1024, to: output.appendingPathComponent("rocketry-lab.png"))
try render(lightIcon, size: 1024, to: output.appendingPathComponent("rocketry-lab-light-1024.png"))
