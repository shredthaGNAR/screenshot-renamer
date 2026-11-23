import CoreGraphics
import Foundation
import FoundationModels

struct NamerResult {
  var title: String
  var source: String
  var ocrCharacters: Int
}

enum NamerError: Error, LocalizedError {
  case modelUnavailable(String)
  case emptyTitle

  var errorDescription: String? {
    switch self {
    case .modelUnavailable(let reason): return reason
    case .emptyTitle: return "The model returned an empty title"
    }
  }
}

@available(macOS 26.0, *)
@Generable
struct GeneratedTitle {
  @Guide(
    description: """
      A specific, human-readable title for the screenshot, 3 to 8 plain English words. \
      Name the app or site and what is on screen. No file extension, no date, \
      no quotes, no trailing punctuation, and never the word "screenshot".
      """
  )
  var title: String
}

@available(macOS 26.0, *)
enum Namer {
  static let instructions = """
    You name screenshots. You are given what was on screen and you reply with a short \
    title that would help someone find this exact image again months later.

    Rules:
    - At most 8 words, at least 3 when there is enough to go on.
    - Name the concrete subject: the app, website, document or dialog, plus what it shows.
    - Prefer proper nouns that appear in the screenshot over generic description.
    - Do not include the word "screenshot", a date, a time, or a file extension.
    - Do not include quotes, slashes, colons, or trailing punctuation.
    - If the content is unidentifiable, describe what is visually there instead.
    """

  static func availabilityFailure() -> String? {
    switch SystemLanguageModel.default.availability {
    case .available:
      return nil
    case .unavailable(let reason):
      switch reason {
      case .deviceNotEligible:
        return "This Mac is not eligible for Apple Intelligence, so the on-device model is unavailable."
      case .appleIntelligenceNotEnabled:
        return "Apple Intelligence is turned off. Enable it in System Settings > Apple Intelligence & Siri."
      case .modelNotReady:
        return "The on-device model is still downloading or not ready yet. Try again in a few minutes."
      @unknown default:
        return "The on-device model is unavailable."
      }
    @unknown default:
      return "The on-device model is unavailable."
    }
  }

  static func title(
    imagePath: String,
    ocrText: String,
    labels: [String],
    maxWords: Int,
    hint: String?
  ) async throws -> NamerResult {
    if let failure = availabilityFailure() {
      throw NamerError.modelUnavailable(failure)
    }

    let session = LanguageModelSession(instructions: instructions)
    let options = GenerationOptions(temperature: 0.2, maximumResponseTokens: 64)

    var context: [String] = []
    if ocrText.isEmpty {
      context.append("No text could be read from the screenshot.")
    } else {
      context.append("Text read from the screenshot, roughly top to bottom:\n\(ocrText)")
    }
    if !labels.isEmpty {
      context.append("Visual content detected: \(labels.joined(separator: ", ")).")
    }
    if let hint, !hint.isEmpty {
      context.append("Additional context: \(hint)")
    }
    context.append("Give the title, at most \(maxWords) words.")
    let contextBlock = context.joined(separator: "\n\n")

    let generated: GeneratedTitle
    let source: String

    if Capabilities.supportsImageAttachments, #available(macOS 27.0, *) {
      generated = try await withImage(
        session: session, imagePath: imagePath, context: contextBlock, options: options)
      source = "on-device-model+image"
    } else {
      generated = try await session.respond(
        to: "Screenshot contents:\n\n\(contextBlock)",
        generating: GeneratedTitle.self,
        options: options
      ).content
      source = "on-device-model+ocr"
    }

    let cleaned = Sanitizer.words(from: generated.title, limit: maxWords)
    guard !cleaned.isEmpty else { throw NamerError.emptyTitle }
    return NamerResult(
      title: cleaned.joined(separator: " "),
      source: source,
      ocrCharacters: ocrText.count
    )
  }

  /// Kept out of line so nothing in the macOS 27 code path — including generic
  /// metadata for `Attachment` — is touched on systems without it.
  @available(macOS 27.0, *)
  @inline(never)
  private static func withImage(
    session: LanguageModelSession,
    imagePath: String,
    context: String,
    options: GenerationOptions
  ) async throws -> GeneratedTitle {
    let attachment = Attachment(imageURL: URL(fileURLWithPath: imagePath))
    return try await session.respond(
      generating: GeneratedTitle.self,
      options: options
    ) {
      "Screenshot to name:"
      attachment
      context
    }.content
  }
}

/// How a failure should be treated by the caller. The Raycast side needs to tell
/// "this Mac cannot do this at all" from "the model service is sick right now"
/// from "this one file is bad", because the right response differs for each.
enum FailureKind: String {
  /// Apple Intelligence is off or the device is ineligible. Nothing will work.
  case unavailable
  /// The model reported itself available but generation failed anyway — the
  /// ModelManagerError 1008 case. Transient; back off rather than hammer it.
  case model
  /// This particular image could not be decoded or described.
  case image
  case other

  static func of(_ error: Error) -> FailureKind {
    if let namerError = error as? NamerError {
      switch namerError {
      case .modelUnavailable: return .unavailable
      case .emptyTitle: return .model
      }
    }
    if error is ImageInputError { return .image }

    let nsError = error as NSError
    // ModelManagerServices.ModelManagerError and the FoundationModels
    // generation errors both mean the model service let us down, not the file.
    if nsError.domain.contains("ModelManager") || nsError.domain.contains("FoundationModels") {
      return .model
    }
    if #available(macOS 26.0, *), error is LanguageModelSession.GenerationError {
      return .model
    }
    return .other
  }
}

@available(macOS 26.0, *)
enum Probe {
  /// Checking `SystemLanguageModel.availability` is not enough: it reported
  /// `.available` for hours while every single `respond` call failed with
  /// ModelManagerError 1008, which is how the watcher came to stall silently.
  /// So actually generate something, and only claim success if that works.
  static func run() async -> (ok: Bool, message: String?, kind: FailureKind?) {
    if let failure = Namer.availabilityFailure() {
      return (false, failure, .unavailable)
    }
    do {
      let session = LanguageModelSession(instructions: "Reply with one short word.")
      _ = try await session.respond(
        to: "Say ok.",
        options: GenerationOptions(temperature: 0, maximumResponseTokens: 4)
      ).content
      return (true, nil, nil)
    } catch {
      return (false, error.localizedDescription, FailureKind.of(error))
    }
  }
}
