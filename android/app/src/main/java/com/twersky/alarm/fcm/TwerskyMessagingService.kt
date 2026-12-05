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
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class TwerskyMessagingService : FirebaseMessagingService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        serviceScope.launch {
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
                            role = if (isBridge) "sms_bridge" else "recipient"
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

        val sessionId = data["sessionId"]?.trim().orEmpty()
        if (sessionId.isEmpty()) return

        serviceScope.launch {
            val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
            val existing = dao.getById(sessionId)
            if (!AlarmScheduler.shouldTriggerAlarm(existing, sessionId)) {
                return@launch
            }

            val entity = ImpromptuSessionEntity(
                sessionId = sessionId,
                deadlineId = data["deadlineId"].orEmpty(),
                courseCode = data["courseCode"].orEmpty(),
                title = data["title"].orEmpty(),
                venue = data["venue"].orEmpty(),
                dueEpochSec = data["dueEpochSec"]?.toLongOrNull() ?: 0L,
                senderName = data["senderName"].orEmpty(),
                sourceGroup = data["sourceGroup"].orEmpty(),
                quote = data["quote"].orEmpty(),
                status = "PENDING"
            )
            dao.upsert(entity)

            try {
                val settings = SettingsRepository(applicationContext)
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

            AlarmScheduler.triggerImmediate(applicationContext, sessionId)
        }
    }

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }
}
