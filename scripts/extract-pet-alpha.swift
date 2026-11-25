#!/usr/bin/env swift
import AppKit
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

struct Options {
    let inputPath: String
    let outputPath: String
    let targetSize: Int
    let paddingRatio: Double
}

func parseArgs() -> Options? {
    let args = Array(CommandLine.arguments.dropFirst())
    var positional: [String] = []
    var targetSize = 384
    var paddingRatio = 0.06

    var i = 0
    while i < args.count {
        let arg = args[i]
        if arg == "--size", i + 1 < args.count {
            targetSize = max(64, Int(args[i + 1]) ?? 384)
            i += 2
        } else if arg == "--padding", i + 1 < args.count {
            paddingRatio = max(0.0, min(0.25, Double(args[i + 1]) ?? 0.06))
            i += 2
        } else if arg == "--help" || arg == "-h" {
            return nil
        } else {
            positional.append(arg)
            i += 1
        }
    }

    guard positional.count >= 2 else { return nil }
    return Options(
        inputPath: positional[0],
        outputPath: positional[1],
        targetSize: targetSize,
        paddingRatio: paddingRatio
    )
}

func loadCGImage(at path: String) throws -> CGImage {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        throw NSError(domain: "ExtractPetAlpha", code: 1, userInfo: [
            NSLocalizedDescriptionKey: "Failed to load image at \(path)"
        ])
    }
    return img
}

func renderToRGBA8(_ cgImage: CGImage) throws -> (width: Int, height: Int, bytes: [UInt8]) {
    let width = cgImage.width
    let height = cgImage.height
    let bytesPerRow = width * 4
    var bytes = [UInt8](repeating: 0, count: height * bytesPerRow)
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

    guard let ctx = CGContext(
        data: &bytes,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        throw NSError(domain: "ExtractPetAlpha", code: 2, userInfo: [
            NSLocalizedDescriptionKey: "Failed to create RGBA8 CGContext"
        ])
    }
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))

    // Un-premultiply if needed so bytes hold straight RGBA
    for idx in stride(from: 0, to: bytes.count, by: 4) {
        let a = bytes[idx + 3]
        if a > 0 && a < 255 {
            let af = Double(a) / 255.0
            bytes[idx] = UInt8(min(255.0, max(0.0, Double(bytes[idx]) / af)))
            bytes[idx + 1] = UInt8(min(255.0, max(0.0, Double(bytes[idx + 1]) / af)))
            bytes[idx + 2] = UInt8(min(255.0, max(0.0, Double(bytes[idx + 2]) / af)))
        }
    }

    return (width, height, bytes)
}

