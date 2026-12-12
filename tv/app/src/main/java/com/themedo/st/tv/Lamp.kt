package com.themedo.st.tv

import android.content.Context
import android.os.SystemClock
import android.util.Log
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/*
 * The living-room floor lamp, as on the phone widget: three bulbs on one pole, top to bottom. S.T. switches
 * them through the household device dashboard (the bridge's `lamp` request); the TV only ever names a bulb
 * and on or off.
 */

@Serializable
data class LampBulb(val id: String, val name: String = "", val on: Boolean = false, val available: Boolean = false)

@Serializable
data class LampReply(val bulbs: List<LampBulb> = emptyList(), val problem: String? = null)

val lampPositions = listOf("Top", "Middle", "Bottom")

object Lamp {
    /** Blocking: call off the main thread. */
    fun read(context: Context): LampReply =
        json.decodeFromJsonElement(LampReply.serializer(), StLink.call(context, buildJsonObject { put("op", "lamp") }))

    /** Switches one bulb, or every bulb when [bulb] is null. Blocking: call off the main thread. */
    fun set(context: Context, bulb: String?, on: Boolean): LampReply = json.decodeFromJsonElement(
        LampReply.serializer(),
        StLink.call(context, buildJsonObject {
            put("op", "lamp")
            if (bulb != null) put("bulb", bulb)
            put("on", on)
        }),
    )
}

/** What pressing OK on a bulb asks for: the other state; holding OK switches them all, on unless all are. */
fun lampAllTarget(bulbs: List<LampBulb>): Boolean = !bulbs.filter { it.available }.let { lit -> lit.isNotEmpty() && lit.all { it.on } }

/**
 * What the lamp tile shows, and what is still to be sent. S.T.'s reports are taken as they come, except for a
 * bulb changed here after the report was asked for: a report already on its way when OK was pressed knows
 * nothing of that press. A bulb being switched shows what was asked until its own command comes back, so
 * pressing several bulbs quickly never shows (or toggles from) a stale state. Each bulb has at most one
 * command on its way; pressing it again meanwhile queues the latest wish behind that command.
 * Not thread-safe: use it from the main thread.
 */
class LampState {
    private var reported: List<LampBulb> = emptyList()
    /** What was asked for each bulb, until a command for exactly that comes back. */
    private val wanted = mutableMapOf<String, Boolean>()
    /** The command on its way for each bulb. */
    private val sending = mutableMapOf<String, Boolean>()
    /** When each bulb last changed here, in [tick]s. */
    private val touched = mutableMapOf<String, Long>()
    private var tick = 0L

    val bulbs: List<LampBulb> get() = reported.map { b -> wanted[b.id]?.let { b.copy(on = it) } ?: b }

    /** Taken when a request starts; its report then only covers bulbs left alone since. */
    fun mark(): Long = tick

    /** A report from S.T., asked for at [since]. */
    fun report(bulbs: List<LampBulb>, since: Long) {
        val before = reported.associateBy { it.id }
        reported = bulbs.map { b -> before[b.id]?.takeIf { (touched[b.id] ?: -1L) > since } ?: b }
    }

    /** Asks for [on] on [id]. Returns what to send now, or null while a command for the bulb is on its way. */
    fun want(id: String, on: Boolean): Boolean? {
        wanted[id] = on
        touched[id] = ++tick
        return next(id)
    }

    /**
     * [id]'s command for [on], sent at [since], came back with S.T.'s report, or null when it failed. Returns a
     * follow-up to send when the bulb was pressed again meanwhile.
     */
    fun done(id: String, on: Boolean, report: List<LampBulb>?, since: Long): Boolean? {
        sending.remove(id)
        if (report != null) {
            report(report, since)
            // Only one command per bulb is ever out, so its reply is the newest word on that bulb.
            report.firstOrNull { it.id == id }?.let { mine -> reported = reported.map { if (it.id == id) mine else it } }
        }
        if (wanted[id] == on) {
            // Settled: from now on the bulb shows what S.T. reported back, and older reports don't count.
            wanted.remove(id)
            touched[id] = ++tick
        }
        return next(id)
    }

    private fun next(id: String): Boolean? {
        if (id in sending) return null
        val on = wanted[id] ?: return null
        sending[id] = on
        return on
    }
}

