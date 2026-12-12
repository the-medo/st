package com.themedo.st.widgets

import android.app.*
import android.appwidget.*
import android.content.*
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import java.util.concurrent.Executors

class BooksWidget : AppWidgetProvider() {
    override fun onUpdate(c: Context, manager: AppWidgetManager, ids: IntArray) = update(c)

    override fun onAppWidgetOptionsChanged(
        c: Context,
        manager: AppWidgetManager,
        id: Int,
        options: Bundle,
    ) = update(c)

    companion object {
        internal fun update(c: Context, service: BookService? = null) {
            val manager = AppWidgetManager.getInstance(c)
            val ids = manager.getAppWidgetIds(ComponentName(c, BooksWidget::class.java))
            if (ids.isEmpty()) return
            val store = Connection.current(c)?.let { BookStore(c, it) }
            val b = service?.book ?: store?.last?.let { store.detail(it) }
            val position =
                if (service?.book != null) service.position
                else if (b != null) store?.position(b) ?: 0.0 else 0.0
            val art = service?.cover ?: b?.let { store?.cover(it.id, false, 4) }
            fun layout(large: Boolean): RemoteViews {
                val views =
                    RemoteViews(
                        c.packageName,
                        if (large) R.layout.book_controls_large else R.layout.book_controls,
                    )
                views.setTextViewText(R.id.book_title, b?.title ?: "S.T. Books")
                views.setTextViewText(R.id.book_chapter, b?.chapter(position) ?: "Open library")
                views.setViewVisibility(R.id.book_extra, if (large) View.VISIBLE else View.GONE)
                views.setTextViewText(
                    R.id.book_status,
                    stamp(position) +
                        "\n" +
                        (service?.message?.takeIf { it.isNotBlank() } ?: "Saved position"),
                )
                views.setProgressBar(
                    R.id.book_progress,
                    1000,
                    if (b == null) 0 else (position / b.duration * 1000).toInt(),
                    false,
                )
                if (art != null)
                    views.setImageViewBitmap(
                        R.id.book_art,
                        android.graphics.Bitmap.createScaledBitmap(art, 128, 128, true),
                    )
                else views.setImageViewResource(R.id.book_art, R.drawable.seam)
                val playing = service?.playing == true
                views.setImageViewResource(
                    R.id.book_toggle,
                    if (playing) R.drawable.book_pause else R.drawable.book_playicon,
                )
                val open = b == null || service?.decision != null
                views.setOnClickPendingIntent(R.id.book_open, bookIntent(c, OPEN_BOOK))
                for ((button, action) in
                    listOf(
                        R.id.book_toggle to if (playing) PAUSE_BOOK else PLAY_BOOK,
                        R.id.book_back to REWIND_BOOK,
                        R.id.book_forward to SKIP_BOOK,
                    )) {
                    views.setOnClickPendingIntent(
                        button,
                        bookIntent(c, if (open) OPEN_BOOK else action),
                    )
                }
                return views
            }
            // Let the launcher choose for its actual available space in either orientation.
            manager.updateAppWidget(
                ids,
                if (b == null) layout(false)
                else
                    RemoteViews(
                        mapOf(SizeF(215f, 44f) to layout(false), SizeF(215f, 142f) to layout(true))
                    ),
            )
        }
    }
}

class BookDownload : Service() {
    private val worker = Executors.newSingleThreadExecutor()

    override fun onBind(intent: Intent) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val c = Connection.current(this)
        val id = intent?.getStringExtra("id")
        if (c == null || id == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(BOOK_CHANNEL, "Audiobooks", NotificationManager.IMPORTANCE_LOW)
        )
        val notification =
            Notification.Builder(this, BOOK_CHANNEL)
                .setSmallIcon(R.drawable.notification_icon)
                .setContentIntent(bookIntent(this, OPEN_BOOK))
                .setContentTitle("Downloading audiobook")
        startForeground(782, notification.setProgress(0, 0, true).build())
        worker.execute {
            val success = runCatching { BookStore(this, c).downloadBook(id) }.isSuccess
            val label = if (success) "Available offline" else "Download failed. Tap to retry."
            manager.notify(
                783,
                notification.setContentTitle(label).setProgress(0, 0, false).build(),
            )
            sendBroadcast(Intent(DOWNLOADED).setPackage(packageName).putExtra("message", label))
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf()
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }

    companion object {
        const val DOWNLOADED = "com.themedo.st.widgets.DOWNLOADED"
    }
}
