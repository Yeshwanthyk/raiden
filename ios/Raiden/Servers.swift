import Foundation
import Observation
import WebKit

struct Server: Identifiable, Hashable {
  let id: UUID
  let origin: URL
  let name: String

  func isOrigin(_ url: URL?) -> Bool {
    OfflineTrust.isOrigin(origin, url)
  }

  /// Cloudflare Access pages, or the callback that starts a new sign-in.
  func isAccess(_ url: URL?) -> Bool {
    guard let url, let host = url.host?.lowercased() else { return false }
    return host == "cloudflareaccess.com" || host.hasSuffix(".cloudflareaccess.com")
      || (isOrigin(url) && url.path.hasPrefix("/cdn-cgi/access/"))
  }

  func hasWorkspaceNavigation(_ url: URL?) -> Bool {
    guard isOrigin(url), let url else { return false }
    return ["/desk", "/automations", "/settings", "/new", "/b/new"].contains(url.path)
      || url.path.hasPrefix("/s/") || url.path.hasPrefix("/b/")
  }

  func pageError(_ url: URL, status: Int) -> String? {
    guard (500...599).contains(status), isOrigin(url), !url.path.hasPrefix("/cdn-cgi/")
    else { return nil }
    return "Server error (HTTP \(status)). Try again in a moment."
  }

  init?(_ input: String, id: UUID = UUID()) {
    let address = input.trimmingCharacters(in: .whitespacesAndNewlines)
    let full = address.contains("://") ? address : "https://" + address
    guard !full.contains("%"), !full.contains("\\"),
      var parts = URLComponents(string: full, encodingInvalidCharacters: false),
      let host = parts.host?.lowercased(), !host.isEmpty,
      !host.hasPrefix("."), !host.hasSuffix("."), !host.contains(".."),
      parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
      parts.path.isEmpty || parts.path == "/",
      !full.hasSuffix(":"), !full.hasSuffix(":/"),
      (1...65535).contains(parts.port ?? 443)
    else { return nil }

    parts.host = host
    parts.scheme = parts.scheme?.lowercased()
    parts.path = ""
    if parts.scheme == "https", parts.port == 443 { parts.port = nil }
    if parts.scheme != "https" {
      #if DEBUG && targetEnvironment(simulator)
        guard parts.scheme == "http", host == "127.0.0.1" else { return nil }
      #else
        return nil
      #endif
    }
    guard let url = parts.url else { return nil }
    self.id = id
    self.origin = url
    self.name = host + (url.port.map { ":\($0)" } ?? "")
  }
}

@MainActor @Observable
final class Servers {
  private let defaults: UserDefaults
  private let offlineStore: OfflineStore
  private(set) var saved: [Server] = []

  init(defaults: UserDefaults = .standard, offline: OfflineStore = .shared) {
    self.defaults = defaults
    self.offlineStore = offline
    for (key, value) in defaults.dictionary(forKey: "servers") ?? [:] {
      guard let id = UUID(uuidString: key), let address = value as? String,
        let server = Server(address, id: id),
        !saved.contains(where: { $0.id == id || $0.origin == server.origin })
      else { continue }
      saved.append(server)
    }
    sort()
  }

  func remember(_ server: Server) -> Server {
    if let existing = saved.first(where: { $0.origin == server.origin }) { return existing }
    saved.append(server)
    sort()
    persist()
    return server
  }

  func forget(_ server: Server) async throws {
    // On iOS 18.6 deleting before WebKit initializes its main run loop crashes.
    // Opening a store first is enough, even on a cold launch with no web view.
    _ = WKWebsiteDataStore.default()
    try await WKWebsiteDataStore.remove(forIdentifier: server.id)
    offlineStore.remove(for: server.id)
    OfflineSettings(defaults: defaults).setEnabled(true, for: server.id)
    saved.removeAll { $0.id == server.id }
    persist()
  }

  func offlineEnabled(for server: Server) -> Bool {
    OfflineSettings(defaults: defaults).enabled(for: server.id)
  }

  func setOffline(_ enabled: Bool, for server: Server) {
    OfflineSettings(defaults: defaults).setEnabled(enabled, for: server.id)
    if !enabled { offlineStore.remove(for: server.id) }
  }

  func clearOffline(for server: Server) {
    offlineStore.remove(for: server.id)
  }

  func hasOfflineCopy(for server: Server) -> Bool {
    offlineStore.contains(server.id)
  }

  private func sort() {
    saved.sort { $0.name < $1.name }
  }

  private func persist() {
    defaults.set(
      Dictionary(
        uniqueKeysWithValues: saved.map {
          ($0.id.uuidString, $0.origin.absoluteString)
        }), forKey: "servers")
  }
}
