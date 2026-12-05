package com.twersky.alarm.alarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.twersky.alarm.data.AppDatabase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_LOCKED_BOOT_COMPLETED) {
            return
        }

        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val dao = AppDatabase.getInstance(context.applicationContext).impromptuDao()
                val unresolved = dao.getUnresolvedSessions().first()
                val now = System.currentTimeMillis()
                for (session in unresolved) {
                    val snoozeUntil = session.snoozeUntilMs
                    if (session.status == "SNOOZED" && snoozeUntil != null && snoozeUntil > now) {
                        AlarmScheduler.scheduleExact(
                            context.applicationContext,
                            session.sessionId,
                            snoozeUntil,
                            requestCodeOffset = 1
                        )
                    } else {
                        AlarmScheduler.triggerImmediate(
                            context.applicationContext,
                            session.sessionId
                        )
                    }
                }
            } finally {
                pendingResult.finish()
            }
        }
    }
}
