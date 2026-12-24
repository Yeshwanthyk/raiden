package dev.raiden.client

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import java.util.Collections
import java.util.WeakHashMap

internal const val INSECURE_ADDRESS_MESSAGE = "This address cannot be opened securely."
private const val RENDERER_CRASHED_MESSAGE = "The page stopped responding."

private val THEME_SCRIPT = """
    (() => {
      try {
        const stored = localStorage.getItem('raiden:theme');
        if (stored === 'dark' || stored === 'light') return stored === 'dark';
      } catch (e) {}
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    })()
""".trimIndent()

internal class WorkspaceController(
    val server: Server,
    initialPath: String?,
) {
    var webView: WebView? = null
        private set

    var workspacePath by mutableStateOf<String?>(null)
        private set
    var address by mutableStateOf(server.name)
        private set
    var canGoBack by mutableStateOf(false)
        private set
    var loading by mutableStateOf(true)
        private set
    var failure by mutableStateOf<String?>(null)
        private set
    var retryUrl: String? = null
        private set
    var webViewVersion by mutableIntStateOf(0)
        private set

    internal var attachFailed by mutableStateOf(false)

    val inWorkspace: Boolean
        get() = workspacePath != null && workspacePath != "/"
    val showsServerBar: Boolean
        get() = !inWorkspace || failure != null

    private val originBase = server.origin.toString().trimEnd('/')
    private val initialUrl = resolveInitialUrl(server, initialPath)
    private var nextLoadUrl: String? = null
    private val releasedViews: MutableSet<WebView> =
        Collections.newSetFromMap(WeakHashMap<WebView, Boolean>())

    var onThemeChanged: (Boolean) -> Unit = {}
    var onShareConsumed: () -> Unit = {}

    private var pendingShare: PendingShare? = null
    private var shareConsumedFor: PendingShare? = null
    private var shareNavigationInFlight = false

    fun bind(view: WebView) {
        webView = view
        val target = nextLoadUrl ?: initialUrl
        nextLoadUrl = null
        view.loadUrl(target)
    }

    fun reload() {
        val view = webView ?: return
        failure = null
        retryUrl = null
        loading = true
        view.reload()
    }

    fun openOrigin() {
        val view = webView ?: return
        failure = null
        retryUrl = null
        loading = true
        view.loadUrl(server.origin.toString())
    }

    fun goBack(): Boolean {
        val view = webView ?: return false
        if (!view.canGoBack()) return false
        view.goBack()
        return true
    }

    fun retry() {
        val target = retryUrl ?: server.origin.toString()
        failure = null
        retryUrl = null
        loading = true
        val view = webView
        if (view != null) {
            view.loadUrl(target)
        } else {
            nextLoadUrl = target
            webViewVersion += 1
        }
    }

    fun fail(message: String) {
        loading = false
        failure = message
    }

    fun updatePendingShare(share: PendingShare?) {
        if (share == null) {
            if (pendingShare != null) {
                pendingShare = null
                shareConsumedFor = null
                shareNavigationInFlight = false
            }
            return
        }
        if (share != pendingShare) {
            pendingShare = share
            shareConsumedFor = null
            shareNavigationInFlight = false
        }
    }

    fun handlePendingShareArrival() {
        val share = pendingShare ?: return
        if (shareConsumedFor == share) return
        val view = webView ?: return
        if (loading || failure != null || shareNavigationInFlight) return
        val current = parseUri(view.url) ?: return
        if (!isSameOrigin(current)) return
        handleShare(view, current, share, fromPageFinished = false)
    }

    fun onPageStarted(url: String?) {
        failure = null
        retryUrl = null
        loading = true
        updateLocation(url)
        updateHistory()
    }

    fun onPageCommitVisible(url: String?) {
        updateLocation(url)
        updateAddress(url)
        updateHistory()
    }

    fun onVisitedHistory(url: String?) {
        updateLocation(url)
        updateAddress(url)
        updateHistory()
    }

    fun onPageFinished(view: WebView, url: String?) {
        val resolvedUrl = url ?: view.url
        loading = false
        updateLocation(resolvedUrl)
        updateAddress(resolvedUrl)
        updateHistory()
        syncTheme(view)
        shareNavigationInFlight = false
        val share = pendingShare
        if (share != null && shareConsumedFor != share && failure == null) {
            val current = parseUri(resolvedUrl) ?: return
            if (isSameOrigin(current)) {
                handleShare(view, current, share, fromPageFinished = true)
            }
        }
    }

    fun onReceivedError(error: WebResourceError) {
        if (retryUrl != null) return
        val description = error.description?.toString().orEmpty()
        if (isCancelledError(description)) return
        fail(description.ifBlank { "Couldn't load ${server.name}." })
    }

    fun onReceivedHttpError(request: WebResourceRequest, statusCode: Int) {
        if (!request.isForMainFrame) return
        val url = request.url?.toString()
        val message = server.pageError(url, statusCode) ?: return
        retryUrl = url
        fail(message)
    }

    fun onRenderProcessGone(view: WebView) {
        loading = false
        failure = RENDERER_CRASHED_MESSAGE
        releaseWebView(view, loadBlank = false)
    }

    fun release(view: WebView, loadBlank: Boolean = true) {
        releaseWebView(view, loadBlank)
    }

    private fun releaseWebView(view: WebView, loadBlank: Boolean) {
        if (!releasedViews.add(view)) return
        if (webView === view) webView = null
        runCatching { view.stopLoading() }
        if (loadBlank) runCatching { view.loadUrl("about:blank") }
        runCatching { view.removeAllViews() }
        val parent = view.parent
        if (parent is ViewGroup) runCatching { parent.removeView(view) }
        runCatching { view.destroy() }
    }

    private fun updateLocation(url: String?) {
        val parsed = parseUri(url)
        workspacePath = when {
            server.hasWorkspaceNavigation(url) -> parsed?.path
            parsed != null && isOriginRoot(parsed) -> "/"
            else -> null
        }
    }

    private fun updateAddress(url: String?) {
        val parsed = parseUri(url) ?: return
        val host = parsed.host?.takeIf { it.isNotEmpty() } ?: return
        address = if (parsed.port == -1) host else "$host:${parsed.port}"
    }

    private fun updateHistory() {
        canGoBack = webView?.canGoBack() == true
    }

    private fun isOriginRoot(uri: Uri): Boolean {
        if (!isSameOrigin(uri)) return false
        val path = uri.path ?: ""
        return (path.isEmpty() || path == "/") && uri.query == null && uri.fragment == null
    }

    private fun isSameOrigin(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        val originScheme = server.origin.scheme?.lowercase() ?: return false
        val originHost = server.origin.host?.lowercase() ?: return false
        if (scheme != originScheme || host != originHost) return false
        return normalizedPort(scheme, uri.port) ==
            normalizedPort(originScheme, server.origin.port)
    }

    private fun handleShare(
        view: WebView,
        current: Uri,
        share: PendingShare,
        fromPageFinished: Boolean,
    ) {
        if (shareConsumedFor == share) return
        val path = current.path ?: ""
        val onComposer = path == "/new" || path.startsWith("/s/")
        if (onComposer) {
            if (!fromPageFinished && loading) return
            shareConsumedFor = share
            shareNavigationInFlight = false
            injectShare(view, share)
            onShareConsumed()
            return
        }
        if (!fromPageFinished && shareNavigationInFlight) return
        shareNavigationInFlight = true
        failure = null
        retryUrl = null
        loading = true
        view.loadUrl("$originBase/new")
    }

    private fun injectShare(view: WebView, share: PendingShare) {
        share.text?.takeIf { it.isNotEmpty() }?.let { text ->
            view.evaluateJavascript(ShareIntake.buildDraftInjectionScript(text), null)
        }
        if (share.uris.isNotEmpty()) {
            val appContext = view.context.applicationContext
            val uris = share.uris
            Thread {
                val script = ShareIntake.buildImageAttachScript(appContext, uris)
                if (script != null) {
                    Handler(Looper.getMainLooper()).post {
                        if (webView === view && isSameServerOrigin(parseUri(view.url), server)) {
                            view.evaluateJavascript(script, null)
                        }
                    }
                }
            }.start()
        }
    }

    private fun syncTheme(view: WebView) {
        view.evaluateJavascript(THEME_SCRIPT) { result ->
            if (webView === view) {
                val dark = when (result?.trim()?.removeSurrounding("\"")) {
                    "true" -> true
                    "false" -> false
                    else -> null
                }
                if (dark != null) onThemeChanged(dark)
            }
        }
    }

    private fun isCancelledError(description: String): Boolean =
        description.contains("ERR_ABORTED", ignoreCase = true) ||
            description.contains("ERR_CANCELED", ignoreCase = true) ||
            description.contains("cancelled", ignoreCase = true) ||
            description.contains("canceled", ignoreCase = true)

    private fun parseUri(raw: String?): Uri? =
        raw?.let { runCatching { Uri.parse(it) }.getOrNull() }

    private fun resolveInitialUrl(server: Server, initialPath: String?): String {
        val path = initialPath?.trim().orEmpty()
        if (path.isEmpty()) return server.origin.toString()
        return server.origin.toString().trimEnd('/') + "/" + path.trimStart('/')
    }
}