func computeBorderFloodFillMask(width: Int, height: Int, rgba: [UInt8]) -> [UInt8] {
    // 0 = background (flood-filled near-white), 255 = foreground
    var isBg = [UInt8](repeating: 0, count: width * height)
    var visited = [UInt8](repeating: 0, count: width * height)
    var queue = [Int]()
    queue.reserveCapacity(width * 4 + height * 4)

    @inline(__always)
    func isNearWhite(_ pixelIndex: Int) -> Bool {
        let off = pixelIndex * 4
        let r = Int(rgba[off])
        let g = Int(rgba[off + 1])
        let b = Int(rgba[off + 2])
        let a = Int(rgba[off + 3])
        if a < 16 { return true }
        let minC = min(r, min(g, b))
        let maxC = max(r, max(g, b))
        return minC >= 238 && (maxC - minC) <= 18
    }

    func enqueueIfBg(_ idx: Int) {
        if visited[idx] == 0 {
            visited[idx] = 1
            if isNearWhite(idx) {
                isBg[idx] = 1
                queue.append(idx)
            }
        }
    }

    for x in 0..<width {
        enqueueIfBg(x)
        enqueueIfBg((height - 1) * width + x)
    }
    for y in 0..<height {
        enqueueIfBg(y * width)
        enqueueIfBg(y * width + (width - 1))
    }

    var head = 0
    while head < queue.count {
        let idx = queue[head]
        head += 1
        let x = idx % width
        let y = idx / width

        if x > 0 { enqueueIfBg(idx - 1) }
        if x + 1 < width { enqueueIfBg(idx + 1) }
        if y > 0 { enqueueIfBg(idx - width) }
        if y + 1 < height { enqueueIfBg(idx + width) }
    }

    var fgAlpha = [UInt8](repeating: 255, count: width * height)
    for i in 0..<(width * height) {
        if isBg[i] == 1 {
            fgAlpha[i] = 0
        }
    }

    // Soften 1px transition around background so dark/colored anti-aliased edges stay smooth
    var smoothed = fgAlpha
    for y in 1..<(height - 1) {
        for x in 1..<(width - 1) {
            let idx = y * width + x
            if fgAlpha[idx] == 255 {
                let bgNeighbors =
                    Int(isBg[idx - 1]) + Int(isBg[idx + 1]) +
                    Int(isBg[idx - width]) + Int(isBg[idx + width])
                if bgNeighbors > 0 {
                    let off = idx * 4
                    let r = Double(rgba[off])
                    let g = Double(rgba[off + 1])
                    let b = Double(rgba[off + 2])
                    let lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
                    let chroma = (max(r, max(g, b)) - min(r, min(g, b))) / 255.0
                    if lum > 0.88 && chroma < 0.08 {
                        let a = max(0.0, min(1.0, (0.97 - lum) / 0.12))
                        smoothed[idx] = UInt8(a * 255.0)
                    }
                }
            }
        }
    }

    // Also detect enclosed pure-white background pockets (e.g., negative space between twin-tails/cape/limbs).
    // Safeguards against false positives on white hair highlights or eye sclera:
    // 1. Must be near-pure white (minC >= 246, chroma <= 8) with core >= 252.
    // 2. Must be large enough (>= 0.05% of image area, ~500px on 1024x1024) to skip eye highlights.
    // 3. Majority (>= 60%) of its boundary perimeter must sit within 3px of dark ink lineart (lum < 145).
    let minPocketArea = max(300, (width * height) / 1100)
    var pocketVisited = [UInt8](repeating: 0, count: width * height)

    @inline(__always)
    func isPocketWhite(_ idx: Int) -> Bool {
        if isBg[idx] == 1 { return false }
        let off = idx * 4
        let r = Int(rgba[off])
        let g = Int(rgba[off + 1])
        let b = Int(rgba[off + 2])
        let minC = min(r, min(g, b))
        let maxC = max(r, max(g, b))
        return minC >= 246 && (maxC - minC) <= 8
    }

    func hasDarkInkNearby(x: Int, y: Int) -> Bool {
        let y0 = max(0, y - 3)
        let y1 = min(height - 1, y + 3)
        let x0 = max(0, x - 3)
        let x1 = min(width - 1, x + 3)
        for ny in y0...y1 {
            let row = ny * width
            for nx in x0...x1 {
                let off = (row + nx) * 4
                let lum = (Int(rgba[off]) * 299 + Int(rgba[off + 1]) * 587 + Int(rgba[off + 2]) * 114) / 1000
                if lum < 145 {
                    return true
                }
            }
        }
        return false
    }

    func touchesWarmSkinOrBlush(x: Int, y: Int) -> Bool {
        let y0 = max(0, y - 2)
        let y1 = min(height - 1, y + 2)
        let x0 = max(0, x - 2)
        let x1 = min(width - 1, x + 2)
        for ny in y0...y1 {
            let row = ny * width
            for nx in x0...x1 {
                let off = (row + nx) * 4
                let r = Int(rgba[off])
                let g = Int(rgba[off + 1])
                let b = Int(rgba[off + 2])
                if r >= 210 && g >= 165 && (r - b) >= 16 {
                    return true
                }
            }
        }
        return false
    }

    for idx in 0..<(width * height) {
        if pocketVisited[idx] == 0 && isPocketWhite(idx) {
            var comp = [Int]()
            pocketVisited[idx] = 1
            comp.append(idx)
            var compHead = 0
            var pureCoreCount = 0
            var boundarySamples = 0
            var boundaryDarkHits = 0
            var boundarySkinHits = 0

            while compHead < comp.count {
                let c = comp[compHead]
                compHead += 1
                let x = c % width
                let y = c / width
                let off = c * 4
                if min(Int(rgba[off]), min(Int(rgba[off + 1]), Int(rgba[off + 2]))) >= 252 {
                    pureCoreCount += 1
                }

                var isBoundary = false
                if x > 0 {
                    let n = c - 1
                    if isPocketWhite(n) {
                        if pocketVisited[n] == 0 { pocketVisited[n] = 1; comp.append(n) }
                    } else { isBoundary = true }
                }
                if x + 1 < width {
                    let n = c + 1
                    if isPocketWhite(n) {
                        if pocketVisited[n] == 0 { pocketVisited[n] = 1; comp.append(n) }
                    } else { isBoundary = true }
                }
                if y > 0 {
                    let n = c - width
                    if isPocketWhite(n) {
                        if pocketVisited[n] == 0 { pocketVisited[n] = 1; comp.append(n) }
                    } else { isBoundary = true }
                }
                if y + 1 < height {
                    let n = c + width
                    if isPocketWhite(n) {
                        if pocketVisited[n] == 0 { pocketVisited[n] = 1; comp.append(n) }
                    } else { isBoundary = true }
                }

                if isBoundary {
                    boundarySamples += 1
                    if hasDarkInkNearby(x: x, y: y) {
                        boundaryDarkHits += 1
                    }
                    if touchesWarmSkinOrBlush(x: x, y: y) {
                        boundarySkinHits += 1
                    }
                }
            }

            if comp.count >= minPocketArea &&
                Double(pureCoreCount) / Double(comp.count) >= 0.55 &&
                Double(boundaryDarkHits) / Double(max(1, boundarySamples)) >= 0.60 &&
                Double(boundarySkinHits) / Double(max(1, boundarySamples)) < 0.08 {
                for p in comp {
                    smoothed[p] = 0
                }
            }
        }
    }

    return smoothed
}

