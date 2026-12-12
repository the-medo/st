package com.themedo.st.widgets

import android.app.*
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.*
import androidx.media3.common.*
import androidx.media3.exoplayer.ExoPlayer
import java.util.concurrent.Executors

internal const val PLAY_BOOK = "resume"
internal const val PAUSE_BOOK = "pause"
internal const val REWIND_BOOK = "back"
internal const val SKIP_BOOK = "forward"
internal const val STOP_BOOK = "stop"
internal const val OPEN_BOOK = "open"
internal const val BOOK_CHANNEL = "st.books"

internal fun bookIntent(context: Context, action: String): PendingIntent {
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    if (action == OPEN_BOOK)
        return PendingIntent.getActivity(
            context,
            0,
            Intent(context, BooksActivity::class.java).setAction(OPEN_BOOK),
            flags,
        )
    return PendingIntent.getForegroundService(
        context,
        0,
        Intent(context, BookService::class.java).setAction(action),
        flags,
    )
}

internal data class Decision(val local: Double, val remote: AudioBook?, val id: String)

/** UI, Bluetooth, widget and Android media controls share this one resume path. */
class BookService : Service() {
    inner class Local : Binder() {
        val service
            get() = this@BookService
    }

    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private lateinit var player: ExoPlayer
    private lateinit var session: MediaSession
    private var store: BookStore? = null
    private var disposed = false
    private var foreground = false
    private var operation = 0
    private var dirty = false
    private var lastSave = 0L
    private var timerEnd = 0L
    private var metadataKey = ""
    internal var onChange: (() -> Unit)? = null
    internal var book: AudioBook? = null
        private set

    internal var cover: Bitmap? = null
        private set

    internal var decision: Decision? = null
        private set

    internal var message = ""
        private set

    internal var checking = false
        private set

    internal val playing
        get() = player.playWhenReady && player.playbackState != Player.STATE_ENDED

    internal val position: Double
        get() {
            val b = book ?: return 0.0
            val part = b.tracks.getOrNull(player.currentMediaItemIndex) ?: return b.place.seconds
            return (part.start + player.currentPosition / 1000.0).coerceIn(0.0, b.duration)
        }

    internal val speed
        get() = player.playbackParameters.speed

    internal val sleepLeft
        get() = ((timerEnd - SystemClock.elapsedRealtime() + 59999) / 60000).coerceAtLeast(0)

    private val idle = Runnable { if (!playing && !checking) leaveForeground() }