@Composable
internal fun WorkspaceWebView(
    controller: WorkspaceController,
    profileManager: ProfileManager,
    onThemeChanged: (Boolean) -> Unit,
    pendingShare: PendingShare?,
    onShareConsumed: () -> Unit,
    onAttachFailed: () -> Unit,
) {
    val requests = remember { WebViewRequestHost() }
    val createdWebView = remember { arrayOfNulls<WebView>(1) }
    val webViewAttached = remember { booleanArrayOf(false) }
    val latestOnAttachFailed = rememberUpdatedState(onAttachFailed)

    val fileChooserLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = requests.takeFileCallback()
        if (callback != null) {
            val data = result.data
            val clip = data?.clipData
            val uris: Array<Uri>? = when {
                result.resultCode != Activity.RESULT_OK || data == null -> null
                clip != null && clip.itemCount > 0 -> {
                    val selected = ArrayList<Uri>(clip.itemCount)
                    for (index in 0 until clip.itemCount) {
                        val uri = clip.getItemAt(index).uri
                        if (uri != null) selected.add(uri)
                    }
                    if (selected.isEmpty()) null else selected.toTypedArray()
                }
                else -> data.data?.let { arrayOf(it) }
            }
            runCatching { callback.onReceiveValue(uris) }
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val pending = requests.takePermission()
        if (pending != null) {
            val (request, requested) = pending
            if (!isSameServerOrigin(request.origin, controller.server)) {
                runCatching { request.deny() }
                return@rememberLauncherForActivityResult
            }
            val granted = ArrayList<String>(2)
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in requested &&
                grants[Manifest.permission.CAMERA] == true
            ) {
                granted.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
            }
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in requested &&
                grants[Manifest.permission.RECORD_AUDIO] == true
            ) {
                granted.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            }
            runCatching {
                if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
            }
        }
    }

    SideEffect {
        controller.onThemeChanged = onThemeChanged
        controller.onShareConsumed = onShareConsumed
        controller.updatePendingShare(pendingShare)
    }

    LaunchedEffect(pendingShare) {
        controller.updatePendingShare(pendingShare)
        if (pendingShare != null) controller.handlePendingShareArrival()
    }

    DisposableEffect(Unit) {
        onDispose {
            requests.cancelPending()
            createdWebView[0]?.let { view ->
                controller.release(view, loadBlank = webViewAttached[0])
            }
        }
    }

    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { context ->
            val webView = WebView(context)
            val attached = profileManager.attachProfile(webView, controller.server.profileName)
            createdWebView[0] = webView
            if (!attached) {
                webView.visibility = View.GONE
                Handler(Looper.getMainLooper()).post {
                    controller.release(webView, loadBlank = false)
                    latestOnAttachFailed.value()
                }
                return@AndroidView webView
            }
            webViewAttached[0] = true
            configureWorkspaceWebView(webView)
            webView.webViewClient = WorkspaceWebViewClient(controller)
            webView.webChromeClient = WorkspaceWebChromeClient(
                server = controller.server,
                profileManager = profileManager,
                requests = requests,
                fileChooserLauncher = fileChooserLauncher,
                permissionLauncher = permissionLauncher,
            )
            controller.bind(webView)
            webView
        },
        onRelease = { view -> controller.release(view, loadBlank = webViewAttached[0]) },
    )
}

