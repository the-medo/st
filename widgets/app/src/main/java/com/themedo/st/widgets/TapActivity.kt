package com.themedo.st.widgets

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import java.net.URI

object WebLinks {
    fun open(c: Context, conn: Connection, path: String) {
        val route = Uri.parse(path)
        require(route.scheme == null && route.authority == null && Kind.values().any { it.page == route.path })
        val target = Uri.parse(conn.web + path)
        val link = Intent(Intent.ACTION_VIEW, target).addCategory(Intent.CATEGORY_BROWSABLE)
        // Android can otherwise send an unverified private HTTPS domain to a plain tab.
        // Match the Chrome-installed WebAPK by its actual declared scope, including the port.
        val apps = c.packageManager.queryIntentActivities(link, PackageManager.MATCH_ALL)
        val match = apps.mapNotNull { it.activityInfo?.packageName }.distinct().filter { it.startsWith("org.chromium.webapk.") }
            .mapNotNull { pkg ->
                val installedBy = c.packageManager.getInstallSourceInfo(pkg).installingPackageName
                if (installedBy !in setOf("com.android.chrome", "com.android.vending")) return@mapNotNull null
                val meta = c.packageManager.getApplicationInfo(pkg, PackageManager.GET_META_DATA).metaData
                val scope = meta?.getString("org.chromium.webapk.shell_apk.scope") ?: return@mapNotNull null
                val from = runCatching { URI(scope) }.getOrNull() ?: return@mapNotNull null
                val url = URI(target.toString())
                val same = from.scheme == url.scheme && from.host.equals(url.host, true) &&
                    (if (from.port == -1) 443 else from.port) == (if (url.port == -1) 443 else url.port)
                if (same && url.path.startsWith(from.path)) pkg to from.path.length else null
            }.maxByOrNull { it.second }?.first
        if (match != null) link.setPackage(match)
        else if (apps.any { it.activityInfo?.packageName == "com.android.chrome" }) link.setPackage("com.android.chrome")
        try { c.startActivity(link) }
        catch (_: android.content.ActivityNotFoundException) {
            runCatching { c.startActivity(link.setPackage(null)) }.onFailure {
                Toast.makeText(c, "Install a browser to open S.T.", Toast.LENGTH_LONG).show()
            }
        }
    }
}

class TapActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        try {
            val kind = Kind.valueOf(intent.getStringExtra("kind") ?: return)
            val conn = Connection.current(this) ?: return
            if (conn.api != intent.data?.getQueryParameter("origin")) return
            when (intent.action) {
                "page" -> WebLinks.open(this, conn, kind.page)
                "add" -> WebLinks.open(this, conn, kind.page + "?new=1")
                "refresh" -> Updates.refresh(this, kind)
                "item" -> {
                    val task = intent.getStringExtra("task")
                    val version = intent.getStringExtra("version")
                    if (kind == Kind.TASKS && !task.isNullOrEmpty() && !version.isNullOrEmpty())
                        Updates.complete(this, conn, task, version)
                    else intent.getStringExtra("path")?.takeIf { Uri.parse(it).path == kind.page }
                        ?.let { WebLinks.open(this, conn, it) }
                }
            }
        } finally { finish() }
    }
}
