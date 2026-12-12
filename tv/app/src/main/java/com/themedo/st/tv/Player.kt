package com.themedo.st.tv

import android.os.SystemClock
import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.ui.PlayerView
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import coil3.compose.AsyncImage
import kotlinx.coroutines.delay
import java.util.Date

/** Where focus goes when the controls appear: the play button, or the time bar after a skip. */
enum class OverlayFocus { Play, Seek }

private enum class TrackPanel { Subtitles, Audio }

/** Up next appears this long before an episode ends, and starts the next one this many seconds after it ends. */
private const val UP_NEXT_MS = 30_000L
private const val UP_NEXT_COUNTDOWN = 10

/** What the player screen shows; the activity owns playback and writes here. */
class PlayerUi {
    var item by mutableStateOf<Item?>(null)
    var next by mutableStateOf<Item?>(null)
    var position by mutableLongStateOf(0)
    var duration by mutableLongStateOf(0)
    var buffered by mutableLongStateOf(0)
    var playing by mutableStateOf(false)
    /** Playing or about to (while it buffers); decides between the pause and play glyphs. */
    var wantsToPlay by mutableStateOf(true)
    var buffering by mutableStateOf(true)
    var ended by mutableStateOf(false)
    var tracks by mutableStateOf(Tracks.EMPTY)
    var overlay by mutableStateOf(false)
    var focusTarget by mutableStateOf(OverlayFocus.Play)
    /** Changes whenever the controls are asked for, to move focus again. */
    var focusToken by mutableIntStateOf(0)
    /** Last key press, to keep the controls up while the remote is in use. */
    var touchedAt by mutableLongStateOf(0)
    var upNextDismissed by mutableStateOf(false)

    val upNextVisible: Boolean
        get() = next != null && !upNextDismissed && (ended || (duration > 0 && duration - position <= UP_NEXT_MS))

    fun show(target: OverlayFocus = OverlayFocus.Play) {
        focusTarget = target
        overlay = true
        focusToken++
        touch()
    }

    fun touch() {
        touchedAt = SystemClock.uptimeMillis()
    }

    fun reset() {
        item = null
        next = null
        position = 0
        duration = 0
        ended = false
        buffering = true
        upNextDismissed = false
    }

    fun sync(player: Player) {
        playing = player.isPlaying
        wantsToPlay = player.playWhenReady
        buffering = player.playbackState == Player.STATE_BUFFERING || player.playbackState == Player.STATE_IDLE
        player.duration.takeIf { it != C.TIME_UNSET }?.let { duration = it }
    }
}

class PlayerActions(
    val togglePlay: () -> Unit,
    val seekBy: (Long) -> Unit,
    val playNext: () -> Unit,
    val exit: () -> Unit,
    /** A subtitle track, or null to switch subtitles off. */
    val chooseSubtitles: (Tracks.Group?, Int) -> Unit,
    val chooseAudio: (Tracks.Group, Int) -> Unit,
)

