import Foundation

/// `#available` is not sufficient here. Some macOS seeds report a system version
/// whose SDK declares `FoundationModels.Attachment` while the installed
/// framework predates it; the weak-linked symbol then resolves to null and
/// calling it segfaults rather than throwing. Ask the dynamic linker whether the
/// initializer we are about to call actually exists.
enum Capabilities {
  /// Mangled name of `Attachment<ImageAttachmentContent>.init(imageURL:orientation:)`.
  /// Probing the initializer specifically matters: type metadata accessors are
  /// emitted into the client and resolve even when the framework lacks the API.
  private static let imageAttachmentInit =
    "$s16FoundationModels10AttachmentVA2A05ImageC7ContentVRszrlE8imageURL11orientation"
    + "ACyAEG0A00G0V_So26CGImagePropertyOrientationVSgtcfC"

  /// True when the on-device model can be handed the screenshot itself rather
  /// than only text read out of it.
  static let supportsImageAttachments: Bool = {
    guard #available(macOS 27.0, *) else { return false }
    let rtldDefault = UnsafeMutableRawPointer(bitPattern: -2)
    return dlsym(rtldDefault, imageAttachmentInit) != nil
  }()
}
