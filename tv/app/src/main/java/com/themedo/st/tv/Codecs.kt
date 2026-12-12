package com.themedo.st.tv

import android.media.MediaCodecList
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Decoder MIME types as Android reports them, mapped to Jellyfin's codec names. */
private val videoCodecs = linkedMapOf(
    "video/avc" to "h264",
    "video/hevc" to "hevc",
    "video/x-vnd.on2.vp9" to "vp9",
    "video/av01" to "av1",
    "video/x-vnd.on2.vp8" to "vp8",
    "video/mpeg2" to "mpeg2video",
    "video/mp4v-es" to "mpeg4",
)

private val audioCodecs = linkedMapOf(
    "audio/mp4a-latm" to "aac",
    "audio/mpeg" to "mp3",
    "audio/ac3" to "ac3",
    "audio/eac3" to "eac3",
    "audio/opus" to "opus",
    "audio/flac" to "flac",
    "audio/vorbis" to "vorbis",
    "audio/vnd.dts" to "dts",
    "audio/true-hd" to "truehd",
    "audio/mpeg-l2" to "mp2",
)

/** Containers Media3 can open without help from the server. */
private const val DIRECT_CONTAINERS = "mp4,m4v,mov,mkv,webm,ts,mpegts"

/** Text subtitles stay in the file for the player; picture subtitles are burned in. */
private val embeddedSubtitles = listOf("srt", "subrip", "ass", "ssa", "vtt", "webvtt", "mov_text")
private val externalSubtitles = listOf("srt", "subrip", "vtt", "webvtt", "ass", "ssa")
private val burnedSubtitles = listOf("pgssub", "dvdsub", "dvbsub")

fun decoderMimeTypes(): Set<String> =
    MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
        .filterNot { it.isEncoder }
        .flatMap { it.supportedTypes.asList() }
        .map { it.lowercase() }
        .toSet()

/**
 * Builds the profile Jellyfin uses to decide between direct play and conversion.
 * H.264 and AAC are assumed even if the decoder list is unexpectedly empty.
 */
fun deviceProfile(decoders: Set<String>): JsonObject {
    val video = videoCodecs.filterKeys { it in decoders }.values.toMutableList()
    if ("h264" !in video) video.add(0, "h264")
    val audio = audioCodecs.filterKeys { it in decoders }.values.toMutableList()
    if ("aac" !in audio) audio.add(0, "aac")
    // Conversion targets: universally decodable video, best audio the TV handles itself.
    val transcodeAudio = listOf("aac", "eac3", "ac3").filter { it in audio }

    return buildJsonObject {
        put("Name", "Android TV")
        put("MaxStreamingBitrate", Jellyfin.MAX_BITRATE)
        put("MaxStaticBitrate", Jellyfin.MAX_BITRATE)
        putJsonArray("DirectPlayProfiles") {
            addJsonObject {
                put("Type", "Video")
                put("Container", DIRECT_CONTAINERS)
                put("VideoCodec", video.joinToString(","))
                put("AudioCodec", audio.joinToString(","))
            }
        }
        putJsonArray("TranscodingProfiles") {
            addJsonObject {
                put("Type", "Video")
                put("Container", "ts")
                put("Protocol", "hls")
                put("Context", "Streaming")
                put("VideoCodec", listOf("h264", "hevc").filter { it in video }.joinToString(","))
                put("AudioCodec", transcodeAudio.joinToString(","))
                put("MaxAudioChannels", "6")
                put("MinSegments", 1)
                put("BreakOnNonKeyFrames", true)
            }
        }
        putJsonArray("ContainerProfiles") {}
        putJsonArray("CodecProfiles") {}
        putJsonArray("SubtitleProfiles") {
            embeddedSubtitles.forEach { format ->
                addJsonObject { put("Format", format); put("Method", "Embed") }
            }
            // Subtitle files beside the video (and text subtitles of a transcode) come as separate files.
            externalSubtitles.forEach { format ->
                addJsonObject { put("Format", format); put("Method", "External") }
            }
            burnedSubtitles.forEach { format ->
                addJsonObject { put("Format", format); put("Method", "Encode") }
            }
        }
    }
}

/** Short summary for logs and the settings screen. */
fun describeDecoders(decoders: Set<String>): String = buildList {
    videoCodecs.forEach { (mime, name) -> if (mime in decoders) add(name) }
    audioCodecs.forEach { (mime, name) -> if (mime in decoders) add(name) }
}.joinToString(" ")
