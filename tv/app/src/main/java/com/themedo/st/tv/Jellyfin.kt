package com.themedo.st.tv

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit

const val TICKS_PER_MS = 10_000L

/**
 * runCatching for server calls in coroutines: a failure becomes null, but cancellation still cancels.
 * Plain runCatching would also swallow the cancellation, and the cancelled work would carry on and
 * overwrite what its replacement had loaded.
 */
inline fun <T> orNull(block: () -> T): T? = try {
    block()
} catch (e: kotlinx.coroutines.CancellationException) {
    throw e
} catch (e: Exception) {
    null
}

val json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

@Serializable
data class QuickConnectResult(
    @SerialName("Authenticated") val authenticated: Boolean = false,
    @SerialName("Secret") val secret: String = "",
    @SerialName("Code") val code: String = "",
)

@Serializable
data class UserDto(
    @SerialName("Id") val id: String,
    @SerialName("Name") val name: String = "",
)

@Serializable
data class AuthenticationResult(
    @SerialName("User") val user: UserDto,
    @SerialName("AccessToken") val accessToken: String,
)

@Serializable
data class UserData(
    @SerialName("PlaybackPositionTicks") val positionTicks: Long = 0,
    @SerialName("PlayedPercentage") val playedPercentage: Double? = null,
    @SerialName("Played") val played: Boolean = false,
    @SerialName("UnplayedItemCount") val unplayedItemCount: Int? = null,
)

@Serializable
data class Person(
    @SerialName("Name") val name: String = "",
    @SerialName("Role") val role: String? = null,
    @SerialName("Type") val type: String = "",
)

@Serializable
data class NamedRef(@SerialName("Name") val name: String = "")

/** One video, audio or subtitle stream of a file, as Jellyfin describes it. */
@Serializable
data class MediaStream(
    @SerialName("Type") val type: String = "",
    @SerialName("Index") val index: Int = -1,
    @SerialName("Language") val language: String? = null,
    @SerialName("DisplayTitle") val displayTitle: String? = null,
    @SerialName("Title") val title: String? = null,
    @SerialName("Codec") val codec: String? = null,
    @SerialName("Height") val height: Int? = null,
    @SerialName("Channels") val channels: Int? = null,
    @SerialName("IsDefault") val isDefault: Boolean = false,
    @SerialName("IsForced") val isForced: Boolean = false,
    @SerialName("IsExternal") val isExternal: Boolean = false,
    @SerialName("DeliveryMethod") val deliveryMethod: String? = null,
    @SerialName("DeliveryUrl") val deliveryUrl: String? = null,
)

