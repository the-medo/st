package com.themedo.st.tv

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.tv.material3.Text
import coil3.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** What the player screen shows. Positions are seconds into the whole book. */
data class BookPlayerUi(
    val book: BookItem? = null,
    val position: Double = 0.0,
    val playing: Boolean = false,
    val buffering: Boolean = true,
    val finished: Boolean = false,
    val error: String? = null,
)

/**
 * Plays an audiobook from Audiobookshelf through the TV's tunnel and keeps Audiobookshelf's progress up to
 * date, so the phone or the web player carries on where the TV stopped. Remote: OK pauses, left goes back
 * 10 seconds, right forward 30, up and down move between chapters, Back closes.
 */
@OptIn(UnstableApi::class)
class BookPlayerActivity : ComponentActivity() {
    private var exo: ExoPlayer? = null
    private var book: BookItem? = null
    private var tracks: List<BookTrack> = emptyList()
    private val ui = mutableStateOf(BookPlayerUi())
    private var ticker: Job? = null
    private var lastSaved = -1.0
    private var held = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val id = intent.getStringExtra(EXTRA_ID) ?: return finish()
        val start = intent.getDoubleExtra(EXTRA_START, -1.0).takeIf { it >= 0 }
        StLink.hold()
        held = true
        setContent { StTvTheme { BookPlayerScreen(ui.value) } }
        lifecycleScope.launch { open(id, start) }
    }

    private suspend fun open(id: String, start: Double?) {
        try {
            val item = Books.item(this, id)
            val saved = if (start == null) Books.progressOf(this, id) else null
            book = item
            tracks = item.media.tracks.sortedBy { it.startOffset }
            if (tracks.isEmpty()) {
                ui.value = ui.value.copy(book = item, buffering = false, error = "This book has no audio to play.")
                return
            }
            val from = start ?: saved?.takeIf { !it.isFinished }?.currentTime ?: 0.0
            ui.value = BookPlayerUi(book = item, position = from)
            val player = ExoPlayer.Builder(this)
                .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(Books.client(this))))
                .setAudioAttributes(
                    AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(),
                    true,
                )
                .build()
            exo = player
            player.addListener(object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    if (!isPlaying) save()
                    refresh()
                }

                override fun onPlaybackStateChanged(state: Int) {
                    if (state == Player.STATE_ENDED) {
                        save(finished = true)
                        ui.value = ui.value.copy(finished = true)
                    }
                    refresh()
                }

                override fun onPlayerError(error: PlaybackException) {
                    Log.w(TAG, "playback failed", error)
                    ui.value = ui.value.copy(buffering = false, error = "Playback stopped: ${error.errorCodeName}")
                }
            })
            val (index, offset) = trackAt(tracks, from)
            player.setMediaItems(
                tracks.map { MediaItem.Builder().setUri(BOOKS_BASE + it.contentUrl).setMimeType(it.mimeType).build() },
                index,
                (offset * 1000).toLong(),
            )
            player.prepare()
            player.playWhenReady = true
            ticker = lifecycleScope.launch {
                var sinceSave = 0
                while (isActive) {
                    refresh()
                    delay(500)
                    if (player.isPlaying && ++sinceSave >= 40) {
                        sinceSave = 0
                        save()
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "opening the book failed", e)
            ui.value = ui.value.copy(buffering = false, error = "Audiobookshelf isn't reachable: ${e.message}")
        }
    }

    /** Seconds into the whole book. */
    private fun position(): Double {
        val player = exo ?: return ui.value.position
        val track = tracks.getOrNull(player.currentMediaItemIndex) ?: return ui.value.position
        return track.startOffset + player.currentPosition / 1000.0
    }

    private fun refresh() {
        val player = exo ?: return
        ui.value = ui.value.copy(
            position = position(),
            playing = player.isPlaying,
            buffering = player.playbackState == Player.STATE_BUFFERING,
            error = if (player.isPlaying) null else ui.value.error,
        )
    }

    private fun seekTo(seconds: Double) {
        val player = exo ?: return
        val end = tracks.last().let { it.startOffset + it.duration }
        val (index, offset) = trackAt(tracks, seconds.coerceIn(0.0, (end - 1).coerceAtLeast(0.0)))
        player.seekTo(index, (offset * 1000).toLong())
        ui.value = ui.value.copy(finished = false)
        refresh()
    }

    /** Back to the start of the chapter, or to the one before when only just into it. */
    private fun previousChapter() {
        val chapters = book?.media?.chapters.orEmpty()
        val now = position()
        val current = chapterAt(chapters, now) ?: return seekTo(now - 10)
        val target = if (now - chapters[current].start > 5 || current == 0) current else current - 1
        seekTo(chapters[target].start)
    }

    private fun nextChapter() {
        val chapters = book?.media?.chapters.orEmpty()
        val current = chapterAt(chapters, position()) ?: return seekTo(position() + 30)
        chapters.getOrNull(current + 1)?.let { seekTo(it.start) }
    }

    /** Hands Audiobookshelf the position; done off the main thread and kept going if the screen closes. */
    private fun save(finished: Boolean = false) {
        val item = book ?: return
        val seconds = if (finished) item.media.duration else position()
        if (!finished && (seconds < 1 || kotlin.math.abs(seconds - lastSaved) < 1)) return
        lastSaved = seconds
        val duration = item.media.duration.takeIf { it > 0 } ?: tracks.lastOrNull()?.let { it.startOffset + it.duration } ?: 0.0
        val context = applicationContext
        Thread {
            runCatching { Books.saveProgress(context, item.id, seconds, duration, finished) }
                .onFailure { Log.w(TAG, "saving progress failed", it) }
        }.start()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val player = exo
        if (event.action != KeyEvent.ACTION_DOWN || player == null) return super.dispatchKeyEvent(event)
        when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE -> if (event.repeatCount == 0) {
                if (player.isPlaying) player.pause() else {
                    if (player.playbackState == Player.STATE_ENDED) seekTo(0.0)
                    if (player.playbackState == Player.STATE_IDLE) player.prepare()
                    player.play()
                }
            }
            KeyEvent.KEYCODE_MEDIA_PLAY -> player.play()
            KeyEvent.KEYCODE_MEDIA_PAUSE -> player.pause()
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND -> seekTo(position() - 10)
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> seekTo(position() + 30)
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> if (event.repeatCount == 0) previousChapter()
            KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT -> if (event.repeatCount == 0) nextChapter()
            else -> return super.dispatchKeyEvent(event)
        }
        return true
    }

    override fun onStop() {
        super.onStop()
        // Leaving the player (Home, another app, the TV going to sleep) pauses the book where it is.
        exo?.pause()
        save()
    }

    override fun onDestroy() {
        ticker?.cancel()
        exo?.release()
        exo = null
        if (held) StLink.release()
        held = false
        super.onDestroy()
    }

    companion object {
        private const val TAG = "StBookPlayer"
        private const val EXTRA_ID = "book"
        private const val EXTRA_START = "start"

        /** Plays [id] from [start] seconds, or from where listening last got to when [start] is null. */
        fun intent(context: Context, id: String, start: Double?): Intent =
            Intent(context, BookPlayerActivity::class.java).putExtra(EXTRA_ID, id)
                .apply { if (start != null) putExtra(EXTRA_START, start) }
    }
}

