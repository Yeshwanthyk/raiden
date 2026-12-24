package dev.raiden.client

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Splitscreen
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private const val PROFILE_FAILURE_MESSAGE =
    "Update Android System WebView to isolate server sign-ins."

@Composable
fun WorkspaceScreen(
    server: Server,
    initialPath: String? = null,
    pendingShare: PendingShare? = null,
    onShareConsumed: () -> Unit = {},
    onBackToServers: () -> Unit,
    onOpenInSplitWindow: (Server) -> Unit,
    onKeepScreenOnChanged: (Boolean) -> Unit,
    onThemeChanged: (isDark: Boolean) -> Unit,
    profileManager: ProfileManager,
) {
    key(server.id) {
        WorkspaceContent(
            server = server,
            initialPath = initialPath,
            pendingShare = pendingShare,
            onShareConsumed = onShareConsumed,
            onBackToServers = onBackToServers,
            onOpenInSplitWindow = onOpenInSplitWindow,
            onKeepScreenOnChanged = onKeepScreenOnChanged,
            onThemeChanged = onThemeChanged,
            profileManager = profileManager,
        )
    }
}

@Composable
private fun WorkspaceContent(
    server: Server,
    initialPath: String?,
    pendingShare: PendingShare?,
    onShareConsumed: () -> Unit,
    onBackToServers: () -> Unit,
    onOpenInSplitWindow: (Server) -> Unit,
    onKeepScreenOnChanged: (Boolean) -> Unit,
    onThemeChanged: (Boolean) -> Unit,
    profileManager: ProfileManager,
) {
    val controller = remember(server.id) { WorkspaceController(server, initialPath) }
    val multiProfileSupported = remember(profileManager) { profileManager.isMultiProfileSupported() }
    var attachFailed by remember { mutableStateOf(false) }
    var keepScreenOn by remember { mutableStateOf(false) }
    val latestOnKeepScreenOnChanged = rememberUpdatedState(onKeepScreenOnChanged)

    LaunchedEffect(keepScreenOn) {
        latestOnKeepScreenOnChanged.value(keepScreenOn)
    }
    DisposableEffect(Unit) {
        onDispose { latestOnKeepScreenOnChanged.value(false) }
    }

    BackHandler {
        if (multiProfileSupported && !attachFailed) {
            if (!controller.goBack()) onBackToServers()
        } else {
            onBackToServers()
        }
    }

    if (!multiProfileSupported || attachFailed) {
        FailClosedScreen(
            serverName = server.name,
            message = PROFILE_FAILURE_MESSAGE,
            onBackToServers = onBackToServers,
        )
        return
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            if (controller.showsServerBar) {
                WorkspaceTopBar(
                    serverName = server.name,
                    address = controller.address,
                    canGoBack = controller.canGoBack,
                    keepScreenOn = keepScreenOn,
                    onBackToServers = onBackToServers,
                    onReload = { controller.reload() },
                    onGoBack = { controller.goBack() },
                    onOpenServer = { controller.openOrigin() },
                    onToggleKeepScreenOn = { keepScreenOn = !keepScreenOn },
                    onOpenInSplitWindow = { onOpenInSplitWindow(server) },
                )
            }
            Box(modifier = Modifier.fillMaxSize()) {
                key(controller.webViewVersion) {
                    WorkspaceWebView(
                        controller = controller,
                        profileManager = profileManager,
                        onThemeChanged = onThemeChanged,
                        pendingShare = pendingShare,
                        onShareConsumed = onShareConsumed,
                        onAttachFailed = { attachFailed = true },
                    )
                }
                if (controller.loading) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 10.dp),
                    ) {
                        Surface(
                            shape = RoundedCornerShape(50),
                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                            tonalElevation = 2.dp,
                            shadowElevation = 2.dp,
                        ) {
                            CircularProgressIndicator(
                                modifier = Modifier
                                    .padding(10.dp)
                                    .size(20.dp),
                                strokeWidth = 2.dp,
                            )
                        }
                    }
                }
                controller.failure?.let { message ->
                    ErrorOverlay(
                        serverName = server.name,
                        message = message,
                        onRetry = { controller.retry() },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkspaceTopBar(
    serverName: String,
    address: String,
    canGoBack: Boolean,
    keepScreenOn: Boolean,
    onBackToServers: () -> Unit,
    onReload: () -> Unit,
    onGoBack: () -> Unit,
    onOpenServer: () -> Unit,
    onToggleKeepScreenOn: () -> Unit,
    onOpenInSplitWindow: () -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    TopAppBar(
        title = {
            Text(
                text = address,
                modifier = Modifier.fillMaxWidth(),
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Medium,
            )
        },
        navigationIcon = {
            IconButton(onClick = onBackToServers) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "Back",
                )
            }
        },
        actions = {
            Box {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(
                        imageVector = Icons.Rounded.MoreVert,
                        contentDescription = "Server actions",
                    )
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                ) {
                    DropdownMenuItem(
                        text = { Text("Reload") },
                        leadingIcon = {
                            Icon(Icons.Rounded.Refresh, contentDescription = null)
                        },
                        onClick = {
                            menuOpen = false
                            onReload()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Go back") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null,
                            )
                        },
                        enabled = canGoBack,
                        onClick = {
                            menuOpen = false
                            onGoBack()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Open $serverName") },
                        leadingIcon = {
                            Icon(Icons.Rounded.Home, contentDescription = null)
                        },
                        onClick = {
                            menuOpen = false
                            onOpenServer()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Keep screen on") },
                        trailingIcon = if (keepScreenOn) {
                            {
                                Icon(
                                    imageVector = Icons.Rounded.Check,
                                    contentDescription = "On",
                                )
                            }
                        } else {
                            null
                        },
                        onClick = {
                            menuOpen = false
                            onToggleKeepScreenOn()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Open in split window") },
                        leadingIcon = {
                            Icon(Icons.Rounded.Splitscreen, contentDescription = null)
                        },
                        onClick = {
                            menuOpen = false
                            onOpenInSplitWindow()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Servers") },
                        leadingIcon = {
                            Icon(Icons.Rounded.Dns, contentDescription = null)
                        },
                        onClick = {
                            menuOpen = false
                            onBackToServers()
                        },
                    )
                }
            }
        },
        windowInsets = WindowInsets(0),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FailClosedScreen(
    serverName: String,
    message: String,
    onBackToServers: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        TopAppBar(
            title = {
                Text(
                    text = serverName,
                    modifier = Modifier.fillMaxWidth(),
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                    textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Medium,
                )
            },
            navigationIcon = {
                IconButton(onClick = onBackToServers) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = "Back",
                    )
                }
            },
            windowInsets = WindowInsets(0),
        )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            ErrorCard(
                serverName = serverName,
                message = message,
                onRetry = null,
                modifier = Modifier.widthIn(max = 360.dp),
            )
        }
    }
}

@Composable
private fun ErrorOverlay(
    serverName: String,
    message: String,
    onRetry: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        contentAlignment = Alignment.Center,
    ) {
        ErrorCard(
            serverName = serverName,
            message = message,
            onRetry = onRetry,
            modifier = Modifier
                .padding(24.dp)
                .widthIn(max = 360.dp),
        )
    }
}

@Composable
private fun ErrorCard(
    serverName: String,
    message: String,
    onRetry: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier,
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        ),
    ) {
        Column(
            modifier = Modifier.padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.WifiOff,
                contentDescription = null,
                modifier = Modifier.size(40.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = "Couldn't open $serverName",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
            )
            Text(
                text = message,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            if (onRetry != null) {
                Button(onClick = onRetry) {
                    Text("Try again")
                }
            }
        }
    }
}
