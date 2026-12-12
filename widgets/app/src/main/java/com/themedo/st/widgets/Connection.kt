package com.themedo.st.widgets

import android.content.Context
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import javax.net.ssl.HttpsURLConnection

fun origin(raw: String): String {
    val parsed = URI(raw.trim())
    require(parsed.scheme == "https" && !parsed.host.isNullOrEmpty() &&
        parsed.userInfo == null && parsed.rawQuery == null && parsed.rawFragment == null &&
        parsed.rawPath in listOf("", "/")) { "Enter an HTTPS origin" }
    return "https://${parsed.rawAuthority}"
}

data class Connection(val api: String, val web: String) {
    companion object {
        fun current(context: Context): Connection? {
            val prefs = preferences(context)
            val api = prefs.getString("api", null) ?: return null
            return Connection(api, prefs.getString("web", null) ?: return null)
        }
    }

    internal fun open(path: String, accept: String): HttpsURLConnection {
        require(path.startsWith("/") && !path.startsWith("//"))
        return (URI(api + path).toURL().openConnection() as HttpsURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 8000
            readTimeout = 22000
            setRequestProperty("Accept", accept)
            setRequestProperty("X-ST-Widget", "1")
        }
    }

    fun request(path: String, body: JSONObject? = null, token: String? = null, readTimeoutMs: Int? = null): JSONObject {
        val http = open(path, "application/json")
        try {
            if (readTimeoutMs != null) http.readTimeout = readTimeoutMs
            if (token != null) http.setRequestProperty("X-SM-Token", token)
            if (body != null) {
                if (path.startsWith(BOOKS)) http.setRequestProperty("X-ST-Books", "1")
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                if (path == "/api/device-dashboard") http.setRequestProperty("X-ST-Device-Control", "1")
                http.requestMethod = "POST"
                http.doOutput = true
                http.setRequestProperty("Content-Type", "application/json")
                http.setFixedLengthStreamingMode(bytes.size)
                http.outputStream.use { it.write(bytes) }
            }
            if (http.responseCode !in 200..299) throw HttpFailure(http.responseCode)
            return http.inputStream.bufferedReader().use { reader ->
                val result = StringBuilder()
                val buffer = CharArray(8192)
                while (true) {
                    val count = reader.read(buffer)
                    if (count < 0) break
                    if (result.length + count > 8 * 1024 * 1024) throw IOException("Response too large")
                    result.append(buffer, 0, count)
                }
                JSONObject(result.toString())
            }
        } finally {
            http.disconnect()
        }
    }

    fun voice(action: String, id: String, text: String? = null): JSONObject {
        val token = request("/api/assistant/session").getString("token")
        return request("/api/assistant", JSONObject().put("action", "phone_$action")
            .put("id", id).put("text", text), token)
    }
}

class HttpFailure(val status: Int) : IOException("S.T. returned HTTP $status")
fun preferences(context: Context) = context.getSharedPreferences("widgets", Context.MODE_PRIVATE)
