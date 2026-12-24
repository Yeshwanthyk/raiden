package dev.raiden.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerTest {
    @Test
    fun testCanonicalOrigins() {
        for (address in listOf(
            " raiden.example.com ",
            "HTTPS://RAIDEN.EXAMPLE.COM:443/",
            "raiden.example.com/",
        )) {
            val server = requireServer(address)
            assertEquals("https://raiden.example.com", server.origin.toString())
            assertEquals("raiden.example.com", server.name)
        }
        assertEquals("raiden.example.com:8443", requireServer("raiden.example.com:8443").name)
        assertNotNull(
            "Debug loopback should be allowed when requested",
            Server.parse("http://127.0.0.1:5173", allowDebugLoopback = true),
        )
        assertNull(
            "Loopback must be rejected outside debug",
            Server.parse("http://127.0.0.1:5173", allowDebugLoopback = false),
        )
        assertNull(
            "Plain HTTP must stay rejected even with debug loopback",
            Server.parse("http://example.com", allowDebugLoopback = true),
        )
    }

    @Test
    fun testRejectsUnsafeOrAmbiguousAddresses() {
        for (address in listOf(
            "",
            " ",
            "https://",
            "//host",
            "a b",
            "https://me:pw@host",
            "a@host",
            "http://example.com",
            "file:///tmp",
            "javascript:alert(1)",
            "host:0",
            "host:65536",
            "host:",
            "host:abc",
            "host/#fragment",
            "host?key=token",
            "host/path",
            "host%2fpath",
            "host\\other",
            "https://.",
            "https://.example.com",
            "https://example..com",
        )) {
            assertNull(address, Server.parse(address))
        }
    }

    @Test
    fun testServerBarStaysOnHomeAndExternalLoginOnly() {
        val server = requireServer("raiden.example.com")
        val origin = "https://raiden.example.com"
        assertFalse(server.hasWorkspaceNavigation(null))
        assertFalse(server.hasWorkspaceNavigation(origin))
        assertFalse(server.hasWorkspaceNavigation("https://login.example.com/s/login"))
        assertFalse(server.hasWorkspaceNavigation("https://raiden.example.com:8443/desk"))
        for (path in listOf(
            "s/beacon",
            "desk",
            "automations",
            "settings",
            "new",
            "b/new",
            "b/example",
        )) {
            assertTrue("$origin/$path", server.hasWorkspaceNavigation("$origin/$path"))
        }
    }

    @Test
    fun testLoginAndPreviewErrorsStayWithTheirPage() {
        val server = requireServer("raiden.example.com")
        val chat = "https://raiden.example.com/s/example"
        assertTrue(server.pageError(chat, 503)?.contains("503") == true)
        for (code in listOf(200, 302, 401, 403, 404, 429)) {
            assertNull("HTTP $code", server.pageError(chat, code))
        }
        for (address in listOf(
            "https://team.cloudflareaccess.com/cdn-cgi/access/login",
            "https://raiden.example.com/cdn-cgi/access/callback",
            "https://preview.raiden.example.com",
            "https://raiden.example.com:8443",
            "http://raiden.example.com",
        )) {
            assertNull(address, server.pageError(address, 502))
        }
    }

    private fun requireServer(address: String): Server {
        val server = Server.parse(address, allowDebugLoopback = false)
        assertNotNull("Expected $address to parse", server)
        return server!!
    }
}
