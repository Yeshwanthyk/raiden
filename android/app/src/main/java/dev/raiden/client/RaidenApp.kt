package dev.raiden.client

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Login
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Splitscreen
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import java.util.UUID

private const val PATH_NEW = "/new"
private const val PATH_DESK = "/desk"

// Older shortcut XML shipped with the short key; accept both spellings.
private const val LEGACY_EXTRA_ACTION = "EXTRA_ACTION"

private const val ADDRESS_ERROR =
    "Enter an HTTPS server address without a path, login or query."
private const val FORGET_ERROR =
    "Couldn’t clear this sign-in. Close any windows using this server and try again."

private val RaidenLightColors = lightColorScheme(
    primary = Color(0xFF1B1B1A),
    onPrimary = Color(0xFFFBFBFA),
    primaryContainer = Color(0xFFF2F2F0),
    onPrimaryContainer = Color(0xFF1B1B1A),
    secondary = Color(0xFF62615D),
    onSecondary = Color(0xFFFBFBFA),
    secondaryContainer = Color(0xFFF2F2F0),
    onSecondaryContainer = Color(0xFF1B1B1A),
    background = Color(0xFFFBFBFA),
    onBackground = Color(0xFF1B1B1A),
    surface = Color(0xFFFBFBFA),
    onSurface = Color(0xFF1B1B1A),
    surfaceVariant = Color(0xFFF2F2F0),
    onSurfaceVariant = Color(0xFF62615D),
    outline = Color(0xFFC6C6C2),
    outlineVariant = Color(0xFFE6E6E3),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFFFFFFF),
    surfaceContainer = Color(0xFFFFFFFF),
    surfaceContainerHigh = Color(0xFFFFFFFF),
    surfaceContainerHighest = Color(0xFFF2F2F0),
    error = Color(0xFFBA3529),
    onError = Color(0xFFFFFFFF),
)

private val RaidenDarkColors = darkColorScheme(
    primary = Color(0xFFECEBE8),
    onPrimary = Color(0xFF161615),
    primaryContainer = Color(0xFF242423),
    onPrimaryContainer = Color(0xFFECEBE8),
    secondary = Color(0xFFA3A29D),
    onSecondary = Color(0xFF161615),
    secondaryContainer = Color(0xFF242423),
    onSecondaryContainer = Color(0xFFECEBE8),
    background = Color(0xFF161615),
    onBackground = Color(0xFFECEBE8),
    surface = Color(0xFF161615),
    onSurface = Color(0xFFECEBE8),
    surfaceVariant = Color(0xFF242423),
    onSurfaceVariant = Color(0xFFA3A29D),
    outline = Color(0xFF4A4A47),
    outlineVariant = Color(0xFF2E2E2C),
    surfaceContainerLowest = Color(0xFF121211),
    surfaceContainerLow = Color(0xFF181817),
    surfaceContainer = Color(0xFF1D1D1C),
    surfaceContainerHigh = Color(0xFF1D1D1C),
    surfaceContainerHighest = Color(0xFF242423),
    error = Color(0xFFF07266),
    onError = Color(0xFF1C0F09),
)

