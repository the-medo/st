package com.themedo.st.widgets

import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.graphics.Bitmap
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class GalleryWidgetTest {
    @Test fun offlinePinsArePerWidgetAndClearedOnReconnection() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val c = instrumentation.targetContext
        val manager = AppWidgetManager.getInstance(c)
        val host = AppWidgetHost(c, 5360)
        val prefs = preferences(c)
        val conn = Connection("https://127.0.0.1:1", "https://127.0.0.1:1")
        val bytes = ByteArrayOutputStream()
        Bitmap.createBitmap(20, 10, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 85, bytes)
        val thumbnail = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
        instrumentation.uiAutomation.adoptShellPermissionIdentity("android.permission.BIND_APPWIDGET")
        try {
            prefs.edit().clear().putString("api", conn.api).putString("web", conn.web).commit()
            val ids = List(2) {
                val id = host.allocateAppWidgetId()
                prefs.edit().putLong("gallery-attempt-$id", System.currentTimeMillis()).commit()
                assertTrue(manager.bindAppWidgetIdIfAllowed(id, ComponentName(c, GalleryWidget::class.java)))
                id
            }
            val first = ids.first()
            val second = ids.last()
            val photo = "550e8400-e29b-41d4-a716-446655440000"
            GalleryWidget.choose(c, first, conn, photo, thumbnail)
            assertEquals(photo, GalleryWidget.pinned(c, first))
            assertNull(GalleryWidget.pinned(c, second))
            assertEquals(thumbnail, prefs.getString("gallery-image-$first", null))
            assertFalse(prefs.contains("gallery-current-$first"))
            GalleryWidget.draw(c, first)
            assertEquals(photo, GalleryWidget.pinned(c, first))
            GalleryWidget.choose(c, second, conn, photo, thumbnail)
            GalleryWidget.choose(c, first, conn, null, null)
            assertNull(GalleryWidget.pinned(c, first))
            assertEquals(photo, GalleryWidget.pinned(c, second))
            PushNotifications.changeConnection(c, Connection("https://127.0.0.1:2", "https://127.0.0.1:2"))
            GalleryWidget.choose(c, second, conn, photo, thumbnail)
            assertNull(GalleryWidget.pinned(c, second))
            assertFalse(prefs.contains("gallery-image-$second"))
        } finally {
            WorkManager.getInstance(c).cancelAllWork().result.get(10, TimeUnit.SECONDS)
            host.deleteHost()
            instrumentation.uiAutomation.dropShellPermissionIdentity()
            prefs.edit().clear().commit()
        }
    }
}