@Serializable
data class Item(
    @SerialName("Id") val id: String,
    @SerialName("Name") val name: String = "",
    @SerialName("Type") val type: String = "",
    @SerialName("SeriesName") val seriesName: String? = null,
    @SerialName("SeriesId") val seriesId: String? = null,
    @SerialName("ParentIndexNumber") val season: Int? = null,
    @SerialName("IndexNumber") val episode: Int? = null,
    @SerialName("ProductionYear") val year: Int? = null,
    @SerialName("Overview") val overview: String? = null,
    @SerialName("RunTimeTicks") val runTimeTicks: Long? = null,
    @SerialName("OfficialRating") val officialRating: String? = null,
    @SerialName("CommunityRating") val communityRating: Double? = null,
    @SerialName("CollectionType") val collectionType: String? = null,
    @SerialName("UserData") val userData: UserData? = null,
    @SerialName("ImageTags") val imageTags: Map<String, String> = emptyMap(),
    @SerialName("BackdropImageTags") val backdropImageTags: List<String> = emptyList(),
    @SerialName("ParentBackdropItemId") val parentBackdropItemId: String? = null,
    @SerialName("ParentBackdropImageTags") val parentBackdropImageTags: List<String> = emptyList(),
    @SerialName("ParentThumbItemId") val parentThumbItemId: String? = null,
    @SerialName("ParentThumbImageTag") val parentThumbImageTag: String? = null,
    @SerialName("SeriesPrimaryImageTag") val seriesPrimaryImageTag: String? = null,
    @SerialName("SeasonId") val seasonId: String? = null,
    @SerialName("DateCreated") val dateCreated: String? = null,
    @SerialName("Genres") val genres: List<String> = emptyList(),
    @SerialName("People") val people: List<Person> = emptyList(),
    @SerialName("Studios") val studios: List<NamedRef> = emptyList(),
    @SerialName("Taglines") val taglines: List<String> = emptyList(),
    @SerialName("MediaStreams") val mediaStreams: List<MediaStream> = emptyList(),
) {
    val isEpisode get() = type == "Episode"
    val isSeries get() = type == "Series"
    val isPlayable get() = type in setOf("Movie", "Episode", "Video", "MusicVideo")

    /** Big line on a card: the show for an episode, the title otherwise. */
    val title get() = if (isEpisode) seriesName ?: name else name

    /** Small line on a card. */
    val subtitle: String
        get() = when {
            isEpisode -> listOfNotNull(episodeCode, name.takeIf { it.isNotBlank() }).joinToString(" · ")
            isSeries -> listOfNotNull(year?.toString(), userData?.unplayedItemCount?.takeIf { it > 0 }?.let { "$it new" })
                .joinToString(" · ")
            else -> year?.toString().orEmpty()
        }

    val episodeCode: String?
        get() = if (season != null && episode != null) "S$season:E$episode" else null

    /** Where to resume, or 0 when the item was finished or never started. */
    val resumeMs: Long
        get() = userData?.takeIf { !it.played }?.positionTicks?.div(TICKS_PER_MS) ?: 0

    /** 0..1 progress for the bar on Continue watching cards. */
    val progress: Float?
        get() {
            if (played) return null
            val pct = userData?.playedPercentage ?: run {
                val total = runTimeTicks ?: return null
                val pos = userData?.positionTicks ?: return null
                if (total <= 0) return null else pos * 100.0 / total
            }
            return (pct / 100.0).toFloat().coerceIn(0f, 1f).takeIf { it > 0f }
        }

    val runtimeMinutes: Long? get() = runTimeTicks?.let { it / TICKS_PER_MS / 60_000 }

    val played: Boolean get() = userData?.played == true

    val directors: List<String> get() = people.filter { it.type == "Director" }.map { it.name }.distinct()
    val cast: List<String> get() = people.filter { it.type == "Actor" }.map { it.name }.distinct()

    /** "1080p · 5.1", from the first video and audio streams; empty when the file was not probed. */
    val technical: String
        get() {
            val video = mediaStreams.firstOrNull { it.type == "Video" }?.height?.let { h ->
                when {
                    h >= 2000 -> "4K"
                    h >= 1000 -> "1080p"
                    h >= 700 -> "720p"
                    else -> "SD"
                }
            }
            val audio = mediaStreams.firstOrNull { it.type == "Audio" && it.isDefault }
                ?: mediaStreams.firstOrNull { it.type == "Audio" }
            val channels = audio?.channels?.let { c ->
                when {
                    c >= 8 -> "7.1"
                    c >= 6 -> "5.1"
                    c == 2 -> "Stereo"
                    c == 1 -> "Mono"
                    else -> null
                }
            }
            return listOfNotNull(video, channels).joinToString(" · ")
        }

    /** Languages of the audio and subtitle streams, by their display names; empty lists when unknown. */
    fun languages(type: String): List<String> =
        mediaStreams.filter { it.type == type }.mapNotNull { languageName(it.language) }.distinct()

    /** When the title reached the server, in epoch milliseconds; 0 when unknown. */
    val addedAt: Long
        get() = dateCreated?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0
}