@Composable
fun PlayerScreen(player: Player, ui: PlayerUi, server: String, actions: PlayerActions) {
    var panel by remember { mutableStateOf<TrackPanel?>(null) }

    LaunchedEffect(player) {
        while (true) {
            ui.position = player.currentPosition.coerceAtLeast(0)
            ui.buffered = player.bufferedPosition.coerceAtLeast(0)
            delay(if (ui.overlay) 250 else 1_000)
        }
    }
    // The controls fade after a few quiet seconds while playing, and stay while paused.
    LaunchedEffect(ui.overlay, ui.touchedAt, ui.wantsToPlay, panel) {
        if (ui.overlay && ui.wantsToPlay && panel == null) {
            delay(5_000)
            ui.overlay = false
        }
    }
    BackHandler {
        when {
            ui.overlay && !ui.ended -> ui.overlay = false
            ui.upNextVisible && !ui.ended -> ui.upNextDismissed = true
            else -> actions.exit()
        }
    }

    Box(
        Modifier.fillMaxSize().background(Color.Black).onPreviewKeyEvent {
            ui.touch()
            false
        },
    ) {
        AndroidView(
            factory = { context ->
                PlayerView(context).apply {
                    useController = false
                    keepScreenOn = true
                    setShutterBackgroundColor(android.graphics.Color.BLACK)
                    this.player = player
                }
            },
            modifier = Modifier.fillMaxSize(),
        )
        if (ui.buffering && !ui.ended) Spinner(Modifier.align(Alignment.Center))
        AnimatedVisibility(ui.overlay && !ui.ended, enter = fadeIn(), exit = fadeOut()) {
            Controls(ui, actions, onPanel = { panel = it })
        }
        if (ui.upNextVisible && (!ui.overlay || ui.ended)) {
            UpNext(ui, server, actions, Modifier.align(Alignment.BottomEnd))
        }
    }

    panel?.let { kind ->
        val type = if (kind == TrackPanel.Subtitles) C.TRACK_TYPE_TEXT else C.TRACK_TYPE_AUDIO
        val options = trackOptions(ui.tracks, type)
        val subtitles = kind == TrackPanel.Subtitles
        val labels = (if (subtitles) listOf("Off") else emptyList()) + options.map { it.label }
        val current = options.indexOfFirst { it.selected }
        ChoicePanel(
            if (subtitles) "Subtitles" else "Sound",
            labels,
            selected = if (subtitles) current + 1 else current.coerceAtLeast(0),
            onChoose = { index ->
                if (subtitles) {
                    if (index == 0) actions.chooseSubtitles(null, 0)
                    else options[index - 1].let { actions.chooseSubtitles(it.group, it.index) }
                } else {
                    options[index].let { actions.chooseAudio(it.group, it.index) }
                }
                panel = null
            },
            onDismiss = { panel = null },
        )
    }
}

@Composable
private fun Controls(ui: PlayerUi, actions: PlayerActions, onPanel: (TrackPanel) -> Unit) {
    val play = remember { FocusRequester() }
    val seek = remember { FocusRequester() }
    LaunchedEffect(ui.focusToken) {
        val target = if (ui.focusTarget == OverlayFocus.Seek) seek else play
        repeat(25) {
            delay(40)
            if (target.tryFocus()) return@LaunchedEffect
        }
    }
    val item = ui.item
    Box(Modifier.fillMaxSize()) {
        Box(
            Modifier.fillMaxWidth().height(170.dp)
                .background(Brush.verticalGradient(listOf(Color(0xD9000000), Color.Transparent))),
        )
        Box(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(250.dp)
                .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE6000000)))),
        )
        Row(
            Modifier.fillMaxWidth().padding(start = EdgeH, end = EdgeH, top = EdgeV),
            verticalAlignment = Alignment.Top,
        ) {
            Column(Modifier.weight(1f)) {
                if (item != null) {
                    Text(item.title, fontSize = 26.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val sub = if (item.isEpisode) {
                        listOfNotNull(item.episodeCode, item.name.takeIf { it.isNotBlank() }).joinToString("  ·  ")
                    } else {
                        listOfNotNull(item.year?.toString(), item.officialRating).joinToString("  ·  ")
                    }
                    if (sub.isNotEmpty()) Text(sub, fontSize = 15.sp, color = Muted, modifier = Modifier.padding(top = 2.dp))
                }
            }
            BrandClock()
        }
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(start = EdgeH, end = EdgeH, bottom = EdgeV)) {
            SeekBar(ui, actions, Modifier.focusRequester(seek).focusProperties { down = play })
            Row(Modifier.fillMaxWidth().padding(top = 4.dp)) {
                Text(clockText(ui.position), fontSize = 13.sp, color = Muted)
                Spacer(Modifier.weight(1f))
                if (ui.duration > 0) {
                    val left = (ui.duration - ui.position).coerceAtLeast(0)
                    Text("−${clockText(left)}  ·  Ends at ${endsAt(left)}", fontSize = 13.sp, color = Muted)
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(top = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RoundButton(Glyphs.Back10, "10", "Back 10 seconds", onClick = { actions.seekBy(-10_000) })
                RoundButton(
                    if (ui.wantsToPlay) Glyphs.Pause else Glyphs.Play, null, if (ui.wantsToPlay) "Pause" else "Play",
                    onClick = actions.togglePlay, modifier = Modifier.focusRequester(play), large = true,
                )
                RoundButton(Glyphs.Forward30, "30", "Forward 30 seconds", onClick = { actions.seekBy(30_000) })
                Spacer(Modifier.weight(1f))
                val subtitles = trackOptions(ui.tracks, C.TRACK_TYPE_TEXT)
                if (subtitles.isNotEmpty()) {
                    val current = subtitles.firstOrNull { it.selected }?.short ?: "Off"
                    ActionButton("Subtitles: $current", Glyphs.Subtitles, onClick = { onPanel(TrackPanel.Subtitles) })
                }
                val audio = trackOptions(ui.tracks, C.TRACK_TYPE_AUDIO)
                if (audio.size > 1) {
                    val current = audio.firstOrNull { it.selected }?.short ?: "Auto"
                    ActionButton("Sound: $current", Glyphs.Audio, onClick = { onPanel(TrackPanel.Audio) })
                }
                if (ui.next != null) ActionButton("Next episode", Glyphs.Next, onClick = actions.playNext)
            }
        }
    }
}

