package dev.raiden.client

import android.app.Application
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.view.WindowCompat

class RaidenApplication : Application() {
    lateinit var profileManager: AndroidProfileManager
        private set
    lateinit var serverStore: ServerStore
        private set

    override fun onCreate() {
        super.onCreate()
        profileManager = AndroidProfileManager(
            getSharedPreferences("raiden_profiles", MODE_PRIVATE),
        )
        serverStore = ServerStore(
            getSharedPreferences("raiden_servers", MODE_PRIVATE),
            profileManager,
        )
        // Reap profiles tombstoned by earlier "Forget server" calls before any WebView starts.
        serverStore.reapTombstonesOnColdStart()
    }
}

class MainActivity : ComponentActivity() {
    companion object {
        const val EXTRA_ACTION = "dev.raiden.client.EXTRA_ACTION"
        const val EXTRA_SERVER_ID = "dev.raiden.client.EXTRA_SERVER_ID"
        const val ACTION_NEW = "new"
        const val ACTION_DESK = "desk"
        const val ACTION_SERVERS = "servers"

        private val LIGHT_BACKGROUND = 0xFFFBFBFA.toInt()
        private val DARK_BACKGROUND = 0xFF161615.toInt()
    }

    private var launchIntent by mutableStateOf<Intent?>(null)
    private var keepScreenOnRequested = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        applyTheme(isSystemDark())
        launchIntent = intent
        val app = application as RaidenApplication
        setContent {
            RaidenApp(
                profileManager = app.profileManager,
                serverStore = app.serverStore,
                launchIntent = launchIntent,
                onIntentConsumed = {
                    launchIntent = null
                    setIntent(Intent(Intent.ACTION_MAIN))
                },
                onOpenInSplitWindow = ::openInSplitWindow,
                onKeepScreenOnChanged = ::setKeepScreenOn,
                onThemeChanged = ::applyTheme,
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        launchIntent = intent
    }

    override fun onResume() {
        super.onResume()
        applyKeepScreenOnFlag(keepScreenOnRequested)
    }

    override fun onPause() {
        super.onPause()
        applyKeepScreenOnFlag(false)
    }

    fun openInSplitWindow(server: Server) {
        val intent = Intent(this, MainActivity::class.java).apply {
            putExtra(EXTRA_SERVER_ID, server.id.toString())
            addFlags(
                Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT or
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_MULTIPLE_TASK,
            )
        }
        startActivity(intent)
    }

    private fun setKeepScreenOn(enabled: Boolean) {
        keepScreenOnRequested = enabled
        applyKeepScreenOnFlag(enabled)
    }

    private fun applyKeepScreenOnFlag(enabled: Boolean) {
        val attributes = window.attributes
        val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        val hasFlag = attributes.flags and flag != 0
        if (hasFlag == enabled) return
        attributes.flags = if (enabled) {
            attributes.flags or flag
        } else {
            attributes.flags and flag.inv()
        }
        window.attributes = attributes
    }

    private fun applyTheme(isDark: Boolean) {
        val background = if (isDark) DARK_BACKGROUND else LIGHT_BACKGROUND
        window.setBackgroundDrawable(ColorDrawable(background))
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !isDark
            isAppearanceLightNavigationBars = !isDark
        }
    }

    private fun isSystemDark(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
}
