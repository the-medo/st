package com.themedo.st.tv

import android.content.Context
import android.os.Build
import android.provider.Settings
import java.util.UUID

/** Server address and sign-in, kept in the app's private storage on the TV. */
class Session(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("session", Context.MODE_PRIVATE)

    val deviceId: String = prefs.getString(KEY_DEVICE_ID, null)
        ?: UUID.randomUUID().toString().also { prefs.edit().putString(KEY_DEVICE_ID, it).apply() }

    /** The name chosen in the TV's settings ("Living Room TV"), shown in Jellyfin's device list. */
    val deviceName: String =
        Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
            ?: Build.MODEL

    var server: String?
        get() = prefs.getString(KEY_SERVER, null)
        set(value) = prefs.edit().putString(KEY_SERVER, value).apply()

    val token: String? get() = prefs.getString(KEY_TOKEN, null)
    val userId: String? get() = prefs.getString(KEY_USER_ID, null)
    val userName: String? get() = prefs.getString(KEY_USER_NAME, null)

    val signedIn: Boolean get() = server != null && token != null && userId != null

    var layout: HomeLayout
        get() = HomeLayout.entries.firstOrNull { it.name == prefs.getString(KEY_LAYOUT, null) } ?: HomeLayout.Cinema
        set(value) = prefs.edit().putString(KEY_LAYOUT, value.name).apply()

    /** The opening animation, played on start and when the TV wakes on this screen. */
    var intro: IntroStyle
        get() = IntroStyle.entries.firstOrNull { it.name == prefs.getString(KEY_INTRO, null) } ?: IntroStyle.Backlight
        set(value) = prefs.edit().putString(KEY_INTRO, value.name).apply()

    /** Where Talk to S.T. reaches the host, once this TV is paired (Bridge.kt); null before that. */
    var bridge: BridgeTarget?
        get() {
            val address = prefs.getString(KEY_BRIDGE, null) ?: return null
            return BridgeTarget.parse(address, prefs.getString(KEY_BRIDGE_HOST_KEY, null) ?: return null)
        }
        set(value) = prefs.edit().apply {
            if (value == null) remove(KEY_BRIDGE).remove(KEY_BRIDGE_HOST_KEY)
            else putString(KEY_BRIDGE, "${value.user}@${value.host}:${value.port}").putString(KEY_BRIDGE_HOST_KEY, value.hostKey)
        }.apply()

    /**
     * The address Audiobookshelf's proxy on the S.T. host calls itself, which its trusted-proxy sign-in
     * expects as the request origin (Books.kt); null until set over adb.
     */
    var booksOrigin: String?
        get() = prefs.getString(KEY_BOOKS_ORIGIN, null)
        set(value) = prefs.edit().putString(KEY_BOOKS_ORIGIN, value).apply()

    /** Set as the TV goes to sleep, cleared once the opening animation has played on waking. */
    var wakeIntro: Boolean
        get() = prefs.getBoolean(KEY_WAKE_INTRO, false)
        set(value) = prefs.edit().putBoolean(KEY_WAKE_INTRO, value).apply()

    /** The screensaver is on (HomeRole.dreaming), kept for a restart of the app underneath it. */
    var dreaming: Boolean
        get() = prefs.getBoolean(KEY_DREAMING, false)
        set(value) = prefs.edit().putBoolean(KEY_DREAMING, value).apply()

    /** The last subtitle language chosen in the player: a language code, "off", or null for the file's default. */
    var subtitleLanguage: String?
        get() = prefs.getString(KEY_SUBTITLES, null)
        set(value) = prefs.edit().putString(KEY_SUBTITLES, value).apply()

    /** The last audio language chosen in the player, or null for the file's default. */
    var audioLanguage: String?
        get() = prefs.getString(KEY_AUDIO, null)
        set(value) = prefs.edit().putString(KEY_AUDIO, value).apply()

    fun signIn(result: AuthenticationResult) {
        prefs.edit()
            .putString(KEY_TOKEN, result.accessToken)
            .putString(KEY_USER_ID, result.user.id)
            .putString(KEY_USER_NAME, result.user.name)
            .apply()
    }

    fun signOut() {
        prefs.edit().remove(KEY_TOKEN).remove(KEY_USER_ID).remove(KEY_USER_NAME).apply()
    }

    /** A client for the saved server, signed in when a session exists. */
    fun client(): Jellyfin? {
        val server = server ?: return null
        val base = Jellyfin(server, deviceName, deviceId)
        val token = token
        val userId = userId
        return if (token != null && userId != null) base.withSession(token, userId) else base
    }

    private companion object {
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_SERVER = "server"
        const val KEY_TOKEN = "token"
        const val KEY_USER_ID = "user_id"
        const val KEY_USER_NAME = "user_name"
        const val KEY_LAYOUT = "layout"
        const val KEY_SUBTITLES = "subtitle_language"
        const val KEY_AUDIO = "audio_language"
        const val KEY_INTRO = "intro"
        const val KEY_WAKE_INTRO = "wake_intro"
        const val KEY_DREAMING = "dreaming"
        const val KEY_BOOKS_ORIGIN = "books_origin"
        const val KEY_BRIDGE = "bridge"
        const val KEY_BRIDGE_HOST_KEY = "bridge_host_key"
    }
}