/** The time bar. With focus, Left and Right skip, faster the longer they are held. */
@Composable
private fun SeekBar(ui: PlayerUi, actions: PlayerActions, modifier: Modifier = Modifier) {
    var focused by remember { mutableStateOf(false) }
    BoxWithConstraints(
        modifier.fillMaxWidth().height(22.dp)
            .onFocusChanged { focused = it.isFocused }
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                val repeat = event.nativeKeyEvent.repeatCount
                val step = when {
                    repeat > 40 -> 120_000L
                    repeat > 12 -> 30_000L
                    else -> 10_000L
                }
                when (event.key) {
                    Key.DirectionLeft -> { actions.seekBy(-step); true }
                    Key.DirectionRight -> { actions.seekBy(step); true }
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> { actions.togglePlay(); true }
                    else -> false
                }
            }
            .focusable(),
        contentAlignment = Alignment.CenterStart,
    ) {
        val duration = ui.duration.coerceAtLeast(1)
        val played = (ui.position.toFloat() / duration).coerceIn(0f, 1f)
        val buffered = (ui.buffered.toFloat() / duration).coerceIn(0f, 1f)
        val height = if (focused) 8.dp else 4.dp
        Box(Modifier.fillMaxWidth().height(height).clip(RoundedCornerShape(4.dp)).background(Color(0x33FFFFFF))) {
            Box(Modifier.fillMaxHeight().fillMaxWidth(buffered).background(Color(0x33FFFFFF)))
            Box(Modifier.fillMaxHeight().fillMaxWidth(played).background(Accent))
        }
        if (focused) {
            Box(Modifier.offset(x = maxWidth * played - 9.dp).size(18.dp).background(Color.White, CircleShape))
        }
    }
}

@Composable
private fun RoundButton(
    icon: ImageVector,
    number: String?,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    large: Boolean = false,
) {
    Button(
        onClick = onClick,
        modifier = modifier.size(if (large) 60.dp else 50.dp),
        shape = ButtonDefaults.shape(CircleShape),
        contentPadding = PaddingValues(0.dp),
        scale = ButtonDefaults.scale(focusedScale = 1.1f),
        colors = ButtonDefaults.colors(
            containerColor = Color(0x33FFFFFF),
            contentColor = Color.White,
            focusedContainerColor = Color.White,
            focusedContentColor = Background,
        ),
    ) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = description, modifier = Modifier.size(if (large) 32.dp else 28.dp))
            if (number != null) {
                Text(number, fontSize = 8.sp, fontWeight = FontWeight.Bold, modifier = Modifier.offset(y = 2.dp))
            }
        }
    }
}

