internal import Foundation
internal import NitroModules
internal import PhotosUI
internal import Security
internal import UIKit
internal import UniformTypeIdentifiers
internal import WebKit

private let keychainService = "dev.raiden.mobile.auth"
private let prefPrefix = "dev.raiden.mobile.pref."
private let urlAccount = "baseUrl"
private let tokenAccount = "token"
private let cookieName = "CF_Authorization"

private func normalizedHttpsOrigin(_ raw: String) -> (origin: String, host: String)? {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard let components = URLComponents(string: trimmed),
    components.scheme?.lowercased() == "https",
    let host = components.host?.lowercased(),
    !host.isEmpty,
    components.user == nil,
    components.password == nil,
    components.query == nil,
    components.fragment == nil
  else {
    return nil
  }
  let portPart = components.port.map { ":\($0)" } ?? ""
  return ("https://\(host)\(portPart)", host)
}

private func keychainSave(account: String, value: String) -> Bool {
  guard let data = value.data(using: .utf8) else { return false }
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: keychainService,
    kSecAttrAccount as String: account,
  ]
  SecItemDelete(query as CFDictionary)
  var attrs = query
  attrs[kSecValueData as String] = data
  attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
  return SecItemAdd(attrs as CFDictionary, nil) == errSecSuccess
}

private func keychainRead(account: String) -> String {
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: keychainService,
    kSecAttrAccount as String: account,
    kSecReturnData as String: true,
    kSecMatchLimit as String: kSecMatchLimitOne,
  ]
  var item: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &item)
  guard status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
    return ""
  }
  return value
}

private func keychainDelete(account: String) {
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: keychainService,
    kSecAttrAccount as String: account,
  ]
  SecItemDelete(query as CFDictionary)
}

private func clearAccessCookies(host: String?) {
  let storage = HTTPCookieStorage.shared
  guard let cookies = storage.cookies else { return }
  let target = host?.lowercased()
  for cookie in cookies where cookie.name == cookieName {
    if target == nil || cookie.domain.lowercased() == target || cookie.domain.lowercased() == ".\(target!)" {
      storage.deleteCookie(cookie)
    }
  }
}

private func syncAccessCookie(origin: String, host: String, token: String) {
  clearAccessCookies(host: host)
  guard let url = URL(string: "\(origin)/") else { return }
  let props: [HTTPCookiePropertyKey: Any] = [
    .name: cookieName,
    .value: token,
    .domain: host,
    .path: "/",
    .secure: "TRUE",
    .originURL: url,
  ]
  if let cookie = HTTPCookie(properties: props) {
    HTTPCookieStorage.shared.setCookie(cookie)
  }
}

private func topViewController() -> UIViewController? {
  let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
  let window = scenes
    .flatMap { $0.windows }
    .first { $0.isKeyWindow } ?? scenes.flatMap { $0.windows }.first
  var current = window?.rootViewController
  while let presented = current?.presentedViewController {
    current = presented
  }
  return current
}

private final class AccessLoginController: UIViewController, WKNavigationDelegate, UIAdaptivePresentationControllerDelegate {
  private let origin: String
  private let host: String
  private var onFinish: ((String?) -> Void)?
  private var webView: WKWebView!

  init(origin: String, host: String, onFinish: @escaping (String?) -> Void) {
    self.origin = origin
    self.host = host
    self.onFinish = onFinish
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Sign in to Raiden"
    view.backgroundColor = .systemBackground
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .cancel,
      target: self,
      action: #selector(cancelTapped)
    )

    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let webView = WKWebView(frame: view.bounds, configuration: config)
    webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    webView.navigationDelegate = self
    self.webView = webView
    view.addSubview(webView)

