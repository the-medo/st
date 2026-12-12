package com.themedo.st.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BooksTest {
    private val tracks = listOf(
        BookTrack(index = 1, startOffset = 0.0, duration = 600.0, contentUrl = "/api/items/a/file/1"),
        BookTrack(index = 2, startOffset = 600.0, duration = 900.0, contentUrl = "/api/items/a/file/2"),
    )

    @Test
    fun aPositionInTheBookFindsItsTrack() {
        assertEquals(0 to 0.0, trackAt(tracks, 0.0))
        assertEquals(0 to 599.0, trackAt(tracks, 599.0))
        assertEquals(1 to 0.0, trackAt(tracks, 600.0))
        assertEquals(1 to 150.0, trackAt(tracks, 750.0))
        // Past the end stays in the last track; before the start in the first.
        assertEquals(1 to 900.0, trackAt(tracks, 5_000.0))
        assertEquals(0 to 0.0, trackAt(tracks, -3.0))
        assertEquals(0 to 0.0, trackAt(emptyList(), 10.0))
    }

    @Test
    fun theChapterPlayingIsTheLastOneStarted() {
        val chapters = listOf(BookChapter(0.0, 40.0, "Opening"), BookChapter(40.0, 300.0, "1"), BookChapter(300.0, 600.0, "2"))
        assertEquals(0, chapterAt(chapters, 0.0))
        assertEquals(1, chapterAt(chapters, 41.0))
        // Just before a boundary already counts as the next chapter, so a seek to its start lands in it.
        assertEquals(2, chapterAt(chapters, 299.8))
        assertNull(chapterAt(emptyList(), 10.0))
    }

    @Test
    fun durationsReadAsHoursAndMinutes() {
        assertEquals("35 h 13 min", bookDuration(126_790.4))
        assertEquals("42 min", bookDuration(2_520.0))
        assertEquals("1 min", bookDuration(12.0))
        assertEquals("1:02:03", clockTime(3_723.9))
        assertEquals("4:05", clockTime(245.0))
        assertEquals("0:00", clockTime(-3.0))
    }

    @Test
    fun theRefreshTokenComesFromTheProxysPrefixedCookie() {
        val cookies = listOf(
            "connect.sid=abc; Path=/",
            "abs_13378_refresh_token=r.e.f; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax",
        )
        assertEquals("r.e.f", refreshCookie(cookies))
        assertNull(refreshCookie(listOf("abs_13378_refresh_token=; Path=/")))
        assertNull(refreshCookie(emptyList()))
    }

    @Test
    fun onlyBooksWithAudioAreAudiobooks() {
        val audiobook = json.decodeFromString<BookItem>(
            """{"id":"59f0","libraryId":"43bc","mediaType":"book","isMissing":false,"media":{"metadata":
            {"title":"Outbound Flight (Unabridged)","authorName":"Timothy Zahn","narratorName":"Marc Thompson"},
            "numTracks":1,"numAudioFiles":1,"numChapters":28,"duration":126790.42,"ebookFormat":null}}""",
        )
        assertTrue(audiobook.isAudiobook)
        assertEquals("Timothy Zahn", audiobook.author)
        assertEquals("$BOOKS_BASE/api/items/59f0/cover?width=480&format=jpeg", audiobook.coverUrl)
        val ebook = json.decodeFromString<BookItem>("""{"id":"e1","mediaType":"book","media":{"metadata":{"title":"E"},"numAudioFiles":0}}""")
        assertFalse(ebook.isAudiobook)
        val missing = audiobook.copy(isMissing = true)
        assertFalse(missing.isAudiobook)
    }

    @Test
    fun anExpandedItemCarriesItsTracksAndChapters() {
        val item = json.decodeFromString<BookItem>(
            """{"id":"59f0","mediaType":"book","media":{"metadata":{"title":"T"},"duration":63395.2,
            "chapters":[{"start":0,"end":41.7,"title":"Opening Credits","id":0}],
            "tracks":[{"index":1,"ino":"3570","duration":63395.2,"codec":"aac","mimeType":"audio/mp4",
            "startOffset":0,"contentUrl":"/api/items/59f0/file/3570","metadata":{"filename":"t.m4b"}}]}}""",
        )
        assertEquals("/api/items/59f0/file/3570", item.media.tracks.single().contentUrl)
        assertEquals("audio/mp4", item.media.tracks.single().mimeType)
        assertEquals("Opening Credits", item.media.chapters.single().title)
        assertTrue(item.isAudiobook)
    }

    @Test
    fun theLampReplyReadsAsBulbsTopToBottom() {
        val reply = json.decodeFromString<LampReply>(
            """{"bulbs":[{"id":"light.top","name":"Top bulb","on":true,"available":true},
            {"id":"light.middle","name":"","on":false,"available":false},
            {"id":"light.bottom","name":"Bottom bulb","on":false,"available":true}]}""",
        )
        assertEquals(listOf("light.top", "light.middle", "light.bottom"), reply.bulbs.map { it.id })
        assertNull(reply.problem)
        val model = LampModel(reply.bulbs, null, toggle = {}, toggleAll = {})
        assertEquals("Lamp · 1 on", lampCaption(model, -1))
        assertEquals("Top · on", lampCaption(model, 0))
        assertEquals("Middle · unavailable", lampCaption(model, 1))
        assertEquals("Bottom · off", lampCaption(model, 2))
        val unarranged = json.decodeFromString<LampReply>("""{"bulbs":[],"problem":"Set up the floor lamp in the device dashboard."}""")
        assertEquals("Set up the floor lamp in the device dashboard.", lampCaption(LampModel(unarranged.bulbs, unarranged.problem, {}, {}), -1))
    }

    private fun lamp(vararg on: Boolean) =
        listOf("top", "middle", "bottom").mapIndexed { i, id -> LampBulb(id, on = on[i], available = true) }

    private fun LampState.shown() = bulbs.map { it.on }

    @Test
    fun pressingBulbsQuicklyNeverShowsAStaleOne() {
        // All off; bottom, middle and top pressed one after another, faster than S.T. answers.
        val state = LampState()
        state.report(lamp(false, false, false), state.mark())
        val bottomSent = state.mark().let { since -> state.want("bottom", true) to since }
        val middleSent = state.mark().let { since -> state.want("middle", true) to since }
        assertEquals(true, bottomSent.first)
        assertEquals(true, middleSent.first)
        assertEquals(listOf(false, true, true), state.shown())
        // The bottom's reply knows nothing of the middle yet: the middle must stay on.
        assertNull(state.done("bottom", true, lamp(false, false, true), bottomSent.second))
        assertEquals(listOf(false, true, true), state.shown())
        val topSince = state.mark()
        assertEquals(true, state.want("top", true))
        assertEquals(listOf(true, true, true), state.shown())
        // A half-minute read that started before any press, arriving now, changes nothing shown.
        state.report(lamp(false, false, false), 0)
        assertEquals(listOf(true, true, true), state.shown())
        assertNull(state.done("middle", true, lamp(false, true, true), middleSent.second))
        assertNull(state.done("top", true, lamp(true, true, true), topSince))
        assertEquals(listOf(true, true, true), state.shown())
        // That old read, had it arrived only now, still couldn't undo the settled bulbs.
        state.report(lamp(false, false, false), 0)
        assertEquals(listOf(true, true, true), state.shown())
        // A read started after everything settled is the truth again (say the phone switched the top off).
        state.report(lamp(false, true, true), state.mark())
        assertEquals(listOf(false, true, true), state.shown())
    }

    @Test
    fun pressingABulbAgainWhileItSwitchesQueuesTheLatestWish() {
        val state = LampState()
        state.report(lamp(false, false, false), state.mark())
        val since = state.mark()
        assertEquals(true, state.want("top", true))
        // On, off and on again while the first command is out: one follow-up at most, with the last wish.
        assertNull(state.want("top", false))
        assertNull(state.want("top", true))
        assertEquals(listOf(true, false, false), state.shown())
        // The last wish is what was sent: nothing more goes out, and the bulb shows S.T.'s report.
        assertNull(state.done("top", true, lamp(true, false, false), since))
        assertEquals(listOf(true, false, false), state.shown())
    }

    @Test
    fun aFollowUpGoesOutWhenTheWishChangedMeanwhile() {
        val state = LampState()
        state.report(lamp(false, false, false), state.mark())
        val since = state.mark()
        assertEquals(true, state.want("top", true))
        assertNull(state.want("top", false))
        assertEquals(listOf(false, false, false), state.shown())
        // The "on" came back; the bulb was asked to go off since, so "off" goes out next and is shown meanwhile.
        assertEquals(false, state.done("top", true, lamp(true, false, false), since))
        assertEquals(listOf(false, false, false), state.shown())
        assertNull(state.done("top", false, lamp(false, false, false), state.mark()))
        assertEquals(listOf(false, false, false), state.shown())
    }

    @Test
    fun aFailedOrUnconfirmedSwitchShowsWhatTheBulbReallyDoes() {
        val state = LampState()
        state.report(lamp(false, false, false), state.mark())
        val since = state.mark()
        state.want("top", true)
        // S.T. couldn't reach the lamp: the tile goes back to what was last known.
        assertNull(state.done("top", true, null, since))
        assertEquals(listOf(false, false, false), state.shown())
        // Sent, but the bulb hasn't confirmed: show what S.T. saw, not the wish.
        val again = state.mark()
        state.want("middle", true)
        assertNull(state.done("middle", true, lamp(false, false, false), again))
        assertEquals(listOf(false, false, false), state.shown())
    }

    @Test
    fun holdingOkSwitchesAllOnUnlessAllAreOn() {
        val on = LampBulb("a", on = true, available = true)
        val off = LampBulb("b", on = false, available = true)
        val gone = LampBulb("c", on = false, available = false)
        assertTrue(lampAllTarget(listOf(on, off)))
        assertFalse(lampAllTarget(listOf(on, on.copy(id = "b"))))
        // An unavailable bulb doesn't keep the others from counting as all on.
        assertFalse(lampAllTarget(listOf(on, gone)))
        assertTrue(lampAllTarget(listOf(gone)))
    }
}
