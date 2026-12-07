package com.themedo.st.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.View
import android.widget.RemoteViews
import androidx.work.*
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlin.math.roundToInt

internal const val GALLERY_PATH = "/api/widgets/gallery"

internal fun galleryBitmap(encoded: String, edge: Int): Bitmap {
    val bytes = Base64.decode(encoded, Base64.DEFAULT)
    return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
        val ratio = (edge.toDouble() / maxOf(info.size.width, info.size.height)).coerceAtMost(1.0)
        decoder.setTargetSize((info.size.width * ratio).roundToInt().coerceAtLeast(1),
            (info.size.height * ratio).roundToInt().coerceAtLeast(1))
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
}

private fun galleryJpeg(bitmap: Bitmap): String {
    val out = ByteArrayOutputStream()
    check(bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out))
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}

class GalleryWidget : AppWidgetProvider() {
    companion object {
        private const val REFRESH = "com.themedo.st.widgets.REFRESH_GALLERY"
        internal const val MISSING_PIN = "Photo left the album · choose another"
        internal fun pinned(c: Context, id: Int) = preferences(c).getString("gallery-pin-$id", null)
        internal fun revision(c: Context, id: Int) = preferences(c).getLong("gallery-revision-$id", 0)
        internal fun present(c: Context, id: Int) = id in Widgets.ids(c, Kind.GALLERY)

        fun draw(c: Context, id: Int) {
            val prefs = preferences(c)
            val conn = Connection.current(c)
            val views = RemoteViews(c.packageName, R.layout.gallery)
            val uri = Uri.Builder().scheme("st-widget-gallery").authority(id.toString())
                .appendQueryParameter("origin", conn?.api).build()
            val open = Intent(c, if (conn == null) SetupActivity::class.java else GalleryPickerActivity::class.java)
                .setData(uri).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            val picker = PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_IMMUTABLE)
            val reload = Intent(c, GalleryWidget::class.java).setAction(REFRESH).setData(uri)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            val refresh = PendingIntent.getBroadcast(c, id, reload, PendingIntent.FLAG_IMMUTABLE)
            val photo = if (conn == null) null else prefs.getString("gallery-image-$id", null)?.let {
                runCatching { galleryBitmap(it, 768) }.getOrNull()
            }
            val status = when {
                conn == null -> "Tap to connect Gallery to S.T."
                prefs.contains("gallery-status-$id") -> prefs.getString("gallery-status-$id", null)
                photo == null -> "Loading photo…"
                else -> null
            }
            views.setImageViewBitmap(R.id.gallery_photo, photo)
            views.setTextViewText(R.id.gallery_status, status)
            views.setViewVisibility(R.id.gallery_status, if (status == null) View.GONE else View.VISIBLE)
            views.setViewVisibility(R.id.gallery_next, if (conn != null && pinned(c, id) == null) View.VISIBLE else View.GONE)
            views.setOnClickPendingIntent(R.id.gallery_status, if (conn == null || status == MISSING_PIN) picker else refresh)
            views.setOnClickPendingIntent(R.id.gallery_photo, picker)
            views.setOnClickPendingIntent(R.id.gallery_choose, picker)
            views.setOnClickPendingIntent(R.id.gallery_next, refresh)
            AppWidgetManager.getInstance(c).updateAppWidget(id, views)
        }

        fun refresh(c: Context, id: Int, replace: Boolean = false) {
            val conn = Connection.current(c) ?: return
            val data = workDataOf("widget" to id, "origin" to conn.api, "revision" to revision(c, id))
            val work = OneTimeWorkRequest.Builder(GalleryWorker::class.java).setInputData(data).build()
            preferences(c).edit().putLong("gallery-attempt-$id", System.currentTimeMillis()).apply()
            WorkManager.getInstance(c).enqueueUniqueWork("gallery-$id",
                if (replace) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP, work)
        }