@Suppress("DEPRECATION")
private fun configureWorkspaceWebView(webView: WebView) {
    webView.settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        databaseEnabled = true
        mediaPlaybackRequiresUserGesture = false
        allowFileAccess = false
        allowContentAccess = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        setSupportMultipleWindows(true)
        javaScriptCanOpenWindowsAutomatically = false
        useWideViewPort = true
        setSupportZoom(false)
        builtInZoomControls = false
        displayZoomControls = false
    }
    webView.isFocusable = true
    webView.isFocusableInTouchMode = true
}

private class WorkspaceWebViewClient(
    private val controller: WorkspaceController,
) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (controller.webView !== view) return false
        if (!request.isForMainFrame) return false
        if (isAllowedMainFrameUrl(request.url, controller.server)) return false
        controller.fail(INSECURE_ADDRESS_MESSAGE)
        return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        if (controller.webView !== view) return
        controller.onPageStarted(url)
    }

    override fun onPageCommitVisible(view: WebView, url: String?) {
        if (controller.webView !== view) return
        controller.onPageCommitVisible(url)
    }

    override fun onPageFinished(view: WebView, url: String?) {
        if (controller.webView !== view) return
        controller.onPageFinished(view, url)
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
        if (controller.webView !== view) return
        controller.onVisitedHistory(url)
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError,
    ) {
        if (controller.webView !== view) return
        if (!request.isForMainFrame) return
        controller.onReceivedError(error)
    }

    override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
    ) {
        if (controller.webView !== view) return
        if (!request.isForMainFrame) return
        controller.onReceivedHttpError(request, errorResponse.statusCode)
    }

    override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        if (view != null && controller.webView === view) {
            controller.onRenderProcessGone(view)
        }
        return true
    }
}

