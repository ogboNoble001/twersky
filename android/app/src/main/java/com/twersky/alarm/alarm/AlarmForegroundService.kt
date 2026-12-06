package com.twersky.alarm.alarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import com.twersky.alarm.data.AppDatabase
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.ui.AlarmActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

class AlarmForegroundService : Service() {

    private val serviceDispatcher = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val serviceScope = CoroutineScope(SupervisorJob() + serviceDispatcher)
    private val audioLock = Any()
    private var mediaPlayer: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var currentSessionId: String? = null
    private var screenOffReceiverRegistered = false
    @Volatile
    private var isStopped = false

    private val screenOffReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != Intent.ACTION_SCREEN_OFF || isStopped) return
            val sessionId = currentSessionId ?: return
            if (AlarmScheduler.isTestSession(sessionId)) return

            serviceScope.launch {
                if (isStopped) return@launch
                val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
                val session = dao.getById(sessionId)
                if (AlarmScheduler.shouldReringOnScreenOff(session)) {
                    dao.incrementEvasion(sessionId)
                    AlarmScheduler.scheduleAntiEvasionRering(applicationContext, sessionId)
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        if (!screenOffReceiverRegistered) {
            registerReceiver(screenOffReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF))
            screenOffReceiverRegistered = true
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_ALARM) {
            isStopped = true
            currentSessionId = null
            stopAlarmAudio()
            stopVibration()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val sessionId = intent?.getStringExtra(AlarmScheduler.EXTRA_SESSION_ID)
        if (sessionId.isNullOrBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        isStopped = false
        currentSessionId = sessionId
        val notification = buildNotification(sessionId)
        startForeground(NOTIFICATION_ID, notification)

        serviceScope.launch {
            if (isStopped) return@launch
            val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
            val session = dao.getById(sessionId)
            if (session == null || !AlarmScheduler.isUnresolvedStatus(session.status)) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return@launch
            }

            val settings = SettingsRepository(applicationContext)
            val savedUri = settings.ringtoneUri.first()
            if (isStopped) return@launch

            startAlarmAudio(savedUri)
            if (isStopped) {
                stopAlarmAudio()
                return@launch
            }
            startVibration()

            val activityIntent = Intent(this@AlarmForegroundService, AlarmActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra(AlarmScheduler.EXTRA_SESSION_ID, sessionId)
            }
            startActivity(activityIntent)
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        isStopped = true
        currentSessionId = null
        if (screenOffReceiverRegistered) {
            unregisterReceiver(screenOffReceiver)
            screenOffReceiverRegistered = false
        }
        stopAlarmAudio()
        stopVibration()
        serviceScope.cancel()
        serviceDispatcher.close()
        super.onDestroy()
    }

    private fun startAlarmAudio(savedUri: String) {
        val primaryUri = if (savedUri.isNotBlank()) {
            Uri.parse(savedUri)
        } else {
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        } ?: return

        synchronized(audioLock) {
            if (isStopped) return
            stopAlarmAudioLocked()

            mediaPlayer = try {
                createAndStartPlayer(primaryUri)
            } catch (_: Exception) {
                // Fallback to default alarm URI if custom URI fails
                val fallback = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                if (fallback != null && !isStopped) {
                    try {
                        createAndStartPlayer(fallback)
                    } catch (_: Exception) {
                        null
                    }
                } else {
                    null
                }
            }
        }
    }

    private fun createAndStartPlayer(uri: Uri): MediaPlayer? {
        val player = MediaPlayer()
        return try {
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            player.setDataSource(applicationContext, uri)
            player.isLooping = true
            player.prepare()
            if (isStopped) {
                player.release()
                null
            } else {
                player.start()
                player
            }
        } catch (e: Exception) {
            try {
                player.release()
            } catch (_: Exception) {
            }
            throw e
        }
    }

    private fun stopAlarmAudio() {
        synchronized(audioLock) {
            stopAlarmAudioLocked()
        }
    }

    private fun stopAlarmAudioLocked() {
        try {
            mediaPlayer?.apply {
                if (isPlaying) stop()
                release()
            }
        } catch (_: Exception) {
        } finally {
            mediaPlayer = null
        }
    }

    private fun startVibration() {
        val vib = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
            manager.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        vibrator = vib

        val pattern = longArrayOf(0, 600, 400)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vib.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            vib.vibrate(pattern, 0)
        }
    }

    private fun stopVibration() {
        try {
            vibrator?.cancel()
        } catch (_: Exception) {
        } finally {
            vibrator = null
        }
    }

    private fun buildNotification(sessionId: String): Notification {
        val fullScreenIntent = Intent(this, AlarmActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(AlarmScheduler.EXTRA_SESSION_ID, sessionId)
        }
        val fullScreenPendingIntent = PendingIntent.getActivity(
            this,
            sessionId.hashCode(),
            fullScreenIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("Impromptu Session Alert")
            .setContentText("Tap to view and respond to impromptu deadline")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setOngoing(true)
            .setAutoCancel(false)
            .setFullScreenIntent(fullScreenPendingIntent, true)
            .setContentIntent(fullScreenPendingIntent)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Impromptu Alarms",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "High-priority lockscreen alarms for impromptu sessions"
                setBypassDnd(true)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
        }
    }

    companion object {
        const val ACTION_STOP_ALARM = "com.twersky.alarm.ACTION_STOP_ALARM"
        private const val CHANNEL_ID = "twersky_impromptu_alarm_channel"
        private const val NOTIFICATION_ID = 4102
    }
}
