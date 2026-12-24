package dev.raiden.client

import android.app.Instrumentation
import android.content.Context
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewFeature
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProfileIsolationTest {
    @Test
    fun testProfilesIsolateCookiesAndClearOnlySelectedProfile() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        assertTrue(
            "This device's WebView must support multi-profile",
            WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE),
        )

        val context = instrumentation.targetContext
        val prefsName = "profile_isolation_${UUID.randomUUID()}"
        val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        val profileManager = AndroidProfileManager(prefs)
        assertTrue(profileManager.isMultiProfileSupported())

        val suffix = UUID.randomUUID().toString()
        val profileA = "testa_$suffix"
        val profileB = "testb_$suffix"
        val origin = "https://a.example.com"

        var webViewA: WebView? = null
        var webViewB: WebView? = null
        var clearedA = false

        try {
            val viewA = onMain {
                WebView(context).also { webViewA = it }
            }
            val viewB = onMain {
                WebView(context).also { webViewB = it }
            }
            assertTrue("Profile A must attach", onMain { profileManager.attachProfile(viewA, profileA) })
            assertTrue("Profile B must attach", onMain { profileManager.attachProfile(viewB, profileB) })

            val cookieA = requireNotNull(ProfileStore.getInstance().getProfile(profileA)).cookieManager
            val cookieB = requireNotNull(ProfileStore.getInstance().getProfile(profileB)).cookieManager

            setCookie(instrumentation, cookieA, origin, "raiden_test=alpha; Path=/")
            setCookie(instrumentation, cookieB, origin, "raiden_test=beta; Path=/")
            onMain {
                cookieA.flush()
                cookieB.flush()
            }

            val readA = readCookie(cookieA, origin)
            val readB = readCookie(cookieB, origin)
            assertTrue("Profile A should see alpha, got $readA", readA?.contains("raiden_test=alpha") == true)
            assertFalse("Profile A must not see beta, got $readA", readA?.contains("beta") == true)
            assertTrue("Profile B should see beta, got $readB", readB?.contains("raiden_test=beta") == true)
            assertFalse("Profile B must not see alpha, got $readB", readB?.contains("alpha") == true)

            onMain { viewA.destroy() }
            webViewA = null

            val result = runBlocking { profileManager.clearAndTombstone(profileA) }
            assertTrue("clearAndTombstone should succeed, got $result", result.isSuccess)
            clearedA = true

            val remainingA = ProfileStore.getInstance().getProfile(profileA)?.let { profile ->
                readCookie(profile.cookieManager, origin)
            }
            assertTrue(
                "Profile A cookie should be cleared, got $remainingA",
                remainingA.isNullOrEmpty(),
            )
            assertEquals("raiden_test=beta", readCookie(cookieB, origin))
        } finally {
            webViewA?.let { view -> runCatching { onMain { view.destroy() } } }
            webViewB?.let { view -> runCatching { onMain { view.destroy() } } }
            if (!clearedA) {
                runCatching { runBlocking { profileManager.clearAndTombstone(profileA) } }
            }
            runCatching { runBlocking { profileManager.clearAndTombstone(profileB) } }
            prefs.edit().clear().commit()
            context.deleteSharedPreferences(prefsName)
        }
    }

    private fun setCookie(
        instrumentation: Instrumentation,
        cookieManager: CookieManager,
        url: String,
        value: String,
    ) {
        val latch = CountDownLatch(1)
        instrumentation.runOnMainSync {
            cookieManager.setCookie(url, value, ValueCallback<Boolean> { _ -> latch.countDown() })
        }
        assertTrue("Timed out setting cookie $value", latch.await(10, TimeUnit.SECONDS))
    }

    private fun readCookie(cookieManager: CookieManager, url: String): String? =
        onMain { cookieManager.getCookie(url) }

    private fun <T> onMain(block: () -> T): T {
        if (Looper.myLooper() == Looper.getMainLooper()) return block()
        val result = AtomicReference<T>()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { result.set(block()) }
        return result.get()
    }
}