private class WorkspaceWebChromeClient(
    private val server: Server,
    private val profileManager: ProfileManager,
    private val requests: WebViewRequestHost,
    private val fileChooserLauncher: ActivityResultLauncher<Intent>,
    private val permissionLauncher: ActivityResultLauncher<Array<String>>,
) : WebChromeClient() {
    override fun onCreateWindow(
        view: WebView?,
        isDialog: Boolean,
        isUserGesture: Boolean,
        resultMsg: Message?,
    ): Boolean {
        val source = view ?: return false
        val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
        val context = source.context
        val temp = WebView(context)
        if (!profileManager.attachProfile(temp, server.profileName)) {
            runCatching { temp.destroy() }
            return false
        }
        temp.settings.apply {
            javaScriptEnabled = false
            allowFileAccess = false
            allowContentAccess = false
        }
        val mainHandler = Handler(Looper.getMainLooper())
        var handled = false
        var destroyed = false
        val destroyTemp = {
            if (!destroyed) {
                destroyed = true
                mainHandler.post {
                    runCatching { temp.stopLoading() }
                    runCatching { temp.removeAllViews() }
                    val parent = temp.parent
                    if (parent is ViewGroup) runCatching { parent.removeView(temp) }
                    runCatching { temp.destroy() }
                }
            }
        }
        mainHandler.postDelayed(destroyTemp, 5000L)
        temp.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                val scheme = uri.scheme?.lowercase().orEmpty()
                if (scheme == "http" || scheme == "https") {
                    if (!handled) {
                        handled = true
                        openExternally(context, uri)
                    }
                }
                destroyTemp()
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                if (handled || url == null) return
                val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return
                val scheme = uri.scheme?.lowercase().orEmpty()
                if (scheme == "http" || scheme == "https") {
                    handled = true
                    openExternally(context, uri)
                    destroyTemp()
                }
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                destroyTemp()
                return true
            }
        }
        transport.webView = temp
        resultMsg.sendToTarget()
        return true
    }

    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean {
        requests.takeFileCallback()?.let { previous -> runCatching { previous.onReceiveValue(null) } }
        requests.pendingFileCallback = filePathCallback
        val intent = runCatching {
            fileChooserParams.createIntent().apply {
                if (fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
            }
        }.getOrNull()
        if (intent == null) {
            requests.takeFileCallback()?.let { callback ->
                runCatching { callback.onReceiveValue(null) }
            }
            return true
        }
        return try {
            fileChooserLauncher.launch(intent)
            true
        } catch (_: Exception) {
            requests.takeFileCallback()?.let { callback ->
                runCatching { callback.onReceiveValue(null) }
            }
            true
        }
    }

    override fun onPermissionRequest(request: PermissionRequest) {
        if (!isSameServerOrigin(request.origin, server)) {
            runCatching { request.deny() }
            return
        }
        if (requests.pendingPermissionRequest != null) {
            runCatching { request.deny() }
            return
        }
        val requested: Set<String> = request.resources.toSet()
        val needed = ArrayList<String>(2)
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in requested) {
            needed.add(Manifest.permission.CAMERA)
        }
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in requested) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (needed.isEmpty()) {
            runCatching { request.deny() }
            return
        }
        requests.pendingPermissionRequest = request
        requests.pendingPermissionResources = requested
        try {
            permissionLauncher.launch(needed.toTypedArray())
        } catch (_: Exception) {
            val pending = requests.takePermission()?.first
            if (pending != null) runCatching { pending.deny() }
        }
    }

    override fun onPermissionRequestCanceled(request: PermissionRequest) {
        if (requests.pendingPermissionRequest === request) {
            requests.clearPermission()
        }
    }
}

