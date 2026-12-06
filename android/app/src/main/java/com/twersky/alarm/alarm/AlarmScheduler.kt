package com.twersky.alarm.alarm

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.content.ContextCompat
import com.twersky.alarm.data.ImpromptuDao
import com.twersky.alarm.data.ImpromptuSessionEntity
import kotlinx.coroutines.flow.first

object AlarmScheduler {

    const val EXTRA_SESSION_ID = "extra_session_id"
    private const val DEFAULT_ANTI_EVASION_DELAY_MS = 5_000L

    /**
     * Pure deduplication check: returns true only when no session with [incomingId]
     * already exists (whether active/pending/snoozed or resolved_*).
     */
    fun shouldTriggerAlarm(existing: ImpromptuSessionEntity?, incomingId: String): Boolean {
        if (incomingId.isBlank()) return false
        return existing == null || existing.sessionId != incomingId
    }

    fun isUnresolvedStatus(status: String): Boolean {
        return status == "PENDING" || status == "ACTIVE" || status == "SNOOZED"
    }

    fun isTestSession(sessionId: String): Boolean {
        return sessionId.startsWith("test-")
    }

    fun shouldReringOnScreenOff(session: ImpromptuSessionEntity?): Boolean {
        return session != null &&
            !isTestSession(session.sessionId) &&
            (session.status == "PENDING" || session.status == "ACTIVE")
    }

    suspend fun resolveTestSessions(
        context: Context,
        dao: ImpromptuDao,
        resolvedStatus: String = "RESOLVED_CANCELLED",
        excludeSessionId: String? = null
    ) {
        val unresolved = dao.getUnresolvedSessions().first()
        for (session in unresolved) {
            if (isTestSession(session.sessionId) && session.sessionId != excludeSessionId) {
                dao.updateStatus(session.sessionId, resolvedStatus, null)
                cancelScheduled(context, session.sessionId)
            }
        }
    }

    fun triggerImmediate(context: Context, sessionId: String) {
        val intent = Intent(context, AlarmForegroundService::class.java).apply {
            putExtra(EXTRA_SESSION_ID, sessionId)
        }
        ContextCompat.startForegroundService(context, intent)
    }

    fun scheduleSnooze(context: Context, sessionId: String, snoozeMinutes: Int) {
        val triggerAtMs = System.currentTimeMillis() + snoozeMinutes.coerceAtLeast(1) * 60_000L
        scheduleExact(context, sessionId, triggerAtMs, requestCodeOffset = 1)
    }

    fun scheduleAntiEvasionRering(
        context: Context,
        sessionId: String,
        delayMs: Long = DEFAULT_ANTI_EVASION_DELAY_MS
    ) {
        val triggerAtMs = System.currentTimeMillis() + delayMs.coerceAtLeast(1_000L)
        scheduleExact(context, sessionId, triggerAtMs, requestCodeOffset = 2)
    }

    fun scheduleExact(
        context: Context,
        sessionId: String,
        triggerAtMs: Long,
        requestCodeOffset: Int = 0
    ) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pendingIntent = buildServicePendingIntent(context, sessionId, requestCodeOffset)
        try {
            alarmManager.setExactAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                triggerAtMs,
                pendingIntent
            )
        } catch (_: SecurityException) {
            alarmManager.setAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                triggerAtMs,
                pendingIntent
            )
        }
    }

    fun cancelScheduled(context: Context, sessionId: String) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        for (offset in 0..2) {
            alarmManager.cancel(buildServicePendingIntent(context, sessionId, offset))
        }
    }

    private fun buildServicePendingIntent(
        context: Context,
        sessionId: String,
        requestCodeOffset: Int
    ): PendingIntent {
        val intent = Intent(context, AlarmForegroundService::class.java).apply {
            putExtra(EXTRA_SESSION_ID, sessionId)
        }
        val requestCode = (sessionId.hashCode() * 31) + requestCodeOffset
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(context, requestCode, intent, flags)
        } else {
            PendingIntent.getService(context, requestCode, intent, flags)
        }
    }
}