        internal fun choose(c: Context, id: Int, conn: Connection, photo: String?, thumbnail: String?) {
            // Use the same lock as changeConnection, which clears the paired server's cache.
            synchronized(PushNotifications) {
                if (Connection.current(c) != conn || !present(c, id)) return
                val edit = preferences(c).edit().putString("gallery-pin-$id", photo)
                    .putLong("gallery-revision-$id", revision(c, id) + 1).remove("gallery-status-$id")
                if (photo != null && photo != preferences(c).getString("gallery-current-$id", null)) {
                    edit.putString("gallery-image-$id", thumbnail).remove("gallery-current-$id")
                }
                edit.apply()
            }
            draw(c, id)
            refresh(c, id, replace = true)
        }
    }

    override fun onUpdate(c: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { id ->
            draw(c, id)
            val elapsed = System.currentTimeMillis() - preferences(c).getLong("gallery-attempt-$id", 0)
            if (elapsed !in 0L..1_500_000L) refresh(c, id)
        }
    }

    override fun onAppWidgetOptionsChanged(c: Context, manager: AppWidgetManager, id: Int, options: Bundle) = draw(c, id)

    override fun onReceive(c: Context, intent: Intent) {
        if (intent.action != REFRESH) {
            super.onReceive(c, intent)
            return
        }
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (present(c, id) && Connection.current(c)?.api == intent.data?.getQueryParameter("origin")) refresh(c, id)
    }

    override fun onDeleted(c: Context, ids: IntArray) {
        synchronized(PushNotifications) {
            val edit = preferences(c).edit()
            ids.forEach { id ->
                WorkManager.getInstance(c).cancelUniqueWork("gallery-$id")
                for (field in listOf("pin", "revision", "status", "image", "current", "attempt")) edit.remove("gallery-$field-$id")
            }
            edit.apply()
        }
    }
}

class GalleryWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val c = applicationContext
        val id = inputData.getInt("widget", AppWidgetManager.INVALID_APPWIDGET_ID)
        val conn = Connection.current(c) ?: return Result.success()
        val version = inputData.getLong("revision", -1)
        fun current() = !isStopped && Connection.current(c) == conn && GalleryWidget.present(c, id) &&
            GalleryWidget.revision(c, id) == version
        if (inputData.getString("origin") != conn.api || !current()) return Result.success()
        val prefs = preferences(c)
        val pin = GalleryWidget.pinned(c, id)
        val previous = prefs.getString("gallery-current-$id", null)?.takeIf { prefs.contains("gallery-image-$id") }
        val edit = prefs.edit()
        try {
            val path = when {
                pin != null -> "/photo?id=" + Uri.encode(pin) + if (pin == previous) "&cached=1" else ""
                previous != null -> "/next?previous=" + Uri.encode(previous)
                else -> "/next"
            }
            val reply = conn.request(GALLERY_PATH + path, readTimeoutMs = 35_000)
            check(reply.has("photo"))
            if (reply.isNull("photo")) {
                edit.remove("gallery-image-$id").remove("gallery-current-$id")
                    .putString("gallery-status-$id", if (pin == null) "Add photos to the Faceplate album" else GalleryWidget.MISSING_PIN)
            } else {
                val photo: JSONObject = reply.getJSONObject("photo")
                val asset = photo.getString("id")
                if (pin != null) check(asset == pin)
                if (photo.has("data")) {
                    val edge = c.resources.displayMetrics.widthPixels.coerceIn(256, 768)
                    val bitmap = galleryBitmap(photo.getString("data"), edge)
                    edit.putString("gallery-image-$id", galleryJpeg(bitmap)).putString("gallery-current-$id", asset)
                } else check(asset == previous)
                edit.remove("gallery-status-$id")
            }
        } catch (e: Exception) {
            val denied = e is HttpFailure && e.status in 401..403
            if (denied) edit.remove("gallery-image-$id").remove("gallery-current-$id")
            edit.putString("gallery-status-$id", if (denied) "Owner sign-in required" else "Gallery unavailable · tap to retry")
        }
        synchronized(PushNotifications) {
            if (!current()) return Result.success()
            edit.apply()
        }
        GalleryWidget.draw(c, id)
        return Result.success()
    }
}