fun clockTime(seconds: Double): String {
    val total = seconds.coerceAtLeast(0.0).toLong()
    val h = total / 3600
    val m = total % 3600 / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

@Composable
private fun BookPlayerScreen(ui: BookPlayerUi) {
    val context = LocalContext.current
    val book = ui.book
    Box(Modifier.fillMaxSize().background(Background)) {
        if (book != null) {
            // The cover, dimmed, fills the screen behind the controls.
            AsyncImage(
                model = book.coverUrl, imageLoader = BookCovers.loader(context), contentDescription = null,
                contentScale = ContentScale.Crop, alpha = 0.18f, modifier = Modifier.fillMaxSize(),
            )
            Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(Background, Color(0x990E1116)))))
        }
        Row(
            Modifier.align(Alignment.Center).padding(horizontal = 96.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(300.dp).clip(RoundedCornerShape(10.dp)).background(CardColor)) {
                if (book != null) {
                    AsyncImage(
                        model = book.coverUrl, imageLoader = BookCovers.loader(context), contentDescription = book.title,
                        contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize(),
                    )
                }
            }
            Spacer(Modifier.width(48.dp))
            Column(Modifier.weight(1f)) {
                if (book == null) {
                    Text(ui.error ?: "Opening the book…", fontSize = 18.sp, color = Muted)
                    return@Column
                }
                Text(book.title, fontSize = 28.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                book.author?.let { Text(it, fontSize = 16.sp, color = Muted, modifier = Modifier.padding(top = 4.dp)) }
                Spacer(Modifier.height(28.dp))
                val chapters = book.media.chapters
                val index = chapterAt(chapters, ui.position)
                val chapter = index?.let { chapters[it] }
                val (from, to) = chapter?.let { it.start to it.end } ?: (0.0 to book.media.duration)
                if (chapter != null) {
                    Text(
                        chapter.title.ifBlank { "Chapter ${index + 1}" }, fontSize = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    Text("Chapter ${index + 1} of ${chapters.size}", fontSize = 12.sp, color = Faint, modifier = Modifier.padding(top = 2.dp))
                }
                val span = (to - from).coerceAtLeast(1.0)
                ProgressBar(
                    ((ui.position - from) / span).toFloat().coerceIn(0f, 1f),
                    Modifier.padding(top = 12.dp).fillMaxWidth().clip(RoundedCornerShape(2.dp)),
                )
                Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(clockTime(ui.position - from), fontSize = 12.sp, color = Muted)
                    Text("−" + clockTime(to - ui.position), fontSize = 12.sp, color = Muted)
                }
                val left = (book.media.duration - ui.position).coerceAtLeast(0.0)
                Text(
                    if (ui.finished) "Finished" else "${bookDuration(left)} left in the book",
                    fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 18.dp),
                )
                Text(
                    ui.error ?: when {
                        ui.buffering -> "Loading…"
                        ui.playing -> "Playing"
                        ui.finished -> "Press OK to listen again"
                        else -> "Paused"
                    },
                    fontSize = 15.sp, color = if (ui.error != null) Color(0xFFFFB4A9) else Accent,
                    modifier = Modifier.padding(top = 22.dp),
                )
                Text(
                    "OK pause  ·  ◀ 10 s  ·  30 s ▶  ·  ▲ ▼ chapters  ·  Back closes",
                    fontSize = 12.sp, color = Faint, modifier = Modifier.padding(top = 10.dp),
                )
            }
        }
    }
}
