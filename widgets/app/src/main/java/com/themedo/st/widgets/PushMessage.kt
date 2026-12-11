package com.themedo.st.widgets

import java.net.URI

data class PushMessage(val title: String, val body: String, val tag: String, val path: String, val event: String) {
    companion object {
        fun lampRefresh(data: Map<String, String>, installation: String?, now: Long = System.currentTimeMillis()): String? {
            if (data["kind"] != "lamp-refresh" || installation.isNullOrEmpty() || data["installation"] != installation) return null
            val expires = data["expires"]?.toLongOrNull() ?: return null
            if (expires <= now || expires > now + 31 * 60_000) return null
            return data["event"]?.takeIf { it.length in 1..100 }
        }

        fun parse(data: Map<String, String>, installation: String?, now: Long = System.currentTimeMillis()): PushMessage? {
            if (installation.isNullOrEmpty() || data["installation"] != installation) return null
            val expires = data["expires"]?.toLongOrNull() ?: return null
            if (expires <= now || expires > now + 120_000) return null
            val event = data["event"]?.takeIf { it.length in 1..100 } ?: return null
            val path = data["url"] ?: return null
            val uri = runCatching { URI(path) }.getOrNull() ?: return null
            if (uri.scheme != null || uri.rawAuthority != null || uri.rawPath != "/agents" || uri.rawFragment != null) return null
            return PushMessage(data["title"].orEmpty().take(160).ifEmpty { "S.T. Agents" },
                data["body"].orEmpty().take(500), data["tag"].orEmpty().take(200), path, event)
        }
    }
}