@Composable
fun RaidenApp(
    profileManager: ProfileManager,
    serverStore: ServerStore,
    launchIntent: Intent?,
    onIntentConsumed: () -> Unit,
    onOpenInSplitWindow: (Server) -> Unit,
    onKeepScreenOnChanged: (Boolean) -> Unit,
    onThemeChanged: (Boolean) -> Unit,
) {
    val saved by serverStore.saved.collectAsState()
    var selectedServerId by rememberSaveable { mutableStateOf<String?>(null) }
    var workspacePath by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingPath by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingShare by remember { mutableStateOf<PendingShare?>(null) }
    var workspaceInstance by rememberSaveable { mutableIntStateOf(0) }
    var workspaceDark by remember { mutableStateOf<Boolean?>(null) }

    val openWorkspace: (Server, String?) -> Unit = { server, path ->
        serverStore.setLastUsed(server.id)
        workspaceDark = null
        workspacePath = path
        selectedServerId = server.id.toString()
        workspaceInstance += 1
    }

    val openOrQueue: (String) -> Unit = { path ->
        val target = serverStore.lastUsedId()?.let { serverStore.findById(it) }
            ?: serverStore.saved.value.firstOrNull()
        if (target != null) {
            pendingPath = null
            openWorkspace(target, path)
        } else {
            pendingPath = path
            selectedServerId = null
            workspacePath = null
        }
    }

    LaunchedEffect(launchIntent) {
        val intent = launchIntent ?: return@LaunchedEffect
        val action = intent.launchAction()
        val share = ShareIntake.fromIntent(intent)
        if (share != null) pendingShare = share
        val requestedServer = intent.getStringExtra(MainActivity.EXTRA_SERVER_ID)
            ?.let { raw -> runCatching { UUID.fromString(raw) }.getOrNull() }
            ?.let { serverStore.findById(it) }
        if (requestedServer != null) {
            val path = when (action) {
                MainActivity.ACTION_NEW -> PATH_NEW
                MainActivity.ACTION_DESK -> PATH_DESK
                else -> null
            }
            pendingPath = null
            openWorkspace(requestedServer, path)
        } else {
            when (action) {
                MainActivity.ACTION_SERVERS -> {
                    pendingPath = null
                    selectedServerId = null
                    workspacePath = null
                }
                MainActivity.ACTION_NEW -> openOrQueue(PATH_NEW)
                MainActivity.ACTION_DESK -> openOrQueue(PATH_DESK)
                else -> if (share != null) openOrQueue(pendingPath ?: PATH_NEW)
            }
        }
        onIntentConsumed()
    }

    val selectedServer = selectedServerId?.let { id -> saved.firstOrNull { it.id.toString() == id } }
    val systemDark = isSystemInDarkTheme()
    val darkTheme = if (selectedServer != null) workspaceDark ?: systemDark else systemDark

    LaunchedEffect(darkTheme) { onThemeChanged(darkTheme) }

    MaterialTheme(colorScheme = if (darkTheme) RaidenDarkColors else RaidenLightColors) {
        if (selectedServer != null) {
            key(selectedServer.id, workspaceInstance) {
                WorkspaceScreen(
                    server = selectedServer,
                    initialPath = workspacePath,
                    pendingShare = pendingShare,
                    onShareConsumed = { pendingShare = null },
                    onBackToServers = {
                        selectedServerId = null
                        workspacePath = null
                        workspaceDark = null
                    },
                    onOpenInSplitWindow = { server ->
                        serverStore.setLastUsed(server.id)
                        onOpenInSplitWindow(server)
                    },
                    onKeepScreenOnChanged = onKeepScreenOnChanged,
                    onThemeChanged = { isDark -> workspaceDark = isDark },
                    profileManager = profileManager,
                )
            }
        } else {
            ServerPicker(
                servers = saved,
                onConnect = { server ->
                    val remembered = serverStore.remember(server)
                    val path = pendingPath ?: if (pendingShare != null) PATH_NEW else null
                    pendingPath = null
                    openWorkspace(remembered, path)
                },
                onOpen = { server ->
                    val path = pendingPath ?: if (pendingShare != null) PATH_NEW else null
                    pendingPath = null
                    openWorkspace(server, path)
                },
                onOpenInSplitWindow = { server ->
                    serverStore.setLastUsed(server.id)
                    onOpenInSplitWindow(server)
                },
                onForget = { server -> serverStore.forget(server) },
            )
        }
    }
}

private fun Intent.launchAction(): String? =
    getStringExtra(MainActivity.EXTRA_ACTION) ?: getStringExtra(LEGACY_EXTRA_ACTION)