func computeVisionAlphaMask(cgImage: CGImage, width: Int, height: Int) -> [UInt8]? {
    guard #available(macOS 14.0, *) else {
        return nil
    }

    let request = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
        guard let observation = request.results?.first,
              !observation.allInstances.isEmpty else {
            return nil
        }

        let maskBuffer = try observation.generateScaledMaskForImage(
            forInstances: observation.allInstances,
            from: handler
        )

        let ciInput = CIImage(cgImage: cgImage)
        let ciMask = CIImage(cvPixelBuffer: maskBuffer)
        let ciBg = CIImage(color: CIColor(red: 0, green: 0, blue: 0, alpha: 0))
            .cropped(to: ciInput.extent)

        guard let blend = CIFilter(name: "CIBlendWithMask") else {
            return nil
        }
        blend.setValue(ciInput, forKey: kCIInputImageKey)
        blend.setValue(ciBg, forKey: kCIInputBackgroundImageKey)
        blend.setValue(ciMask, forKey: kCIInputMaskImageKey)

        let context = CIContext(options: [.useSoftwareRenderer: false])
        guard let outputCI = blend.outputImage,
              let maskedCG = context.createCGImage(outputCI, from: ciInput.extent) else {
            return nil
        }

        let rendered = try renderToRGBA8(maskedCG)
        guard rendered.width == width && rendered.height == height else {
            return nil
        }

        var alpha = [UInt8](repeating: 0, count: width * height)
        var nonZeroCount = 0
        for i in 0..<(width * height) {
            let a = rendered.bytes[i * 4 + 3]
            alpha[i] = a
            if a > 20 { nonZeroCount += 1 }
        }

        let coverage = Double(nonZeroCount) / Double(width * height)
        if coverage < 0.015 || coverage > 0.96 {
            return nil
        }
        return alpha
    } catch {
        return nil
    }
}

