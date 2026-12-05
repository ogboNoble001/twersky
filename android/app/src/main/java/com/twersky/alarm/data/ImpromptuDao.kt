package com.twersky.alarm.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ImpromptuDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(session: ImpromptuSessionEntity)

    @Query("SELECT * FROM impromptu_sessions WHERE sessionId = :sessionId LIMIT 1")
    suspend fun getById(sessionId: String): ImpromptuSessionEntity?

    @Query("SELECT * FROM impromptu_sessions WHERE status IN ('PENDING', 'SNOOZED') ORDER BY createdAtMs DESC")
    fun getUnresolvedSessions(): Flow<List<ImpromptuSessionEntity>>

    @Query("UPDATE impromptu_sessions SET status = :status, snoozeUntilMs = :snoozeUntilMs WHERE sessionId = :sessionId")
    suspend fun updateStatus(sessionId: String, status: String, snoozeUntilMs: Long? = null)

    @Query("UPDATE impromptu_sessions SET evasionCount = evasionCount + 1 WHERE sessionId = :sessionId")
    suspend fun incrementEvasion(sessionId: String)
}
