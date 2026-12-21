import Foundation

// The offline copy is Foundation only so its bounds can be exercised without a
// simulator. The WebKit message handler lives in Workspace.swift.

/// One chat or Box the web app copied to this device for reading without a network.
struct OfflineItem: Codable, Identifiable, Equatable, Sendable {
  enum Kind: String, Codable, Sendable {
    case chat
    case box
  }

  let id: String
  let title: String
  let text: String
  let kind: Kind
  let savedAt: Date
  let pinned: Bool
  /// Reading position as a fraction of the scrolled text, 0...1.
  var position: Double
}

struct OfflineSnapshot: Codable, Equatable, Sendable {
  var items: [OfflineItem]
  let expiresAt: Date

  var byteCount: Int {
    guard let data = try? OfflineCodec.encoder.encode(self) else { return .max }
    return data.count
  }

  var pinnedFirst: [OfflineItem] {
    items.sorted { a, b in
      if a.pinned != b.pinned { return a.pinned }
      return a.savedAt > b.savedAt
    }
  }
}

extension OfflineItem {
  /// One page-supplied item, or nil when it is malformed or outside the bounds.
  init?(_ value: Any, now: Date) {
    guard let object = value as? [String: Any],
      let id = OfflineMessage.string(object["id"]),
      (1...OfflineLimits.id).contains(id.count),
      let kind = OfflineMessage.string(object["kind"]).flatMap(Kind.init(rawValue:)),
      let text = OfflineMessage.string(object["text"]), text.count <= OfflineLimits.text,
      let savedAt = OfflineMessage.number(object["savedAt"]).map({
        Date(timeIntervalSince1970: $0 / 1000)
      }),
      savedAt > OfflineLimits.earliest, savedAt <= now.addingTimeInterval(OfflineLimits.skew)
    else { return nil }
    let title = (OfflineMessage.string(object["title"]) ?? "")
      .replacingOccurrences(of: "\0", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let position = OfflineMessage.number(object["position"]) ?? 0
    self.id = id
    self.title = title.isEmpty ? (kind == .chat ? "Saved chat" : "Saved Box") :
      String(title.prefix(OfflineLimits.title))
    self.text = text.replacingOccurrences(of: "\0", with: "")
    self.kind = kind
    self.savedAt = savedAt
    self.pinned = (OfflineMessage.number(object["pinned"]) ?? 0) != 0
    self.position = position.isFinite ? min(max(position, 0), 1) : 0
  }
}

enum OfflineMessage: Equatable {
  /// What the page may tell the app through `window.webkit.messageHandlers.raidenOffline`.
  case snapshot(OfflineSnapshot)
  case clear
  case disabled
  case ignored(String)

  static func parse(_ body: Any, now: Date = Date()) -> OfflineMessage {
    guard let object = body as? [String: Any], let type = string(object["type"]) else {
      return .ignored("body")
    }
    switch type {
    case "clear": return .clear
    case "disabled": return .disabled
    case "snapshot": break
    default: return .ignored("type")
    }
    guard let raw = object["items"] as? [Any] else { return .ignored("items") }
    guard
      let expiresAt = number(object["expiresAt"]).map({ Date(timeIntervalSince1970: $0 / 1000) }),
      expiresAt > now.addingTimeInterval(1),
      expiresAt <= now.addingTimeInterval(OfflineLimits.lifetime)
    else { return .ignored("expiresAt") }

    var items: [OfflineItem] = []
    var index: [String: Int] = [:]
    for value in raw.prefix(OfflineLimits.items * 2) {
      guard let item = OfflineItem(value, now: now) else { continue }
      if let existing = index[item.id] {
        if items[existing].savedAt <= item.savedAt { items[existing] = item }
      } else {
        index[item.id] = items.count
        items.append(item)
      }
      if items.count == OfflineLimits.items { break }
    }
    guard !items.isEmpty else {
      // An empty list is the page saying nothing is saved. A list whose items are
      // all malformed is a broken message and must not wipe a good copy.
      return raw.isEmpty
        ? .snapshot(OfflineSnapshot(items: [], expiresAt: expiresAt)) : .ignored("items")
    }

    let snapshot = OfflineSnapshot(items: items, expiresAt: expiresAt)
    guard snapshot.byteCount <= OfflineLimits.bytes else { return .ignored("size") }
    return .snapshot(snapshot)
  }

  fileprivate static func string(_ value: Any?) -> String? {
    value as? String
  }

  fileprivate static func number(_ value: Any?) -> Double? {
    guard let value, !(value is NSNull) else { return nil }
    if let number = value as? NSNumber { return number.doubleValue }
    if let double = value as? Double { return double }
    if let int = value as? Int { return Double(int) }
    return nil
  }
}

enum OfflineLimits {
  /// The largest snapshot the page may store, matching the web app's own budget.
  static let bytes = 2 * 1024 * 1024
  static let items = 200
  static let id = 200
  static let title = 300
  static let text = 64 * 1024
  /// A snapshot may live at most this long, whatever expiry the page asks for.
  static let lifetime: TimeInterval = 30 * 24 * 60 * 60
  /// Tolerated clock difference between the device and the server for `savedAt`.
  static let skew: TimeInterval = 24 * 60 * 60
  static let earliest = Date(timeIntervalSince1970: 946_684_800)
}

/// Which page is allowed to write the copy: only this server's main frame.
enum OfflineTrust {
  static func port(_ url: URL) -> Int? {
    url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
  }