func refineAndDefringe(
    width: Int,
    height: Int,
    rgba: inout [UInt8],
    visionAlpha: [UInt8]?,
    floodAlpha: [UInt8]
) {
    let total = width * height
    var alpha = [UInt8](repeating: 0, count: total)

    if let vAlpha = visionAlpha {
        // Combine Vision semantic mask with border flood-fill guard:
        // - If flood-fill says interior (255) and pixel is strongly non-white (colored outline/floating prop), keep even if Vision clipped a small floating sparkle.
        // - If flood-fill says exterior near-white (0) and Vision alpha is weak (< 160), suppress white fringe.
        for i in 0..<total {
            let off = i * 4
            let r = Double(rgba[off])
            let g = Double(rgba[off + 1])
            let b = Double(rgba[off + 2])
            let minC = min(r, min(g, b))
            let maxC = max(r, max(g, b))
            let chroma = maxC - minC

            let va = vAlpha[i]
            let fa = floodAlpha[i]

            if fa == 0 && va < 180 {
                alpha[i] = 0
            } else if fa == 0 && minC >= 244 && chroma <= 12 {
                // Enclosed studio white pockets detected by flood-fill pass should always punch out cleanly
                alpha[i] = 0
            } else if fa == 255 && va < 40 && (minC < 215 || chroma > 28) {
                // Recover detached colored props (e.g., floating star wand/sparkles) missed by Vision
                alpha[i] = 255
            } else {
                alpha[i] = va
            }
        }
    } else {
        alpha = floodAlpha
    }

    // Clean alpha threshold & white-studio color decontamination
    for i in 0..<total {
        let aRaw = Double(alpha[i]) / 255.0
        let off = i * 4

        if aRaw < 0.08 {
            rgba[off] = 0
            rgba[off + 1] = 0
            rgba[off + 2] = 0
            rgba[off + 3] = 0
            continue
        }

        var r = Double(rgba[off]) / 255.0
        var g = Double(rgba[off + 1]) / 255.0
        var b = Double(rgba[off + 2]) / 255.0

        let lum = 0.299 * r + 0.587 * g + 0.114 * b
        let chroma = max(r, max(g, b)) - min(r, min(g, b))

        // Kill near-white low-alpha halo pixels
        if aRaw < 0.65 && lum > 0.88 && chroma < 0.09 {
            rgba[off] = 0
            rgba[off + 1] = 0
            rgba[off + 2] = 0
            rgba[off + 3] = 0
            continue
        }

        // Smooth edge threshold ramp
        let aClean: Double
        if aRaw >= 0.92 {
            aClean = 1.0
        } else {
            let t = (aRaw - 0.08) / (0.92 - 0.08)
            aClean = t * t * (3.0 - 2.0 * t)
        }

        // White-matte unblending on semi-transparent boundary pixels: C_fg = (C_obs - (1 - a) * 1) / a
        if aClean < 0.99 {
            let denom = max(aClean, 0.25)
            r = min(1.0, max(0.0, (r - (1.0 - aClean)) / denom))
            g = min(1.0, max(0.0, (g - (1.0 - aClean)) / denom))
            b = min(1.0, max(0.0, (b - (1.0 - aClean)) / denom))
        }

        rgba[off] = UInt8(round(r * 255.0))
        rgba[off + 1] = UInt8(round(g * 255.0))
        rgba[off + 2] = UInt8(round(b * 255.0))
        rgba[off + 3] = UInt8(round(aClean * 255.0))
    }

    // Second pass: remove isolated 1px bright fringe specks adjacent to transparent background
    let snapshot = rgba
    for y in 1..<(height - 1) {
        for x in 1..<(width - 1) {
            let idx = y * width + x
            let off = idx * 4
            let a = snapshot[off + 3]
            if a == 0 || a > 210 { continue }
            let transparentNeighbors =
                (snapshot[(idx - 1) * 4 + 3] == 0 ? 1 : 0) +
                (snapshot[(idx + 1) * 4 + 3] == 0 ? 1 : 0) +
                (snapshot[(idx - width) * 4 + 3] == 0 ? 1 : 0) +
                (snapshot[(idx + width) * 4 + 3] == 0 ? 1 : 0)
            if transparentNeighbors >= 2 {
                let r = Int(snapshot[off])
                let g = Int(snapshot[off + 1])
                let b = Int(snapshot[off + 2])
                if min(r, min(g, b)) > 215 && max(r, max(g, b)) - min(r, min(g, b)) < 25 {
                    rgba[off] = 0
                    rgba[off + 1] = 0
                    rgba[off + 2] = 0
                    rgba[off + 3] = 0
                }
            }
        }
    }
}

func makeCGImage(width: Int, height: Int, straightRGBA: [UInt8]) throws -> CGImage {
    var premul = straightRGBA
    for idx in stride(from: 0, to: premul.count, by: 4) {
        let af = Double(premul[idx + 3]) / 255.0
        premul[idx] = UInt8(round(Double(premul[idx]) * af))
        premul[idx + 1] = UInt8(round(Double(premul[idx + 1]) * af))
        premul[idx + 2] = UInt8(round(Double(premul[idx + 2]) * af))
    }

    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    guard let provider = CGDataProvider(data: Data(premul) as CFData),
          let cg = CGImage(
              width: width,
              height: height,
              bitsPerComponent: 8,
              bitsPerPixel: 32,
              bytesPerRow: width * 4,
              space: colorSpace,
              bitmapInfo: CGBitmapInfo(rawValue: bitmapInfo),
              provider: provider,
              decode: nil,
              shouldInterpolate: true,
              intent: .defaultIntent
          ) else {
        throw NSError(domain: "ExtractPetAlpha", code: 3, userInfo: [
            NSLocalizedDescriptionKey: "Failed to create CGImage from RGBA buffer"
        ])
    }
    return cg
}

