import Foundation
import WebKit
import XCTest

@testable import Raiden

final class OfflineTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down))
  private let server = Server("raiden.example.com", id: UUID())!

  private func item(
    _ id: String, kind: String = "chat", text: String = "Hello", savedAt: Double? = nil,
    pinned: Bool = false, position: Double = 0.5, title: String? = nil
  ) -> [String: Any] {
    [
      "id": id, "title": title ?? "Title \(id)", "text": text, "kind": kind,
      "savedAt": savedAt ?? now.timeIntervalSince1970 * 1000, "pinned": pinned,
      "position": position,
    ]
  }

  private func message(_ items: [[String: Any]], expiresAt: Double? = nil) -> [String: Any] {
    [
      "type": "snapshot", "items": items,
      "expiresAt": expiresAt ?? (now.timeIntervalSince1970 + 3_600) * 1000,
    ]
  }

  private func snapshot(_ message: [String: Any]) -> OfflineSnapshot? {
    guard case .snapshot(let snapshot) = OfflineMessage.parse(message, now: now) else { return nil }
    return snapshot
  }

  func testAcceptsAWellFormedSnapshot() throws {
    let snapshot = try XCTUnwrap(
      snapshot(message([item("a", pinned: true), item("b", kind: "box", position: 2)])))
    XCTAssertEqual(snapshot.items.map(\.id), ["a", "b"])
    XCTAssertEqual(snapshot.items[1].kind, .box)
    XCTAssertEqual(snapshot.items[1].position, 1, "Reading position is clamped to the text")
    XCTAssertEqual(snapshot.pinnedFirst.map(\.id), ["a", "b"])
    XCTAssertEqual(snapshot.expiresAt, now.addingTimeInterval(3_600))
  }

  func testKeepsTheNewestCopyOfARepeatedItem() throws {
    let old = now.addingTimeInterval(-60).timeIntervalSince1970 * 1000
    let snapshot = try XCTUnwrap(
      snapshot(message([item("a", text: "old", savedAt: old), item("a", text: "new")])))
    XCTAssertEqual(snapshot.items.count, 1)
    XCTAssertEqual(snapshot.items[0].text, "new")
  }

  func testDropsMalformedItemsInsteadOfTheWholeCopy() throws {
    var broken = item("b")
    broken["kind"] = "mail"
    let snapshot = try XCTUnwrap(snapshot(message([item("a"), broken, ["nope": true]])))
    XCTAssertEqual(snapshot.items.map(\.id), ["a"])
    XCTAssertEqual(OfflineMessage.parse(message([broken]), now: now), .ignored("items"))
  }

  func testBoundsItemsTextAndTotalSize() throws {
    let many = (0..<250).map { item("\($0)") }
    XCTAssertEqual(snapshot(message(many))?.items.count, OfflineLimits.items)

    var huge = item("big")
    huge["text"] = String(repeating: "x", count: OfflineLimits.text + 1)
    XCTAssertEqual(OfflineMessage.parse(message([huge]), now: now), .ignored("items"))

    let fat = (0..<40).map {
      item("\($0)", text: String(repeating: "y", count: OfflineLimits.text))
    }
    XCTAssertEqual(OfflineMessage.parse(message(fat), now: now), .ignored("size"))
  }

  func testRejectsStaleAndOverlongExpiry() {
    let past = (now.timeIntervalSince1970 - 60) * 1000
    XCTAssertEqual(OfflineMessage.parse(message([item("a")], expiresAt: past), now: now),
      .ignored("expiresAt"))
    let far = (now.timeIntervalSince1970 + OfflineLimits.lifetime + 60) * 1000
    XCTAssertEqual(OfflineMessage.parse(message([item("a")], expiresAt: far), now: now),
      .ignored("expiresAt"))
    XCTAssertEqual(OfflineMessage.parse(["type": "snapshot"], now: now), .ignored("items"))
    XCTAssertEqual(OfflineMessage.parse("nope", now: now), .ignored("body"))
    XCTAssertEqual(OfflineMessage.parse(["type": "other"], now: now), .ignored("type"))
  }

  func testAnEmptyListMeansNothingIsSaved() {
    XCTAssertEqual(
      OfflineMessage.parse(message([]), now: now),
      .snapshot(OfflineSnapshot(items: [], expiresAt: now.addingTimeInterval(3_600))),
      "The web sends an empty snapshot when its own list is cleared")
  }

  func testClearAndDisabledAreSeparateMessages() {
    XCTAssertEqual(OfflineMessage.parse(["type": "clear"], now: now), .clear)
    XCTAssertEqual(OfflineMessage.parse(["type": "disabled"], now: now), .disabled)
  }

  func testOnlyThisServersMainFrameMayWrite() throws {
    let origin = server.origin
    let page = try XCTUnwrap(URL(string: "https://raiden.example.com/s/beacon"))
    XCTAssertTrue(
      OfflineTrust.accepts(
        origin: origin, isMainFrame: true, request: page,
        securityProtocol: "https", securityHost: "raiden.example.com", securityPort: 0))
    XCTAssertFalse(
      OfflineTrust.accepts(
        origin: origin, isMainFrame: false, request: page,
        securityProtocol: "https", securityHost: "raiden.example.com", securityPort: 0),
      "An iframe may not write the copy")
    for address in [
      "https://other.example.com/s/beacon", "https://raiden.example.com:8443/s/beacon",
      "http://raiden.example.com/s/beacon", "https://user:pw@raiden.example.com/s/beacon",
      "https://team.cloudflareaccess.com/cdn-cgi/access/login",
    ] {
      XCTAssertFalse(
        OfflineTrust.accepts(
          origin: origin, isMainFrame: true, request: URL(string: address),
          securityProtocol: "https", securityHost: "raiden.example.com", securityPort: 0),
        address)
    }
    XCTAssertFalse(
      OfflineTrust.accepts(
        origin: origin, isMainFrame: true, request: page, securityProtocol: "http",
        securityHost: "raiden.example.com", securityPort: 0))
    XCTAssertFalse(
      OfflineTrust.accepts(
        origin: origin, isMainFrame: true, request: page, securityProtocol: "https",
        securityHost: "evil.example.com", securityPort: 0))
  }

  func testStoreRoundTripsOneFilePerServer() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = OfflineStore(directory: directory)
    let first = try XCTUnwrap(snapshot(message([item("a")])))
    let second = try XCTUnwrap(snapshot(message([item("b")])))
    let other = UUID()
    try store.save(first, for: server.id)
    try store.save(second, for: other)
    XCTAssertTrue(store.contains(server.id))
    XCTAssertEqual(store.load(for: server.id, now: now), first)
    XCTAssertEqual(store.load(for: other, now: now), second)
    store.remove(for: server.id)
    XCTAssertFalse(store.contains(server.id))
    XCTAssertNotNil(store.load(for: other, now: now))
    XCTAssertTrue(
      FileManager.default.fileExists(atPath: store.file(for: other).path),
      "A copy is one JSON file beside the server's id")
  }

  func testExpiredAndOversizedFilesAreDropped() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = OfflineStore(directory: directory)
    let live = try XCTUnwrap(snapshot(message([item("a")])))
    try store.save(live, for: server.id)
    XCTAssertNil(store.load(for: server.id, now: now.addingTimeInterval(7_200)))
    XCTAssertFalse(store.contains(server.id), "Reading an expired copy deletes it")

    try store.save(live, for: server.id)
    let junk = Data(repeating: 0, count: OfflineLimits.bytes + 1)
    try junk.write(to: store.file(for: server.id))
    XCTAssertNil(store.load(for: server.id, now: now))
    XCTAssertFalse(store.contains(server.id))

    let big = OfflineSnapshot(
      items: [try XCTUnwrap(OfflineItem(item("a", text: String(repeating: "z",
        count: OfflineLimits.text)), now: now))],
      expiresAt: now.addingTimeInterval(3_600))
    XCTAssertNoThrow(try store.save(big, for: server.id))
  }

  func testReachabilityAndRefusalAreDifferent() {
    for code in [
      URLError.Code.notConnectedToInternet, .networkConnectionLost, .cannotFindHost,
      .cannotConnectToHost, .dnsLookupFailed, .timedOut, .dataNotAllowed,
    ] {
      XCTAssertTrue(OfflineReach.isConnectivity(URLError(code)), "\(code)")
    }
    for code in [
      URLError.Code.cancelled, .badServerResponse, .secureConnectionFailed,
      .serverCertificateUntrusted, .userAuthenticationRequired, .unsupportedURL,
    ] {
      XCTAssertFalse(OfflineReach.isConnectivity(URLError(code)), "\(code)")
    }
    XCTAssertFalse(OfflineReach.isConnectivity(CocoaError(.fileNoSuchFile)))
    XCTAssertTrue(OfflineAccess.denies(status: 401))
    XCTAssertTrue(OfflineAccess.denies(status: 403))
    for status in [200, 302, 404, 429, 500, 503] {
      XCTAssertFalse(OfflineAccess.denies(status: status), "\(status)")
    }
  }

  func testAccessPagesAreRecognisedAsASignIn() throws {
    XCTAssertTrue(
      server.isAccess(try XCTUnwrap(URL(string: "https://team.cloudflareaccess.com/x"))))
    XCTAssertTrue(
      server.isAccess(try XCTUnwrap(URL(string: "https://raiden.example.com/cdn-cgi/access/login"))))
    XCTAssertFalse(server.isAccess(server.origin.appending(path: "s/beacon")))
    XCTAssertFalse(server.isAccess(try XCTUnwrap(URL(string: "https://other.example.com/x"))))
  }

  @MainActor
  func testForgetAndSettingsClearTheCopy() async throws {
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = OfflineStore(directory: directory)
    let list = Servers(defaults: defaults, offline: store)
    let saved = list.remember(try XCTUnwrap(Server("raiden.example.com")))
    let copy = try XCTUnwrap(snapshot(message([item("a")])))
    try store.save(copy, for: saved.id)
    XCTAssertTrue(list.hasOfflineCopy(for: saved))
    XCTAssertTrue(list.offlineEnabled(for: saved), "Copies are on until this device says otherwise")

    list.setOffline(false, for: saved)
    XCTAssertFalse(list.offlineEnabled(for: saved))
    XCTAssertFalse(list.hasOfflineCopy(for: saved), "Turning the setting off clears the copy")
    list.setOffline(true, for: saved)
    try store.save(copy, for: saved.id)
    list.clearOffline(for: saved)
    XCTAssertFalse(list.hasOfflineCopy(for: saved))

    try store.save(copy, for: saved.id)
    try await list.forget(saved)
    XCTAssertFalse(store.contains(saved.id))
  }

  @MainActor
  func testBrowserShowsTheCopyOnlyWhenTheNetworkIsGone() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = OfflineStore(directory: directory)
    let copy = try XCTUnwrap(snapshot(message([item("a")])))
    try store.save(copy, for: server.id)
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let browser = Browser(server, store: store, defaults: defaults)
    defer { browser.stop() }
    XCTAssertEqual(browser.offline, copy, "A cold launch reads the saved copy")
    XCTAssertFalse(browser.showsOffline)

    browser.webView(WKWebView(), didFailProvisionalNavigation: nil,
      withError: URLError(.badServerResponse))
    XCTAssertNotNil(browser.failure)
    XCTAssertFalse(browser.showsOffline, "A server error is not a lost connection")

    browser.webView(WKWebView(), didFailProvisionalNavigation: nil,
      withError: URLError(.notConnectedToInternet))
    XCTAssertTrue(browser.showsOffline)

    browser.clearOffline()
    XCTAssertNil(browser.offline)
    XCTAssertFalse(browser.showsOffline)
    XCTAssertFalse(store.contains(server.id))
  }

  @MainActor
  func testReadingPositionIsRememberedWithoutTheServer() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = OfflineStore(directory: directory)
    let copy = try XCTUnwrap(snapshot(message([item("a", position: 0.25)])))
    try store.save(copy, for: server.id)
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let browser = Browser(server, store: store, defaults: defaults)
    defer { browser.stop() }
    browser.rememberPosition("a", position: 0.8)
    XCTAssertEqual(browser.offline?.items.first?.position, 0.8)
    XCTAssertEqual(store.load(for: server.id)?.items.first?.position, 0.8)
    browser.rememberPosition("a", position: 12)
    XCTAssertEqual(browser.offline?.items.first?.position, 1)
    browser.rememberPosition("missing", position: 0.5)
    XCTAssertEqual(browser.offline?.items.first?.position, 1)
  }
}
