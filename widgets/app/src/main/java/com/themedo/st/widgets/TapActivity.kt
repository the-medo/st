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
        val urls = listOf(conn.web, conn.api).distinct().map { URI(it + path) }
        for (url in urls) {
            val link = browserLink(url.toString())
                .addFlags(Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER or Intent.FLAG_ACTIVITY_REQUIRE_DEFAULT or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP)
            if (launch(c, link)) return
        }

        // A private domain may have no Android link association. Find the installed
        // Chrome web app whose declared scope includes the actual destination.
        val manager = c.packageManager
        val scopes = manager.getInstalledApplications(0).mapNotNull { info ->
            val pkg = info.packageName
            if (!pkg.startsWith("org.chromium.webapk.")) return@mapNotNull null
            try {
                val installer = manager.getInstallSourceInfo(pkg).installingPackageName
                if (installer !in setOf("com.android.chrome", "com.android.vending", "com.google.android.gms")) return@mapNotNull null
                val meta = manager.getApplicationInfo(pkg, PackageManager.GET_META_DATA).metaData
                val raw = meta?.getString("org.chromium.webapk.shell_apk.scope") ?: return@mapNotNull null
                runCatching { URI(raw) }.getOrNull()?.let { pkg to it }
            } catch (_: PackageManager.NameNotFoundException) {
                null // The package may disappear between lookup and tap.
            }
        }.sortedByDescending { it.second.path?.length ?: 0 }

        for (url in urls) {
            for ((pkg, scope) in scopes) {
                if (!covers(scope, url)) continue
                val intent = browserLink(url.toString()).setPackage(pkg).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
                if (launch(c, intent)) return
            }
        }
        val link = browserLink(conn.web + path)
        if (!launch(c, link))
            Toast.makeText(c, "Install a browser to open S.T.", Toast.LENGTH_LONG).show()
    }

    private fun browserLink(url: String) = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun covers(scope: URI, url: URI): Boolean =
        scope.scheme == "https" && scope.host.equals(url.host, ignoreCase = true) &&
            (if (scope.port == -1) 443 else scope.port) == (if (url.port == -1) 443 else url.port) &&
            url.path.startsWith(scope.path)

    private fun launch(c: Context, intent: Intent): Boolean = try {
        c.startActivity(intent)
        true
    } catch (_: android.content.ActivityNotFoundException) {
        false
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
                "mobile" -> if (kind == Kind.MOBILE) {
                    if (PushNotifications.ready(this)) MobileModeWorker.enqueue(this, tapped = true)
                    else startActivity(Intent(this, NotificationsActivity::class.java))
                }
                "page" -> WebLinks.open(this, conn, if (kind == Kind.USAGE) UsageRows.page else kind.page)
                "add" -> WebLinks.open(this, conn, kind.page + if (kind == Kind.AGENTS) "?compose=1" else "?new=1")
                "refresh" -> Updates.refresh(this, kind, manual = true)
                "item" -> {
                    val hasTasks = kind == Kind.TASKS || kind == Kind.UPCOMING
                    val task = intent.getStringExtra("task")
                    val version = intent.getStringExtra("version")
                    if (hasTasks && !task.isNullOrEmpty() && !version.isNullOrEmpty())
                        Updates.complete(this, conn, task, version)
                    else if (hasTasks && intent.hasExtra("openTask")) {
                        startActivity(Intent(this, TaskDetailActivity::class.java).setData(intent.data)
                            .putExtra("id", intent.getStringExtra("openTask")).putExtra("path", intent.getStringExtra("path"))
                            .putExtra("title", intent.getStringExtra("title")))
                    } else intent.getStringExtra("path")?.takeIf {
                        val page = Uri.parse(it).path
                        page == kind.page || (kind == Kind.UPCOMING && page == Kind.AGENDA.page)
                    }
                        ?.let { WebLinks.open(this, conn, it) }
                }
            }
        } finally { finish() }
    }
}
