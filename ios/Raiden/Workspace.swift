import Network
import SwiftUI
import WebKit

struct Workspace: View {
  @StateObject private var browser: Browser

  init(server: Server) {
    _browser = StateObject(wrappedValue: Browser(server))
  }

  var body: some View {
    WebContent(browser: browser)
      .overlay {
        if let failure = browser.failure, browser.showsOffline, let snapshot = browser.offline {
          OfflineLibrary(
            server: browser.server, snapshot: snapshot, failure: failure,
            retry: { browser.retry() }, clear: { browser.clearOffline() },
            position: { browser.rememberPosition($0, position: $1) }
          )
        } else if let failure = browser.failure {
          ContentUnavailableView {
            Label("Couldn’t open \(browser.server.name)", systemImage: "network.slash")
          } description: {
            Text(failure)
          } actions: {
            Button("Try again") { browser.retry() }.buttonStyle(.borderedProminent)
          }
          .background(.background)
        }
      }
      .overlay(alignment: .top) {
        if browser.loading {
          ProgressView().padding(10).background(.regularMaterial, in: Capsule())
        }
      }
      .sensoryFeedback(.selection, trigger: browser.workspacePath) { old, new in
        old != nil && new != nil
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar(browser.showsServerBar ? .visible : .hidden, for: .navigationBar)
      .toolbar {
        ToolbarItem(placement: .principal) {
          Text(browser.address).font(.subheadline.weight(.medium))
            .lineLimit(1).truncationMode(.middle)
        }
        ToolbarItem(placement: .topBarTrailing) {
          Menu("Server actions", systemImage: "ellipsis.circle") {
            Button("Reload", systemImage: "arrow.clockwise") { browser.view?.reload() }
            Button("Go back", systemImage: "arrow.backward") { browser.view?.goBack() }
              .disabled(!browser.canGoBack)
            Button("Open \(browser.server.name)", systemImage: "house") { browser.start() }
            if browser.offline != nil {
              Button("Clear saved copy", systemImage: "trash", role: .destructive) {
                browser.clearOffline()
              }
            }
          }
        }
      }
  }
}

private struct WebContent: UIViewRepresentable {
  let browser: Browser

  func makeCoordinator() -> Browser { browser }

  func makeUIView(context: Context) -> WKWebView {
    let view = browser.makeView()
    browser.start()
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {}
  static func dismantleUIView(_ view: WKWebView, coordinator: Browser) {
    view.navigationDelegate = nil
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: Browser.offlineHandler)
    view.stopLoading()
    coordinator.stop()
  }
}

@MainActor
final class Browser: NSObject, ObservableObject, WKNavigationDelegate, WKScriptMessageHandler {
  static let offlineHandler = "raidenOffline"

  // SwiftUI can cache the navigation destination after its page is dismissed.
  // Only the mounted view should keep this server's WebKit profile in use.
  private(set) weak var view: WKWebView?
  private var location: NSKeyValueObservation?
  @Published private(set) var workspacePath: String?
  var inWorkspace: Bool { workspacePath != nil && workspacePath != "/" }
  var showsServerBar: Bool { !inWorkspace || failure != nil }
  private var history: NSKeyValueObservation?
  @Published private(set) var canGoBack = false
  let server: Server
  @Published private(set) var address: String
  @Published private(set) var loading = false
  @Published private(set) var failure: String?
  /// Set only when the network could not reach the server, never for an HTTP or
  /// access error, so a refusal can't reveal a saved copy.
  @Published private(set) var unreachable = false
  @Published private(set) var offline: OfflineSnapshot?
  var showsOffline: Bool { unreachable && offline != nil }
  private let store: OfflineStore
  private let defaults: UserDefaults
  private let network = NWPathMonitor()
  private var lastRetry = Date.distantPast
  private var retryURL: URL?

  init(_ server: Server, store: OfflineStore = .shared, defaults: UserDefaults = .standard) {
    self.server = server
    self.address = server.name
    self.store = store
    self.defaults = defaults
    super.init()
    offline = store.load(for: server.id)
    network.pathUpdateHandler = { [weak self] path in
      // Hand the actor a Bool: NWPath is not Sendable across the hop.
      let satisfied = path.status == .satisfied
      Task { @MainActor in self?.networkChanged(satisfied) }
    }
    network.start(queue: .main)
  }