/** "English" for "eng" or "en"; null for unknown or undetermined codes. */
fun languageName(code: String?): String? {
    if (code.isNullOrBlank() || code.equals("und", ignoreCase = true)) return null
    val locale = java.util.Locale.forLanguageTag(code)
    val name = locale.getDisplayLanguage(java.util.Locale.ENGLISH)
    return name.takeIf { it.isNotBlank() && !it.equals(code, ignoreCase = true) }
        ?: code.replaceFirstChar { it.uppercase() }
}

@Serializable
data class ItemsResult(
    @SerialName("Items") val items: List<Item> = emptyList(),
    @SerialName("TotalRecordCount") val total: Int = 0,
)

@Serializable
data class LibraryCounts(
    @SerialName("MovieCount") val movies: Int = 0,
    @SerialName("SeriesCount") val shows: Int = 0,
    @SerialName("EpisodeCount") val episodes: Int = 0,
) {
    /** "412 movies · 38 shows · 1 204 episodes", leaving out what the library has none of. */
    val summary: String get() = describe(withEpisodes = true)

    /** Movies and shows only, for a card's small line. */
    val short: String get() = describe(withEpisodes = false)

    private fun describe(withEpisodes: Boolean): String = listOfNotNull(
        movies.takeIf { it > 0 }?.let { "$it ${if (it == 1) "movie" else "movies"}" },
        shows.takeIf { it > 0 }?.let { "$it ${if (it == 1) "show" else "shows"}" },
        episodes.takeIf { withEpisodes && it > 0 }?.let { "$it ${if (it == 1) "episode" else "episodes"}" },
    ).joinToString("  ·  ")
}

@Serializable
data class MediaSource(
    @SerialName("Id") val id: String,
    @SerialName("Container") val container: String? = null,
    @SerialName("SupportsDirectPlay") val supportsDirectPlay: Boolean = false,
    @SerialName("SupportsDirectStream") val supportsDirectStream: Boolean = false,
    @SerialName("SupportsTranscoding") val supportsTranscoding: Boolean = false,
    @SerialName("TranscodingUrl") val transcodingUrl: String? = null,
    @SerialName("TranscodingSubProtocol") val transcodingSubProtocol: String? = null,
    @SerialName("MediaStreams") val mediaStreams: List<MediaStream> = emptyList(),
)

@Serializable
data class PlaybackInfoResponse(
    @SerialName("MediaSources") val mediaSources: List<MediaSource> = emptyList(),
    @SerialName("PlaySessionId") val playSessionId: String? = null,
    @SerialName("ErrorCode") val errorCode: String? = null,
)

/** A subtitle file the server delivers beside the video, such as an .srt next to the film. */
data class ExternalSubtitle(val url: String, val mimeType: String, val language: String?, val label: String?)

/** What the player opens and how it is reported back to Jellyfin. */
data class PlaybackChoice(
    val url: String,
    val isHls: Boolean,
    val playMethod: String,
    val mediaSourceId: String,
    val playSessionId: String?,
    val subtitles: List<ExternalSubtitle> = emptyList(),
)

private fun subtitleMime(codec: String?): String? = when (codec?.lowercase()) {
    "srt", "subrip" -> "application/x-subrip"
    "vtt", "webvtt" -> "text/vtt"
    "ass", "ssa" -> "text/x-ssa"
    else -> null
}

/** Subtitle streams the server sends as separate files, with absolute URLs. */
fun externalSubtitles(server: String, source: MediaSource): List<ExternalSubtitle> =
    source.mediaStreams.filter { it.type == "Subtitle" && it.deliveryMethod == "External" && it.deliveryUrl != null }
        .mapNotNull { stream ->
            val mime = subtitleMime(stream.codec) ?: subtitleMime(stream.deliveryUrl?.substringAfterLast('.')?.substringBefore('?'))
                ?: return@mapNotNull null
            val path = stream.deliveryUrl!!
            val url = if ("://" in path) path else server.trimEnd('/') + "/" + path.trimStart('/')
            ExternalSubtitle(url, mime, stream.language, stream.title ?: stream.displayTitle)
        }

/**
 * Direct play streams the original file untouched. Anything else follows the
 * server's transcoding URL, which may only remux or convert the audio.
 */
