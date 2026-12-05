package com.twersky.alarm.ui

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Place
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Snooze
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.twersky.alarm.alarm.AlarmForegroundService
import com.twersky.alarm.alarm.AlarmScheduler
import com.twersky.alarm.data.AppDatabase
import com.twersky.alarm.data.ImpromptuSessionEntity
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.network.SessionActionRequest
import com.twersky.alarm.network.TwerskyApi
import com.twersky.alarm.ui.theme.LocalTwerskyColors
import com.twersky.alarm.ui.theme.TwerskyTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class AlarmActivity : ComponentActivity() {

    private var activeSessionId by mutableStateOf("")

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        )
        super.onCreate(savedInstanceState)
        configureLockscreenFlags()

        activeSessionId = intent.getStringExtra(AlarmScheduler.EXTRA_SESSION_ID).orEmpty()

        setContent {
            TwerskyTheme {
                val currentSessionId = activeSessionId
                AlarmScreen(
                    sessionId = currentSessionId,
                    onResolveCheckNow = { handleAction(currentSessionId, "RESOLVED_CHECK_NOW", "seen_explicitly") },
                    onSnooze = { handleSnooze(currentSessionId) },
                    onCancelSession = { handleAction(currentSessionId, "RESOLVED_CANCELLED", "cancelled_by_user") }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val incoming = intent.getStringExtra(AlarmScheduler.EXTRA_SESSION_ID).orEmpty()
        if (incoming.isNotBlank()) {
            activeSessionId = incoming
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
            val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
            if (sessionId.isNotBlank()) {
                dao.updateStatus(sessionId, dbStatus, null)
                AlarmScheduler.cancelScheduled(applicationContext, sessionId)
                postActionBestEffort(sessionId, apiAction, null)
            }
            // Clear any leftover local test sessions so they cannot re-trigger
            val unresolved = dao.getUnresolvedSessions().first()
            for (testSession in unresolved) {
                if (testSession.sessionId.startsWith("test-")) {
                    dao.updateStatus(testSession.sessionId, dbStatus, null)
                    AlarmScheduler.cancelScheduled(applicationContext, testSession.sessionId)
                }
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
    onCancelSession: suspend () -> Unit,
    previewSession: ImpromptuSessionEntity? = null
) {
    // Disable accidental back-button dismissal
    BackHandler(enabled = true) {}

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var session by remember { mutableStateOf(previewSession) }

    LaunchedEffect(sessionId) {
        if (previewSession == null && sessionId.isNotBlank()) {
            session = withContext(Dispatchers.IO) {
                AppDatabase.getInstance(context.applicationContext).impromptuDao().getById(sessionId)
            }
        }
    }

    AlarmScreenContent(
        session = session,
        onResolveCheckNow = { scope.launch { onResolveCheckNow() } },
        onSnooze = { scope.launch { onSnooze() } },
        onCancelSession = { scope.launch { onCancelSession() } }
    )
}

@Composable
private fun AlarmScreenContent(
    session: ImpromptuSessionEntity?,
    onResolveCheckNow: () -> Unit,
    onSnooze: () -> Unit,
    onCancelSession: () -> Unit
) {
    val semantic = LocalTwerskyColors.current
    val dueText = remember(session?.dueEpochSec) {
        val epoch = session?.dueEpochSec ?: 0L
        if (epoch > 0L) {
            SimpleDateFormat("EEE, MMM d • h:mm a", Locale.getDefault())
                .format(Date(epoch * 1000L))
        } else {
            "Immediate"
        }
    }

    val pulseTransition = rememberInfiniteTransition(label = "alarm_pulse")
    val pulseScale by pulseTransition.animateFloat(
        initialValue = 0.94f,
        targetValue = 1.08f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 850, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulse_scale"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(semantic.alarmSurface, semantic.alarmSurfaceDeep)
                )
            )
            .safeDrawingPadding()
            .padding(horizontal = 24.dp, vertical = 20.dp)
    ) {
        Column(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            // Top Alert Header
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .graphicsLayer {
                            scaleX = pulseScale
                            scaleY = pulseScale
                        }
                        .clip(CircleShape)
                        .background(Color.White.copy(alpha = 0.18f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Rounded.NotificationsActive,
                        contentDescription = null,
                        tint = semantic.onAlarmSurface,
                        modifier = Modifier.size(24.dp)
                    )
                }
                Text(
                    text = "Impromptu Exam Alert",
                    style = MaterialTheme.typography.titleMedium,
                    color = semantic.onAlarmSurface.copy(alpha = 0.92f)
                )
            }

            // Center Exam Docket Card
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(
                    text = session?.courseCode?.ifBlank { "Course Alert" } ?: "Course Alert",
                    style = MaterialTheme.typography.displaySmall,
                    color = semantic.onAlarmSurface
                )

                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = Color.Black.copy(alpha = 0.24f),
                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.22f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Place,
                                contentDescription = null,
                                tint = semantic.onAlarmSurface.copy(alpha = 0.85f),
                                modifier = Modifier.size(20.dp)
                            )
                            Text(
                                text = session?.venue?.ifBlank { "Venue TBA" } ?: "Venue TBA",
                                style = MaterialTheme.typography.titleMedium,
                                color = semantic.onAlarmSurface
                            )
                        }

                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Schedule,
                                contentDescription = null,
                                tint = semantic.onAlarmSurface.copy(alpha = 0.85f),
                                modifier = Modifier.size(20.dp)
                            )
                            Text(
                                text = dueText,
                                style = MaterialTheme.typography.titleMedium,
                                color = semantic.onAlarmSurface
                            )
                        }

                        Text(
                            text = session?.title?.ifBlank { session.quote.orEmpty() }
                                ?: "Check your course group immediately.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = semantic.onAlarmSurface.copy(alpha = 0.88f)
                        )
                    }
                }
            }

            // Bottom 3 Explicit Actions
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(
                    onClick = onResolveCheckNow,
                    shape = MaterialTheme.shapes.medium,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color.White,
                        contentColor = Color(0xFF052E16)
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.CheckCircle,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "I'm going to check right now",
                        style = MaterialTheme.typography.labelLarge
                    )
                }

                OutlinedButton(
                    onClick = onSnooze,
                    shape = MaterialTheme.shapes.medium,
                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.55f)),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = Color.White.copy(alpha = 0.10f),
                        contentColor = Color.White
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Snooze,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "Snooze",
                        style = MaterialTheme.typography.labelLarge
                    )
                }

                Button(
                    onClick = onCancelSession,
                    shape = MaterialTheme.shapes.medium,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFF3F0A0A),
                        contentColor = Color(0xFFFEE2E2)
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Cancel,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "Cancel This Impromptu Session",
                        style = MaterialTheme.typography.labelLarge
                    )
                }
            }
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun AlarmScreenPreview() {
    TwerskyTheme {
        AlarmScreenContent(
            session = ImpromptuSessionEntity(
                sessionId = "preview-1",
                courseCode = "CSC 301",
                title = "Impromptu Quiz — Bring your calculator and student ID.",
                venue = "Engineering LT 2",
                dueEpochSec = 1764939600L,
                quote = "",
                status = "ACTIVE",
                snoozeUntilMs = null,
                evasionCount = 0,
                createdAtMs = 0L
            ),
            onResolveCheckNow = {},
            onSnooze = {},
            onCancelSession = {}
        )
    }
}