func tightCropAndResize(
    cgImage: CGImage,
    rgba: [UInt8],
    width: Int,
    height: Int,
    targetSize: Int,
    paddingRatio: Double
) throws -> CGImage {
    var minX = width
    var minY = height
    var maxX = -1
    var maxY = -1

    for y in 0..<height {
        for x in 0..<width {
            let a = rgba[(y * width + x) * 4 + 3]
            if a > 12 {
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
            }
        }
    }

    guard maxX >= minX && maxY >= minY else {
        throw NSError(domain: "ExtractPetAlpha", code: 4, userInfo: [
            NSLocalizedDescriptionKey: "Extracted foreground mask is empty"
        ])
    }

    let cropW = maxX - minX + 1
    let cropH = maxY - minY + 1
    let cropRect = CGRect(x: minX, y: minY, width: cropW, height: cropH)
    guard let cropped = cgImage.cropping(to: cropRect) else {
        throw NSError(domain: "ExtractPetAlpha", code: 5, userInfo: [
            NSLocalizedDescriptionKey: "Failed to crop CGImage"
        ])
    }

    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

    guard let ctx = CGContext(
        data: nil,
        width: targetSize,
        height: targetSize,
        bitsPerComponent: 8,
        bytesPerRow: targetSize * 4,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        throw NSError(domain: "ExtractPetAlpha", code: 6, userInfo: [
            NSLocalizedDescriptionKey: "Failed to create target CGContext"
        ])
    }

    ctx.clear(CGRect(x: 0, y: 0, width: targetSize, height: targetSize))
    ctx.interpolationQuality = .high

    let maxDim = Double(max(cropW, cropH))
    let usableSize = Double(targetSize) * (1.0 - 2.0 * paddingRatio)
    let scale = usableSize / maxDim
    let drawW = Double(cropW) * scale
    let drawH = Double(cropH) * scale
    let drawX = (Double(targetSize) - drawW) / 2.0
    let drawY = (Double(targetSize) - drawH) / 2.0

    ctx.draw(cropped, in: CGRect(x: drawX, y: drawY, width: drawW, height: drawH))

    guard let finalImage = ctx.makeImage() else {
        throw NSError(domain: "ExtractPetAlpha", code: 7, userInfo: [
            NSLocalizedDescriptionKey: "Failed to produce final resized CGImage"
        ])
    }
    return finalImage
}

func savePNG(_ cgImage: CGImage, to outputPath: String) throws {
    let outURL = URL(fileURLWithPath: outputPath)
    let dirURL = outURL.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(
        outURL as CFURL,
        UTType.png.identifier as CFString,
        1,
        nil
    ) else {
        throw NSError(domain: "ExtractPetAlpha", code: 8, userInfo: [
            NSLocalizedDescriptionKey: "Failed to create PNG destination at \(outputPath)"
        ])
    }
    CGImageDestinationAddImage(dest, cgImage, nil)
    guard CGImageDestinationFinalize(dest) else {
        throw NSError(domain: "ExtractPetAlpha", code: 9, userInfo: [
            NSLocalizedDescriptionKey: "Failed to write PNG to \(outputPath)"
        ])
    }
}

func run() throws {
    guard let opts = parseArgs() else {
        fputs("Usage: extract-pet-alpha.swift <input_image> <output_png> [--size 384] [--padding 0.06]\n", stderr)
        exit(2)
    }

    let inputCG = try loadCGImage(at: opts.inputPath)
    var (width, height, rgba) = try renderToRGBA8(inputCG)
    let floodAlpha = computeBorderFloodFillMask(width: width, height: height, rgba: rgba)
    let visionAlpha = computeVisionAlphaMask(cgImage: inputCG, width: width, height: height)

    refineAndDefringe(
        width: width,
        height: height,
        rgba: &rgba,
        visionAlpha: visionAlpha,
        floodAlpha: floodAlpha
    )

    let cleanCG = try makeCGImage(width: width, height: height, straightRGBA: rgba)
    let finalCG = try tightCropAndResize(
        cgImage: cleanCG,
        rgba: rgba,
        width: width,
        height: height,
        targetSize: opts.targetSize,
        paddingRatio: opts.paddingRatio
    )
    try savePNG(finalCG, to: opts.outputPath)
    let mode = visionAlpha != nil ? "vision+defringe" : "floodfill-fallback"
    print("OK \(opts.outputPath) (\(finalCG.width)x\(finalCG.height), \(mode))")
}

do {
    try run()
} catch {
    fputs("Error: \(error.localizedDescription)\n", stderr)
    exit(1)
}