fun choosePlayback(server: String, itemId: String, response: PlaybackInfoResponse): PlaybackChoice? {
    val source = response.mediaSources.firstOrNull() ?: return null
    if (source.supportsDirectPlay) {
        val url = server.toHttpUrl().newBuilder()
            .addPathSegments("Videos/$itemId/stream")
            .addQueryParameter("static", "true")
            .addQueryParameter("mediaSourceId", source.id)
            .apply { response.playSessionId?.let { addQueryParameter("playSessionId", it) } }
            .build().toString()
        return PlaybackChoice(url, isHls = false, "DirectPlay", source.id, response.playSessionId, externalSubtitles(server, source))
    }
    val transcoding = source.transcodingUrl ?: return null
    return PlaybackChoice(
        url = server.trimEnd('/') + transcoding,
        isHls = source.transcodingSubProtocol.equals("hls", ignoreCase = true) || ".m3u8" in transcoding,
        playMethod = "Transcode",
        mediaSourceId = source.id,
        playSessionId = response.playSessionId,
        subtitles = externalSubtitles(server, source),
    )
}

enum class ImageShape { Landscape, Poster }

/** Picks the best artwork for a card of the given shape; null when the item has none. */
fun imageUrl(server: String, item: Item, shape: ImageShape, maxWidth: Int): String? {
    fun url(id: String, type: String, tag: String, index: Int? = null): String =
        server.toHttpUrl().newBuilder()
            .addPathSegments("Items/$id/Images/$type" + (index?.let { "/$it" } ?: ""))
            .addQueryParameter("tag", tag)
            .addQueryParameter("maxWidth", maxWidth.toString())
            .addQueryParameter("quality", "90")
            .build().toString()

    val primary = item.imageTags["Primary"]?.let { url(item.id, "Primary", it) }
    return when (shape) {
        ImageShape.Landscape -> when {
            // An episode's own Primary image is a 16:9 still from the episode.
            item.isEpisode && primary != null -> primary
            item.imageTags["Thumb"] != null -> url(item.id, "Thumb", item.imageTags.getValue("Thumb"))
            item.parentThumbItemId != null && item.parentThumbImageTag != null ->
                url(item.parentThumbItemId, "Thumb", item.parentThumbImageTag)
            item.backdropImageTags.isNotEmpty() -> url(item.id, "Backdrop", item.backdropImageTags[0], 0)
            item.parentBackdropItemId != null && item.parentBackdropImageTags.isNotEmpty() ->
                url(item.parentBackdropItemId, "Backdrop", item.parentBackdropImageTags[0], 0)
            else -> primary
        }
        ImageShape.Poster -> when {
            item.isEpisode && item.seriesId != null && item.seriesPrimaryImageTag != null ->
                url(item.seriesId, "Primary", item.seriesPrimaryImageTag)
            else -> primary
        }
    }
}

/** The title's logo art (its name drawn in the film's own lettering), or null when it has none. */
fun logoUrl(server: String, item: Item, maxWidth: Int): String? {
    val tag = item.imageTags["Logo"] ?: return null
    return server.toHttpUrl().newBuilder()
        .addPathSegments("Items/${item.id}/Images/Logo")
        .addQueryParameter("tag", tag)
        .addQueryParameter("maxWidth", maxWidth.toString())
        .addQueryParameter("quality", "90")
        .build().toString()
}

/** Full-screen artwork behind the focused item's details. */
fun backdropUrl(server: String, item: Item, maxWidth: Int): String? {
    fun url(id: String, tag: String) = server.toHttpUrl().newBuilder()
        .addPathSegments("Items/$id/Images/Backdrop/0")
        .addQueryParameter("tag", tag)
        .addQueryParameter("maxWidth", maxWidth.toString())
        .addQueryParameter("quality", "80")
        .build().toString()
    return when {
        item.backdropImageTags.isNotEmpty() -> url(item.id, item.backdropImageTags[0])
        item.parentBackdropItemId != null && item.parentBackdropImageTags.isNotEmpty() ->
            url(item.parentBackdropItemId, item.parentBackdropImageTags[0])
        else -> imageUrl(server, item, ImageShape.Landscape, maxWidth)
    }
}

