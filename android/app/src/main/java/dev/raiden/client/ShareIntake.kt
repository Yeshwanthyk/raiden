package dev.raiden.client

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream

data class PendingShare(
    val text: String? = null,
    val uris: List<Uri> = emptyList(),
)

object ShareIntake {
    private const val MAX_IMAGES = 4
    private const val MAX_IMAGE_BYTES = 2 * 1024 * 1024
    private const val MAX_TOTAL_IMAGE_BYTES = 6 * 1024 * 1024
    private const val MAX_TEXT_CHARS = 64 * 1024
    private const val POLL_TIMEOUT_MS = 4000
    private const val POLL_INTERVAL_MS = 150

    private const val COMPOSER_SELECTOR =
        "textarea[aria-label=\"Message\"], textarea[aria-label=\"First message\"]"

    fun fromIntent(intent: Intent?): PendingShare? {
        if (intent == null) return null
        val action = intent.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return null

        val body = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
            ?.toString()
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
        val text = when {
            subject != null && body != null -> if (body.contains(subject)) body else "$subject\n\n$body"
            else -> body ?: subject
        }?.take(MAX_TEXT_CHARS)

        val uris = runCatching {
            if (action == Intent.ACTION_SEND_MULTIPLE) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            } else {
                listOfNotNull(intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java))
            }
        }.getOrDefault(emptyList())
            .filterIsInstance<Uri>()
            .filter { it.scheme.equals("content", ignoreCase = true) }
            .distinct()

        if (text == null && uris.isEmpty()) return null
        return PendingShare(text = text, uris = uris)
    }

    fun buildDraftInjectionScript(text: String): String {
        val quoted = JSONObject.quote(text)
        return """
            (() => {
              const text = $quoted;
              const selector = '$COMPOSER_SELECTOR';
              const apply = (field) => {
                if (field.dataset.raidenShare === text) return true;
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
                const current = field.value || "";
                setter.call(field, current.length > 0 ? current + "\n\n" + text : text);
                field.dataset.raidenShare = text;
                field.dispatchEvent(new Event("input", { bubbles: true }));
                field.focus();
                return true;
              };
              const attempt = () => {
                const field = document.querySelector(selector);
                return field ? apply(field) : false;
              };
              if (attempt()) return true;
              const deadline = Date.now() + $POLL_TIMEOUT_MS;
              const timer = setInterval(() => {
                if (attempt() || Date.now() >= deadline) clearInterval(timer);
              }, $POLL_INTERVAL_MS);
              return false;
            })();
        """.trimIndent()
    }

    fun buildImageAttachScript(context: Context, uris: List<Uri>): String? {
        val images = ArrayList<EncodedImage>(MAX_IMAGES)
        var totalBytes = 0
        for (uri in uris.asSequence().distinct().take(MAX_IMAGES)) {
            val remaining = MAX_TOTAL_IMAGE_BYTES - totalBytes
            if (remaining <= 0) break
            val image = readImage(context, uri, minOf(MAX_IMAGE_BYTES, remaining)) ?: continue
            totalBytes += image.bytes.size
            images.add(image)
        }
        if (images.isEmpty()) return null

        val specs = images.joinToString(",\n") { image ->
            val data = Base64.encodeToString(image.bytes, Base64.NO_WRAP)
            "    { name: ${JSONObject.quote(image.name)}, type: ${JSONObject.quote(image.mime)}, data: ${JSONObject.quote(data)} }"
        }
        return """
            (() => {
              const specs = [
            $specs
              ];
              const transfer = new DataTransfer();
              for (const spec of specs) {
                const binary = atob(spec.data);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                transfer.items.add(new File([bytes], spec.name, { type: spec.type }));
              }
              const selector = '$COMPOSER_SELECTOR';
              const attach = () => {
                const form = document.querySelector("form.composer");
                const input = form ? form.querySelector('input[type="file"]') : null;
                if (input) {
                  input.files = transfer.files;
                  input.dispatchEvent(new Event("change", { bubbles: true }));
                  return true;
                }
                const field = document.querySelector(selector);
                if (field) {
                  field.focus();
                  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
                  return true;
                }
                if (form) {
                  form.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
                  return true;
                }
                return false;
              };
              if (attach()) return true;
              const deadline = Date.now() + $POLL_TIMEOUT_MS;
              const timer = setInterval(() => {
                if (attach() || Date.now() >= deadline) clearInterval(timer);
              }, $POLL_INTERVAL_MS);
              return false;
            })();
        """.trimIndent()
    }

    private fun readImage(context: Context, uri: Uri, limit: Int): EncodedImage? {
        if (!uri.scheme.equals("content", ignoreCase = true)) return null
        val resolver = context.contentResolver
        val mime = resolver.getType(uri) ?: return null
        if (!mime.startsWith("image/", ignoreCase = true)) return null
        return try {
            val bytes = resolver.openInputStream(uri)?.use { input -> readUpTo(input, limit) }
            if (bytes == null || bytes.isEmpty()) return null
            EncodedImage(name = imageName(uri, mime), mime = mime, bytes = bytes)
        } catch (_: Exception) {
            null
        }
    }

    private fun readUpTo(input: InputStream, limit: Int): ByteArray? {
        val output = ByteArrayOutputStream()
        val chunk = ByteArray(16 * 1024)
        var total = 0
        while (true) {
            val read = input.read(chunk)
            if (read == -1) break
            total += read
            if (total > limit) return null
            output.write(chunk, 0, read)
        }
        return output.toByteArray()
    }

    private fun imageName(uri: Uri, mime: String): String {
        val extension = when (mime.lowercase()) {
            "image/jpeg", "image/jpg" -> "jpg"
            "image/gif" -> "gif"
            "image/webp" -> "webp"
            "image/heic", "image/heif" -> "heic"
            else -> "png"
        }
        val segment = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
        return when {
            segment == null -> "shared-image.$extension"
            '.' in segment -> segment
            else -> "$segment.$extension"
        }
    }

    private data class EncodedImage(val name: String, val mime: String, val bytes: ByteArray)
}
