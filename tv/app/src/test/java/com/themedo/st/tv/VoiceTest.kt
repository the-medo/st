package com.themedo.st.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceTest {
    /** Feeds 20 ms readings until the endpointer stops; returns how long that took. */
    private fun Endpointer.run(readings: Sequence<Float>): Int {
        var ms = 0
        for (rms in readings) {
            ms += 20
            if (offer(rms, 20)) return ms
        }
        error("never stopped")
    }

    private fun steady(rms: Float, ms: Int) = generateSequence { rms }.take(ms / 20)

    @Test
    fun speechThenAPauseEndsAfterThePause() {
        val end = Endpointer()
        val took = end.run(steady(60f, 400) + steady(4_000f, 2_000) + steady(60f, 5_000))
        assertTrue(end.heardSpeech)
        assertEquals(400 + 2_000 + 1_400, took)
    }

    @Test
    fun aRunningTvIsNoiseNotSpeech() {
        // A steady -30 dBFS background is learnt as the floor; a voice well above it still counts.
        val end = Endpointer()
        val took = end.run(steady(1_000f, 600) + steady(5_000f, 1_000) + steady(1_000f, 5_000))
        assertTrue(end.heardSpeech)
        assertEquals(600 + 1_000 + 1_400, took)
    }

    @Test
    fun hearsSpeechFromTheSofa() {
        // Measured on the TV's own microphone: a room at about -58 dBFS, a voice at about -47.
        val end = Endpointer()
        val took = end.run(steady(41f, 1_000) + steady(150f, 1_500) + steady(41f, 3_000))
        assertTrue(end.heardSpeech)
        assertEquals(1_000 + 1_500 + 1_400, took)
    }

    @Test
    fun clicksAreNotSpeechAndDoNotInterruptAPause() {
        val clicks = generateSequence { steady(41f, 460) + steady(3_000f, 40) }.flatten()
        val quiet = Endpointer(quietLimitMs = 3_000)
        assertEquals(3_000, quiet.run(clicks))
        assertFalse(quiet.heardSpeech)

        val end = Endpointer()
        val took = end.run(steady(41f, 1_000) + steady(150f, 1_000) + steady(41f, 600) + steady(3_000f, 40) + steady(41f, 5_000))
        assertEquals(1_000 + 1_000 + 1_400, took)
    }

    @Test
    fun removesTheMicrophonesStartUp() {
        val filter = HighPass()
        // The TV's microphone: a flat line far off zero, then a jump to another level.
        val flat = ShortArray(320) { -21_427 }
        assertTrue(isFlat(flat, flat.size))
        filter.apply(flat, flat.size)
        assertEquals(0f, rms(flat, flat.size))
        val jumped = List(10) { ShortArray(320) { 12_390 } }.onEach { filter.apply(it, it.size) }
        assertFalse(isFlat(shortArrayOf(1, 2), 2))
        assertTrue("settled within 0.2 s", rms(jumped.last(), 320) < 5f)
        // A voice passes untouched.
        val tone = ShortArray(3_200) { (1_000 * kotlin.math.sin(2 * Math.PI * 300 * it / VOICE_RATE)).toInt().toShort() }
        HighPass().apply(tone, tone.size)
        assertEquals(707f, rms(tone.copyOfRange(1_600, 3_200), 1_600), 25f)
    }

    @Test
    fun givesUpWhenNothingIsSaid() {
        val end = Endpointer(quietLimitMs = 3_000)
        assertEquals(3_000, end.run(steady(80f, 10_000)))
        assertFalse(end.heardSpeech)
    }

    @Test
    fun stopsAtTheLengthLimitWhileSomeoneKeepsTalking() {
        assertEquals(30_000, Endpointer().run(steady(6_000f, 40_000)))
    }

    @Test
    fun loudnessAndWaveHeader() {
        assertEquals(-90f, decibels(0f))
        assertEquals(0f, decibels(Short.MAX_VALUE.toFloat()), 0.01f)
        assertEquals(1_000f, rms(shortArrayOf(1_000, -1_000, 1_000, -1_000), 4), 0.01f)
        val file = wav(ByteArray(32_000))
        assertEquals(44 + 32_000, file.size)
        assertEquals("RIFF", String(file, 0, 4))
        assertEquals("WAVE", String(file, 8, 4))
        // Sample rate at byte 24, little-endian.
        assertEquals(VOICE_RATE, (file[24].toInt() and 0xff) or ((file[25].toInt() and 0xff) shl 8) or ((file[26].toInt() and 0xff) shl 16))
    }
}
