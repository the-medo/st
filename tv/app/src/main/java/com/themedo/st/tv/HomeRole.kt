package com.themedo.st.tv

import android.accessibilityservice.AccessibilityService
import android.app.Application
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent

/*
 * S.T. as the TV's home screen.
 *
 * Making it the default home app is not enough on Google TV: the launcher declares an intent priority no
 * ordinary app can match, and Android hands the Home button to the highest priority whatever the default
 * says. Disabling the launcher is no way out either, because the remote's Settings button opens the
 * launcher's side panel (Xiaomi's key handler starts its DashboardActivity directly).
 *
 * So Google's launcher stays, and HomeKeeper, an accessibility service of this app, takes the Home button
 * and covers Google's home screen whenever it comes up anyway. Switched on from a computer:
 *   adb shell settings put secure enabled_accessibility_services com.themedo.st.tv/com.themedo.st.tv.HomeKeeper
 *   adb shell settings put secure accessibility_enabled 1
 *   adb shell appops set com.themedo.st.tv SYSTEM_ALERT_WINDOW allow
 *   adb shell appops set com.themedo.st.tv GET_USAGE_STATS allow
 * and off again with `adb shell settings delete secure enabled_accessibility_services`.
 */

/** The home screens a TV ships with: Google TV's, and the older Android TV one (as on the emulator). */
private val stockHomes = listOf(
    ComponentName("com.google.android.apps.tv.launcherx", "com.google.android.apps.tv.launcherx.home.HomeActivity"),
    ComponentName("com.google.android.tvlauncher", "com.google.android.tvlauncher.MainActivity"),
)

/** What to open once the screensaver has gone, after a key that arrived while it was showing. */
enum class AfterDream { Home, Talk }

object HomeRole {
    @Volatile var afterDream: AfterDream? = null
    /**
     * Set while the screensaver runs: the Home button then goes to the TV, which wakes it. Saved too, because
     * an update restarts the app underneath a running screensaver, and Home must still wake it afterwards.
     */
    @Volatile var dreaming = false
        private set

    fun markDreaming(context: Context, value: Boolean) {
        dreaming = value
        Session(context).dreaming = value
    }

    /** After a restart: a screensaver needs the screen on, so a TV in standby has none. */
    fun restore(context: Context) {
        dreaming = Session(context).dreaming && context.getSystemService(PowerManager::class.java).isInteractive
    }

    /** Set when the stock home screen was opened on purpose, until S.T. is back. */
    @Volatile var stockHomeWanted = false

    /** Whether S.T. is acting as the home screen, that is, whether HomeKeeper is switched on. */
    fun isActive(context: Context): Boolean {
        val enabled = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        val own = ComponentName(context, HomeKeeper::class.java)
        return enabled.orEmpty().split(':').any { ComponentName.unflattenFromString(it) == own }
    }

    /** Brings the S.T. home screen forward, reset to its first page. */
    fun open(context: Context) {
        stockHomeWanted = false
        context.startActivity(homeIntent(context))
    }

