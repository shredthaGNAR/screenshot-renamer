import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum ImageInputError: Error, LocalizedError {
  case unreadable(String)

  var errorDescription: String? {
    switch self {
    case .unreadable(let path): return "Could not decode an image at \(path)"
    }
  }
}

/// Loads a screenshot and downscales it so the model and Vision both get a
/// sensibly sized bitmap. Screenshots are frequently 6016x3384 Retina PNGs;
/// handing those straight to the model is slow and buys nothing.
enum ImageInput {
  static func load(path: String, maxPixelSize: Int) throws -> CGImage {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw ImageInputError.unreadable(path)
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        ?? CGImageSourceCreateImageAtIndex(source, 0, nil)
    else {
      throw ImageInputError.unreadable(path)
    }
    return image
  }
}
