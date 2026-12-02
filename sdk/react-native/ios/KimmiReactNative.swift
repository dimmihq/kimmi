import Foundation
import React
import Security
import UIKit

/// The device half of @dimmi/kimmi-react-native: it takes a picture of the app's window, paints over
/// what must not be recorded, and hands the picture to JavaScript. It also keeps a few small values
/// and the batches that wait for the network.
///
/// The rule for a frame: it is masked here, before it is encoded, or it is not sent. `capture`
/// answers `null` (no frame) whenever it cannot be sure the paint covers what it should.
@objc(KimmiReactNative)
final class KimmiReactNative: NSObject {
  private let defaults = UserDefaults(suiteName: "dev.kimmi.sdk") ?? .standard
  private let encoding = DispatchQueue(label: "dev.kimmi.sdk.encode", qos: .utility)
  private let files = DispatchQueue(label: "dev.kimmi.sdk.files", qos: .utility)
  /// The hash of the frame sent last, so the same picture is not sent twice. Used on `encoding` only.
  private var lastHash: UInt64 = 0

  // MARK: Device

  @objc(info:rejecter:)
  func info(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      let bundle = Bundle.main
      let size = Self.window()?.bounds.size ?? UIScreen.main.bounds.size
      var system = utsname()
      uname(&system)
      let model = withUnsafePointer(to: &system.machine) {
        $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
      }
      resolve([
        "platform": "ios",
        "model": model,
        "osVersion": UIDevice.current.systemVersion,
        "tablet": UIDevice.current.userInterfaceIdiom == .pad,
        "appName": (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
          ?? (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? "app",
        "appVersion": (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0",
        "bundleId": bundle.bundleIdentifier ?? "app",
        "language": Locale.preferredLanguages.first ?? "en",
        "timezone": TimeZone.current.identifier,
        "width": Int(size.width.rounded()),
        "height": Int(size.height.rounded()),
      ])
    }
  }

  /// The window the app is shown in: the key window of the scene in front.
  private static func window() -> UIWindow? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let front = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    return front?.windows.first { $0.isKeyWindow } ?? front?.windows.first
  }

  // MARK: Frames

  @objc(capture:resolver:rejecter:)
  func capture(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let rules = MaskRules(
      text: options["maskAllText"] as? Bool ?? false,
      inputs: options["maskAllInputs"] as? Bool ?? true,
      media: options["blockMedia"] as? Bool ?? false
    )
    let scale = min(1, max(0.1, options["scale"] as? Double ?? 1))
    let quality = min(1, max(0.1, options["quality"] as? Double ?? 0.3))
    let force = options["force"] as? Bool ?? false

    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .active, let window = Self.window(), window.bounds.width > 0 else {
        resolve(NSNull())
        return
      }
      // A screen sliding in is drawn where it is going, not where it is: no frame until it has landed.
      if Self.inTransition(window.rootViewController) {
        resolve(NSNull())
        return
      }
      guard let before = MaskFinder(window: window, rules: rules).find() else {
        resolve(NSNull())
        return
      }

      let bounds = window.bounds
      let format = UIGraphicsImageRendererFormat()
      format.scale = CGFloat(scale)
      format.opaque = true
      var drawn = false
      let image = UIGraphicsImageRenderer(size: bounds.size, format: format).image { context in
        drawn = window.drawHierarchy(in: bounds, afterScreenUpdates: false)
        UIColor(white: 0.13, alpha: 1).setFill()
        for rect in before { context.fill(rect) }
      }
      // What was painted must still be where the views are: anything that moved meanwhile was not covered.
      guard drawn, let after = MaskFinder(window: window, rules: rules).find(), Self.same(before, after) else {
        resolve(NSNull())
        return
      }

      self.encoding.async {
        guard let data = image.jpegData(compressionQuality: CGFloat(quality)) else {
          resolve(NSNull())
          return
        }
        var hash: UInt64 = 14_695_981_039_346_656_037
        data.withUnsafeBytes { bytes in
          for byte in bytes { hash = (hash ^ UInt64(byte)) &* 1_099_511_628_211 }
        }
        if hash == self.lastHash && !force {
          resolve("unchanged")
          return
        }
        self.lastHash = hash
        resolve([
          "data": data.base64EncodedString(),
          "w": Int(bounds.width.rounded()),
          "h": Int(bounds.height.rounded()),
          "format": "jpeg",
        ])
      }
    }
  }

  private static func inTransition(_ controller: UIViewController?) -> Bool {
    guard let controller = controller else { return false }
    if controller.transitionCoordinator != nil || controller.isBeingPresented || controller.isBeingDismissed { return true }
    if inTransition(controller.presentedViewController) { return true }
    return controller.children.contains { inTransition($0) }
  }

  private static func same(_ a: [CGRect], _ b: [CGRect]) -> Bool {
    guard a.count == b.count else { return false }
    for (one, other) in zip(a, b) {
      if abs(one.minX - other.minX) > 0.5 || abs(one.minY - other.minY) > 0.5
        || abs(one.width - other.width) > 0.5 || abs(one.height - other.height) > 0.5 {
        return false
      }
    }
    return true
  }

  // MARK: Small values

  @objc(getItem:resolver:rejecter:)
  func getItem(_ key: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(defaults.string(forKey: key) ?? NSNull())
  }

  @objc(setItem:value:resolver:rejecter:)
  func setItem(_ key: String, value: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    if let value = value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
    resolve(NSNull())
  }

  // MARK: Random bytes

