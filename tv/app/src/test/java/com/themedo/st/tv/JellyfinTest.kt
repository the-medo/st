package com.themedo.st.tv

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JellyfinTest {
    private val server = "http://jellyfin.local:8096"

    private val resumeJson = """
        {"Items":[{"Name":"The Crossing","Id":"ep1","Type":"Episode","SeriesName":"Deep Sea","SeriesId":"s1",
          "ParentIndexNumber":2,"IndexNumber":5,"RunTimeTicks":36000000000,
          "UserData":{"PlaybackPositionTicks":12000000000,"PlayedPercentage":33.3,"Played":false},
          "ImageTags":{"Primary":"epTag"},"SeriesPrimaryImageTag":"seriesTag",
          "ParentBackdropItemId":"s1","ParentBackdropImageTags":["bd1"],"Unknown":{"nested":true}},
         {"Name":"Planet","Id":"m1","Type":"Movie","ProductionYear":2024,"ImageTags":{"Primary":"p","Thumb":"t"},
          "BackdropImageTags":["b0"],"UserData":{"PlaybackPositionTicks":0,"Played":true}}],
         "TotalRecordCount":2}
    """.trimIndent()

    @Test
    fun parsesItemsAndIgnoresUnknownFields() {
        val items = json.decodeFromString<ItemsResult>(resumeJson).items
        assertEquals(2, items.size)
        val episode = items[0]
        assertEquals("Deep Sea", episode.title)
        assertEquals("S2:E5 · The Crossing", episode.subtitle)
        assertEquals(1_200_000L, episode.resumeMs)
        assertEquals(0.333f, episode.progress!!, 0.001f)
        assertEquals(0L, items[1].resumeMs)
        assertEquals("2024", items[1].subtitle)
    }

    @Test
    fun landscapeArtworkPrefersEpisodeStillsAndMovieThumbs() {
        val (episode, movie) = json.decodeFromString<ItemsResult>(resumeJson).items
        assertTrue(imageUrl(server, episode, ImageShape.Landscape, 400)!!.startsWith("$server/Items/ep1/Images/Primary?tag=epTag"))
        assertTrue(imageUrl(server, movie, ImageShape.Landscape, 400)!!.startsWith("$server/Items/m1/Images/Thumb?tag=t"))
        assertTrue(imageUrl(server, episode, ImageShape.Poster, 240)!!.startsWith("$server/Items/s1/Images/Primary?tag=seriesTag"))
        assertTrue(backdropUrl(server, episode, 1280)!!.startsWith("$server/Items/s1/Images/Backdrop/0?tag=bd1"))
    }

    @Test
    fun itemWithoutArtworkHasNoImage() {
        assertNull(imageUrl(server, Item(id = "x", type = "Movie"), ImageShape.Poster, 240))
    }

    @Test
    fun directPlayStreamsTheFile() {
        val response = PlaybackInfoResponse(
            mediaSources = listOf(MediaSource(id = "src", supportsDirectPlay = true, transcodingUrl = "/ignored")),
            playSessionId = "sess",
        )
        val choice = choosePlayback(server, "m1", response)!!
        assertEquals("$server/Videos/m1/stream?static=true&mediaSourceId=src&playSessionId=sess", choice.url)
        assertEquals("DirectPlay", choice.playMethod)
        assertFalse(choice.isHls)
    }

    @Test
    fun otherwiseFollowsTheTranscodingUrl() {
        val response = PlaybackInfoResponse(
            mediaSources = listOf(
                MediaSource(id = "src", supportsTranscoding = true, transcodingUrl = "/videos/m1/master.m3u8?x=1", transcodingSubProtocol = "hls"),
            ),
        )
        val choice = choosePlayback("$server/", "m1", response)!!
        assertEquals("$server/videos/m1/master.m3u8?x=1", choice.url)
        assertEquals("Transcode", choice.playMethod)
        assertTrue(choice.isHls)
    }

    @Test
    fun noPlayableSourceGivesNothing() {
        assertNull(choosePlayback(server, "m1", PlaybackInfoResponse()))
        assertNull(choosePlayback(server, "m1", PlaybackInfoResponse(listOf(MediaSource(id = "src")))))
    }

    @Test
    fun normalizesServerAddresses() {
        assertEquals("http://192.168.0.10:8096", normalizeServer(" 192.168.0.10:8096/ "))
        assertEquals("https://watch.example.com", normalizeServer("https://watch.example.com/"))
        assertNull(normalizeServer("   "))
        assertNull(normalizeServer("http://"))
    }

    @Test
    fun authorizationHeaderStripsCharactersThatBreakParsing() {
        val header = authorizationHeader("S.T. TV", "Living \"Room\", TV", "id-1", "0.1.0", "tok")
        assertEquals(
            "MediaBrowser Client=\"S.T. TV\", Device=\"Living Room  TV\", DeviceId=\"id-1\", Version=\"0.1.0\", Token=\"tok\"",
            header,
        )
    }

    @Test
    fun profileListsOnlyDecodersTheTvHas() {
        val profile = deviceProfile(setOf("video/avc", "video/hevc", "audio/mp4a-latm", "audio/eac3"))
        val direct = profile["DirectPlayProfiles"]!!.jsonArray[0].jsonObject
        assertEquals("h264,hevc", direct["VideoCodec"]!!.jsonPrimitive.content)
        assertEquals("aac,eac3", direct["AudioCodec"]!!.jsonPrimitive.content)
        val transcode = profile["TranscodingProfiles"]!!.jsonArray[0].jsonObject
        assertEquals("hls", transcode["Protocol"]!!.jsonPrimitive.content)
        assertEquals("aac,eac3", transcode["AudioCodec"]!!.jsonPrimitive.content)
    }

    @Test
    fun profileAssumesH264AndAacWhenTheListIsEmpty() {
        val direct = deviceProfile(emptySet())["DirectPlayProfiles"]!!.jsonArray[0].jsonObject
        assertEquals("h264", direct["VideoCodec"]!!.jsonPrimitive.content)
        assertEquals("aac", direct["AudioCodec"]!!.jsonPrimitive.content)
    }

    private fun added(id: String, date: String?, type: String = "Movie", seriesId: String? = null) =
        Item(id = id, name = id, type = type, seriesId = seriesId, dateCreated = date)

    @Test
    fun parsesJellyfinDatesWithSevenFractionDigits() {
        assertEquals(1_733_745_600_123L, added("a", "2024-12-09T12:00:00.1234567Z").addedAt)
        assertEquals(0L, added("b", null).addedAt)
        assertEquals(0L, added("c", "yesterday").addedAt)
    }

    @Test
    fun newestAdditionsMergesLibrariesNewestFirstWithOneCardPerShow() {
        val movies = listOf(added("old-movie", "2024-01-01T00:00:00Z"), added("new-movie", "2024-03-01T00:00:00Z"))
        val shows = listOf(
            added("ep2", "2024-02-02T00:00:00Z", type = "Episode", seriesId = "show"),
            added("ep1", "2024-02-01T00:00:00Z", type = "Episode", seriesId = "show"),
            added("other-show", "2024-02-15T00:00:00Z", type = "Series"),
        )
        val newest = newestAdditions(movies + shows)
        assertEquals(listOf("new-movie", "other-show", "ep2", "old-movie"), newest.map { it.id })
        assertEquals(2, newestAdditions(movies + shows, limit = 2).size)
    }

    @Test
    fun pinnedAppsKeepTheirOrderAndMarkMissingOnes() {
        val installed = listOf("com.disney.disneyplus", "org.xbmc.kodi", "com.google.android.youtube.tv")
        val slots = pinnedSlots(installed) { it }
        assertEquals(listOf("YouTube", "Netflix", "HBO Max", "Disney+", "Prime Video", "Apple TV"), slots.map { it.first.label })
        assertEquals(listOf(true, false, false, true, false, false), slots.map { it.second != null })
    }

    @Test
    fun libraryCountsSummaryLeavesOutEmptyKinds() {
        val counts = json.decodeFromString<LibraryCounts>("""{"MovieCount":412,"SeriesCount":1,"EpisodeCount":0,"SongCount":9}""")
        assertEquals("412 movies  ·  1 show", counts.summary)
        assertEquals("2 movies  ·  3 shows", LibraryCounts(movies = 2, shows = 3, episodes = 40).short)
        assertEquals("", LibraryCounts().summary)
        assertEquals(2, json.decodeFromString<ItemsResult>(resumeJson).total)
    }

    @Test
    fun externalSubtitleFilesBecomeAbsoluteUrlsWithTheirFormat() {
        val response = json.decodeFromString<PlaybackInfoResponse>(
            """{"MediaSources":[{"Id":"ms1","SupportsDirectPlay":true,"MediaStreams":[
                {"Type":"Video","Index":0,"Height":1080},
                {"Type":"Subtitle","Index":2,"Codec":"srt","Language":"cze","IsExternal":true,
                 "DeliveryMethod":"External","DeliveryUrl":"/Videos/abc/ms1/Subtitles/2/0/Stream.srt"},
                {"Type":"Subtitle","Index":3,"Codec":"subrip","Language":"eng","DeliveryMethod":"Embed"},
                {"Type":"Subtitle","Index":4,"Codec":"pgssub","DeliveryMethod":"External","DeliveryUrl":"/x.sup"}
            ]}],"PlaySessionId":"s1"}""",
        )
        val choice = choosePlayback("http://10.0.0.5:8096/", "abc", response)!!
        assertEquals(1, choice.subtitles.size)
        val subtitle = choice.subtitles.single()
        assertEquals("http://10.0.0.5:8096/Videos/abc/ms1/Subtitles/2/0/Stream.srt", subtitle.url)
        assertEquals("application/x-subrip", subtitle.mimeType)
        assertEquals("cze", subtitle.language)
    }

    @Test
    fun languageCodesReadAsEnglishNames() {
        assertEquals("English", languageName("eng"))
        assertEquals("Czech", languageName("cs"))
        assertNull(languageName("und"))
        assertNull(languageName(null))
    }

    @Test
    fun titleDetailsDescribePictureSoundPeopleAndLanguages() {
        val item = json.decodeFromString<Item>(
            """{"Id":"m","Name":"Film","Type":"Movie","Genres":["Drama"],
                "People":[{"Name":"A Director","Type":"Director"},{"Name":"An Actor","Type":"Actor","Role":"Hero"}],
                "MediaStreams":[{"Type":"Video","Height":2160},{"Type":"Audio","Channels":6,"IsDefault":true,"Language":"eng"},
                  {"Type":"Audio","Channels":2,"Language":"cze"},{"Type":"Subtitle","Language":"slo"}],
                "UserData":{"Played":true,"PlaybackPositionTicks":50000000,"PlayedPercentage":40.0}}""",
        )
        assertEquals("4K · 5.1", item.technical)
        assertEquals(listOf("A Director"), item.directors)
        assertEquals(listOf("An Actor"), item.cast)
        assertEquals(listOf("English", "Czech"), item.languages("Audio"))
        assertEquals(listOf("Slovak"), item.languages("Subtitle"))
        // A watched title shows its tick, not a half-full bar.
        assertNull(item.progress)
    }
}
