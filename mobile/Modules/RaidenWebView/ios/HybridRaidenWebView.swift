internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit
internal import WebKit

private let annotateHandlerName = "raidenAnnotate"

private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
  weak var target: HybridRaidenWebView?

  init(target: HybridRaidenWebView) {
    self.target = target
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == annotateHandlerName, let body = message.body as? String else { return }
    target?.handleAnnotationPayload(body)
  }
}

private final class NavigationProxy: NSObject, WKNavigationDelegate {
  weak var target: HybridRaidenWebView?

  init(target: HybridRaidenWebView) {
    self.target = target
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    let scheme = url.scheme?.lowercased() ?? ""
    if scheme == "about" && url.absoluteString == "about:blank" {
      decisionHandler(.allow)
      return
    }
    guard scheme == "https" || scheme == "http" else {
      decisionHandler(.cancel)
      return
    }
    if let blocked = target?.blockedHost,
      !blocked.isEmpty,
      let host = url.host?.lowercased(),
      host == blocked
    {
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    target?.emitLoadState("loading")
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    target?.emitLoadState("loaded")
    target?.syncAnnotateOverlay()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
    target?.emitLoadState("error:\(error.localizedDescription)")
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
    target?.emitLoadState("error:\(error.localizedDescription)")
  }
}

final class HybridRaidenWebView: HybridRaidenWebViewSpec {
  typealias AllowedChildrenType = HybridViewSpec

  let view = UIView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  fileprivate var blockedHost: String = ""
  private var currentUrl: String = ""
  private var currentHtml: String = ""
  private var annotateEnabled: Bool = false
  private var onAnnotation: (any Callback<String, Void>)?
  private var onLoadState: (any Callback<String, Void>)?

  private let webView: WKWebView
  private var navProxy: NavigationProxy?
  private var msgHandler: WeakMessageHandler?

  override init() throws {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.allowsInlineMediaPlayback = true
    let wv = WKWebView(frame: .zero, configuration: config)
    wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    wv.isOpaque = false
    wv.backgroundColor = .clear
    self.webView = wv

    try super.init()

    let proxy = NavigationProxy(target: self)
    let handler = WeakMessageHandler(target: self)
    self.navProxy = proxy
    self.msgHandler = handler
    wv.navigationDelegate = proxy
    config.userContentController.add(handler, name: annotateHandlerName)
    view.addSubview(wv)
  }

  deinit {
    webView.configuration.userContentController.removeScriptMessageHandler(forName: annotateHandlerName)
    let store = webView.configuration.websiteDataStore
    store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
  }

  func loadUrl(url: String, blockedOrigin: String) throws {
    let parsedBlocked = URLComponents(string: blockedOrigin)?.host?.lowercased() ?? ""
    blockedHost = parsedBlocked
    guard !url.isEmpty, let targetUrl = URL(string: url),
      let scheme = targetUrl.scheme?.lowercased(),
      scheme == "https" || scheme == "http"
    else {
      return
    }
    if !blockedHost.isEmpty, targetUrl.host?.lowercased() == blockedHost {
      emitLoadState("error:Blocked navigation to Raiden host")
      return
    }
    if currentUrl == url {
      return
    }
    currentHtml = ""
    currentUrl = url
    DispatchQueue.main.async { [weak self] in
      self?.webView.load(URLRequest(url: targetUrl))
    }
  }

  func loadHtml(html: String, blockedOrigin: String) throws {
    let parsedBlocked = URLComponents(string: blockedOrigin)?.host?.lowercased() ?? ""
    blockedHost = parsedBlocked
    guard !html.isEmpty else { return }
    if currentHtml == html {
      return
    }
    currentUrl = ""
    currentHtml = html
    DispatchQueue.main.async { [weak self] in
      self?.webView.loadHTMLString(html, baseURL: nil)
    }
  }

  func reload() throws {
    DispatchQueue.main.async { [weak self] in
      self?.webView.reload()
    }
  }

  func setAnnotateMode(enabled: Bool) throws {
    annotateEnabled = enabled
    syncAnnotateOverlay()
  }

  func setOnAnnotation(listener: any Callback<String, Void>) throws {
    onAnnotation = listener
  }

  func setOnLoadState(listener: any Callback<String, Void>) throws {
    onLoadState = listener
  }

  fileprivate func handleAnnotationPayload(_ json: String) {
    guard annotateEnabled else { return }
    onAnnotation?.callAndForget(json)
  }

  fileprivate func emitLoadState(_ state: String) {
    onLoadState?.callAndForget(state)
  }

  fileprivate func syncAnnotateOverlay() {
    let flag = annotateEnabled ? "true" : "false"
    let script = """
    (function() {
      window.__raidenAnnotateOn = \(flag);
      if (!window.__raidenAnnotateBound) {
        window.__raidenAnnotateBound = true;
        document.addEventListener('click', function(ev) {
          if (!window.__raidenAnnotateOn) return;
          ev.preventDefault();
          ev.stopPropagation();
          var el = ev.target;
          if (!el || !el.getBoundingClientRect) return;
          var r = el.getBoundingClientRect();
          var tag = (el.tagName || 'div').toLowerCase();
          var id = el.id ? '#' + el.id : '';
          var cls = typeof el.className === 'string' && el.className.trim()
            ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
            : '';
          var payload = {
            selector: tag + id + cls,
            tag: tag,
            text: (el.innerText || el.textContent || '').trim().slice(0, 120),
            rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
            viewport: { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight) },
            url: location.pathname + location.search
          };
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.raidenAnnotate) {
            window.webkit.messageHandlers.raidenAnnotate.postMessage(JSON.stringify(payload));
          }
        }, true);
      }
    })();
    """
    DispatchQueue.main.async { [weak self] in
      self?.webView.evaluateJavaScript(script, completionHandler: nil)
    }
  }
}