    override fun onBind(intent: Intent) = Local()

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(
                NotificationChannel(BOOK_CHANNEL, "Audiobooks", NotificationManager.IMPORTANCE_LOW)
            )
        player =
            ExoPlayer.Builder(this)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA)
                        .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                        .build(),
                    true,
                )
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .build()
        player.addListener(
            object : Player.Listener {
                override fun onPlayWhenReadyChanged(ready: Boolean, reason: Int) {
                    if (!ready && !checking) save()
                    publish()
                }

                override fun onPlayerError(error: PlaybackException) {
                    player.pause()
                    message = "Audio unavailable. Check your connection and retry."
                    publish()
                }

                override fun onPlaybackStateChanged(state: Int) {
                    if (state == Player.STATE_ENDED && book != null) {
                        dirty = true
                        save(true)
                        player.pause()
                    }
                    publish()
                }
            }
        )
        session =
            MediaSession(this, "Books").apply {
                setSessionActivity(bookIntent(this@BookService, OPEN_BOOK))
                setCallback(
                    object : MediaSession.Callback() {
                        override fun onPlay() = command(PLAY_BOOK)

                        override fun onPause() = pause()

                        override fun onFastForward() = seek(position + 10)

                        override fun onRewind() = seek(position - 10)

                        override fun onSeekTo(pos: Long) = seek(pos / 1000.0)

                        override fun onCustomAction(action: String, extras: Bundle?) {
                            when (action) {
                                REWIND_BOOK -> onRewind()
                                SKIP_BOOK -> onFastForward()
                            }
                        }

                        override fun onStop() = stopPlayer()
                    }
                )
            }
        main.post(tick)
    }

    private val tick =
        object : Runnable {
            override fun run() {
                if (timerEnd != 0L && SystemClock.elapsedRealtime() >= timerEnd) {
                    timerEnd = 0
                    pause()
                }
                if (store?.current() == false) {
                    stopPlayer()
                    store = null
                }
                if (player.isPlaying) {
                    dirty = true
                    if (SystemClock.elapsedRealtime() - lastSave >= 12000) save()
                    if (metadataKey != chapterKey()) publish() else onChange?.invoke()
                }
                main.postDelayed(this, 750)
            }
        }

    internal fun command(action: String, id: String? = null, at: Double? = null) {
        val request = Intent(this, BookService::class.java).setAction(action).putExtra("id", id)
        if (at != null) request.putExtra("at", at)
        startForegroundService(request)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!foreground) {
            startForeground(781, notification())
            foreground = true
        }
        val connection = Connection.current(this)
        if (connection == null || store?.current() == false) {
            stopPlayer()
            store = null
            return START_NOT_STICKY
        }
        val repo = store ?: BookStore(this, connection).also { store = it }
        val id = intent?.getStringExtra("id") ?: book?.id ?: repo.last
        if (id == null) {
            stopPlayer()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            PAUSE_BOOK -> pause()
            STOP_BOOK -> stopPlayer()
            REWIND_BOOK,
            SKIP_BOOK -> {
                if (book == null)
                    resume(repo, id, null, if (intent.action == SKIP_BOOK) 10.0 else -10.0)
                else seek(position + if (intent.action == SKIP_BOOK) 10 else -10)
            }
            PLAY_BOOK ->
                if (!playing || intent.hasExtra("id")) {
                    resume(
                        repo,
                        id,
                        if (intent.hasExtra("at")) intent.getDoubleExtra("at", 0.0) else null,
                    )
                }
            else -> stopPlayer()
        }
        return START_NOT_STICKY
    }

    private fun resume(repo: BookStore, id: String, explicit: Double?, skip: Double = 0.0) {
        if (checking) return
        checking = true
        val attempt = ++operation
        if (player.isPlaying) dirty = true
        player.pause()
        save()
        decision = null
        message = "Checking your place…"
        publish()
        io.execute {
            val result = runCatching { repo.fetch(id) }
            val local = repo.detail(id)
            val art = repo.cover(id, false)
            val pending = repo.pending(id)
            main.post {
                if (attempt != operation || disposed) return@post
                if (!repo.current()) {
                    stopPlayer()
                    return@post
                }
                checking = false
                val remote = result.getOrNull()
                when {
                    remote == null -> {
                        if (local != null && repo.downloaded(local)) {
                            decision = Decision(pending?.seconds ?: local.place.seconds, null, id)
                            message = "Offline · Tap to check your place"
                        } else message = "Couldn’t check your place. Connect to S.T. and retry."
                        publish()
                    }
                    pending != null && pending.conflict(remote.place) && explicit == null -> {
                        decision = Decision(pending.seconds, remote, id)
                        message = "Two positions · Tap to choose"
                        publish()
                    }
                    else -> {
                        val time =
                            explicit
                                ?: pending?.seconds
                                ?: (if (remote.place.finished) 0.0 else remote.place.seconds)
                        val start = (time + skip).coerceIn(0.0, remote.duration)
                        repo.choose(remote, start)
                        begin(repo, remote, start, art, false)
                    }
                }
            }
        }
    }

    internal fun chooseOffline() {
        val choice = decision ?: return
        val repo = store ?: return
        val local = repo.detail(choice.id) ?: return
        if (choice.remote != null || !repo.current() || !repo.downloaded(local)) return
        begin(repo, local, choice.local, repo.cover(choice.id, false), true)
    }

    internal fun cancelDecision() {
        decision = null
        message = "Playback paused"
        publish()
    }

    private fun begin(
        repo: BookStore,
        item: AudioBook,
        at: Double,
        art: Bitmap?,
        offline: Boolean,
    ) {
        checking = true
        decision = null
        if (book?.id != item.id) timerEnd = 0
        val time = at.coerceIn(0.0, item.duration)
        val index = item.track(time)
        val local = repo.downloaded(item)
        val tracks =
            item.tracks.map { part ->
                val uri =
                    if (local) Uri.fromFile(repo.file(item.id, part))
                    else Uri.parse(repo.connection.api + BOOKS + item.id + "/audio/" + part.file)
                MediaItem.fromUri(uri)
            }
        book = item
        repo.last = item.id
        cover = art
        metadataKey = ""
        message = if (offline) "Offline · Saved on this phone" else "Synced just now"
        lastSave = SystemClock.elapsedRealtime()
        player.setMediaItems(tracks, index, ((time - item.tracks[index].start) * 1000).toLong())
        player.prepare()
        player.play()
        session.isActive = true
        checking = false
        if (!offline && repo.pending(item.id) != null) {
            dirty = true
            save()
        }
        publish()
        if (art == null && !offline)
            io.execute {
                val image = repo.cover(item.id)
                main.post {
                    if (book === item) {
                        cover = image
                        metadataKey = ""
                        publish()
                    }
                }
            }
    }

    internal fun pause() {
        if (checking) {
            operation++
            checking = false
            message = "Paused"
        }
        if (player.isPlaying) dirty = true
        player.pause()
        save()
        publish()
    }

    internal fun seek(value: Double) {
        val b = book ?: return
        if (checking || decision != null) return
        val time = value.coerceIn(0.0, b.duration)
        val index = b.track(time)
        player.seekTo(index, ((time - b.tracks[index].start) * 1000).toLong())
        dirty = true
        save()
        publish()
    }

    internal fun speed(rate: Float) {
        player.setPlaybackSpeed(rate)
        publish()
    }

    internal fun sleep(minutes: Int) {
        timerEnd = if (minutes == 0) 0 else SystemClock.elapsedRealtime() + minutes * 60000L
        publish()
    }

    internal fun bookmark() {
        val b = book ?: return
        val repo = store ?: return
        val time = position.toInt()
        io.execute {
            val mark =
                runCatching {
                        repo.connection.request(
                            BOOKS + b.id + "/bookmark",
                            org.json
                                .JSONObject()
                                .put("time", time)
                                .put("title", b.chapter(time.toDouble()).ifBlank { b.title }),
                        )
                    }
                    .getOrNull()
            main.post {
                if (book !== b) return@post
                if (mark != null) {
                    b.data.getJSONArray("bookmarks").put(mark)
                    repo.updateMarks(b)
                }
                message = if (mark == null) "Couldn’t add bookmark" else "Bookmark added"
                publish()
            }
        }
    }

    private fun save(finished: Boolean = false) {
        val b = book ?: return
        val repo = store ?: return
        if (!dirty || !repo.current()) return
        dirty = false
        lastSave = SystemClock.elapsedRealtime()
        repo.stage(b, if (finished) b.duration else position, finished)
        val attempt = operation
        io.execute {
            val error = runCatching { repo.upload(b.id) }.exceptionOrNull()
            val conflict = error is HttpFailure && error.status == 409
            if (error != null && !conflict) repo.retry(b.id)
            main.post {
                if (disposed || operation != attempt || book !== b) return@post
                if (conflict) {
                    dirty = false
                    player.pause()
                }
                message =
                    when {
                        conflict -> "Another device saved progress. Play to compare."
                        error != null -> "Saved on this phone · Sync pending"
                        else -> "Synced just now"
                    }
                publish()
            }
        }
    }

    private fun chapterKey() = book?.let { it.id + it.chapter(position) } ?: ""

    private fun publish() {
        if (!::session.isInitialized || disposed) return
        val b = book
        val state =
            if (checking) PlaybackState.STATE_CONNECTING
            else if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        session.setPlaybackState(
            PlaybackState.Builder()
                .addCustomAction(REWIND_BOOK, "Back 10 seconds", R.drawable.book_back)
                .addCustomAction(SKIP_BOOK, "Forward 10 seconds", R.drawable.book_forward)
                .setActions(
                    PlaybackState.ACTION_PLAY or
                        PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_REWIND or
                        PlaybackState.ACTION_FAST_FORWARD or
                        PlaybackState.ACTION_SEEK_TO or
                        PlaybackState.ACTION_STOP
                )
                .setState(state, (position * 1000).toLong(), if (playing) speed else 0f)
                .build()
        )
        if (b != null && metadataKey != chapterKey()) {
            metadataKey = chapterKey()
            session.setMetadata(
                MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, b.title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, b.chapter(position))
                    .putLong(MediaMetadata.METADATA_KEY_DURATION, (b.duration * 1000).toLong())
                    .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover)
                    .build()
            )
        }
        if (foreground) {
            getSystemService(NotificationManager::class.java).notify(781, notification())
            main.removeCallbacks(idle)
            if (!playing && !checking) main.postDelayed(idle, 120000)
        }
        BooksWidget.update(this, this)
        onChange?.invoke()
    }

    private fun notification(): Notification {
        val toggle = if (playing) PAUSE_BOOK else PLAY_BOOK
        val b = book
        return Notification.Builder(this, BOOK_CHANNEL)
            .setSmallIcon(R.drawable.notification_icon)
            .setContentTitle(b?.title ?: "S.T. Books")
            .setLargeIcon(cover)
            .setContentText(
                if (decision != null || b == null || checking) message else b.chapter(position)
            )
            .setContentIntent(bookIntent(this, OPEN_BOOK))
            .setOnlyAlertOnce(true)
            .setDeleteIntent(bookIntent(this, STOP_BOOK))
            .addAction(
                android.R.drawable.ic_media_rew,
                "Back 10 seconds",
                bookIntent(this, REWIND_BOOK),
            )
            .addAction(
                if (playing) android.R.drawable.ic_media_pause
                else android.R.drawable.ic_media_play,
                toggle,
                bookIntent(this, toggle),
            )
            .addAction(
                android.R.drawable.ic_media_ff,
                "Forward 10 seconds",
                bookIntent(this, SKIP_BOOK),
            )
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(session.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun leaveForeground() {
        foreground = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    internal fun stopPlayer() {
        pause()
        decision = null
        player.stop()
        player.clearMediaItems()
        book = null
        cover = null
        message = ""
        session.isActive = false
        publish()
        leaveForeground()
    }

    override fun onDestroy() {
        operation++
        disposed = true
        pause()
        main.removeCallbacksAndMessages(null)
        session.release()
        player.release()
        io.shutdown()
        super.onDestroy()
    }
}
