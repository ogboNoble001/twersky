package com.twersky.alarm.sms

data class ParsedImpromptuPayload(
    val sessionId: String,
    val courseCode: String,
    val venue: String,
    val dueEpochSec: Long,
    val summary: String
)

object SmsPayloadParser {
    private const val PREFIX = "TWERSKY|IMP|"
    private const val EXPECTED_PARTS = 7

    /**
     * Parses compact SMS format:
     * TWERSKY|IMP|<sessionId>|<course>|<venue>|<dueEpoch>|<summary>
     */
    fun parse(rawBody: String): ParsedImpromptuPayload? {
        val trimmed = rawBody.trim()
        if (!trimmed.startsWith(PREFIX)) return null

        val parts = trimmed.split("|", limit = EXPECTED_PARTS)
        if (parts.size < EXPECTED_PARTS) return null

        val sessionId = parts[2].trim()
        val courseCode = parts[3].trim()
        val venue = parts[4].trim()
        val dueEpochSec = parts[5].trim().toLongOrNull() ?: return null
        val summary = parts[6].trim()

        if (sessionId.isEmpty() || summary.isEmpty()) return null

        return ParsedImpromptuPayload(
            sessionId = sessionId,
            courseCode = courseCode,
            venue = venue,
            dueEpochSec = dueEpochSec,
            summary = summary
        )
    }
}
