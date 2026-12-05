package com.twersky.alarm

import com.twersky.alarm.sms.SmsPayloadParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class SmsPayloadParserTest {

    @Test
    fun `parses valid TWERSKY IMP sms payload`() {
        val raw = "TWERSKY|IMP|sess-123|ELE 201|Hall of Mercy|1796120000|Impromptu test now"
        val parsed = SmsPayloadParser.parse(raw)

        assertNotNull(parsed)
        assertEquals("sess-123", parsed!!.sessionId)
        assertEquals("ELE 201", parsed.courseCode)
        assertEquals("Hall of Mercy", parsed.venue)
        assertEquals(1796120000L, parsed.dueEpochSec)
        assertEquals("Impromptu test now", parsed.summary)
    }

    @Test
    fun `returns null for non-twersky sms`() {
        val raw = "Your bank OTP is 1234"
        assertNull(SmsPayloadParser.parse(raw))
    }

    @Test
    fun `returns null for malformed TWERSKY IMP sms`() {
        val raw = "TWERSKY|IMP|bad"
        assertNull(SmsPayloadParser.parse(raw))
    }
}
