package dev.raiden.client

import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.net.URI
import java.util.UUID

data class Server(
    val id: UUID,
    val origin: URI,
    val name: String,
) {
    val profileName: String
        get() = id.toString().replace("-", "")

    fun hasWorkspaceNavigation(urlString: String?): Boolean {
        val url = parseUrl(urlString) ?: return false
        if (!matchesOrigin(url)) return false
        val path = url.path ?: return false
        return path in WORKSPACE_PATHS || path.startsWith("/s/") || path.startsWith("/b/")
    }

    fun pageError(urlString: String?, status: Int): String? {
        if (status !in 500..599) return null
        val url = parseUrl(urlString) ?: return null
        if (!matchesOrigin(url)) return null
        val path = url.path ?: ""
        if (path.startsWith("/cdn-cgi/")) return null
        return "Server error (HTTP $status). Try again in a moment."
    }

    private fun parseUrl(urlString: String?): URI? =
        urlString?.let { runCatching { URI(it) }.getOrNull() }

    private fun matchesOrigin(url: URI): Boolean {
        val scheme = url.scheme?.lowercase() ?: return false
        val host = url.host?.lowercase() ?: return false
        if (scheme != origin.scheme || host != origin.host) return false
        return normalizedPort(scheme, url.port) == normalizedPort(origin.scheme, origin.port)
    }

    companion object {
        private val WORKSPACE_PATHS = setOf("/desk", "/automations", "/settings", "/new", "/b/new")

        private fun normalizedPort(scheme: String?, port: Int): Int {
            val lower = scheme?.lowercase() ?: return port
            return when {
                lower == "https" && (port == -1 || port == 443) -> 443
                lower == "http" && (port == -1 || port == 80) -> 80
                else -> port
            }
        }

        private fun authorityPort(rawAuthority: String): Int? {
            val portText: String? = if (rawAuthority.startsWith("[")) {
                val closing = rawAuthority.indexOf(']')
                if (closing == -1) return null
                val rest = rawAuthority.substring(closing + 1)
                when {
                    rest.isEmpty() -> null
                    rest.startsWith(":") -> rest.substring(1)
                    else -> return null
                }
            } else {
                val colon = rawAuthority.indexOf(':')
                if (colon == -1) {
                    null
                } else {
                    if (rawAuthority.indexOf(':', colon + 1) != -1) return null
                    rawAuthority.substring(colon + 1)
                }
            }
            if (portText == null) return -1
            if (portText.isEmpty() || portText.any { !it.isDigit() }) return null
            val port = portText.toIntOrNull() ?: return null
            return if (port in 1..65535) port else null
        }

        fun parse(
            input: String,
            id: UUID = UUID.randomUUID(),
            allowDebugLoopback: Boolean = BuildConfig.DEBUG,
        ): Server? {
            val address = input.trim()
            val full = if (address.contains("://")) address else "https://$address"
            if (full.contains('%') || full.contains('\\') || full.any { it.isWhitespace() }) return null
            if (full.endsWith(":") || full.endsWith(":/")) return null

            val uri = runCatching { URI(full) }.getOrNull() ?: return null
            val host = uri.host?.lowercase() ?: return null
            if (host.isEmpty() || host.startsWith('.') || host.endsWith('.') || host.contains("..")) {
                return null
            }
            if (uri.userInfo != null || uri.query != null || uri.fragment != null) return null
            val path = uri.path ?: ""
            if (path.isNotEmpty() && path != "/") return null

            val rawAuthority = uri.rawAuthority ?: return null
            val port = authorityPort(rawAuthority) ?: return null
            if (uri.port != port) return null

            val scheme = uri.scheme?.lowercase() ?: return null
            val isHttps = scheme == "https"
            val isDebugLoopback = allowDebugLoopback && scheme == "http" && host == "127.0.0.1"
            if (!isHttps && !isDebugLoopback) return null

            val effectivePort = if (isHttps && port == 443) -1 else port
            val origin = runCatching {
                URI(scheme, null, host, effectivePort, "", null, null)
            }.getOrNull() ?: return null
            val name = if (effectivePort == -1) host else "$host:$effectivePort"
            return Server(id = id, origin = origin, name = name)
        }
    }
}

class ServerStore(
    private val prefs: SharedPreferences,
    private val profileManager: ProfileManager,
) {
    private val _saved = MutableStateFlow(load())
    val saved: StateFlow<List<Server>> = _saved.asStateFlow()

    fun remember(server: Server): Server {
        val current = _saved.value
        current.firstOrNull { it.origin == server.origin }?.let { return it }
        val updated = (current + server).sortedBy { it.name }
        _saved.value = updated
        persist(updated)
        return server
    }

    fun findById(id: UUID): Server? = _saved.value.firstOrNull { it.id == id }

    fun lastUsedId(): UUID? =
        prefs.getString(KEY_LAST_USED, null)?.let { stored ->
            runCatching { UUID.fromString(stored) }.getOrNull()
        }

    fun setLastUsed(id: UUID) {
        prefs.edit().putString(KEY_LAST_USED, id.toString()).apply()
    }

    suspend fun forget(server: Server): Result<Unit> {
        val cleared = profileManager.clearAndTombstone(server.profileName)
        if (cleared.isFailure) return cleared
        val remaining = _saved.value.filterNot { it.id == server.id }
        _saved.value = remaining
        val editor = prefs.edit().putString(KEY_SERVERS, encode(remaining))
        if (lastUsedId() == server.id) editor.remove(KEY_LAST_USED)
        editor.apply()
        return Result.success(Unit)
    }

    fun reapTombstonesOnColdStart() {
        profileManager.reapTombstones(_saved.value.map { it.profileName }.toSet())
    }

    private fun load(): List<Server> {
        val raw = prefs.getString(KEY_SERVERS, null) ?: return emptyList()
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return emptyList()
        val loaded = mutableListOf<Server>()
        val keys = json.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val id = runCatching { UUID.fromString(key) }.getOrNull() ?: continue
            val address = json.opt(key) as? String ?: continue
            val server = Server.parse(address, id = id) ?: continue
            if (loaded.any { it.id == id || it.origin == server.origin }) continue
            loaded.add(server)
        }
        return loaded.sortedBy { it.name }
    }

    private fun persist(servers: List<Server>) {
        prefs.edit().putString(KEY_SERVERS, encode(servers)).apply()
    }

    private fun encode(servers: List<Server>): String {
        val json = JSONObject()
        for (server in servers) json.put(server.id.toString(), server.origin.toString())
        return json.toString()
    }

    private companion object {
        const val KEY_SERVERS = "servers"
        const val KEY_LAST_USED = "last_used_server"
    }
}
