package com.themedo.st.widgets

import android.app.NotificationManager
import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.gms.tasks.Tasks
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class PushDeliveryTest {
    private val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun deliveredMessageCreatesANativeNotificationAndIgnoresDuplicatesAndOldConnections() {
        val c = context
        PushNotifications.channel(c)
        assumeTrue("Grant POST_NOTIFICATIONS to the test APK", PushNotifications.allowed(c))
        val manager = c.getSystemService(NotificationManager::class.java)
        val prefs = preferences(c)
        prefs.edit().putString("api", "https://fixture.invalid").putString("web", "https://fixture.invalid")
            .putBoolean("push-opted-in", true).putString("push-installation", "fixture-phone").remove("push-seen").commit()
        fun message(installation: String, tag: String) = RemoteMessage.Builder("fixture").setData(mapOf(
            "installation" to installation, "url" to "/agents?saved=fixture", "event" to "fixture-completion",
            "expires" to (System.currentTimeMillis() + 90_000).toString(), "tag" to tag,
            "title" to "Finished fixture", "body" to "Conversation finished")).build()
        try {
            manager.cancelAll()
            PushNotifications.show(c, message("old-phone", "old"))
            assertEquals(0, manager.activeNotifications.size)
            PushNotifications.show(c, message("fixture-phone", "first"))
            val posted = manager.activeNotifications.single()
            assertEquals("first", posted.tag)
            assertEquals("Finished fixture", posted.notification.extras.getString("android.title"))
            assertEquals(PushNotifications.CHANNEL, posted.notification.channelId)
            assertNotNull(posted.notification.contentIntent)
            PushNotifications.show(c, message("fixture-phone", "duplicate"))
            assertEquals("first", manager.activeNotifications.single().tag)
        } finally { manager.cancelAll(); prefs.edit().clear().commit() }
    }

    /** Opt-in live smoke test: place Firebase client options in files/push-fixture.json.
     * The FCM token is written only into the test app's private files for the host sender.
     * No Google credentials belong in the APK or instrumentation arguments. */
    @Test fun registerLiveFixture() {
        val c = context
        val file = File(c.filesDir, "push-fixture.json")
        assumeTrue("Live Firebase fixture was not supplied", file.isFile)
        val fixture = JSONObject(file.readText())
        val config = fixture.getJSONObject("config")
        preferences(c).edit().putString("push-config", config.toString()).putBoolean("push-opted-in", true)
            .putString("api", "https://fixture.invalid").putString("web", "https://fixture.invalid")
            .putString("push-installation", fixture.getString("id")).commit()
        val messaging = PushNotifications.initialize(c, config)
        val token = Tasks.await(messaging.token, 60, TimeUnit.SECONDS)
        File(c.filesDir, "push-fixture-token").writeText(token)
        assertTrue(token.isNotBlank())
    }
}
