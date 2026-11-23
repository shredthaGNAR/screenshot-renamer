import Foundation

enum Sanitizer {
  /// "A screenshot of the Finder window" should become "Finder window", not
  /// "A of the Finder window", so the throat-clearing is removed as a whole
  /// phrase rather than word by word. The connector is required, which keeps
  /// app names such as "Photo Booth" intact.
  private static let leadIn = try! NSRegularExpression(
    pattern:
      "^\\s*(?:(?:a|an|the)\\s+)?(?:screen\\s?shots?|screenshots?|screen\\s?captures?|screencaptures?|images?|pictures?|photos?)"
      + "\\s+(?:of|showing|depicting|displaying)\\s+(?:(?:a|an|the)\\s+)?",
    options: [.caseInsensitive]
  )

  private static func stripLeadIn(_ text: String) -> String {
    let range = NSRange(text.startIndex..., in: text)
    let stripped = leadIn.stringByReplacingMatches(in: text, range: range, withTemplate: "")
    return stripped.trimmingCharacters(in: .whitespaces).isEmpty ? text : stripped
  }

  /// Turns whatever the model said into a bounded list of filename-safe words.
  /// Models occasionally answer with a sentence, a quoted string, or a
  /// "Title: ..." preamble, so this is deliberately forgiving.
  static func words(from raw: String, limit: Int) -> [String] {
    var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)

    // Keep only the first line — anything after it is commentary.
    if let firstLine = text.split(separator: "\n").first {
      text = String(firstLine)
    }
    // Strip a leading "Title:" / "Filename:" style label.
    if let colon = text.firstIndex(of: ":"), text.distance(from: text.startIndex, to: colon) < 12 {
      text = String(text[text.index(after: colon)...])
    }
    text = text.trimmingCharacters(in: CharacterSet(charactersIn: " \t\"'`*_.-"))
    text = stripLeadIn(text)

    let separators = CharacterSet(charactersIn: " \t/\\|,;:()[]{}<>\"'`*_+=~!?@#$%^&\u{2013}\u{2014}")
    var out: [String] = []
    for chunk in text.components(separatedBy: separators) {
      let word = chunk.trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
        .filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "." || $0 == "&" }
      guard !word.isEmpty else { continue }
      out.append(word)
      if out.count == limit { break }
    }
    return out
  }
}
