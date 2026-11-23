import CoreGraphics
import Foundation
import Vision

/// Vision OCR over the screenshot. The multimodal model can read the image on
/// its own, but feeding it the recognized text as well makes titles noticeably
/// more specific — app names, window titles and headings survive downscaling
/// badly, and OCR runs against a higher-resolution copy.
enum TextExtraction {
  static func recognizedText(in image: CGImage, characterLimit: Int) async -> String {
    var request = RecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true

    guard let observations = try? await request.perform(on: image) else { return "" }

    // Top-to-bottom, then left-to-right. Vision's origin is bottom-left.
    let ordered = observations.sorted { lhs, rhs in
      let l = lhs.boundingBox.cgRect
      let r = rhs.boundingBox.cgRect
      if abs(l.midY - r.midY) > 0.01 { return l.midY > r.midY }
      return l.minX < r.minX
    }

    var lines: [String] = []
    var used = 0
    for observation in ordered {
      guard let candidate = observation.topCandidates(1).first else { continue }
      // Drop low-confidence noise; screenshots are full of antialiased junk.
      guard candidate.confidence > 0.35 else { continue }
      let line = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard line.count > 1 else { continue }
      if used + line.count + 1 > characterLimit { break }
      lines.append(line)
      used += line.count + 1
    }
    return lines.joined(separator: "\n")
  }
}

/// Scene/subject labels from Vision. Screenshots that are mostly image — a
/// photo, a chart, a game, a video frame — produce almost no OCR text, and this
/// is what keeps their titles from collapsing to something generic.
enum ImageLabels {
  static func labels(in image: CGImage, limit: Int) async -> [String] {
    let request = ClassifyImageRequest()
    guard let observations = try? await request.perform(on: image) else { return [] }
    return
      observations
      .filter { $0.confidence > 0.25 }
      .sorted { $0.confidence > $1.confidence }
      .prefix(limit)
      .map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
  }
}