  func makeView() -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: server.id)
    config.allowsInlineMediaPlayback = true
    config.userContentController.add(self, name: Self.offlineHandler)
    let page = WKWebView(frame: .zero, configuration: config)
    page.navigationDelegate = self
    page.allowsBackForwardNavigationGestures = true
    page.scrollView.keyboardDismissMode = .interactive
    view = page
    location = page.observe(\.url, options: [.initial, .new]) { [weak self] _, _ in
      Task { @MainActor in
        guard let self else { return }
        let url = self.view?.url
        let phoneChat =
          self.server.hasWorkspaceNavigation(url) && url?.path.hasPrefix("/s/") == true
          && (self.view?.bounds.width ?? 0) < 768
        self.view?.allowsBackForwardNavigationGestures = !phoneChat
        if self.server.hasWorkspaceNavigation(url) {
          self.workspacePath = url?.path
        } else {
          self.workspacePath =
            url == self.server.origin || url == self.server.origin.appending(path: "/") ? "/" : nil
        }
      }
    }
    history = page.observe(\.canGoBack, options: [.initial, .new]) { [weak self] _, _ in
      Task { @MainActor in
        guard let self else { return }
        self.canGoBack = self.view?.canGoBack ?? false
      }
    }
    return page
  }

  func start() {
    view?.load(URLRequest(url: server.origin))
  }

  func retry() {
    lastRetry = Date()
    view?.load(URLRequest(url: retryURL ?? server.origin))
  }

  func stop() {
    network.cancel()
  }

  /// Keep the reading position on this device. This never reaches the server.
  func rememberPosition(_ id: String, position: Double) {
    guard var snapshot = offline, let index = snapshot.items.firstIndex(where: { $0.id == id })
    else { return }
    let clamped = position.isFinite ? min(max(position, 0), 1) : 0
    guard abs(snapshot.items[index].position - clamped) > 0.001 else { return }
    snapshot.items[index].position = clamped
    offline = snapshot
    try? store.save(snapshot, for: server.id)
  }

  /// Forget the copy after a refusal, a sign-out, a setting change or a clear message.
  func clearOffline() {
    store.remove(for: server.id)
    offline = nil
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    guard action.targetFrame?.isMainFrame != false else { return .allow }
    guard let url = action.request.url, url.user == nil, url.password == nil,
      url.scheme == "https"
        || (server.origin.scheme == "http" && url.scheme == "http"
          && url.host == server.origin.host && url.port == server.origin.port)
    else {
      if action.targetFrame != nil { fail("This address cannot be opened securely.") }
      return .cancel
    }
    // Keep Access redirects and their callback in the same cookie store.
    if action.targetFrame == nil {
      if action.navigationType == .linkActivated { await UIApplication.shared.open(url) }
      return .cancel
    }
    return .allow
  }

  // Only retry a failed workspace page. Cloudflare and identity providers render
  // their own login and denial pages, and preview failures belong to the frame.
  func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationResponse) async
    -> WKNavigationResponsePolicy
  {
    guard navigation.isForMainFrame, let response = navigation.response as? HTTPURLResponse,
      let url = response.url
    else { return .allow }
    // A refusal or a new sign-in must not leave readable private copies behind.
    if server.isOrigin(url), OfflineAccess.denies(status: response.statusCode) {
      clearOffline()
    }
    guard let message = server.pageError(url, status: response.statusCode) else { return .allow }
    retryURL = url
    fail(message)
    return .cancel
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    failure = nil
    unreachable = false
    retryURL = nil
    loading = true
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    if let url = webView.url, let host = url.host(percentEncoded: true) {
      address = host + (url.port.map { ":\($0)" } ?? "")
    }
    // Leaving the server means a sign-out, an identity redirect or an account
    // change, so the saved copy is no longer private to this sign-in.
    if webView.url != nil, !server.isOrigin(webView.url) {
      clearOffline()
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loading = false
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    navigationFailed(error)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    navigationFailed(error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    fail("The page stopped responding.")
  }

  /// Only this server's own main frame may write the copy, and only while it is
  /// still the page on screen. Subframes, other origins and late messages are ignored.
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.name == Self.offlineHandler, let view, message.webView === view else { return }
    let frame = message.frameInfo
    guard
      OfflineTrust.accepts(
        origin: server.origin, isMainFrame: frame.isMainFrame, request: frame.request.url,
        securityProtocol: frame.securityOrigin.protocol,
        securityHost: frame.securityOrigin.host, securityPort: frame.securityOrigin.port),
      server.isOrigin(view.url), !server.isAccess(view.url)
    else { return }
    guard OfflineSettings(defaults: defaults).enabled(for: server.id) else { return }
    switch OfflineMessage.parse(message.body) {
    case .snapshot(let snapshot):
      // The page reports nothing saved, so there is nothing to fall back to.
      guard !snapshot.items.isEmpty else { return clearOffline() }
      do {
        try store.save(snapshot, for: server.id)
        offline = snapshot
      } catch {
        return
      }
    case .clear, .disabled:
      clearOffline()
    case .ignored:
      return
    }
  }

  private func networkChanged(_ satisfied: Bool) {
    guard satisfied, unreachable, failure != nil, view != nil,
      Date().timeIntervalSince(lastRetry) > 3
    else { return }
    retry()
  }

  private func navigationFailed(_ error: Error) {
    // Cancelling an HTTP error response may also deliver a WebKit policy error.
    guard retryURL == nil else { return }
    if (error as? URLError)?.code == .cancelled {
      loading = view?.isLoading ?? false
    } else {
      fail(error.localizedDescription, unreachable: OfflineReach.isConnectivity(error))
    }
  }

  private func fail(_ message: String, unreachable: Bool = false) {
    loading = false
    failure = message
    self.unreachable = unreachable
  }
}
