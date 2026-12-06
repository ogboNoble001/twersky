package com.twersky.alarm

import com.twersky.alarm.alarm.AlarmScheduler
import com.twersky.alarm.data.ImpromptuSessionEntity
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionDeduplicationTest {

    @Test
    fun `shouldTriggerAlarm returns true when no existing session`() {
        assertTrue(AlarmScheduler.shouldTriggerAlarm(null, "sess-123"))
    }

    @Test
    fun `shouldTriggerAlarm returns false for duplicate active or pending session`() {
        val existingPending = ImpromptuSessionEntity(sessionId = "sess-123", status = "PENDING")
        val existingActive = ImpromptuSessionEntity(sessionId = "sess-123", status = "ACTIVE")
        val existingSnoozed = ImpromptuSessionEntity(sessionId = "sess-123", status = "SNOOZED")

        assertFalse(AlarmScheduler.shouldTriggerAlarm(existingPending, "sess-123"))
        assertFalse(AlarmScheduler.shouldTriggerAlarm(existingActive, "sess-123"))
        assertFalse(AlarmScheduler.shouldTriggerAlarm(existingSnoozed, "sess-123"))
    }

    @Test
    fun `shouldTriggerAlarm returns false for duplicate resolved session`() {
        val resolvedCheck = ImpromptuSessionEntity(sessionId = "sess-456", status = "RESOLVED_CHECK_NOW")
        val resolvedCancel = ImpromptuSessionEntity(sessionId = "sess-456", status = "RESOLVED_CANCELLED")

        assertFalse(AlarmScheduler.shouldTriggerAlarm(resolvedCheck, "sess-456"))
        assertFalse(AlarmScheduler.shouldTriggerAlarm(resolvedCancel, "sess-456"))
    }

    @Test
    fun `shouldTriggerAlarm returns true for different sessionId and false for blank`() {
        val existing = ImpromptuSessionEntity(sessionId = "sess-123", status = "PENDING")

        assertTrue(AlarmScheduler.shouldTriggerAlarm(existing, "sess-999"))
        assertFalse(AlarmScheduler.shouldTriggerAlarm(null, "   "))
    }

    @Test
    fun `isUnresolvedStatus preserves active states for anti-evasion and excludes resolved`() {
        assertTrue(AlarmScheduler.isUnresolvedStatus("PENDING"))
        assertTrue(AlarmScheduler.isUnresolvedStatus("ACTIVE"))
        assertTrue(AlarmScheduler.isUnresolvedStatus("SNOOZED"))

        assertFalse(AlarmScheduler.isUnresolvedStatus("RESOLVED_CHECK_NOW"))
        assertFalse(AlarmScheduler.isUnresolvedStatus("RESOLVED_CANCELLED"))
    }

    @Test
    fun `isTestSession identifies test- prefix`() {
        assertTrue(AlarmScheduler.isTestSession("test-1796466073631"))
        assertFalse(AlarmScheduler.isTestSession("sess-123"))
    }

    @Test
    fun `shouldReringOnScreenOff only returns true for real PENDING or ACTIVE sessions`() {
        assertTrue(AlarmScheduler.shouldReringOnScreenOff(ImpromptuSessionEntity(sessionId = "sess-1", status = "PENDING")))
        assertTrue(AlarmScheduler.shouldReringOnScreenOff(ImpromptuSessionEntity(sessionId = "sess-2", status = "ACTIVE")))

        assertFalse(AlarmScheduler.shouldReringOnScreenOff(ImpromptuSessionEntity(sessionId = "sess-3", status = "SNOOZED")))
        assertFalse(AlarmScheduler.shouldReringOnScreenOff(ImpromptuSessionEntity(sessionId = "sess-4", status = "RESOLVED_CHECK_NOW")))
        assertFalse(AlarmScheduler.shouldReringOnScreenOff(ImpromptuSessionEntity(sessionId = "test-123", status = "PENDING")))
        assertFalse(AlarmScheduler.shouldReringOnScreenOff(null))
    }
}
