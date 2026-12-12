package com.themedo.st.tv

import android.content.Context
import android.os.SystemClock
import android.util.Log
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Audiobookshelf's proxy on the S.T. host, the one place the TV's key may tunnel to (pair-device). */
const val AUDIOBOOKSHELF_PORT = 13378

/**
 * One SSH session to the S.T. host, shared by the TV's quick requests (the lamp) and its Audiobookshelf
 * tunnel, so neither waits for a connection of its own. Talk to S.T. keeps its own session (Voice.kt).
 * It closes after a few unused minutes; the audiobook player holds it open while it plays.
 */
object StLink {
    private const val TAG = "StLink"
    private const val IDLE_MS = 3 * 60_000L

    private val lock = Any()
    /** Open lines nobody is using; a request takes one (or opens one) so requests never wait for each other. */
    private const val SPARE_LINES = 3
    private var session: com.jcraft.jsch.Session? = null
    private val idle = ArrayDeque<Bridge>()
    private var tunnelPort: Int? = null
    private var holders = 0
    @Volatile private var lastUse = 0L

    init {
        Executors.newSingleThreadScheduledExecutor { Thread(it, "st-link").apply { isDaemon = true } }
            .scheduleWithFixedDelay(::closeIfIdle, 1, 1, TimeUnit.MINUTES)
    }

    /** Whether this TV is paired with S.T. at all. */
    fun available(context: Context): Boolean = Session(context).bridge != null

    /**
     * One request over `stctl bridge`. Each request has a line to itself on the shared session, so a slow
     * one (a bulb that takes a moment to confirm) doesn't hold up the next. Blocking: call off the main thread.
     */
    fun call(context: Context, message: JsonObject): JsonElement {
        val line = synchronized(lock) {
            lastUse = SystemClock.elapsedRealtime()
            var spare: Bridge? = null
            while (spare == null && idle.isNotEmpty()) {
                val next = idle.removeFirst()
                if (next.isOpen) spare = next else runCatching { next.close() }
            }
            spare ?: reaching { Bridge.attach(session(context)) }
        }
        var reusable = false
        try {
            return line.call(message).also { reusable = true }
        } catch (e: BridgeError) {
            reusable = true // S.T. answered: the line itself is fine.
            throw e
        } finally {
            synchronized(lock) {
                lastUse = SystemClock.elapsedRealtime()
                if (reusable && line.isOpen && line.runsOn(session) && idle.size < SPARE_LINES) idle.addLast(line)
                else runCatching { line.close() }
            }
        }
    }

    /**
     * The local port on this TV that leads to Audiobookshelf on the host, opening the tunnel if needed.
     * Blocking: call off the main thread.
     */
    fun tunnel(context: Context): Int = synchronized(lock) {
        lastUse = SystemClock.elapsedRealtime()
        val current = session
        tunnelPort?.takeIf { current?.isConnected == true }?.let { return it }
        val port = reaching { session(context).setPortForwardingL("127.0.0.1", 0, "127.0.0.1", AUDIOBOOKSHELF_PORT) }
        Log.i(TAG, "Audiobookshelf tunnel on local port $port")
        port.also { tunnelPort = it }
    }

    /** After a connection through the tunnel failed: start again with a fresh session next time. */
    fun reset() = synchronized(lock) { closeLocked() }

    /** Keeps the session open while something long-running (the player) uses it. */
    fun hold() = synchronized(lock) { holders++ }

    fun release() = synchronized(lock) {
        holders = (holders - 1).coerceAtLeast(0)
        lastUse = SystemClock.elapsedRealtime()
    }

    private fun session(context: Context): com.jcraft.jsch.Session {
        session?.takeIf { it.isConnected }?.let { return it }
        closeLocked()
        val target = Session(context).bridge ?: throw BridgeError("This TV isn't paired with S.T.")
        return reaching { Bridge.connect(context.applicationContext, target) }.apply {
            // A quiet session (a paused book) is kept alive, and a dead one is noticed within a minute.
            setServerAliveInterval(15_000)
            setServerAliveCountMax(3)
        }.also { session = it }
    }

    /** JSch reports its failures as its own exception; callers here expect an IOException. */
    private inline fun <T> reaching(block: () -> T): T = try {
        block()
    } catch (e: com.jcraft.jsch.JSchException) {
        throw IOException("Couldn't reach the S.T. host: ${e.message}", e)
    }

    private fun closeIfIdle() = synchronized(lock) {
        if (session != null && holders == 0 && SystemClock.elapsedRealtime() - lastUse > IDLE_MS) {
            Log.i(TAG, "Closing the idle link")
            closeLocked()
        }
    }

    private fun closeLocked() {
        idle.forEach { runCatching { it.close() } }
        idle.clear()
        runCatching { session?.disconnect() }
        session = null
        tunnelPort = null
    }
}
