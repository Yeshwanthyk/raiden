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

  func testServerBarStaysOnHomeAndExternalLoginOnly() throws {
    let server = try XCTUnwrap(Server("raiden.example.com"))
    XCTAssertFalse(server.hasWorkspaceNavigation(nil))
    XCTAssertFalse(server.hasWorkspaceNavigation(server.origin))
    XCTAssertFalse(server.hasWorkspaceNavigation(URL(string: "https://login.example.com/s/login")))
    XCTAssertFalse(
      server.hasWorkspaceNavigation(URL(string: "https://raiden.example.com:8443/desk")))
    for path in ["s/beacon", "desk", "settings", "new", "b/new", "b/example"] {
      XCTAssertTrue(server.hasWorkspaceNavigation(server.origin.appending(path: path)))
    }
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

  @MainActor
  func testLocalChatSwitches() async throws {
    let env = ProcessInfo.processInfo.environment
    guard env["RAIDEN_TEST_FLOWS"] == "1", let address = env["RAIDEN_TEST_SERVER"] else {
      throw XCTSkip("Run pnpm ios:flows with a simulator UDID.")
    }
    let server = try XCTUnwrap(Server(address))
    XCTAssertEqual(server.origin.host, "127.0.0.1")
    guard server.origin.scheme == "http", server.origin.host == "127.0.0.1" else {
      return XCTFail("Chat fixtures require the isolated local Worker")
    }
    let browser = Browser(server)
    let page = browser.makeView()
    XCTAssertTrue(page.allowsBackForwardNavigationGestures)
    XCTAssertEqual(page.scrollView.keyboardDismissMode, .interactive)
    let crews = """
      const request = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await request(...args);
        if (new URL(response.url).pathname !== '/api/sessions' || !response.ok) return response;
        const listing = await response.json();
        const add = (id, kind, parent) => listing.sessions.push({
          id, kind, parent, title: id, prompt: 'Fixture', repo: null,
          rev: 1, updated: 1700000000000, ui: { _tag: 'settled' }
        });
        for (let i = 0; i < 20; i++) {
          const captain = 'Team-' + i;
          add(captain, 'captain', null);
          for (let j = 0; j < 50; j++) {
            const thread = captain + '-' + j;
            add(thread, 'session', captain);
            for (let k = 0; k < 3; k++) add(thread + '-' + k, 'subagent', thread);
          }
        }
        window.fixtureRows = listing.sessions.length;
        window.fixtureStart = performance.now();
        return Response.json(listing);
      };
      """
    page.configuration.userContentController.addUserScript(
      WKUserScript(source: crews, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    let controller = UIViewController()
    controller.view = page
    window.rootViewController = controller
    window.isHidden = false
    defer {
      window.isHidden = true
      page.stopLoading()
    }
    browser.start()
    let deadline = ContinuousClock.now + .seconds(30)
    while page.url?.host != "127.0.0.1" || page.isLoading {
      if let error = browser.failure { return XCTFail(error) }
      guard ContinuousClock.now < deadline else { return XCTFail("Worker failed to load") }
      try await Task.sleep(for: .milliseconds(50))
    }
    let times = try await page.callAsyncJavaScript(
      """
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const wait = async (check, label) => {
        const deadline = performance.now() + 8000;
        while (!check()) {
          if (performance.now() > deadline) throw Error('Missing ' + label + ' on ' + location.pathname);
          await frame();
        }
      };
      const visible = el => el && el.getBoundingClientRect().width > 0;
      const overflow = () => document.documentElement.scrollWidth > innerWidth + 1;
      const results = [];
      let reading;
      for (let i = 0; i < 12; i++) {
        const name = i % 2 ? 'Beacon' : 'Alpine';
        const link = () => Array.from(document.querySelectorAll('a[data-session]'))
          .find(a => visible(a) && a.textContent.includes(name));
        if (i && !link()) {
          const back = document.querySelector('a[aria-label="Sessions"]');
          if (!visible(back)) throw Error('Missing back button');
          back.click();
        }
        await wait(link, name);
        if (!i) {
          if (window.fixtureRows < 4022 || !document.body.textContent.includes('Team-19'))
            throw Error('Missing crew fixtures');
          results.push(performance.now() - window.fixtureStart);
        }
        const row = link();
        const target = row.pathname;
        const start = performance.now();
        row.click();
        await wait(() => location.pathname === target &&
          document.querySelector('.user-message')?.textContent.includes('Check ' + name) &&
          document.body.innerText.includes('Local durable success.'), name + ' transcript');
        await frame();
        results.push(performance.now() - start);
        if (overflow()) throw Error('Horizontal overflow in ' + name);
        if (!visible(document.querySelector('textarea[aria-label="Message"]'))) throw Error('Missing composer');
        await new Promise(resolve => setTimeout(resolve, 320));
        const thread = document.querySelector(".thread");
        if (i === 0) {
          thread.scrollTop = (thread.scrollHeight - thread.clientHeight) * .4;
          reading = thread.scrollTop;
          if (reading < 10) throw Error("Transcript too short");
          await frame();
        } else if (i % 2 === 0 && Math.abs(thread.scrollTop - reading) > 2) {
          throw Error("Lost reading position " + reading + " -> " + thread.scrollTop);
        }
      }
      return results;
      """, arguments: [:], in: nil, contentWorld: .page)
    let samples = try XCTUnwrap(times as? [Double])
    XCTAssertFalse(browser.showsServerBar)
    XCTAssertEqual(samples.count, 13)
    try await checkPhoneTabs(page)
    print(
      "Raiden chat switches (ms) listing=\(samples[0]) first=\(samples.dropFirst().prefix(2)) warm=\(samples.dropFirst(3))"
    )
  }

  @MainActor
  private func checkPhoneTabs(_ page: WKWebView) async throws {
    _ = try await page.callAsyncJavaScript(
      """
      if (innerWidth >= 768) return;
      const frame = () => new Promise(requestAnimationFrame);
      const button = label => document.querySelector('button[aria-label="' + label + '"]');
      if (button("Status").offsetWidth) throw Error("Rail is still visible");
      button("Chat tools").click();
      await frame();
      if (!document.querySelector(".tools-sheet:modal") || !button("Status").offsetWidth)
        throw Error("Missing tools sheet");
      button("Close tools").click();
      await frame();
      const field = document.querySelector('textarea[aria-label="Message"]');
      const height = field.offsetHeight;
      const write = text => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
        field.dispatchEvent(new Event("input", {bubbles:true}));
      };
      write(["a", "b", "c", "d"].join(String.fromCharCode(10)));
      await frame();
      if (field.offsetHeight < height + 24) throw Error("Draft did not expand");
      write("");
      await frame();
      const tab = path => [...document.querySelectorAll('nav[aria-label="Views"] a')]
        .find(link => link.pathname === path && link.offsetWidth);
      const visit = async (link) => {
        const path = link.pathname;
        link.click();
        const deadline = performance.now() + 5000;
        while (location.pathname !== path || !tab(path)?.matches('[aria-current="page"]')) {
          if (performance.now() > deadline) throw Error('Tab did not activate ' + path);
          await new Promise(requestAnimationFrame);
        }
        await new Promise(requestAnimationFrame);
      };
      const position = path => {
        const rect = tab(path).getBoundingClientRect();
        if (rect.height < 44 || rect.width < 44) throw Error('Small target ' + path);
        return [rect.x, innerHeight - rect.bottom, rect.width, rect.height].join(',');
      };
      await visit(document.querySelector('a[aria-label="Sessions"]'));
      const home = position('/');
      const desk = position('/desk');
      await visit(tab('/desk'));
      if (home !== position('/') || desk !== position('/desk'))
        throw Error('Tabs moved from ' + home + ' to ' + position('/'));
      const settings = position('/settings');
      await visit(tab('/settings'));
      if (home !== position('/') || desk !== position('/desk') || settings !== position('/settings'))
        throw Error('Tabs moved on Settings');
      if (document.querySelector('.settings-index').offsetHeight < 44 ||
        document.querySelectorAll('.settings-index [aria-current]').length !== 1)
        throw Error('Phone Settings should show its tabs with one selected');
      await visit(tab('/'));
      if (home !== position('/') || desk !== position('/desk') || settings !== position('/settings'))
        throw Error('Tabs moved on return from Settings');
      """, arguments: [:], in: nil, contentWorld: .page)
  }
}