/** The next episode, shown for the last half minute; after the end it starts by itself. */
@Composable
private fun UpNext(ui: PlayerUi, server: String, actions: PlayerActions, modifier: Modifier = Modifier) {
    val next = ui.next ?: return
    val button = remember { FocusRequester() }
    var countdown by remember(ui.ended) { mutableIntStateOf(UP_NEXT_COUNTDOWN) }
    LaunchedEffect(ui.overlay) {
        if (ui.overlay) return@LaunchedEffect
        repeat(25) {
            delay(60)
            if (button.tryFocus()) return@LaunchedEffect
        }
    }
    LaunchedEffect(ui.ended) {
        if (!ui.ended) return@LaunchedEffect
        while (countdown > 0) {
            delay(1_000)
            countdown--
        }
        actions.playNext()
    }
    Row(
        modifier.padding(end = EdgeH, bottom = EdgeV + 8.dp).width(470.dp)
            .background(Color(0xEB161B23), RoundedCornerShape(12.dp)).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AsyncImage(
            model = imageUrl(server, next, ImageShape.Landscape, 400),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.size(160.dp, 90.dp).clip(RoundedCornerShape(8.dp)).background(CardColor),
        )
        Column(Modifier.padding(start = 14.dp)) {
            Text("Up next", fontSize = 12.sp, color = Accent, fontWeight = FontWeight.Medium)
            Text(
                listOfNotNull(next.episodeCode, next.name.takeIf { it.isNotBlank() }).joinToString("  ·  "),
                fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 2.dp),
            )
            ActionButton(
                if (ui.ended) "Play now · $countdown" else "Play now", Glyphs.Play, onClick = actions.playNext,
                modifier = Modifier.padding(top = 10.dp).focusRequester(button), primary = true,
            )
        }
    }
}

@Composable
private fun Spinner(modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "spinner")
    val angle by transition.animateFloat(
        0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart), label = "angle",
    )
    Canvas(modifier.size(44.dp)) {
        val stroke = 4.dp.toPx()
        drawArc(
            Accent, startAngle = angle, sweepAngle = 270f, useCenter = false,
            topLeft = Offset(stroke / 2, stroke / 2), size = Size(size.width - stroke, size.height - stroke),
            style = Stroke(width = stroke, cap = StrokeCap.Round),
        )
    }
}

/** One choosable audio or subtitle track. */
private class TrackOption(val group: Tracks.Group, val index: Int, val label: String, val short: String, val selected: Boolean)

private fun trackOptions(tracks: Tracks, type: Int): List<TrackOption> = tracks.groups
    .filter { it.type == type }
    .flatMap { group ->
        (0 until group.length).filter { group.isTrackSupported(it) }.map { index ->
            val format = group.getTrackFormat(index)
            val language = languageName(format.language)
            val name = format.label?.takeIf { it.isNotBlank() && !it.equals(language, ignoreCase = true) }
            val details = buildList {
                if (format.selectionFlags and C.SELECTION_FLAG_FORCED != 0) add("forced")
                if (type == C.TRACK_TYPE_AUDIO) channels(format)?.let(::add)
            }
            val short = language ?: name ?: "Track ${index + 1}"
            val label = (listOfNotNull(short, name.takeIf { language != null }) + details).joinToString("  ·  ")
            TrackOption(group, index, label, short, group.isTrackSelected(index))
        }
    }

private fun channels(format: Format): String? = when {
    format.channelCount >= 8 -> "7.1"
    format.channelCount >= 6 -> "5.1"
    format.channelCount == 2 -> "Stereo"
    format.channelCount == 1 -> "Mono"
    else -> null
}

/** 1:07:01 or 4:05. */
private fun clockText(ms: Long): String {
    val total = ms / 1000
    val h = total / 3600
    val m = total % 3600 / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

@Composable
private fun endsAt(leftMs: Long): String =
    DateFormat.getTimeFormat(LocalContext.current).format(Date(System.currentTimeMillis() + leftMs))