class LampModel(
    val bulbs: List<LampBulb>,
    val problem: String?,
    val toggle: (Int) -> Unit,
    val toggleAll: () -> Unit,
    /** Reads the lamp again, when focus comes to it and nothing was read in the last few seconds. */
    val refresh: () -> Unit = {},
)

/**
 * The lamp's state while the home screen is on screen: read when it comes up, every half minute and when focus
 * comes to the tile. A press shows at once and goes out at once, each bulb on a bridge line of its own, so
 * bulbs pressed one after another switch together instead of waiting their turn. Null when the TV isn't
 * paired.
 */
@Composable
fun rememberLamp(): LampModel? {
    val context = LocalContext.current
    if (!remember { StLink.available(context) }) return null
    val state = remember { LampState() }
    var bulbs by remember { mutableStateOf(emptyList<LampBulb>()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var reading by remember { mutableStateOf(false) }
    var lastRead by remember { mutableLongStateOf(0L) }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle

    suspend fun read() {
        if (reading) return
        reading = true
        val since = state.mark()
        try {
            val reply = withContext(Dispatchers.IO) { Lamp.read(context) }
            state.report(reply.bulbs, since)
            problem = reply.problem
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("StLamp", "reading the lamp failed", e)
            problem = (e as? BridgeError)?.message ?: "S.T. isn't reachable"
        } finally {
            reading = false
            lastRead = SystemClock.elapsedRealtime()
            bulbs = state.bulbs
        }
    }

    LaunchedEffect(Unit) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                read()
                delay(30_000)
            }
        }
    }

    fun send(id: String, on: Boolean) {
        val since = state.mark()
        val name = lampPositions.getOrNull(state.bulbs.indexOfFirst { it.id == id }) ?: id
        scope.launch {
            val started = SystemClock.elapsedRealtime()
            val reply = try {
                withContext(Dispatchers.IO) { Lamp.set(context, id, on) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("StLamp", "switching $name failed", e)
                Toast.makeText(context, "Couldn't switch the lamp: ${e.message}", Toast.LENGTH_SHORT).show()
                null
            }
            Log.i("StLamp", "$name ${if (on) "on" else "off"}: ${SystemClock.elapsedRealtime() - started} ms" +
                (reply?.problem?.let { " ($it)" } ?: ""))
            if (reply != null) {
                problem = reply.problem
                reply.problem?.let { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
            }
            state.done(id, on, reply?.bulbs, since)?.let { send(id, it) }
            bulbs = state.bulbs
        }
    }

    fun want(id: String, on: Boolean) {
        state.want(id, on)?.let { send(id, it) }
    }

    return LampModel(
        bulbs = bulbs,
        problem = problem,
        toggle = { index ->
            state.bulbs.getOrNull(index)?.takeIf { it.available }?.let { want(it.id, !it.on) }
            bulbs = state.bulbs
        },
        toggleAll = {
            val on = lampAllTarget(state.bulbs)
            state.bulbs.filter { it.available && it.on != on }.forEach { want(it.id, on) }
            bulbs = state.bulbs
        },
        refresh = {
            if (!reading && SystemClock.elapsedRealtime() - lastRead > 5_000) scope.launch { read() }
        },
    )
}

/*
 * The drawing, after the phone widget's (widgets/…/drawable/lamp_silhouette.xml): a 96 × 177 pole with
 * three shades, drawn here with larger shades so they read from the sofa.
 */
private const val VIEW_W = 96f
private const val VIEW_H = 177f
private const val SHADE_SCALE = 1.35f
/** The drawing's shapes, made on first use (they need Android's graphics, which unit tests don't have). */
private object LampShapes {
    private fun path(data: String) = PathParser().parsePathString(data).toPath()
    val pole = path(
        "M44,18q0,-2 3.5,0v146h-3.5z M46,30h12v2.7h-12z M29,77h17v2.7h-17z M46,120h14v2.7h-14z M28,166q18,-4 36,0v3q-18,4 -36,0z",
    )
    val shade = path("M-8,-10q8,-2.6 16,0v19q-8,3.5 -16,0z")
    val rim = path("M-7.6,9q7.6,-2.5 15.2,0q-7.6,3.6 -15.2,0z")
    val beam = path("M-7.6,9h15.2l13,35h-41.2z")
    val beamBrush = Brush.verticalGradient(
        0f to Color(0xFFFFF2CA), 0.45f to Color(0xC6FFDB92), 1f to Color(0x00FFD17F), startY = 9f, endY = 44f,
    )
}

/** Where each shade hangs, and its tilt. */
private val shades = listOf(Triple(58f, 35f, -17f), Triple(30f, 80f, 17f), Triple(60f, 123f, -17f))

private fun DrawScope.drawLamp(bulbs: List<LampBulb>, focused: Int) {
    val k = size.height / VIEW_H
    translate(left = (size.width - VIEW_W * k) / 2) {
        scale(k, k, pivot = Offset.Zero) {
            drawPath(LampShapes.pole, Color(0xFFA5B0A7))
            shades.forEachIndexed { i, (x, y, tilt) ->
                val bulb = bulbs.getOrNull(i)
                val on = bulb?.on == true && bulb.available
                translate(x, y) {
                    rotate(tilt, pivot = Offset.Zero) {
                        scale(SHADE_SCALE, SHADE_SCALE, pivot = Offset.Zero) {
                            if (on) drawPath(LampShapes.beam, LampShapes.beamBrush)
                            val shade = when {
                                bulb?.available == false -> Color(0xFF5C6660)
                                on -> Color(0xFFFFF4D6)
                                else -> Color(0xFFB9C3BA)
                            }
                            drawPath(LampShapes.shade, shade)
                            drawPath(LampShapes.rim, if (on) Color.White else Color(0xFF56635C))
                            if (i == focused) drawPath(LampShapes.shade, Color.White, style = Stroke(width = 2.2f))
                        }
                    }
                }
            }
        }
    }
}

/**
 * The lamp on the home screen. Up and down move between its three bulbs like the other tiles, OK switches
 * the one in focus, and holding OK switches them all.
 */
@Composable
fun LampTile(lamp: LampModel, onFocus: () -> Unit, modifier: Modifier = Modifier) {
    var focused by remember { mutableIntStateOf(-1) }
    val shape = RoundedCornerShape(6.dp)
    Box(
        modifier
            .size(100.dp, 132.dp)
            .background(Color(0xFF242B35), shape)
            .then(if (focused >= 0) Modifier.border(BorderStroke(2.dp, Color.White), shape) else Modifier),
    ) {
        Canvas(Modifier.padding(top = 6.dp).fillMaxWidth().height(104.dp)) { drawLamp(lamp.bulbs, focused) }
        // One full-width row per bulb, so up and down step through them in order whichever side each hangs.
        Column(Modifier.padding(top = 6.dp).fillMaxWidth().height(104.dp)) {
            listOf(34.dp, 26.dp, 44.dp).forEachIndexed { i, height ->
                Surface(
                    onClick = { lamp.toggle(i) },
                    onLongClick = lamp.toggleAll,
                    modifier = Modifier.fillMaxWidth().height(height).onFocusChanged {
                        if (it.isFocused) {
                            if (focused < 0) lamp.refresh()
                            focused = i
                            onFocus()
                        } else if (focused == i) {
                            focused = -1
                        }
                    },
                    shape = ClickableSurfaceDefaults.shape(shape),
                    colors = ClickableSurfaceDefaults.colors(
                        containerColor = Color.Transparent,
                        focusedContainerColor = Color.Transparent,
                        pressedContainerColor = Color(0x22FFFFFF),
                    ),
                    scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
                ) {}
            }
        }
        Text(
            lampCaption(lamp, focused),
            fontSize = 10.sp,
            color = if (focused >= 0) Color.White else Muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp, start = 6.dp, end = 6.dp),
        )
    }
}

fun lampCaption(lamp: LampModel, focused: Int): String {
    val bulb = lamp.bulbs.getOrNull(focused)
    return when {
        bulb != null && !bulb.available -> "${lampPositions[focused]} · unavailable"
        bulb != null -> "${lampPositions[focused]} · ${if (bulb.on) "on" else "off"}"
        lamp.bulbs.isEmpty() -> lamp.problem ?: "Lamp"
        else -> when (val lit = lamp.bulbs.count { it.available && it.on }) {
            0 -> "Lamp · off"
            lamp.bulbs.size -> "Lamp · on"
            else -> "Lamp · $lit on"
        }
    }
}
