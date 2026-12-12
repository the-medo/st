package com.themedo.st.tv

import android.content.Context
import android.util.Log
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import java.io.BufferedReader
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.OutputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Where the TV reaches S.T.: the host's OpenSSH as the STapp owner, and that host's own key, so the TV never
 * trusts whoever answers first. Written as `user@host` or `user@host:port`.
 */
data class BridgeTarget(val user: String, val host: String, val port: Int, val hostKey: String) {
    /** The single known_hosts line the session accepts. */
    val knownHosts: String get() = (if (port == 22) host else "[$host]:$port") + " " + hostKey

    companion object {
        fun parse(address: String, hostKey: String): BridgeTarget? {
            val (user, rest) = address.trim().split('@', limit = 2).takeIf { it.size == 2 } ?: return null
            val host = rest.substringBefore(':')
            val port = rest.substringAfter(':', "22").toIntOrNull() ?: return null
            val key = hostKey.trim().split(' ').take(2)
            if (user.isBlank() || host.isBlank() || port !in 1..65535) return null
            if (key.size != 2 || !key[0].startsWith("ssh-") && !key[0].startsWith("ecdsa-")) return null
            return BridgeTarget(user, host, port, key.joinToString(" "))
        }
    }
}

class BridgeError(message: String) : IOException(message)

/** One reply line from `stctl bridge`: its result, or the error S.T. gave. */
fun bridgeResult(line: String): JsonElement {
    val reply = Json.parseToJsonElement(line).jsonObject
    reply["error"]?.let { throw BridgeError(it.jsonPrimitive.content) }
    return reply["result"] ?: throw BridgeError("S.T. sent no result")
}

/**
 * The TV's line to S.T.: one SSH session to the host, where the paired key's forced command runs
 * `stctl --device tv bridge` (stapp/README.md, "Pair the living-room TV"). Each JSON line sent gets one
 * reply line. The `tv` identity is fixed by that key on the host; nothing sent from here can change it.
 *
 * Pairing, from a computer:
 *   adb shell am start -n com.themedo.st.tv/.MainActivity --ez bridge_key true
 *   adb pull /sdcard/Android/data/com.themedo.st.tv/files/st-bridge.pub
 *   stapp/deploy/steamos/pair-device tv st-bridge.pub      (on the host, as the STapp owner)
 *   adb shell am start -n com.themedo.st.tv/.MainActivity --es bridge OWNER@HOST \
 *       --es bridge_host_key "'$(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)'"
 */
