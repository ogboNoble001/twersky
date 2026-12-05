package com.twersky.alarm.alarm

import android.app.Service
import android.content.Intent
import android.os.IBinder

class AlarmForegroundService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }
}