  static func isOrigin(_ origin: URL, _ url: URL?) -> Bool {
    guard let url, url.user == nil, url.password == nil,
      url.scheme?.lowercased() == origin.scheme?.lowercased(),
      url.host?.lowercased() == origin.host?.lowercased()
    else { return false }
    return port(url) == port(origin)
  }

  /// WebKit reports port 0 for a security origin on the scheme's default port.
  static func accepts(
    origin: URL, isMainFrame: Bool, request: URL?, securityProtocol: String,
    securityHost: String, securityPort: Int
  ) -> Bool {
    guard isMainFrame, isOrigin(origin, request) else { return false }
    guard securityProtocol.lowercased() == origin.scheme?.lowercased(),
      securityHost.lowercased() == origin.host?.lowercased()
    else { return false }
    return securityPort == 0 || securityPort == port(origin)
  }
}

enum OfflineCodec {
  static var encoder: JSONEncoder {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .millisecondsSince1970
    encoder.outputFormatting = [.sortedKeys]
    return encoder
  }

  static var decoder: JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .millisecondsSince1970
    return decoder
  }
}

/// A saved copy is never shown after a refusal: sign-in is required to read again.
enum OfflineAccess {
  static func denies(status: Int) -> Bool {
    status == 401 || status == 403
  }
}

/// Only a network that cannot reach the server earns the saved copy. An HTTP error,
/// an identity redirect or a certificate problem leaves the live page in charge.
enum OfflineReach {
  static func isConnectivity(_ error: Error) -> Bool {
    guard let error = error as? URLError else { return false }
    switch error.code {
    case .notConnectedToInternet, .networkConnectionLost, .cannotFindHost,
      .cannotConnectToHost, .dnsLookupFailed, .timedOut, .dataNotAllowed,
      .internationalRoamingOff:
      return true
    default:
      return false
    }
  }
}

enum OfflineStoreError: Error {
  case tooLarge
}

/// One protected JSON file per server, so forgetting a server forgets its copy.
struct OfflineStore: Sendable {
  static let shared = OfflineStore(directory: OfflineStore.defaultDirectory)

  static var defaultDirectory: URL {
    let base =
      FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    return base.appending(path: "Offline", directoryHint: .isDirectory)
  }

  let directory: URL

  init(directory: URL) {
    self.directory = directory
  }

  func file(for id: UUID) -> URL {
    directory.appending(path: id.uuidString.lowercased() + ".json")
  }

  func contains(_ id: UUID) -> Bool {
    FileManager.default.fileExists(atPath: file(for: id).path)
  }

  func load(for id: UUID, now: Date = Date()) -> OfflineSnapshot? {
    guard let data = try? Data(contentsOf: file(for: id)), data.count <= OfflineLimits.bytes,
      let snapshot = try? OfflineCodec.decoder.decode(OfflineSnapshot.self, from: data)
    else {
      remove(for: id)
      return nil
    }
    guard snapshot.expiresAt > now, !snapshot.items.isEmpty else {
      remove(for: id)
      return nil
    }
    return snapshot
  }

  func save(_ snapshot: OfflineSnapshot, for id: UUID) throws {
    let data = try OfflineCodec.encoder.encode(snapshot)
    guard data.count <= OfflineLimits.bytes else { throw OfflineStoreError.tooLarge }
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: directoryAttributes)
    try data.write(to: file(for: id), options: writeOptions)
  }

  func remove(for id: UUID) {
    try? FileManager.default.removeItem(at: file(for: id))
  }

  private var writeOptions: Data.WritingOptions {
    #if canImport(Darwin)
      // Encrypted at rest, and readable after the first unlock so a cold launch can
      // show the copy. `complete` would fail exactly when the app is starting.
      return [.atomic, .completeUntilFirstUserAuthenticationFileProtection]
    #else
      return [.atomic]
    #endif
  }

  private var directoryAttributes: [FileAttributeKey: Any]? {
    #if canImport(Darwin)
      return [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
    #else
      return nil
    #endif
  }
}

/// Per-device choice to keep copies at all. On unless this device turned it off.
struct OfflineSettings {
  let defaults: UserDefaults

  private var key: String { "offlineDisabled" }

  func enabled(for id: UUID) -> Bool {
    !(defaults.stringArray(forKey: key) ?? []).contains(id.uuidString)
  }

  func setEnabled(_ enabled: Bool, for id: UUID) {
    var disabled = Set(defaults.stringArray(forKey: key) ?? [])
    if enabled {
      disabled.remove(id.uuidString)
    } else {
      disabled.insert(id.uuidString)
    }
    defaults.set(disabled.sorted(), forKey: key)
  }
}
