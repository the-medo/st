package com.themedo.st.tv

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import androidx.core.graphics.drawable.toBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** One tile in the Apps row. */
data class TvApp(
    val label: String,
    val packageName: String,
    /** 16:9 banner when the app has one, otherwise its icon. */
    val image: Bitmap?,
    val isBanner: Boolean,
    val intent: Intent,
)

/** An app the Cinema home always offers, installed or not. */
data class PinnedApp(val packageName: String, val label: String)

/** YouTube, then the streaming services, in the order the home screen shows them. */
val pinnedApps = listOf(
    PinnedApp("com.google.android.youtube.tv", "YouTube"),
    PinnedApp("com.netflix.ninja", "Netflix"),
    PinnedApp("com.wbd.stream", "HBO Max"),
    PinnedApp("com.disney.disneyplus", "Disney+"),
    PinnedApp("com.amazon.amazonvideo.livingroom", "Prime Video"),
    PinnedApp("com.apple.atve.androidtv.appletv", "Apple TV"),
)

/** Each pinned app with its installed counterpart, or null when it is missing from the TV. */
fun <T> pinnedSlots(installed: List<T>, packageName: (T) -> String): List<Pair<PinnedApp, T?>> {
    val byPackage = installed.associateBy(packageName)
    return pinnedApps.map { it to byPackage[it.packageName] }
}

/** Pinned apps first, then other media apps, then everything else alphabetically. */
private val preferredOrder = pinnedApps.map { it.packageName } + listOf(
    "com.spotify.tv.android",
    "com.google.android.youtube.tvmusic",
    "org.jellyfin.androidtv",
    "org.xbmc.kodi",
)

/** System pieces that are not worth a tile on a home screen. */
private val hidden = setOf(
    "com.android.tv.settings",
    "com.mitv.livetv",
)

const val ACTION_VIEW_INPUTS = "com.android.tv.action.VIEW_INPUTS"

suspend fun loadTvApps(context: Context): List<TvApp> = withContext(Dispatchers.IO) {
    val pm = context.packageManager
    val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
    pm.queryIntentActivities(query, 0)
        .asSequence()
        .map { it.activityInfo }
        .filter { it.packageName != context.packageName && it.packageName !in hidden }
        .distinctBy { it.packageName }
        .mapNotNull { info ->
            val launch = pm.getLeanbackLaunchIntentForPackage(info.packageName) ?: return@mapNotNull null
            val banner = info.loadBanner(pm) ?: info.applicationInfo.loadBanner(pm)
            val image = runCatching {
                if (banner != null) banner.toBitmap(320, 180) else info.loadIcon(pm).toBitmap(192, 192)
            }.getOrNull()
            TvApp(
                label = info.loadLabel(pm).toString(),
                packageName = info.packageName,
                image = image,
                isBanner = banner != null,
                intent = launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        }
        .sortedWith(compareBy<TvApp>({ preferredOrder.indexOf(it.packageName).let { i -> if (i < 0) Int.MAX_VALUE else i } }, { it.label.lowercase() }))
        .toList()
}

/** The TV's own input picker (HDMI, AV, tuner), when the firmware offers one. */
fun inputsIntent(context: Context): Intent? =
    Intent(ACTION_VIEW_INPUTS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .takeIf { it.resolveActivity(context.packageManager) != null }

/** The app's Play Store page, for a pinned app that is not installed. */
fun storeIntent(packageName: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

fun settingsIntent(context: Context): Intent? =
    Intent(android.provider.Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .takeIf { context.packageManager.resolveActivity(it, PackageManager.MATCH_DEFAULT_ONLY) != null }