private class WebViewRequestHost {
    var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    var pendingPermissionRequest: PermissionRequest? = null
    var pendingPermissionResources: Set<String> = emptySet()

    fun takeFileCallback(): ValueCallback<Array<Uri>>? {
        val callback = pendingFileCallback
        pendingFileCallback = null
        return callback
    }

    fun takePermission(): Pair<PermissionRequest, Set<String>>? {
        val request = pendingPermissionRequest ?: return null
        val resources = pendingPermissionResources
        clearPermission()
        return request to resources
    }

    fun clearPermission() {
        pendingPermissionRequest = null
        pendingPermissionResources = emptySet()
    }

    fun cancelPending() {
        takeFileCallback()?.let { callback -> runCatching { callback.onReceiveValue(null) } }
        val request = pendingPermissionRequest
        clearPermission()
        if (request != null) runCatching { request.deny() }
    }
}

private fun isSameServerOrigin(uri: Uri?, server: Server): Boolean {
    if (uri == null || uri.userInfo != null) return false
    val scheme = uri.scheme?.lowercase() ?: return false
    val originScheme = server.origin.scheme?.lowercase() ?: return false
    if (scheme != originScheme) return false
    val host = uri.host?.lowercase() ?: return false
    val originHost = server.origin.host?.lowercase() ?: return false
    if (host != originHost) return false
    return normalizedPort(scheme, uri.port) == normalizedPort(originScheme, server.origin.port)
}

private fun isAllowedMainFrameUrl(uri: Uri, server: Server): Boolean {
    if (uri.userInfo != null) return false
    val scheme = uri.scheme?.lowercase() ?: return false
    if (scheme == "https") return true
    if (scheme != "http") return false
    if (!server.origin.scheme.equals("http", ignoreCase = true)) return false
    val host = uri.host?.lowercase() ?: return false
    val originHost = server.origin.host?.lowercase() ?: return false
    if (host != originHost) return false
    return normalizedPort(scheme, uri.port) ==
        normalizedPort(server.origin.scheme, server.origin.port)
}

private fun normalizedPort(scheme: String?, port: Int): Int {
    val lower = scheme?.lowercase() ?: return port
    return when {
        lower == "https" && (port == -1 || port == 443) -> 443
        lower == "http" && (port == -1 || port == 80) -> 80
        else -> port
    }
}

private fun openExternally(context: Context, uri: Uri) {
    try {
        CustomTabsIntent.Builder().build().launchUrl(context, uri)
    } catch (_: Exception) {
        try {
            val intent = Intent(Intent.ACTION_VIEW, uri)
            if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        } catch (_: Exception) {
            // No activity can handle the link.
        }
    }
}