    /** The intent MainActivity reads as a press of Home. */
    fun homeIntent(context: Context): Intent =
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setClass(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    /** The TV's original home screen, kept one click away for its recommendations and profiles. */
    fun stockHomeIntent(context: Context): Intent? = stockHomes.asSequence()
        .map { Intent(Intent.ACTION_MAIN).setComponent(it).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
        .firstOrNull { it.resolveActivity(context.packageManager) != null }

    fun isStockHome(packageName: CharSequence?, className: CharSequence?): Boolean =
        stockHomes.any { it.packageName == packageName?.toString() && it.className == className?.toString() }
}

class HomeKeeper : AccessibilityService() {
    override fun onServiceConnected() {
        // Just booted: the TV started on Google's home screen before this service was running.
        if (SystemClock.elapsedRealtime() < BOOT_WINDOW_MS) {
            HomeRole.open(this)
            WakeWatch.watch(this)
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private var homeHeld = false
    private val holdHome = Runnable {
        homeHeld = true
        if (HomeRole.dreaming) wakeThen(AfterDream.Talk) else startActivity(VoiceActivity.intent(this))
    }

    override fun onKeyEvent(event: KeyEvent): Boolean = when {
        event.keyCode == KeyEvent.KEYCODE_HOME -> {
            // Home opens S.T.; holding it opens Talk to S.T. once half a second has passed, and letting go
            // after speaking sends what was said without waiting for a pause. Press and release are both kept
            // from the TV. (Google's remote service takes the Assistant button itself, over
            // Bluetooth, with no key event for apps.)
            when (event.action) {
                KeyEvent.ACTION_DOWN -> if (event.repeatCount == 0) {
                    homeHeld = false
                    handler.removeCallbacks(holdHome)
                    handler.postDelayed(holdHome, HOLD_HOME_MS)
                }
                KeyEvent.ACTION_UP -> {
                    handler.removeCallbacks(holdHome)
                    if (homeHeld) VoiceActivity.homeReleased()
                    else if (!event.isCanceled) {
                        if (HomeRole.dreaming) wakeThen(AfterDream.Home) else HomeRole.open(this)
                    }
                }
            }
            true
        }
        // Any other key just wakes the screensaver, as usual.
        HomeRole.dreaming -> false
        event.keyCode in voiceKeys -> {
            // Remotes that send the Assistant button as a key talk to S.T. with it: a press starts listening,
            // and letting go after holding it finishes, like a walkie-talkie.
            when {
                event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 -> startActivity(VoiceActivity.intent(this))
                event.action == KeyEvent.ACTION_UP && event.eventTime - event.downTime >= HOLD_MS ->
                    startActivity(VoiceActivity.intent(this))
            }
            true
        }
        else -> false
    }

    /**
     * The screensaver keeps keys to itself and stays over anything started meanwhile, so it is woken first,
     * with Back, and S.T. follows once it has gone (PowerReceiver). Home wakes it for certain if Back didn't.
     */
    private fun wakeThen(next: AfterDream) {
        HomeRole.afterDream = next
        performGlobalAction(GLOBAL_ACTION_BACK)
        handler.postDelayed({ if (HomeRole.dreaming) performGlobalAction(GLOBAL_ACTION_HOME) }, WAKE_CHECK_MS)
    }

    /** Google's home screen came up some other way: Back out of an app, the screensaver ending, a crash. */
    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        if (HomeRole.isStockHome(event.packageName, event.className) && !HomeRole.stockHomeWanted) HomeRole.open(this)
    }

    override fun onInterrupt() {}

    private companion object {
        const val BOOT_WINDOW_MS = 3 * 60_000L
        const val HOLD_MS = 700L
        const val HOLD_HOME_MS = 500L
        const val WAKE_CHECK_MS = 1_500L
    }
}

class StTvApp : Application() {
    override fun onCreate() {
        super.onCreate()
        HomeRole.restore(this)
        WakeWatch.register(this)
        registerReceiver(
            PowerReceiver(),
            IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_DREAMING_STARTED)
                addAction(Intent.ACTION_DREAMING_STOPPED)
            },
        )
    }
}

/**
 * The TV sleeps instead of shutting down, so switching it on wakes whatever was last on screen. While S.T.
 * is the home screen, going to sleep brings it forward and marks the opening animation as due: the TV then
 * wakes into it. Waking checks again, in case the TV put something else up meanwhile.
 */
private class PowerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_DREAMING_STARTED -> HomeRole.markDreaming(context, true)
            Intent.ACTION_DREAMING_STOPPED -> {
                HomeRole.markDreaming(context, false)
                when (HomeRole.afterDream.also { HomeRole.afterDream = null }) {
                    AfterDream.Home -> HomeRole.open(context)
                    AfterDream.Talk -> context.startActivity(VoiceActivity.intent(context))
                    null -> Unit
                }
            }
            Intent.ACTION_SCREEN_OFF -> {
                HomeRole.markDreaming(context, false)
                if (!HomeRole.isActive(context)) return
                HomeRole.afterDream = null
                Session(context).wakeIntro = true
                HomeRole.open(context)
            }
            Intent.ACTION_SCREEN_ON -> if (HomeRole.isActive(context) && Session(context).wakeIntro) HomeRole.open(context)
        }
    }
}

/**
 * Waking from standby, the TV sends Google's launcher a Home of its own about a second after the screen comes
 * on, and the launcher then takes seconds to start (seven, one morning). HomeKeeper sees its screen only once
 * it has drawn, so for the first 40 seconds after waking the system's record of which screen was resumed is
 * read several times a second instead, and S.T. comes back as soon as Google's home is resumed, before it
 * has drawn anything. The record needs usage access, granted from a computer with
 *   adb shell appops set com.themedo.st.tv GET_USAGE_STATS allow
 * Without it the watch sees nothing, and HomeKeeper still covers Google's home once it shows.
 */
object WakeWatch {
    private val handler by lazy { Handler(HandlerThread("wake-watch").apply { start() }.looper) }
    private val polling = Any()
    private var since = 0L
    private var until = 0L

    /** Hears the screen come on on its own thread, so a home screen still busy waking can't hold it up. */
    fun register(context: Context) {
        context.registerReceiver(
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) = watch(context)
            },
            IntentFilter(Intent.ACTION_SCREEN_ON), null, handler,
        )
    }

    fun watch(context: Context) {
        val app = context.applicationContext
        if (!HomeRole.isActive(app)) return
        val usage = app.getSystemService(UsageStatsManager::class.java) ?: return
        handler.post {
            handler.removeCallbacksAndMessages(polling)
            since = System.currentTimeMillis() - LOOKBACK_MS
            until = SystemClock.elapsedRealtime() + WINDOW_MS
            poll(app, usage)
        }
    }

    private fun poll(context: Context, usage: UsageStatsManager) {
        val events = runCatching { usage.queryEvents(since, System.currentTimeMillis()) }.getOrNull()
        val event = UsageEvents.Event()
        var stockHome = false
        while (events != null && events.getNextEvent(event)) {
            since = maxOf(since, event.timeStamp + 1)
            if (event.eventType == UsageEvents.Event.ACTIVITY_RESUMED &&
                HomeRole.isStockHome(event.packageName, event.className)
            ) stockHome = true
        }
        if (stockHome && !HomeRole.stockHomeWanted) {
            Log.i(TAG, "Google's home was resumed after waking; bringing S.T. back")
            HomeRole.open(context)
        }
        if (SystemClock.elapsedRealtime() < until) {
            handler.postAtTime({ poll(context, usage) }, polling, SystemClock.uptimeMillis() + POLL_MS)
        }
    }

    private const val TAG = "WakeWatch"
    private const val LOOKBACK_MS = 3_000L
    private const val WINDOW_MS = 40_000L
    private const val POLL_MS = 150L
}
