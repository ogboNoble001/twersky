package com.twersky.alarm.fcm

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.twersky.alarm.alarm.AlarmScheduler
import com.twersky.alarm.data.AppDatabase
import com.twersky.alarm.data.ImpromptuSessionEntity
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.network.AckDeliveryRequest
import com.twersky.alarm.network.RegisterDeviceRequest
import com.twersky.alarm.network.TwerskyApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.time.Instant

class TwerskyMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        backgroundScope.launch {
            try {
                val settings = SettingsRepository(applicationContext)
                val serverUrl = settings.serverUrl.first()
                val apiKey = settings.apiKey.first()
                val phoneNumber = settings.phoneNumber.first()
                val isBridge = settings.isBridgeModeEnabled.first()

                if (serverUrl.isNotBlank() && apiKey.isNotBlank() && phoneNumber.isNotBlank()) {
                    TwerskyApi.create(serverUrl).registerDevice(
                        apiKey = apiKey,
                        body = RegisterDeviceRequest(
                            phoneNumber = phoneNumber,
                            fcmToken = token,
                            role = if (isBridge) "sms_bridge" else "receiver"
                        )
                    )
                }
            } catch (_: Exception) {
                // Best-effort token registration
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        if (data["type"] != "impromptu_alarm") return

        val sessionId = (data["session_id"] ?: data["sessionId"])?.trim().orEmpty()
        if (sessionId.isEmpty()) return

        val deadlineId = (data["deadline_id"] ?: data["deadlineId"]).orEmpty()
        val courseCode = (data["course_code"] ?: data["courseCode"]).orEmpty()
        val title = data["title"].orEmpty()
        val venue = (data["venue"] ?: data["details"]).orEmpty()
        val dueEpochSec = data["dueEpochSec"]?.toLongOrNull()
            ?: data["due_epoch_sec"]?.toLongOrNull()
            ?: parseIsoEpochSec(data["due_at"])
        val senderName = (data["sender_name"] ?: data["senderName"]).orEmpty()
        val sourceGroup = (data["source_group"] ?: data["sourceGroup"]).orEmpty()
        val quote = (data["quote"] ?: data["details"]).orEmpty()

        val shouldRing = runBlocking(Dispatchers.IO) {
            val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
            val existing = dao.getById(sessionId)
            if (!AlarmScheduler.shouldTriggerAlarm(existing, sessionId)) {
                return@runBlocking false
            }

            val entity = ImpromptuSessionEntity(
                sessionId = sessionId,
                deadlineId = deadlineId,
                courseCode = courseCode,
                title = title,
                venue = venue,
                dueEpochSec = dueEpochSec,
                senderName = senderName,
                sourceGroup = sourceGroup,
                quote = quote,
                status = "PENDING"
            )
            dao.upsert(entity)
            true
        }

        if (!shouldRing) return

        // Trigger the alarm immediately before network ack
        AlarmScheduler.triggerImmediate(applicationContext, sessionId)

        val appCtx = applicationContext
        backgroundScope.launch {
            try {
                val settings = SettingsRepository(appCtx)
                val serverUrl = settings.serverUrl.first()
                val apiKey = settings.apiKey.first()
                if (serverUrl.isNotBlank() && apiKey.isNotBlank()) {
                    TwerskyApi.create(serverUrl).ackDelivery(
                        apiKey = apiKey,
                        sessionId = sessionId,
                        body = AckDeliveryRequest(channel = "fcm")
                    )
                }
            } catch (_: Exception) {
                // Best-effort ack
            }
        }
    }

    private fun parseIsoEpochSec(iso: String?): Long {
        if (iso.isNullOrBlank()) return 0L
        return try {
            Instant.parse(iso).epochSecond
        } catch (_: Exception) {
            0L
        }
    }

    companion object {
        private val backgroundScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}