/** Accepts "192.168.0.10:8096" or a full URL; returns a URL without a trailing slash, or null. */
fun normalizeServer(input: String): String? {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return null
    // Check for a scheme before trimming slashes, or "http://" would become the host "http".
    val withScheme = if ("://" in trimmed) trimmed else "http://$trimmed"
    return withScheme.toHttpUrlOrNull()?.toString()?.trimEnd('/')
}

/** Jellyfin's client identification header; quotes and commas would break its parser. */
fun authorizationHeader(client: String, device: String, deviceId: String, version: String, token: String?): String {
    fun clean(value: String) = value.replace("\"", "").replace(",", " ")
    return buildString {
        append("MediaBrowser Client=\"${clean(client)}\", Device=\"${clean(device)}\", ")
        append("DeviceId=\"${clean(deviceId)}\", Version=\"${clean(version)}\"")
        if (token != null) append(", Token=\"${clean(token)}\"")
    }
}

class JellyfinException(message: String, val status: Int? = null) : IOException(message)

class Jellyfin(
    val server: String,
    private val deviceName: String,
    private val deviceId: String,
    private val token: String? = null,
    val userId: String? = null,
    private val http: OkHttpClient = defaultHttp,
) {
    val authorization: String
        get() = authorizationHeader(BuildConfig.CLIENT_NAME, deviceName, deviceId, BuildConfig.VERSION_NAME, token)

    fun withSession(token: String, userId: String) = Jellyfin(server, deviceName, deviceId, token, userId, http)

    private fun url(path: String, vararg query: Pair<String, Any?>): HttpUrl =
        server.toHttpUrl().newBuilder().addPathSegments(path.trimStart('/')).apply {
            query.forEach { (k, v) -> if (v != null) addQueryParameter(k, v.toString()) }
        }.build()

    private suspend fun call(url: HttpUrl, body: JsonObject? = null, post: Boolean = body != null, delete: Boolean = false): String =
        withContext(Dispatchers.IO) {
            val request = Request.Builder().url(url).header("Authorization", authorization).apply {
                when {
                    delete -> delete()
                    post -> post((body?.toString() ?: "").toRequestBody("application/json".toMediaType()))
                }
            }.build()
            http.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) throw JellyfinException("HTTP ${response.code} for ${url.encodedPath}", response.code)
                text
            }
        }

    private fun uid() = requireNotNull(userId) { "not signed in" }

    suspend fun ping(): Boolean = call(url("System/Info/Public")).contains("\"Id\"")

    suspend fun quickConnectEnabled(): Boolean = call(url("QuickConnect/Enabled")).trim() == "true"

    suspend fun initiateQuickConnect(): QuickConnectResult =
        json.decodeFromString(call(url("QuickConnect/Initiate"), post = true))

    suspend fun quickConnectState(secret: String): QuickConnectResult =
        json.decodeFromString(call(url("QuickConnect/Connect", "secret" to secret)))

    suspend fun authenticateWithQuickConnect(secret: String): AuthenticationResult =
        json.decodeFromString(call(url("Users/AuthenticateWithQuickConnect"), buildJsonObject { put("Secret", secret) }))

    private val cardFields = "Overview,PrimaryImageAspectRatio,DateCreated,Genres"
    private val cardImages = "Primary,Backdrop,Thumb"

    /*
     * Jellyfin 12.4 servers have been seen answering Resume and NextUp with nothing while the
     * positions and watched marks are stored. When the server's own list is empty, both are worked
     * out from the play history instead.
     */

    suspend fun resume(limit: Int = 24): List<Item> {
        val native = json.decodeFromString<ItemsResult>(
            call(url("UserItems/Resume", "userId" to uid(), "limit" to limit, "mediaTypes" to "Video",
                "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
        ).items
        if (native.isNotEmpty()) return native
        return json.decodeFromString<ItemsResult>(
            call(url("Items", "userId" to uid(), "recursive" to true, "filters" to "IsResumable",
                "includeItemTypes" to "Movie,Episode,Video", "sortBy" to "DatePlayed", "sortOrder" to "Descending",
                "limit" to limit, "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
        ).items.filter { it.userData?.played != true }
    }

    suspend fun nextUp(limit: Int = 24, seriesId: String? = null): List<Item> {
        val native = json.decodeFromString<ItemsResult>(
            call(url("Shows/NextUp", "userId" to uid(), "limit" to limit, "seriesId" to seriesId,
                "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1,
                "enableResumable" to (seriesId != null)))
        ).items
        if (native.isNotEmpty()) return native
        if (seriesId != null) return listOfNotNull(nextUnplayed(seriesId))
        return nextUpFromHistory(limit)
    }

    /** The first unwatched episode of each show watched lately, most recent show first. */
    private suspend fun nextUpFromHistory(limit: Int): List<Item> = coroutineScope {
        val recent = json.decodeFromString<ItemsResult>(
            call(url("Items", "userId" to uid(), "recursive" to true, "includeItemTypes" to "Episode",
                "filters" to "IsPlayed", "sortBy" to "DatePlayed", "sortOrder" to "Descending", "limit" to 60))
        ).items
        recent.mapNotNull { it.seriesId }.distinct().take(minOf(limit, 8))
            .map { id -> async { orNull { nextUnplayed(id) } } }
            .awaitAll()
            .filterNotNull()
    }

    /** The first episode not watched yet, skipping specials; null when the show is finished. */
    private suspend fun nextUnplayed(seriesId: String): Item? = json.decodeFromString<ItemsResult>(
        call(url("Items", "userId" to uid(), "parentId" to seriesId, "recursive" to true,
            "includeItemTypes" to "Episode", "isPlayed" to false, "sortBy" to "ParentIndexNumber,IndexNumber",
            "sortOrder" to "Ascending", "limit" to 6,
            "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
    ).items.firstOrNull { it.season != 0 }

    suspend fun libraries(): List<Item> =
        json.decodeFromString<ItemsResult>(call(url("UserViews", "userId" to uid()))).items

    suspend fun latest(parentId: String, limit: Int = 24): List<Item> = json.decodeFromString(
        call(url("Items/Latest", "userId" to uid(), "parentId" to parentId, "limit" to limit,
            "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
    )

    suspend fun counts(): LibraryCounts = json.decodeFromString(call(url("Items/Counts", "userId" to uid())))

    /** One page of every movie or every show the user can see, across libraries, optionally of one genre or unwatched only. */
    suspend fun browse(
        type: String, sortBy: String, descending: Boolean, start: Int, limit: Int,
        genre: String? = null, unwatched: Boolean = false,
    ): ItemsResult = json.decodeFromString(
        call(url("Items", "userId" to uid(), "recursive" to true, "includeItemTypes" to type,
            "sortBy" to sortBy, "sortOrder" to (if (descending) "Descending" else "Ascending"),
            "startIndex" to start, "limit" to limit, "enableTotalRecordCount" to true,
            "genres" to genre, "filters" to (if (unwatched) "IsUnplayed" else null),
            "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
    )

    /** The genres of the user's movies or shows, by name. */
    suspend fun genres(type: String): List<String> = json.decodeFromString<ItemsResult>(
        call(url("Genres", "userId" to uid(), "includeItemTypes" to type, "recursive" to true, "sortBy" to "SortName"))
    ).items.map { it.name }.filter { it.isNotBlank() }

    /** Everything Jellyfin knows about one title: genres, people, streams and the user's progress. */
    suspend fun item(id: String): Item = json.decodeFromString(call(url("Items/$id", "userId" to uid())))

    suspend fun similar(id: String, limit: Int = 12): List<Item> = json.decodeFromString<ItemsResult>(
        call(url("Items/$id/Similar", "userId" to uid(), "limit" to limit, "fields" to cardFields))
    ).items

    suspend fun setPlayed(id: String, played: Boolean) {
        call(url("UserPlayedItems/$id", "userId" to uid()), post = played, delete = !played)
    }

    /** The episode after this one in the show's order, or null after the last. */
    suspend fun nextEpisode(episode: Item): Item? {
        val series = episode.seriesId ?: return null
        val items = json.decodeFromString<ItemsResult>(
            call(url("Shows/$series/Episodes", "userId" to uid(), "startItemId" to episode.id, "limit" to 2,
                "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
        ).items
        return items.getOrNull(1)?.takeIf { it.id != episode.id }
    }

    suspend fun seasons(seriesId: String): List<Item> = json.decodeFromString<ItemsResult>(
        call(url("Shows/$seriesId/Seasons", "userId" to uid(), "fields" to cardFields))
    ).items

    suspend fun episodes(seriesId: String, seasonId: String): List<Item> = json.decodeFromString<ItemsResult>(
        call(url("Shows/$seriesId/Episodes", "userId" to uid(), "seasonId" to seasonId,
            "fields" to cardFields, "enableImageTypes" to cardImages, "imageTypeLimit" to 1))
    ).items

    /** The first unwatched episode of a show, falling back to its first episode. */
    suspend fun firstEpisode(seriesId: String): Item? {
        suspend fun query(unplayedOnly: Boolean) = json.decodeFromString<ItemsResult>(
            call(url("Items", "userId" to uid(), "parentId" to seriesId, "recursive" to true,
                "includeItemTypes" to "Episode", "sortBy" to "ParentIndexNumber,IndexNumber",
                "sortOrder" to "Ascending", "isPlayed" to (if (unplayedOnly) false else null), "limit" to 1))
        ).items.firstOrNull()
        return query(unplayedOnly = true) ?: query(unplayedOnly = false)
    }

    suspend fun playbackInfo(itemId: String, deviceProfile: JsonObject): PlaybackInfoResponse =
        json.decodeFromString(call(url("Items/$itemId/PlaybackInfo", "userId" to uid()), buildJsonObject {
            put("UserId", uid())
            put("DeviceProfile", deviceProfile)
            put("MaxStreamingBitrate", MAX_BITRATE)
            put("AutoOpenLiveStream", false)
            put("EnableDirectPlay", true)
            put("EnableDirectStream", true)
            put("EnableTranscoding", true)
            put("AllowVideoStreamCopy", true)
            put("AllowAudioStreamCopy", true)
        }))

    private fun progressBody(itemId: String, choice: PlaybackChoice, positionMs: Long, paused: Boolean) =
        buildJsonObject {
            put("ItemId", itemId)
            put("MediaSourceId", choice.mediaSourceId)
            choice.playSessionId?.let { put("PlaySessionId", it) }
            put("PositionTicks", positionMs * TICKS_PER_MS)
            put("PlayMethod", choice.playMethod)
            put("IsPaused", paused)
            put("CanSeek", true)
        }

    suspend fun reportStart(itemId: String, choice: PlaybackChoice, positionMs: Long) {
        call(url("Sessions/Playing"), progressBody(itemId, choice, positionMs, paused = false))
    }

    suspend fun reportProgress(itemId: String, choice: PlaybackChoice, positionMs: Long, paused: Boolean) {
        call(url("Sessions/Playing/Progress"), progressBody(itemId, choice, positionMs, paused))
    }

    /** Also tells the server to stop any transcode it started for this session. */
    suspend fun reportStopped(itemId: String, choice: PlaybackChoice, positionMs: Long) {
        call(url("Sessions/Playing/Stopped"), progressBody(itemId, choice, positionMs, paused = false))
    }

    companion object {
        const val MAX_BITRATE = 120_000_000

        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }
}
