package com.themedo.st.tv

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeTest {
    private fun status(json: String) = outcome(Json.parseToJsonElement(json).jsonObject)

    @Test
    fun readsWhereARequestStands() {
        assertEquals(Outcome.Working, status("""{"status":"running","events":[{"kind":"acknowledged","text":"I’ll take a look."}]}"""))
        assertEquals(
            Outcome.Done("Added “buy milk” for tomorrow.", "I added the task."),
            status("""{"status":"completed","events":[
                {"kind":"acknowledged","text":"I’ll take a look.","payload":{"speech_text":"I’ll take a look."}},
                {"kind":"completed","text":"Added “buy milk” for tomorrow.","payload":{"speech_text":"I added the task."}}]}"""),
        )
        // Without a short spoken version the display text is read out.
        assertEquals(Outcome.Done("Done it.", "Done it."), status("""{"status":"completed","events":[{"kind":"completed","text":"Done it.","payload":null}]}"""))
        assertEquals(
            Outcome.Asks("Which day?", "Which day?"),
            status("""{"status":"waiting","events":[{"kind":"question","text":"Which day?"}]}"""),
        )
        assertEquals(Outcome.Failed("Planner unavailable"), status("""{"status":"failed","events":[{"kind":"failed","text":"Planner unavailable"}]}"""))
        assertEquals(Outcome.Failed("S.T. stopped (cancelled)."), status("""{"status":"cancelled","events":[]}"""))
    }

    @Test
    fun parsesTheHostAndPinsItsKey() {
        val target = BridgeTarget.parse("owner@192.0.2.7", "ssh-ed25519 AAAAC3Nza owner@host")!!
        assertEquals(BridgeTarget("owner", "192.0.2.7", 22, "ssh-ed25519 AAAAC3Nza"), target)
        assertEquals("192.0.2.7 ssh-ed25519 AAAAC3Nza", target.knownHosts)
        assertEquals("[st.lan]:2222 ssh-ed25519 K", BridgeTarget.parse("me@st.lan:2222", "ssh-ed25519 K")!!.knownHosts)
        assertNull(BridgeTarget.parse("192.0.2.7", "ssh-ed25519 K"))
        assertNull(BridgeTarget.parse("me@host", "not-a-key"))
        assertNull(BridgeTarget.parse("me@host:0", "ssh-ed25519 K"))
    }

    @Test
    fun bridgeRepliesAndRequests() {
        assertEquals("abc", bridgeResult("""{"result":{"session":"abc"}}""").jsonObject["session"]!!.jsonPrimitive.content)
        val error = assertThrows(BridgeError::class.java) { bridgeResult("""{"error":"Dictation requires a paired room or TV device"}""") }
        assertEquals("Dictation requires a paired room or TV device", error.message)
        assertEquals(
            """{"op":"room_dictation","action":"audio","session":"s1","seq":3}""",
            message("room_dictation", "action" to "audio", "session" to "s1", "seq" to 3).toString(),
        )
    }

    @Test
    fun onlyLatinScriptTranscriptsAreSent() {
        assertTrue(foreignScript("Однабле."))
        assertTrue(foreignScript("Add milk ποτό"))
        assertFalse(foreignScript("Hey, add magnesium to Rohlík, please."))
        assertFalse(foreignScript("Set 21 °C at 7:30 — thanks! 👍"))
    }
}
