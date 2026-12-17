import WebKit
import XCTest

@testable import Raiden

final class ServerTests: XCTestCase {
  @MainActor
  func testPickerLoadsTheSharedRaidenIcon() {
    XCTAssertNotNil(UIImage(named: "apple-touch-icon"))
  }

  func testCanonicalOrigins() throws {
    for address in [
      " raiden.example.com ", "HTTPS://RAIDEN.EXAMPLE.COM:443/", "raiden.example.com/",
    ] {
      let server = try XCTUnwrap(Server(address))
      XCTAssertEqual(server.origin.absoluteString, "https://raiden.example.com")
      XCTAssertEqual(server.name, "raiden.example.com")
    }
    XCTAssertEqual(Server("raiden.example.com:8443")?.name, "raiden.example.com:8443")
    #if DEBUG && targetEnvironment(simulator)
      XCTAssertNotNil(Server("http://127.0.0.1:5173"))
    #else
      XCTAssertNil(Server("http://127.0.0.1:5173"))
    #endif
  }

  func testRejectsUnsafeOrAmbiguousAddresses() {
    for address in [
      "", " ", "https://", "//host", "a b", "https://me:pw@host",
      "a@host", "http://example.com", "file:///tmp", "javascript:alert(1)",
      "host:0", "host:65536", "host:", "host:abc", "host/#fragment",
      "host?key=token", "host/path", "host%2fpath", "host\\other", "https://.",
    ] {
      XCTAssertNil(Server(address), address)
    }
  }

  @MainActor
  func testReopeningAndForgettingIsolateSignIns() async throws {
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let list = Servers(defaults: defaults)
    let a = list.remember(try XCTUnwrap(Server("a.example.com")))
    let b = list.remember(try XCTUnwrap(Server("b.example.com")))
    let again = list.remember(try XCTUnwrap(Server("https://A.example.com:443")))
    XCTAssertEqual(again, a)
    XCTAssertNotEqual(a.id, b.id)
    let reopened = Servers(defaults: defaults)
    XCTAssertEqual(reopened.saved, [a, b])

    let cookie = try XCTUnwrap(
      HTTPCookie(properties: [
        .name: "test", .value: "a", .domain: ".example.com", .path: "/",
      ]))
    let first = Browser(a).makeView()
    let second = Browser(b).makeView()
    let storeA = first.configuration.websiteDataStore
    let storeB = second.configuration.websiteDataStore
    XCTAssertEqual(storeA.identifier, a.id)
    XCTAssertEqual(storeB.identifier, b.id)
    await storeA.httpCookieStore.setCookie(cookie)
    let own = await storeA.httpCookieStore.allCookies()
    let other = await storeB.httpCookieStore.allCookies()
    XCTAssertEqual(own.map(\.value), ["a"])
    XCTAssertTrue(other.isEmpty)
    // Deleting an in-use store must leave the server available for retry.
    do {
      try await reopened.forget(a)
      XCTFail("WebKit should reject deletion of an active store")
    } catch {
      XCTAssertEqual(Servers(defaults: defaults).saved, [a, b])
    }
    withExtendedLifetime((first, second)) {}
  }

  @MainActor
  func testForgetRemovesOnlySelectedServer() async throws {
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let list = Servers(defaults: defaults)
    let a = list.remember(try XCTUnwrap(Server("a.example.com")))
    let b = list.remember(try XCTUnwrap(Server("b.example.com")))
    try await list.forget(a)
    let reopened = Servers(defaults: defaults)
    XCTAssertEqual(reopened.saved, [b])
    XCTAssertNotEqual(reopened.remember(try XCTUnwrap(Server("a.example.com"))).id, a.id)
  }

  @MainActor
  func testDismissedPageReleasesItsProfile() async throws {
    let server = try XCTUnwrap(Server("example.com"))
    let browser = Browser(server)
    autoreleasepool {
      let page = browser.makeView()
      XCTAssertTrue(browser.view === page)
    }
    for _ in 0..<40 where browser.view != nil {
      try await Task.sleep(for: .milliseconds(50))
    }
    XCTAssertNil(browser.view)
    try await WKWebsiteDataStore.remove(forIdentifier: server.id)
  }

  func testLoginAndPreviewErrorsStayWithTheirPage() throws {
    let server = try XCTUnwrap(Server("raiden.example.com"))
    let chat = server.origin.appending(path: "s/example")
    XCTAssertTrue(server.pageError(chat, status: 503)?.contains("503") == true)
    for code in [200, 302, 401, 403, 404, 429] {
      XCTAssertNil(server.pageError(chat, status: code))
    }
    for address in [
      "https://team.cloudflareaccess.com/cdn-cgi/access/login",
      "https://raiden.example.com/cdn-cgi/access/callback",
      "https://preview.raiden.example.com", "https://raiden.example.com:8443",
      "http://raiden.example.com",
    ] {
      let url = try XCTUnwrap(URL(string: address))
      XCTAssertNil(server.pageError(url, status: 502))
    }
  }

  @MainActor
  func testWorkspaceLoads() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let address = env["RAIDEN_TEST_SERVER"] else {
      throw XCTSkip("Set TEST_RUNNER_RAIDEN_TEST_SERVER to a local or evaluation server.")
    }
    let server = try XCTUnwrap(Server(address))
    let browser = Browser(server)
    let page = browser.makeView()
    browser.start()
    let deadline = ContinuousClock.now + .seconds(25)
    while ContinuousClock.now < deadline {
      if let error = browser.failure { return XCTFail(error) }
      if !page.isLoading, page.url != nil {
        if server.origin.scheme == "https" {
          XCTAssertTrue(browser.address.hasSuffix(".cloudflareaccess.com"))
          XCTAssertTrue(page.url?.path.hasPrefix("/cdn-cgi/access/") == true)
          return
        }
        XCTAssertEqual(browser.address, server.name)
        let ready = try await page.evaluateJavaScript(
          "Boolean(document.getElementById('root')?.childElementCount)"
        )
        if ready as? Bool == true {
          try await checkLocalPages(browser, page)
          return
        }
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    XCTFail("Neither the Raiden workspace nor the Access login loaded")
  }

  // Only navigate an explicitly selected local test server. Never create sessions
  // or send credentials to an external provider as part of the smoke test.
  @MainActor
  private func checkLocalPages(_ browser: Browser, _ page: WKWebView) async throws {
    let pages = [
      ("/new", "textarea[aria-label='First message']"),
      ("/new?kind=captain", "input[aria-label='Captain name']"),
      ("/desk", "[aria-label='Search Desk and sessions']"),
      ("/settings", "[aria-label='Model providers']"),
      ("/b/new", "textarea[aria-label='First message']"),
    ]
    for (path, selector) in pages {
      let url = try XCTUnwrap(URL(string: path, relativeTo: browser.server.origin)?.absoluteURL)
      page.load(URLRequest(url: url))
      let deadline = ContinuousClock.now + .seconds(15)
      var found = false
      while ContinuousClock.now < deadline {
        if let error = browser.failure { return XCTFail(error) }
        if !page.isLoading, page.url == url {
          let result = try await page.callAsyncJavaScript(
            "return !!document.querySelector(selector)", arguments: ["selector": selector],
            in: nil, contentWorld: .page)
          if result as? Bool == true {
            found = true
            break
          }
        }
        try await Task.sleep(for: .milliseconds(100))
      }
      XCTAssertTrue(found, "Missing \(selector) at \(path)")
    }
  }
}
