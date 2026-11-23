import Foundation

// A tiny CLI wrapper so the Raycast extension can reach Apple's on-device
// model, which is Swift-only. Everything it prints on stdout is one JSON object.

struct Output: Encodable {
  var ok: Bool
  var title: String?
  var source: String?
  var ocrCharacters: Int?
  var durationMs: Int?
  var error: String?
  var available: Bool?
  /// "unavailable" | "model" | "image" | "other" — lets the caller decide
  /// between giving up, backing off, and skipping just this file.
  var kind: String?
}

func emit(_ output: Output) -> Never {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.withoutEscapingSlashes]
  if let data = try? encoder.encode(output), let json = String(data: data, encoding: .utf8) {
    print(json)
  } else {
    print(#"{"ok":false,"error":"Failed to encode result"}"#)
  }
  exit(output.ok ? 0 : 1)
}

func usage() -> Never {
  FileHandle.standardError.write(
    Data(
      """
      Usage:
        screenshot-namer --image <path> [--max-words N] [--hint TEXT]
        screenshot-namer --probe

      Options:
        --image <path>   Screenshot to describe.
        --max-words N    Maximum words in the title (default 8).
        --hint TEXT      Extra context to pass to the model.
        --ocr-limit N    Max OCR characters fed to the model (default 900).
        --max-pixels N   Longest edge the image is downscaled to (default 1400).
        --probe          Report on-device model availability and exit.

      """.utf8))
  exit(2)
}

var imagePath: String?
var maxWords = 8
var ocrLimit = 900
var maxPixels = 1400
var hint: String?
var probe = false

var args = Array(CommandLine.arguments.dropFirst())
while let arg = args.first {
  args.removeFirst()
  switch arg {
  case "--image":
    imagePath = args.first
    if imagePath != nil { args.removeFirst() }
  case "--max-words":
    maxWords = args.first.flatMap(Int.init) ?? maxWords
    if !args.isEmpty { args.removeFirst() }
  case "--ocr-limit":
    ocrLimit = args.first.flatMap(Int.init) ?? ocrLimit
    if !args.isEmpty { args.removeFirst() }
  case "--max-pixels":
    maxPixels = args.first.flatMap(Int.init) ?? maxPixels
    if !args.isEmpty { args.removeFirst() }
  case "--hint":
    hint = args.first
    if hint != nil { args.removeFirst() }
  case "--probe":
    probe = true
  case "-h", "--help":
    usage()
  default:
    FileHandle.standardError.write(Data("Unknown argument: \(arg)\n".utf8))
    usage()
  }
}

maxWords = max(1, min(maxWords, 12))

guard #available(macOS 26.0, *) else {
  emit(
    Output(
      ok: false,
      error: "Apple's on-device model requires macOS 26 or later.",
      available: false))
}

if probe {
  let started = Date()
  let result = await Probe.run()
  if !result.ok {
    emit(
      Output(
        ok: false,
        durationMs: Int(Date().timeIntervalSince(started) * 1000),
        error: result.message,
        available: result.kind != .unavailable,
        kind: result.kind?.rawValue))
  }
  emit(
    Output(
      ok: true,
      source: "foundation-models",
      durationMs: Int(Date().timeIntervalSince(started) * 1000),
      available: true))
}

guard let imagePath, !imagePath.isEmpty else { usage() }

guard FileManager.default.fileExists(atPath: imagePath) else {
  emit(Output(ok: false, error: "No file at \(imagePath)"))
}

let started = Date()

do {
  let image = try ImageInput.load(path: imagePath, maxPixelSize: maxPixels)
  async let ocrTask = TextExtraction.recognizedText(in: image, characterLimit: ocrLimit)
  async let labelTask = ImageLabels.labels(in: image, limit: 5)
  let (ocr, labels) = await (ocrTask, labelTask)
  let result = try await Namer.title(
    imagePath: imagePath,
    ocrText: ocr,
    labels: labels,
    maxWords: maxWords,
    hint: hint
  )
  emit(
    Output(
      ok: true,
      title: result.title,
      source: result.source,
      ocrCharacters: result.ocrCharacters,
      durationMs: Int(Date().timeIntervalSince(started) * 1000),
      available: true))
} catch {
  let kind = FailureKind.of(error)
  emit(
    Output(
      ok: false,
      durationMs: Int(Date().timeIntervalSince(started) * 1000),
      error: error.localizedDescription,
      available: kind != .unavailable,
      kind: kind.rawValue))
}