  /// Bytes from the system's secure random source, base64: session and visitor ids are made of them.
  @objc(random:resolver:rejecter:)
  func random(_ count: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let length = min(4096, max(16, count.intValue))
    var bytes = [UInt8](repeating: 0, count: length)
    guard SecRandomCopyBytes(kSecRandomDefault, length, &bytes) == errSecSuccess else {
      reject("kimmi_random", "no random bytes", nil)
      return
    }
    resolve(Data(bytes).base64EncodedString())
  }

  // MARK: Batches that wait for the network

  private lazy var queue: URL = {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    let folder = base.appendingPathComponent("kimmi-queue", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    // Recordings waiting to be sent do not belong in a backup of the phone.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = folder
    try? mutable.setResourceValues(values)
    return folder
  }()

  /// A batch's file, or nil for a name that is not one of ours (it must not reach outside the folder).
  private func file(_ name: String) -> URL? {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789-.")
    guard !name.isEmpty, name.count <= 80, !name.hasPrefix("."), name.unicodeScalars.allSatisfy(allowed.contains) else { return nil }
    return queue.appendingPathComponent(name)
  }

  @objc(queueWrite:base64:resolver:rejecter:)
  func queueWrite(_ name: String, base64: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    files.async {
      guard let url = self.file(name), let data = Data(base64Encoded: base64) else {
        reject("kimmi_queue", "not a batch", nil)
        return
      }
      do {
        try data.write(to: url, options: .atomic)
        resolve(NSNull())
      } catch {
        reject("kimmi_queue", error.localizedDescription, error)
      }
    }
  }

  @objc(queueRead:resolver:rejecter:)
  func queueRead(_ name: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    files.async {
      guard let url = self.file(name), let data = try? Data(contentsOf: url) else {
        resolve(NSNull())
        return
      }
      resolve(data.base64EncodedString())
    }
  }

  @objc(queueRemove:resolver:rejecter:)
  func queueRemove(_ name: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    files.async {
      if let url = self.file(name) { try? FileManager.default.removeItem(at: url) }
      resolve(NSNull())
    }
  }

  @objc(queueList:rejecter:)
  func queueList(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    files.async {
      let found = (try? FileManager.default.contentsOfDirectory(at: self.queue, includingPropertiesForKeys: [.fileSizeKey])) ?? []
      resolve(found.map { url in
        ["name": url.lastPathComponent, "size": (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0]
      })
    }
  }
}

/// What the project asks to be painted over.
struct MaskRules {
  let text: Bool
  let inputs: Bool
  let media: Bool
}

/// Walks the window's views and lists, in the window's coordinates, every rectangle to paint over.
/// `find` answers nil when a view to mask is being animated: the picture shows it somewhere between
/// two places, and no rectangle taken from the views would be sure to cover it.
final class MaskFinder {
  private let window: UIWindow
  private let rules: MaskRules
  private var rects: [CGRect] = []
  private var unsure = false

  init(window: UIWindow, rules: MaskRules) {
    self.window = window
    self.rules = rules
  }

  func find() -> [CGRect]? {
    walk(window, masked: false, unmasked: false, animated: false)
    return unsure ? nil : rects
  }

  private func walk(_ view: UIView, masked: Bool, unmasked: Bool, animated: Bool) {
    if view.isHidden || view.alpha < 0.01 { return }
    let moving = animated || !(view.layer.animationKeys()?.isEmpty ?? true)

    let marker = Self.nativeID(view)
    let insideMask = masked || marker == "kimmi-mask"
    let insideUnmask = unmasked || marker == "kimmi-unmask"

    if insideMask || sensitive(view, unmasked: insideUnmask) {
      let rect = view.convert(view.bounds, to: window).intersection(window.bounds)
      if !rect.isNull && rect.width > 0 && rect.height > 0 {
        if moving { unsure = true }
        // A little wider than the view, for glyphs and shadows that reach past its edge.
        rects.append(rect.insetBy(dx: -1, dy: -1))
      }
      // Everything inside is under the same paint.
      return
    }
    for child in view.subviews { walk(child, masked: insideMask, unmasked: insideUnmask, animated: moving) }
  }

  private func sensitive(_ view: UIView, unmasked: Bool) -> Bool {
    let name = String(describing: type(of: view))
    // What is typed. A password field is masked whatever the project says, and <Unmask> never shows an input.
    if let field = view as? UITextField { return field.isSecureTextEntry || rules.inputs }
    if let area = view as? UITextView, area.isEditable { return area.isSecureTextEntry || rules.inputs }
    if name.contains("TextInput") { return rules.inputs }
    // Other apps' content and video are never recorded.
    if name.contains("WKWebView") || name.contains("AVPlayer") || name.contains("RCTVideo") || name.contains("CameraView") { return true }
    if String(describing: type(of: view.layer)).contains("AVCaptureVideoPreviewLayer") { return true }
    if unmasked { return false }
    if rules.text {
      if view is UILabel || view is UITextView { return true }
      if name == "RCTTextView" || name.contains("ParagraphComponentView") || name.contains("ParagraphTextView") { return true }
    }
    if rules.media {
      if view is UIImageView || name == "RCTImageView" || name.contains("ImageComponentView") { return true }
    }
    return false
  }

  /// The `nativeID` React Native gave the view, on either architecture.
  private static func nativeID(_ view: UIView) -> String? {
    for key in ["nativeId", "nativeID"] where view.responds(to: NSSelectorFromString(key)) {
      if let value = view.value(forKey: key) as? String, !value.isEmpty { return value }
    }
    return nil
  }
}
