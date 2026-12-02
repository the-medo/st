package com.themedo.st.widgets

import org.junit.Assert.*
import org.junit.Test

class PushMessageTest {
    private val now = 1_000_000L
    private val data = mapOf("title" to "A finished chat", "body" to "Conversation finished", "tag" to "chat-1",
        "url" to "/agents?saved=chat-1", "installation" to "this-phone", "event" to "completion-1", "expires" to "1090000")

    @Test fun opensTheExactConversationWithoutRequiringANetworkFetch() {
        assertEquals("/agents?saved=chat-1", PushMessage.parse(data, "this-phone", now)!!.path)
    }
    @Test fun rejectsOtherInstallationsExpiredMessagesAndExternalLinks() {
        assertNull(PushMessage.parse(data, "old-phone", now))
        assertNull(PushMessage.parse(data, null, now))
        assertNull(PushMessage.parse(data, "this-phone", now + 90_000))
        assertNull(PushMessage.parse(data - "event", "this-phone", now))
        for (path in listOf("//evil/agents", "https://evil/agents", "/planner", "/agents/../settings", "/agents#fragment"))
            assertNull(PushMessage.parse(data + ("url" to path), "this-phone", now))
    }
}
