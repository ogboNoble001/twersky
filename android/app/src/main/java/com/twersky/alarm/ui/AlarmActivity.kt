package com.twersky.alarm.ui

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.twersky.alarm.alarm.AlarmForegroundService
import com.twersky.alarm.alarm.AlarmScheduler
import com.twersky.alarm.data.AppDatabase
import com.twersky.alarm.data.ImpromptuSessionEntity
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.network.SessionActionRequest
import com.twersky.alarm.network.TwerskyApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class AlarmActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureLockscreenFlags()

        val sessionId = intent.getStringExtra(AlarmScheduler.EXTRA_SESSION_ID).orEmpty()

        setContent {
            MaterialTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    AlarmScreen(
                        sessionId = sessionId,
                        onResolveCheckNow = { handleAction(sessionId, "RESOLVED_CHECK_NOW", "seen_explicitly") },
                        onSnooze = { handleSnooze(sessionId) },
                        onCancelSession = { handleAction(sessionId, "RESOLVED_CANCELLED", "cancelled_by_user") }
                    )
                }
            }
        }
    }

    private fun configureLockscreenFlags() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
            keyguardManager.requestDismissKeyguard(this, null)
        }
    }

    private suspend fun handleAction(sessionId: String, dbStatus: String, apiAction: String) {
        withContext(Dispatchers.IO) {
            if (sessionId.isNotBlank()) {
                val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
                dao.updateStatus(sessionId, dbStatus, null)
                AlarmScheduler.cancelScheduled(applicationContext, sessionId)
                postActionBestEffort(sessionId, apiAction, null)
            }
        }
        stopService(Intent(this, AlarmForegroundService::class.java))
        finish()
    }

    private suspend fun handleSnooze(sessionId: String) {
        withContext(Dispatchers.IO) {
            if (sessionId.isNotBlank()) {
                val settings = SettingsRepository(applicationContext)
                val snoozeMinutes = settings.snoozeMinutes.first()
                val snoozeUntilMs = System.currentTimeMillis() + snoozeMinutes * 60_000L
                val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
                dao.updateStatus(sessionId, "SNOOZED", snoozeUntilMs)
                AlarmScheduler.scheduleSnooze(applicationContext, sessionId, snoozeMinutes)
                postActionBestEffort(sessionId, "snoozed", snoozeMinutes)
            }
        }
        stopService(Intent(this, AlarmForegroundService::class.java))
        finish()
    }

    private suspend fun postActionBestEffort(
        sessionId: String,
        action: String,
        snoozeMinutes: Int?
    ) {
        try {
            val settings = SettingsRepository(applicationContext)
            val serverUrl = settings.serverUrl.first()
            val apiKey = settings.apiKey.first()
            if (serverUrl.isNotBlank() && apiKey.isNotBlank()) {
                TwerskyApi.create(serverUrl).sendAction(
                    apiKey = apiKey,
                    sessionId = sessionId,
                    body = SessionActionRequest(
                        action = action,
                        snoozeMinutes = snoozeMinutes
                    )
                )
            }
        } catch (_: Exception) {
            // Best-effort network sync
        }
    }
}

@Composable
private fun AlarmScreen(
    sessionId: String,
    onResolveCheckNow: suspend () -> Unit,
    onSnooze: suspend () -> Unit,
    onCancelSession: suspend () -> Unit
) {
    // Disable accidental back-button dismissal
    BackHandler(enabled = true) {}

    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var session by remember { mutableStateOf<ImpromptuSessionEntity?>(null) }

    LaunchedEffect(sessionId) {
        if (sessionId.isNotBlank()) {
            session = withContext(Dispatchers.IO) {
                AppDatabase.getInstance(context.applicationContext).impromptuDao().getById(sessionId)
            }
        }
    }

    val dueText = remember(session?.dueEpochSec) {
        val epoch = session?.dueEpochSec ?: 0L
        if (epoch > 0L) {
            SimpleDateFormat("EEE, MMM d • h:mm a", Locale.getDefault())
                .format(Date(epoch * 1000L))
        } else {
            "Immediate"
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.Start
    ) {
        Text(
            text = "IMPROMPTU SESSION ALERT",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.error,
            fontWeight = FontWeight.Bold
        )
        Spacer(modifier = Modifier.height(12.dp))
        Text(
            text = session?.courseCode?.ifBlank { "Course Alert" } ?: "Course Alert",
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.Bold
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "Venue: ${session?.venue?.ifBlank { "TBA" } ?: "TBA"}",
            style = MaterialTheme.typography.titleMedium
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = "Due: $dueText",
            style = MaterialTheme.typography.titleMedium
        )
        Spacer(modifier = Modifier.height(16.dp))
        Text(
            text = session?.title?.ifBlank { session?.quote.orEmpty() }
                ?: "Check your course group immediately.",
            style = MaterialTheme.typography.bodyLarge
        )
        Spacer(modifier = Modifier.height(32.dp))

        Button(
            onClick = { scope.launch { onResolveCheckNow() } },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("I'm going to check right now")
        }
        Spacer(modifier = Modifier.height(12.dp))
        OutlinedButton(
            onClick = { scope.launch { onSnooze() } },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Snooze")
        }
        Spacer(modifier = Modifier.height(12.dp))
        Button(
            onClick = { scope.launch { onCancelSession() } },
            colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.error
            ),
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Cancel This Impromptu Session")
        }
    }
}
