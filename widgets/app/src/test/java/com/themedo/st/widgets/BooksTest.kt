package com.themedo.st.widgets

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BooksTest {
    @Test
    fun aNewerRewindAndOfflineListeningNeedAnExplicitChoice() {
        val server = Place(48907.0, 1000, false)
        val pending = PendingPlace(server, 49012.75, false, 63000.0)
        val restored = PendingPlace(JSONObject(pending.json().toString()))
        assertEquals(pending, restored)
        assertFalse(restored.conflict(server))
        assertTrue(restored.conflict(Place(47000.0, 1100, false)))
        assertTrue(restored.conflict(Place(51000.0, 1100, false)))
        assertFalse(restored.conflict(Place(49012.75, 1100, false)))
        assertTrue(restored.conflict(Place(49012.75, 1100, true)))
        assertEquals("13:35:07", stamp(server.seconds))
    }

    private val item =
        """{
        "id":"a-book","duration":3800.0,"title":"Book (Unabridged)",
        "tracks":[{"file":"20","start":0,"duration":600},{"file":"21","start":600,"duration":3200}],
        "chapters":[{"title":"1","start":0},{"title":"Another chapter","start":100.5}],
        "place":{"updated":1,"seconds":10,"finished":false}
    }"""

    @Test
    fun tracksAndChaptersUseWholeBookTime() {
        val b = AudioBook(JSONObject(item))
        assertEquals(0, b.track(599.99))
        assertEquals(1, b.track(600.0))
        assertEquals("Chapter 1", b.chapter(0.0))
        assertEquals("Another chapter", b.chapter(100.5))
        assertEquals("Book", b.title)
        val moved = b.withPlace(Place(9.0, 2, false))
        assertEquals(10.0, b.place.seconds, 0.0)
        assertEquals(9.0, moved.place.seconds, 0.0)
    }

    @Test
    fun onlyIdentifiersCanBecomeLocalFileNames() {
        assertTrue(
            runCatching { AudioBook(JSONObject(item.replace("a-book", "../escape"))) }.isFailure
        )
        assertTrue(
            runCatching { AudioBook(JSONObject(item.replace("20\"", "20/another\""))) }.isFailure
        )
    }
}
