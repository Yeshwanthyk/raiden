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
        if let failure = browser.failure {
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
          }
        }
      }
  }
}

private struct WebContent: UIViewRepresentable {
  let browser: Browser

  func makeUIView(context: Context) -> WKWebView {
    let view = browser.makeView()
    browser.start()
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {}
  static func dismantleUIView(_ view: WKWebView, coordinator: ()) {
    view.navigationDelegate = nil
    view.stopLoading()
  }
}

@MainActor
final class Browser: NSObject, ObservableObject, WKNavigationDelegate {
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
  private var retryURL: URL?

  init(_ server: Server) {
    self.server = server
    self.address = server.name
    super.init()
  }

  func makeView() -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: server.id)
    config.allowsInlineMediaPlayback = true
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
    view?.load(URLRequest(url: retryURL ?? server.origin))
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
      let url = response.url, let message = server.pageError(url, status: response.statusCode)
    else { return .allow }
    retryURL = url
    fail(message)
    return .cancel
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    failure = nil
    retryURL = nil
    loading = true
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    if let url = webView.url, let host = url.host(percentEncoded: true) {
      address = host + (url.port.map { ":\($0)" } ?? "")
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

  private func navigationFailed(_ error: Error) {
    // Cancelling an HTTP error response may also deliver a WebKit policy error.
    guard retryURL == nil else { return }
    if (error as? URLError)?.code == .cancelled {
      loading = view?.isLoading ?? false
    } else {
      fail(error.localizedDescription)
    }
  }

  private func fail(_ message: String) {
    loading = false
    failure = message
  }
}
