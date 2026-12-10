package com.themedo.st.widgets

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LampControlsTest {
    private fun bulb(on: Boolean) = JSONObject("""{"id":"spot","status":"${if (on) "on" else "off"}","controls":[
        {"key":"power"},{"key":"brightness","value":65},{"key":"temperature","value":2700},{"key":"color"}]}""")

    @Test fun shadeUsesHomeAssistantToggleAndWaitsForChangedState() {
        for (on in listOf(true, false)) {
            val current = bulb(on)
            val confirmed = lampChange("toggle", current, null) { target, key, value ->
                assertEquals("spot", target.getString("id"))
                assertEquals("toggle", key)
                assertNull(value)
            }
            assertFalse(confirmed(current))
            assertTrue(confirmed(bulb(!on)))
        }
    }

    @Test fun powerDoesNotSendBrightnessAndWarmWhiteOnlySendsTemperature() {
        val calls = mutableListOf<Pair<String,Any?>>()
        val on = bulb(true)
        assertTrue(lampChange("power", on, "false") { _, k, v -> calls += k to v }(bulb(false)))
        assertTrue(lampChange("temperature", on, "2700") { _, k, v -> calls += k to v }(on))
        assertEquals(listOf("power" to false, "temperature" to 2700), calls)
    }

    @Test fun unknownControlsNeverSend() {
        assertThrows(IllegalArgumentException::class.java) {
            lampChange("start", bulb(false), "true") { _, _, _ -> fail("unexpected command") }
        }
    }
}