@Composable
private fun ServerPicker(
    servers: List<Server>,
    onConnect: (Server) -> Unit,
    onOpen: (Server) -> Unit,
    onOpenInSplitWindow: (Server) -> Unit,
    onForget: suspend (Server) -> Result<Unit>,
) {
    var address by rememberSaveable { mutableStateOf("") }
    var addressError by remember { mutableStateOf<String?>(null) }
    var removal by remember { mutableStateOf<Server?>(null) }
    var removing by remember { mutableStateOf(false) }
    var removalError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current

    fun connect() {
        val parsed = Server.parse(address)
        if (parsed == null) {
            addressError = ADDRESS_ERROR
            return
        }
        focusManager.clearFocus()
        address = ""
        addressError = null
        onConnect(parsed)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState()),
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 480.dp)
                    .fillMaxWidth()
                    .align(Alignment.CenterHorizontally)
                    .padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Image(
                        painter = painterResource(R.drawable.raiden_icon),
                        contentDescription = null,
                        modifier = Modifier
                            .size(64.dp)
                            .clip(RoundedCornerShape(15.dp)),
                    )
                    Text(
                        text = "Raiden",
                        style = MaterialTheme.typography.headlineLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "Choose a server. Each one keeps its own Cloudflare sign-in.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                if (servers.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            text = "Saved servers",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        servers.forEach { server ->
                            key(server.id) {
                                SavedServerRow(
                                    server = server,
                                    enabled = !removing,
                                    onOpen = { onOpen(server) },
                                    onOpenInSplitWindow = { onOpenInSplitWindow(server) },
                                    onForget = {
                                        removalError = null
                                        removal = server
                                    },
                                )
                            }
                        }
                        removalError?.let { message ->
                            Text(
                                text = message,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.error,
                            )
                        }
                    }
                }

                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        text = "Server address",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    OutlinedTextField(
                        value = address,
                        onValueChange = { value ->
                            address = value
                            if (addressError != null) addressError = null
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !removing,
                        placeholder = { Text("raiden.example.com") },
                        singleLine = true,
                        isError = addressError != null,
                        shape = RoundedCornerShape(14.dp),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Uri,
                            capitalization = KeyboardCapitalization.None,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Go,
                        ),
                        keyboardActions = KeyboardActions(onGo = { connect() }),
                    )
                    addressError?.let { message ->
                        Text(
                            text = message,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    Button(
                        onClick = { connect() },
                        enabled = address.isNotEmpty() && !removing,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 50.dp),
                        shape = RoundedCornerShape(14.dp),
                    ) {
                        Text(
                            text = "Connect",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        if (removing) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .background(MaterialTheme.colorScheme.background.copy(alpha = 0.4f))
                    .pointerInput(Unit) {
                        awaitPointerEventScope {
                            while (true) {
                                awaitPointerEvent().changes.forEach { it.consume() }
                            }
                        }
                    },
            )
        }
    }

    removal?.let { server ->
        AlertDialog(
            onDismissRequest = { removal = null },
            title = { Text("Forget server?") },
            text = {
                Text(
                    "This removes the address, sign-in and local website data from this device. " +
                        "Conversations on the server stay intact.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        removal = null
                        removalError = null
                        removing = true
                        scope.launch {
                            val result = onForget(server)
                            removing = false
                            if (result.isFailure) removalError = FORGET_ERROR
                        }
                    },
                    colors = ButtonDefaults.textButtonColors(
                        contentColor = MaterialTheme.colorScheme.error,
                    ),
                ) {
                    Text("Forget ${server.name}")
                }
            },
            dismissButton = {
                TextButton(onClick = { removal = null }) {
                    Text("Cancel")
                }
            },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SavedServerRow(
    server: Server,
    enabled: Boolean,
    onOpen: () -> Unit,
    onOpenInSplitWindow: () -> Unit,
    onForget: () -> Unit,
) {
    val context = LocalContext.current
    var menuExpanded by remember { mutableStateOf(false) }

    Box(modifier = Modifier.fillMaxWidth()) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 54.dp)
                    .combinedClickable(
                        enabled = enabled,
                        onClick = onOpen,
                        onLongClick = { menuExpanded = true },
                    ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Dns,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(start = 14.dp),
                )
                Spacer(Modifier.width(12.dp))
                Text(
                    text = server.name,
                    modifier = Modifier
                        .weight(1f)
                        .padding(vertical = 16.dp),
                    style = MaterialTheme.typography.bodyLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Icon(
                    imageVector = Icons.Rounded.ChevronRight,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(end = 6.dp),
                )
                VerticalDivider(
                    modifier = Modifier
                        .padding(horizontal = 4.dp)
                        .height(22.dp),
                    color = MaterialTheme.colorScheme.outlineVariant,
                )
                Box(contentAlignment = Alignment.Center) {
                    IconButton(
                        onClick = { menuExpanded = true },
                        enabled = enabled,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.MoreVert,
                            contentDescription = "Server actions for ${server.name}",
                        )
                    }
                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = { menuExpanded = false },
                    ) {
                        DropdownMenuItem(
                            text = { Text("Connect") },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Rounded.Login,
                                    contentDescription = null,
                                )
                            },
                            onClick = {
                                menuExpanded = false
                                onOpen()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Open in split window") },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Rounded.Splitscreen,
                                    contentDescription = null,
                                )
                            },
                            onClick = {
                                menuExpanded = false
                                onOpenInSplitWindow()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Copy address") },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Rounded.ContentCopy,
                                    contentDescription = null,
                                )
                            },
                            onClick = {
                                menuExpanded = false
                                val clipboard = context.getSystemService(ClipboardManager::class.java)
                                clipboard?.setPrimaryClip(
                                    ClipData.newPlainText("Server address", server.origin.toString()),
                                )
                            },
                        )
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = "Forget server",
                                    color = MaterialTheme.colorScheme.error,
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Rounded.Delete,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.error,
                                )
                            },
                            onClick = {
                                menuExpanded = false
                                onForget()
                            },
                        )
                    }
                }
            }
        }
    }
}
