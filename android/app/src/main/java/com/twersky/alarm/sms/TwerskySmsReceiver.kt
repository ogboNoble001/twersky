package com.twersky.alarm.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import com.twersky.alarm.alarm.AlarmScheduler
import com.twersky.alarm.data.AppDatabase
import com.twersky.alarm.data.ImpromptuSessionEntity
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.network.AckDeliveryRequest
import com.twersky.alarm.network.TwerskyApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class TwerskySmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (messages.isNullOrEmpty()) return

        val fullBody = messages.joinToString(separator = "") { it.messageBody.orEmpty() }
        val parsed = SmsPayloadParser.parse(fullBody) ?: return

        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val appContext = context.applicationContext
                val dao = AppDatabase.getInstance(appContext).impromptuDao()
                val existing = dao.getById(parsed.sessionId)
                if (!AlarmScheduler.shouldTriggerAlarm(existing, parsed.sessionId)) {
                    return@launch
                }

                val entity = ImpromptuSessionEntity(
                    sessionId = parsed.sessionId,
                    courseCode = parsed.courseCode,
                    title = parsed.summary,
                    venue = parsed.venue,
                    dueEpochSec = parsed.dueEpochSec,
                    quote = parsed.summary,
                    status = "PENDING"
                )
                dao.upsert(entity)

                try {
                    val settings = SettingsRepository(appContext)
                    val serverUrl = settings.serverUrl.first()
                    val apiKey = settings.apiKey.first()
                    if (serverUrl.isNotBlank() && apiKey.isNotBlank()) {
                        TwerskyApi.create(serverUrl).ackDelivery(
                            apiKey = apiKey,
                            sessionId = parsed.sessionId,
                            body = AckDeliveryRequest(channel = "sms")
                        )
                    }
                } catch (_: Exception) {
                    // Best-effort ack; alarm still triggers offline
                }

                AlarmScheduler.triggerImmediate(appContext, parsed.sessionId)
            } finally {
                pendingResult.finish()
            }
        }
    }
}
