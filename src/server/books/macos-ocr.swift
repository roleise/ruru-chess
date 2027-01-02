// Native macOS Vision/PDFKit OCR and PDF page renderer for Ruru Chess.
// Adapted from the macOS OCR helper contributed by R. L. (GPL-3.0-or-later).
import AppKit
import Foundation
import ImageIO
import PDFKit
import Vision

func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line)
    fflush(stdout)
}

func image(from path: String) -> CGImage? {
    let url = URL(fileURLWithPath: path)
    if let src = CGImageSourceCreateWithURL(url as CFURL, nil),
       let img = CGImageSourceCreateImageAtIndex(src, 0, nil) {
        return img
    }
    guard let source = NSImage(contentsOfFile: path) else { return nil }
    var rect = NSRect(origin: .zero, size: source.size)
    return source.cgImage(forProposedRect: &rect, context: nil, hints: nil)
}

func recognize(_ image: CGImage, languages: [String]) throws -> [[[Any]]] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = ProcessInfo.processInfo.environment["RURU_OCR_LANG_CORRECTION"] != "0"
    if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
    let supported = try request.supportedRecognitionLanguages()
    let selected = languages.filter { supported.contains($0) }
    if !selected.isEmpty { request.recognitionLanguages = selected }
    try VNImageRequestHandler(cgImage: image, orientation: .up).perform([request])
    let width = CGFloat(image.width)
    let height = CGFloat(image.height)
    let tokenPattern = try NSRegularExpression(pattern: "\\S+")
    return (request.results ?? []).compactMap { observation in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let text = candidate.string
        var words: [[Any]] = []
        // Linguistic words discard '.', '+', '#', '-' and standalone figurines.
        // Keep each printed token intact: 12...Nxf7+ and O-O are chess notation.
        let tokens = tokenPattern.matches(in: text, range: NSRange(text.startIndex..., in: text))
            .compactMap { Range($0.range, in: text) }
        for range in tokens {
            guard let box = try? candidate.boundingBox(for: range) else { continue }
            let r = box.boundingBox
            words.append([
                (r.minX * width).rounded(),
                ((1 - r.maxY) * height).rounded(),
                (r.width * width).rounded(),
                (r.height * height).rounded(),
                String(text[range]),
            ])
        }
        return words.isEmpty ? nil : words
    }
}

func render(_ page: PDFPage, width requestedWidth: Int) throws -> CGImage {
    let bounds = page.bounds(for: .mediaBox)
    let width = max(4, requestedWidth / 4 * 4)
    let height = max(1, Int((CGFloat(width) * bounds.height / bounds.width).rounded()))
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: width * 4, space: colorSpace,
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
        throw NSError(domain: "RuruOCR", code: 1, userInfo: [NSLocalizedDescriptionKey: "Could not create the page image"])
    }
    context.setFillColor(NSColor.white.cgColor)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.saveGState()
    context.scaleBy(x: CGFloat(width) / bounds.width, y: CGFloat(height) / bounds.height)
    context.translateBy(x: -bounds.minX, y: -bounds.minY)
    page.draw(with: .mediaBox, to: context)
    context.restoreGState()
    guard let image = context.makeImage() else {
        throw NSError(domain: "RuruOCR", code: 2, userInfo: [NSLocalizedDescriptionKey: "Could not render the PDF page"])
    }
    return image
}

func writeBMP(_ image: CGImage, to path: String) throws {
    let width = image.width
    let height = image.height
    var pixels = Data(count: width * height)
    let ok = pixels.withUnsafeMutableBytes { raw -> Bool in
        guard let base = raw.baseAddress,
              let context = CGContext(data: base, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0) else { return false }
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    if !ok { throw NSError(domain: "RuruOCR", code: 3, userInfo: [NSLocalizedDescriptionKey: "Could not convert the page image"]) }
    let offset = 14 + 40 + 1024
    var out = Data()
    func u16(_ n: UInt16) { var x = n.littleEndian; out.append(Data(bytes: &x, count: 2)) }
    func u32(_ n: UInt32) { var x = n.littleEndian; out.append(Data(bytes: &x, count: 4)) }
    func i32(_ n: Int32) { var x = n.littleEndian; out.append(Data(bytes: &x, count: 4)) }
    out.append(contentsOf: [0x42, 0x4d]); u32(UInt32(offset + pixels.count)); u32(0); u32(UInt32(offset))
    u32(40); i32(Int32(width)); i32(-Int32(height)); u16(1); u16(8); u32(0); u32(UInt32(pixels.count))
    u32(2835); u32(2835); u32(256); u32(0)
    for value in 0...255 { out.append(contentsOf: [UInt8(value), UInt8(value), UInt8(value), 0]) }
    out.append(pixels)
    try out.write(to: URL(fileURLWithPath: path), options: .atomic)
}

let pdfPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ""
let languages = (CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "en-US")
    .split(separator: ",").map(String.init)
let document = pdfPath.isEmpty ? nil : PDFDocument(url: URL(fileURLWithPath: pdfPath))
emit(["pages": document?.pageCount ?? 0, "lang": languages.first ?? ""])

while let line = readLine() {
    let parts = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
    guard parts.count >= 3, let pageNumber = Int(parts[1]) else { continue }
    do {
        if parts[0] == "render" {
            guard let page = document?.page(at: pageNumber - 1), let width = Int(parts[2]) else {
                throw NSError(domain: "RuruOCR", code: 4, userInfo: [NSLocalizedDescriptionKey: "Invalid PDF page \(pageNumber)"])
            }
            let rendered = try render(page, width: width)
            if parts.count > 3 && !parts[3].isEmpty { try writeBMP(rendered, to: parts[3]) }
            let lines = parts.count > 4 && parts[4] == "1" ? try recognize(rendered, languages: languages) : []
            emit(["page": pageNumber, "w": rendered.width, "h": rendered.height, "lines": lines])
        } else if parts[0] == "ocr" {
            guard let source = image(from: parts[2]) else {
                throw NSError(domain: "RuruOCR", code: 5, userInfo: [NSLocalizedDescriptionKey: "Could not open image"])
            }
            emit(["page": pageNumber, "w": source.width, "h": source.height, "lines": try recognize(source, languages: languages)])
        }
    } catch {
        emit(["page": pageNumber, "error": error.localizedDescription])
    }
}