class Bridge private constructor(
    private val session: com.jcraft.jsch.Session,
    private val channel: ChannelExec,
    private val replies: BufferedReader,
    private val requests: OutputStream,
    /** Whether closing the bridge also ends its SSH session, or the session is shared (Link.kt). */
    private val ownsSession: Boolean,
) : Closeable {

    val isOpen: Boolean get() = session.isConnected && channel.isConnected && !channel.isClosed

    /** Whether this line runs on [session] (Link.kt keeps lines only for its current session). */
    fun runsOn(session: com.jcraft.jsch.Session?): Boolean = this.session === session

    @Synchronized
    fun call(message: JsonObject): JsonElement {
        requests.write((message.toString() + "\n").toByteArray())
        requests.flush()
        return bridgeResult(replies.readLine() ?: throw IOException("S.T. closed the connection"))
    }

    override fun close() {
        runCatching { channel.disconnect() }
        if (ownsSession) runCatching { session.disconnect() }
    }

    companion object {
        init {
            // Android has neither Ed25519 nor X25519 in its own crypto; JSch's Bouncy Castle versions stand in.
            JSch.setConfig("xdh", "com.jcraft.jsch.bc.XDH")
            JSch.setConfig("keypairgen.eddsa", "com.jcraft.jsch.bc.KeyPairGenEdDSA")
            JSch.setConfig("keypairgen_fromprivate.eddsa", "com.jcraft.jsch.bc.KeyPairGenEdDSA")
            JSch.setConfig("ssh-ed25519", "com.jcraft.jsch.bc.SignatureEd25519")
            JSch.setConfig("ssh-ed448", "com.jcraft.jsch.bc.SignatureEd448")
            // Only the post-quantum hybrid OpenSSH prefers, with plain X25519 behind it. JSch otherwise tries
            // out every exchange it knows before connecting, and the heavier post-quantum ones (sntrup761,
            // ML-KEM-1024) took 7.3 s of the TV's 7.6 s connection; the exchange itself takes 0.1 s.
            val kex = "mlkem768x25519-sha256,curve25519-sha256,curve25519-sha256@libssh.org"
            JSch.setConfig("kex", kex)
            JSch.setConfig("CheckKexes", kex)
            JSch.setLogger(object : com.jcraft.jsch.Logger {
                override fun isEnabled(level: Int) = level >= com.jcraft.jsch.Logger.WARN
                override fun log(level: Int, message: String) {
                    Log.i(TAG, message)
                }
            })
        }

        private const val TAG = "StBridge"

        /** A bridge on a session of its own, closed with it. Blocking: call off the main thread. */
        fun open(context: Context, target: BridgeTarget): Bridge {
            val session = connect(context, target)
            try {
                return attach(session, ownsSession = true)
            } catch (e: Exception) {
                session.disconnect()
                throw e
            }
        }

        /** An SSH session to S.T.'s host as this TV. Blocking: call off the main thread. */
        fun connect(context: Context, target: BridgeTarget): com.jcraft.jsch.Session {
            val started = System.nanoTime()
            val jsch = JSch()
            val (private, public) = BridgeKey.ensure(context)
            jsch.addIdentity("st-tv", private, public, null)
            jsch.setKnownHosts(ByteArrayInputStream(target.knownHosts.toByteArray()))
            val session = jsch.getSession(target.user, target.host, target.port).apply {
                setConfig("StrictHostKeyChecking", "yes")
                setConfig("PreferredAuthentications", "publickey")
                // Long enough for the speech service to finish a transcript (it allows itself 18 s).
                timeout = 25_000
                connect(8_000)
            }
            Log.i(TAG, "SSH session after ${(System.nanoTime() - started) / 1_000_000} ms: ${session.serverVersion}")
            return session
        }

        /** Starts `stctl bridge` on a connected session. Blocking: call off the main thread. */
        fun attach(session: com.jcraft.jsch.Session, ownsSession: Boolean = false): Bridge {
            val channel = session.openChannel("exec") as ChannelExec
            // The forced command replaces this; it only names what an unrestricted key would run.
            channel.setCommand("stctl bridge")
            val requests = channel.outputStream
            val replies = channel.inputStream.bufferedReader()
            channel.connect(8_000)
            return Bridge(session, channel, replies, requests, ownsSession)
        }
    }
}

/**
 * The TV's own Ed25519 key, made on first use and kept in the app's private storage. Only its public half
 * leaves the TV, copied to the app's shared folder for pairing.
 */
object BridgeKey {
    private const val NAME = "st-bridge"

    @Synchronized
    fun ensure(context: Context): Pair<ByteArray, ByteArray> {
        val private = File(context.filesDir, NAME)
        val public = File(context.filesDir, "$NAME.pub")
        if (!private.exists() || !public.exists()) {
            Bridge // loads the Bouncy Castle configuration
            // A paired key is never replaced: a missing public half is derived from it again.
            val pair = if (private.exists()) KeyPair.load(JSch(), private.readBytes(), null)
            else KeyPair.genKeyPair(JSch(), KeyPair.ED25519)
            try {
                if (!private.exists()) {
                    // OpenSSH's own format: JSch's older PEM writer has no Ed25519 support.
                    val secret = ByteArrayOutputStream().also { pair.writeOpenSSHv1PrivateKey(it, null, "st-tv") }.toByteArray()
                    File(context.filesDir, "$NAME.tmp").apply { writeBytes(secret); renameTo(private) }
                }
                public.writeBytes(ByteArrayOutputStream().also { pair.writePublicKey(it, "st-tv") }.toByteArray())
            } finally {
                pair.dispose()
            }
        }
        context.getExternalFilesDir(null)?.let { File(it, "$NAME.pub").writeBytes(public.readBytes()) }
        return private.readBytes() to public.readBytes()
    }
}
