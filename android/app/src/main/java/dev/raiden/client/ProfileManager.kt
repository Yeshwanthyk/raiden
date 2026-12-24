package dev.raiden.client

import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.webkit.Profile
import androidx.webkit.ProfileStore
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.util.concurrent.Executor
import kotlin.coroutines.resume

interface ProfileManager {
    fun isMultiProfileSupported(): Boolean
    fun attachProfile(webView: WebView, profileName: String): Boolean
    suspend fun clearAndTombstone(profileName: String): Result<Unit>
    fun reapTombstones(activeProfileNames: Set<String>)
}

class AndroidProfileManager(private val prefs: SharedPreferences) : ProfileManager {
    override fun isMultiProfileSupported(): Boolean =
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    override fun attachProfile(webView: WebView, profileName: String): Boolean {
        if (!isMultiProfileSupported()) return false
        return runCatching {
            WebViewCompat.setProfile(webView, profileName)
        }.isSuccess
    }

    override suspend fun clearAndTombstone(profileName: String): Result<Unit> =
        withContext(Dispatchers.Main) {
            try {
                if (isMultiProfileSupported()) {
                    val profile = ProfileStore.getInstance().getProfile(profileName)
                    if (profile != null) {
                        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                            deleteBrowsingData(profile.webStorage)
                        } else {
                            suspendCancellableCoroutine { continuation ->
                                profile.cookieManager.removeAllCookies {
                                    profile.cookieManager.flush()
                                    if (continuation.isActive) continuation.resume(Unit)
                                }
                            }
                            profile.webStorage.deleteAllData()
                        }
                    }
                }
                val tombstones = prefs.getStringSet(KEY_TOMBSTONES, emptySet())
                    .orEmpty()
                    .toMutableSet()
                tombstones.add(profileName)
                prefs.edit().putStringSet(KEY_TOMBSTONES, tombstones).apply()
                Result.success(Unit)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    override fun reapTombstones(activeProfileNames: Set<String>) {
        if (!isMultiProfileSupported()) return
        if (Looper.myLooper() == Looper.getMainLooper()) {
            reapTombstonesOnMain(activeProfileNames)
        } else {
            Handler(Looper.getMainLooper()).post { reapTombstonesOnMain(activeProfileNames) }
        }
    }

    private fun reapTombstonesOnMain(activeProfileNames: Set<String>) {
        val store = runCatching { ProfileStore.getInstance() }.getOrNull() ?: return
        val profiles = runCatching { store.allProfileNames }.getOrNull() ?: return
        val tombstones = prefs.getStringSet(KEY_TOMBSTONES, emptySet())
            .orEmpty()
            .toMutableSet()
        val initialTombstones = tombstones.toSet()
        val profileSet = profiles.toSet()
        tombstones.retainAll { it in profileSet }
        for (name in profiles) {
            if (name == Profile.DEFAULT_PROFILE_NAME) continue
            if (name in activeProfileNames && name !in tombstones) continue
            val deleted = runCatching { store.deleteProfile(name) }.getOrDefault(false)
            if (deleted) tombstones.remove(name)
        }
        if (tombstones != initialTombstones) {
            prefs.edit().putStringSet(KEY_TOMBSTONES, tombstones).apply()
        }
    }

    private suspend fun deleteBrowsingData(webStorage: WebStorage) {
        suspendCancellableCoroutine { continuation ->
            WebStorageCompat.deleteBrowsingData(
                webStorage,
                Executor { command -> command.run() },
            ) {
                if (continuation.isActive) continuation.resume(Unit)
            }
        }
    }

    private companion object {
        const val KEY_TOMBSTONES = "tombstone_profiles"
    }
}