    if let url = URL(string: "\(origin)/api/health") {
      webView.load(URLRequest(url: url))
    }
  }

  @objc private func cancelTapped() {
    finish(token: nil)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish(token: nil, alreadyDismissed: true)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    checkCookies()
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(.allow)
    checkCookies()
  }

  private func checkCookies() {
    guard onFinish != nil else { return }
    webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
      guard let self, self.onFinish != nil else { return }
      let match = cookies.first { cookie in
        cookie.name == cookieName &&
          cookie.domain.lowercased() == self.host &&
          !cookie.value.isEmpty
      }
      if let token = match?.value {
        self.finish(token: token)
      }
    }
  }

  private func finish(token: String?, alreadyDismissed: Bool = false) {
    guard let callback = onFinish else { return }
    onFinish = nil
    let store = webView?.configuration.websiteDataStore
    let types = WKWebsiteDataStore.allWebsiteDataTypes()
    store?.removeData(ofTypes: types, modifiedSince: .distantPast) {}
    if alreadyDismissed {
      callback(token)
    } else {
      dismiss(animated: true) {
        callback(token)
      }
    }
  }
}

final class HybridRaidenAuth: HybridRaidenAuthSpec {
  private var foregroundObserver: NSObjectProtocol?

  deinit {
    if let observer = foregroundObserver {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  func saveConnection(baseUrl: String, token: String) throws -> Bool {
    let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parsed = normalizedHttpsOrigin(baseUrl), !trimmedToken.isEmpty else {
      return false
    }
    let previous = normalizedHttpsOrigin(keychainRead(account: urlAccount))?.host
    if let previous, previous != parsed.host {
      clearAccessCookies(host: previous)
    }
    guard keychainSave(account: urlAccount, value: parsed.origin),
      keychainSave(account: tokenAccount, value: trimmedToken)
    else {
      return false
    }
    syncAccessCookie(origin: parsed.origin, host: parsed.host, token: trimmedToken)
    return true
  }

  func loadBaseUrl() throws -> String {
    let savedUrl = keychainRead(account: urlAccount)
    let savedToken = keychainRead(account: tokenAccount)
    if let parsed = normalizedHttpsOrigin(savedUrl), !savedToken.isEmpty {
      syncAccessCookie(origin: parsed.origin, host: parsed.host, token: savedToken)
      return parsed.origin
    }
    return ""
  }

  func loadToken() throws -> String {
    return keychainRead(account: tokenAccount)
  }

  func clearConnection() throws {
    let previous = normalizedHttpsOrigin(keychainRead(account: urlAccount))?.host
    clearAccessCookies(host: previous)
    keychainDelete(account: urlAccount)
    keychainDelete(account: tokenAccount)
  }

  func presentAccessLogin(baseUrl: String) throws -> any Promise<Bool> {
    guard let parsed = normalizedHttpsOrigin(baseUrl) else {
      return .rejected(with: RuntimeError("Raiden URL must use https:// with a valid host."))
    }
    return .async {
      let token: String? = await withCheckedContinuation { continuation in
        DispatchQueue.main.async {
          guard let presenter = topViewController() else {
            continuation.resume(returning: nil)
            return
          }
          let controller = AccessLoginController(origin: parsed.origin, host: parsed.host) { found in
            continuation.resume(returning: found)
          }
          let nav = UINavigationController(rootViewController: controller)
          nav.modalPresentationStyle = .pageSheet
          nav.presentationController?.delegate = controller
          presenter.present(nav, animated: true)
        }
      }
      guard let token, !token.isEmpty else {
        return false
      }
      return (try? self.saveConnection(baseUrl: parsed.origin, token: token)) ?? false
    }
  }

  func readClipboard() throws -> String {
    if Thread.isMainThread {
      return UIPasteboard.general.string ?? ""
    }
    return DispatchQueue.main.sync {
      UIPasteboard.general.string ?? ""
    }
  }

  func writeClipboard(text: String) throws {
    if Thread.isMainThread {
      UIPasteboard.general.string = text
    } else {
      DispatchQueue.main.sync {
        UIPasteboard.general.string = text
      }
    }
  }

  func openExternalUrl(url: String) throws -> any Promise<Bool> {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parsed = URL(string: trimmed),
      let scheme = parsed.scheme?.lowercased(),
      scheme == "https" || scheme == "http"
    else {
      return .resolved(with: false)
    }
    return .async {
      await withCheckedContinuation { continuation in
        DispatchQueue.main.async {
          UIApplication.shared.open(parsed, options: [:]) { ok in
            continuation.resume(returning: ok)
          }
        }
      }
    }
  }

  func loadPreference(key: String) throws -> String {
    guard !key.isEmpty else { return "" }
    return UserDefaults.standard.string(forKey: "\(prefPrefix)\(key)") ?? ""
  }

  func savePreference(key: String, value: String) throws {
    guard !key.isEmpty else { return }
    if value.isEmpty {
      UserDefaults.standard.removeObject(forKey: "\(prefPrefix)\(key)")
    } else {
      UserDefaults.standard.set(value, forKey: "\(prefPrefix)\(key)")
    }
  }

  func pickAttachment() throws -> any Promise<PickedAttachment> {
    return .async {
      await withCheckedContinuation { continuation in
        DispatchQueue.main.async {
          guard let presenter = topViewController() else {
            continuation.resume(returning: PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
            return
          }
          let coordinator = AttachmentPickerCoordinator { result in
            continuation.resume(returning: result)
          }
          coordinator.present(from: presenter)
        }
      }
    }
  }

  func onForeground(listener: any Callback<(), Void>) throws {
    if let observer = foregroundObserver {
      NotificationCenter.default.removeObserver(observer)
    }
    foregroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification,
      object: nil,
      queue: .main
    ) { _ in
      listener.callAndForget(())
    }
  }
}

private final class AttachmentPickerCoordinator: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate {
  private static let maxBytes = 15 * 1024 * 1024
  private var retainedSelf: AttachmentPickerCoordinator?
  private var completion: ((PickedAttachment) -> Void)?

  init(completion: @escaping (PickedAttachment) -> Void) {
    self.completion = completion
    super.init()
    self.retainedSelf = self
  }

  func present(from presenter: UIViewController) {
    let sheet = UIAlertController(title: "Attach file", message: nil, preferredStyle: .actionSheet)
    sheet.addAction(UIAlertAction(title: "Photo Library", style: .default) { [weak self] _ in
      guard let self else { return }
      var config = PHPickerConfiguration(photoLibrary: .shared())
      config.selectionLimit = 1
      config.filter = .any(of: [.images, .videos])
      let picker = PHPickerViewController(configuration: config)
      picker.delegate = self
      presenter.present(picker, animated: true)
    })
    sheet.addAction(UIAlertAction(title: "Choose File", style: .default) { [weak self] _ in
      guard let self else { return }
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
      picker.delegate = self
      picker.allowsMultipleSelection = false
      presenter.present(picker, animated: true)
    })
    sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
      self?.finish(PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
    })
    if let popover = sheet.popoverPresentationController {
      popover.sourceView = presenter.view
      popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY - 40, width: 1, height: 1)
    }
    presenter.present(sheet, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let item = results.first?.itemProvider else {
      finish(PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
      return
    }
    let typeId = item.registeredTypeIdentifiers.first ?? UTType.image.identifier
    item.loadFileRepresentation(forTypeIdentifier: typeId) { [weak self] url, _ in
      guard let self, let url else {
        self?.finish(PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
        return
      }
      self.readFile(url: url, fallbackName: item.suggestedName ?? "attachment")
    }
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let url = urls.first else {
      finish(PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
      return
    }
    readFile(url: url, fallbackName: url.lastPathComponent)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
  }

  private func readFile(url: URL, fallbackName: String) {
    let accessed = url.startAccessingSecurityScopedResource()
    defer {
      if accessed { url.stopAccessingSecurityScopedResource() }
    }
    guard let data = try? Data(contentsOf: url), !data.isEmpty, data.count <= Self.maxBytes else {
      finish(PickedAttachment(ok: false, name: "", mimeType: "", base64: ""))
      return
    }
    let ext = url.pathExtension
    let utType = ext.isEmpty ? nil : UTType(filenameExtension: ext)
    let mime = utType?.preferredMIMEType ?? "application/octet-stream"
    let name = url.lastPathComponent.isEmpty ? fallbackName : url.lastPathComponent
    finish(PickedAttachment(ok: true, name: name, mimeType: mime, base64: data.base64EncodedString()))
  }

  private func finish(_ result: PickedAttachment) {
    guard let callback = completion else { return }
    completion = nil
    retainedSelf = nil
    DispatchQueue.main.async {
      callback(result)
    }
  }
}
