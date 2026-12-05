package com.twersky.alarm

import com.twersky.alarm.bridge.SmsBridgeSender
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SmsBridgeGateTest {

    @Test
    fun `refuses to send SMS when bridge mode is disabled`() {
        val result = SmsBridgeSender.canDispatchSms(
            isBridgeModeEnabled = false,
            recipientPhone = "+2348012345678",
            body = "TWERSKY_IMPROMPTU|sess-1"
        )

        assertFalse(result.allowed)
        assertFalse(result.sent)
        assertEquals("SMS Bridge Mode is disabled", result.reason)
    }

    @Test
    fun `allows SMS dispatch when bridge mode is enabled and payload is valid`() {
        val result = SmsBridgeSender.canDispatchSms(
            isBridgeModeEnabled = true,
            recipientPhone = "+2348012345678",
            body = "TWERSKY_IMPROMPTU|sess-1"
        )

        assertTrue(result.allowed)
        assertTrue(result.sent)
    }

    @Test
    fun `refuses blank recipient or body even when bridge mode is enabled`() {
        val blankRecipient = SmsBridgeSender.canDispatchSms(
            isBridgeModeEnabled = true,
            recipientPhone = "  ",
            body = "Hello"
        )
        assertTrue(blankRecipient.allowed)
        assertFalse(blankRecipient.sent)

        val blankBody = SmsBridgeSender.canDispatchSms(
            isBridgeModeEnabled = true,
            recipientPhone = "+2348012345678",
            body = ""
        )
        assertTrue(blankBody.allowed)
        assertFalse(blankBody.sent)
    }
}
