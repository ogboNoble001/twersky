package com.twersky.alarm.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "impromptu_sessions")
data class ImpromptuSessionEntity(
    @PrimaryKey
    val sessionId: String,
    val deadlineId: String = "",
    val courseCode: String = "",
    val title: String = "",
    val venue: String = "",
    val dueEpochSec: Long = 0L,
    val senderName: String = "",
    val sourceGroup: String = "",
    val quote: String = "",
    val status: String = "PENDING",
    val evasionCount: Int = 0,
    val snoozeUntilMs: Long? = null,
    val createdAtMs: Long = System.currentTimeMillis()
)
