package com.themedo.st.tv

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.Tracks
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Plays Jellyfin items one after another (an episode, then the next) and keeps the server's resume
 * points up to date. The controls are drawn in Compose over a plain video view.
 */
class PlayerActivity : ComponentActivity() {
    private lateinit var api: Jellyfin
    private lateinit var session: Session
    private var exo: ExoPlayer? = null
    private val ui = PlayerUi()
    private var itemId: String? = null
    private var choice: PlaybackChoice? = null
    private var openJob: Job? = null
    private var progressJob: Job? = null
    private var leaving = false
    /** Keys whose press was handled here, so their release does not also click a button. */
    private val swallowed = mutableSetOf<Int>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        session = Session(this)
        val client = session.client()
        val id = intent.getStringExtra(EXTRA_ITEM_ID)
        if (client?.userId == null || id == null) {
            finish()
            return
        }
        api = client
        val http = DefaultHttpDataSource.Factory()
            .setDefaultRequestProperties(mapOf("Authorization" to api.authorization))
            .setConnectTimeoutMs(10_000)
            .setReadTimeoutMs(30_000)
        val player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(http))
            // Pauses while Talk to S.T. listens and answers, and carries on after.
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),
                true,
            )
            .build()
        // Skipping lands on the nearest keyframe: much faster over the network, a second or two off at most.
        player.setSeekParameters(SeekParameters.CLOSEST_SYNC)
        player.trackSelectionParameters = preferredTracks(player.trackSelectionParameters)
        player.addListener(object : Player.Listener {
            override fun onEvents(player: Player, events: Player.Events) = ui.sync(player)

            override fun onTracksChanged(tracks: Tracks) {
                ui.tracks = tracks
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) ended()
            }

            override fun onPlayerError(error: PlaybackException) {
                Log.w(TAG, "player error", error)
                fail("Playback failed: ${error.errorCodeName}")
            }
        })
        exo = player

        val actions = PlayerActions(
            togglePlay = ::togglePlay,
            seekBy = ::seekBy,
            playNext = ::playNext,
            exit = ::leave,
            chooseSubtitles = ::chooseSubtitles,
            chooseAudio = ::chooseAudio,
        )
        setContent { StTvTheme { PlayerScreen(player, ui, api.server, actions) } }
        open(id, intent.getLongExtra(EXTRA_START_MS, 0))
    }

    /** Starts an item, first closing the session of the one before it. */
    private fun open(id: String, startMs: Long) {
        val player = exo ?: return
        openJob?.cancel()
        endSession()
        itemId = id
        ui.reset()
        ui.show()
        openJob = lifecycleScope.launch {
            val item = runCatching { api.item(id) }
                .onFailure { if (it is CancellationException) throw it; Log.w(TAG, "item details failed", it) }
                .getOrNull()
            ui.item = item
            val profile = deviceProfile(decoderMimeTypes())
            val chosen = runCatching { choosePlayback(api.server, id, api.playbackInfo(id, profile)) }
                .onFailure { if (it is CancellationException) throw it; Log.w(TAG, "playback info failed", it) }
                .getOrNull()
            if (chosen == null) {
                fail("Jellyfin could not offer a stream for this item")
                return@launch
            }
            Log.i(TAG, "${chosen.playMethod} ${if (chosen.isHls) "HLS" else "file"} for $id, ${chosen.subtitles.size} subtitle files")
            choice = chosen
            val subtitles = chosen.subtitles.map {
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(it.url))
                    .setMimeType(it.mimeType)
                    .setLanguage(it.language)
                    .setLabel(it.label)
                    .build()
            }
            player.setMediaItem(
                MediaItem.Builder().setUri(chosen.url)
                    .apply { if (chosen.isHls) setMimeType(MimeTypes.APPLICATION_M3U8) }
                    .setSubtitleConfigurations(subtitles)
                    .build(),
                startMs,
            )
            player.playWhenReady = true
            player.prepare()
            background.launch { runCatching { api.reportStart(id, chosen, startMs) } }
            progressJob = lifecycleScope.launch {
                while (isActive) {
                    delay(10_000)
                    val position = player.currentPosition
                    val paused = !player.isPlaying
                    background.launch { runCatching { api.reportProgress(id, chosen, position, paused) } }
                }
            }
            if (item?.isEpisode == true) {
                ui.next = runCatching { api.nextEpisode(item) }
                    .onFailure { if (it is CancellationException) throw it; Log.w(TAG, "next episode failed", it) }
                    .getOrNull()
            }
        }
    }

    private fun ended() {
        ui.ended = true
        ui.overlay = false
        // Hiding Up next during the credits only postpones it: at the end it returns with its countdown.
        ui.upNextDismissed = false
        // A film or the last episode returns to where it was started; otherwise Up next counts down.
        if (ui.next == null) leave()
    }

    private fun playNext() {
        val next = ui.next ?: return
        open(next.id, next.resumeMs)
    }

    private fun togglePlay() {
        val player = exo ?: return
        player.playWhenReady = !player.playWhenReady
    }

    private fun seekBy(deltaMs: Long) {
        val player = exo ?: return
        val duration = player.duration.takeIf { it != C.TIME_UNSET } ?: Long.MAX_VALUE
        val target = (player.currentPosition + deltaMs).coerceIn(0, (duration - 1_000).coerceAtLeast(0))
        player.seekTo(target)
        ui.position = target
    }

    /** The subtitle and sound languages chosen last time, so the next film or episode starts the same way. */
    private fun preferredTracks(parameters: TrackSelectionParameters): TrackSelectionParameters =
        parameters.buildUpon().apply {
            when (val subtitles = session.subtitleLanguage) {
                null -> Unit
                OFF -> setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                else -> setPreferredTextLanguage(subtitles)
            }
            session.audioLanguage?.let { setPreferredAudioLanguage(it) }
        }.build()

    private fun chooseSubtitles(group: Tracks.Group?, index: Int) {
        val player = exo ?: return
        val builder = player.trackSelectionParameters.buildUpon()
        if (group == null) {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).clearOverridesOfType(C.TRACK_TYPE_TEXT)
            session.subtitleLanguage = OFF
        } else {
            val language = group.getTrackFormat(index).language
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
            if (language != null) builder.setPreferredTextLanguage(language)
            session.subtitleLanguage = language
        }
        player.trackSelectionParameters = builder.build()
    }

    private fun chooseAudio(group: Tracks.Group, index: Int) {
        val player = exo ?: return
        val language = group.getTrackFormat(index).language
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
            .apply { if (language != null) setPreferredAudioLanguage(language) }
            .build()
        if (language != null) session.audioLanguage = language
    }

    /**
     * With the controls hidden, OK pauses, Left and Right skip, Up and Down show the controls.
     * Media keys work at any time. Everything else goes to the controls on screen.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        if (event.action == KeyEvent.ACTION_UP && swallowed.remove(code)) return true
        if (event.action == KeyEvent.ACTION_DOWN && handleKey(code)) {
            swallowed.add(code)
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun handleKey(code: Int): Boolean {
        if (exo == null) return false
        when (code) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE -> {
                togglePlay(); ui.show(); return true
            }
            KeyEvent.KEYCODE_MEDIA_PLAY -> {
                exo?.play(); return true
            }
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                exo?.pause(); ui.show(); return true
            }
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                seekBy(30_000); ui.show(OverlayFocus.Seek); return true
            }
            KeyEvent.KEYCODE_MEDIA_REWIND -> {
                seekBy(-10_000); ui.show(OverlayFocus.Seek); return true
            }
            KeyEvent.KEYCODE_MEDIA_NEXT -> if (ui.next != null) {
                playNext(); return true
            }
        }
        if (ui.overlay || ui.upNextVisible || ui.ended) return false
        return when (code) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                togglePlay(); ui.show(); true
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                seekBy(-10_000); ui.show(OverlayFocus.Seek); true
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> {
                seekBy(10_000); ui.show(OverlayFocus.Seek); true
            }
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
                ui.show(); true
            }
            else -> false
        }
    }

    /** Closes the current item's session and returns the report that saves its position, if any. */
    private fun closeSession(): (suspend () -> Unit)? {
        progressJob?.cancel()
        progressJob = null
        val player = exo
        val id = itemId
        val chosen = choice
        itemId = null
        choice = null
        if (player == null || id == null || chosen == null) return null
        val ended = player.playbackState == Player.STATE_ENDED
        val position = if (ended) player.duration.coerceAtLeast(0) else player.currentPosition
        return { runCatching { api.reportStopped(id, chosen, position) } }
    }

    private fun endSession() {
        closeSession()?.let { report -> background.launch { report() } }
    }

    /**
     * Back, or the end of a film: saves the position before closing, so the page underneath (which
     * refreshes as soon as it is visible again) already shows the new progress and watched marks.
     */
    private fun leave() {
        if (leaving) return
        leaving = true
        exo?.pause()
        val report = closeSession()
        lifecycleScope.launch {
            if (report != null) withTimeoutOrNull(2_000) { report() }
            finish()
        }
    }

    /** Leaving the player (Back, Home, an input switch) ends the session and saves the position. */
    override fun onStop() {
        super.onStop()
        release()
        if (!isFinishing) finish()
    }

    override fun onDestroy() {
        release()
        super.onDestroy()
    }

    private fun release() {
        openJob?.cancel()
        endSession()
        exo?.release()
        exo = null
    }

    private fun fail(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
        finish()
    }

    companion object {
        private const val TAG = "StTvPlayer"
        private const val EXTRA_ITEM_ID = "item_id"
        private const val EXTRA_START_MS = "start_ms"
        private const val OFF = "off"

        /** Reports must outlive the activity, which is already finishing when they are sent. */
        private val background = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        fun intent(context: Context, itemId: String, startMs: Long): Intent =
            Intent(context, PlayerActivity::class.java)
                .putExtra(EXTRA_ITEM_ID, itemId)
                .putExtra(EXTRA_START_MS, startMs)
    }
}
