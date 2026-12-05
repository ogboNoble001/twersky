package com.twersky.alarm.fcm

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class TwerskyMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        // Implemented in Task 3
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        // Implemented in Task 3
    }
}
