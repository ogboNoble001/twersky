package com.twersky.alarm.bridge

import android.content.Context
import android.os.Build
import android.telephony.SmsManager
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.network.TwerskyApi
import kotlinx.coroutines.flow.first

data class BridgeDispatchResult(
    val allowed: Boolean,
    val sent: Boolean,
    val reason: String? = null
)

object SmsBridgeSender {

    /**
     * Pure gate check so unit tests can verify bridge mode enforcement
     * without requiring Android framework mocks.
     */
    fun canDispatchSms(
        isBridgeModeEnabled: Boolean,
        recipientPhone: String,
        body: String
    ): BridgeDispatchResult {
        if (!isBridgeModeEnabled) {
            return BridgeDispatchResult(
                allowed = false,
                sent = false,
                reason = "SMS Bridge Mode is disabled"
            )
        }
        if (recipientPhone.isBlank() || body.isBlank()) {
            return BridgeDispatchResult(
                allowed = true,
                sent = false,
                reason = "Recipient phone or message body is blank"
            )
        }
        return BridgeDispatchResult(allowed = true, sent = true)
    }

    @Suppress("DEPRECATION")
    fun sendSms(
        context: Context,
        isBridgeModeEnabled: Boolean,
        recipientPhone: String,
        body: String
    ): BridgeDispatchResult {
        val gate = canDispatchSms(isBridgeModeEnabled, recipientPhone, body)
        if (!gate.allowed || !gate.sent) {
            return gate
        }

        return try {
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(SmsManager::class.java)
            } else {
                SmsManager.getDefault()
            } ?: return BridgeDispatchResult(
                allowed = true,
                sent = false,
                reason = "SmsManager unavailable"
            )

            val parts = smsManager.divideMessage(body)
            if (parts.size > 1) {
                smsManager.sendMultipartTextMessage(recipientPhone, null, parts, null, null)
            } else {
                smsManager.sendTextMessage(recipientPhone, null, body, null, null)
            }
            BridgeDispatchResult(allowed = true, sent = true)
        } catch (e: Exception) {
            BridgeDispatchResult(
                allowed = true,
                sent = false,
                reason = e.message ?: "Failed to send SMS"
            )
        }
    }

    /**
     * Polls pending bridge SMS messages from the server and dispatches them
     * only when SMS Bridge Mode is enabled. Returns the count of messages sent.
     */
    suspend fun pollAndDispatchPending(
        context: Context,
        settings: SettingsRepository
    ): Int {
        val bridgeEnabled = settings.isBridgeModeEnabled.first()
        if (!bridgeEnabled) return 0

        val serverUrl = settings.serverUrl.first()
        val apiKey = settings.apiKey.first()
        if (serverUrl.isBlank() || apiKey.isBlank()) return 0

        val api = TwerskyApi.create(serverUrl)
        val response = api.getPendingBridgeSms(apiKey)
        if (!response.isSuccessful) return 0

        val messages = response.body()?.messages.orEmpty()
        var sentCount = 0
        for (msg in messages) {
            val result = sendSms(
                context = context,
                isBridgeModeEnabled = true,
                recipientPhone = msg.recipientPhone,
                body = msg.body
            )
            if (result.sent) {
                api.markBridgeSmsSent(apiKey, msg.id)
                sentCount++
            }
        }
        return sentCount
    }
}
