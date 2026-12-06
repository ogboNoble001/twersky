package com.twersky.alarm.ui

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import com.twersky.alarm.ui.theme.TwerskyTheme
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.google.firebase.messaging.FirebaseMessaging
import com.twersky.alarm.alarm.AlarmScheduler
import com.twersky.alarm.data.AppDatabase
import com.twersky.alarm.data.ImpromptuSessionEntity
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.network.RegisterDeviceRequest
import com.twersky.alarm.network.TwerskyApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

class MainActivity : ComponentActivity() {

    private lateinit var settingsRepository: SettingsRepository
    private var permissionRefreshTick by mutableIntStateOf(0)
    private var statusMessage by mutableStateOf<String?>(null)
    private var isRegistering by mutableStateOf(false)

    private val runtimePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        permissionRefreshTick++
    }

    private val ringtonePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) {
            val uri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                result.data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                result.data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI)
            }
            lifecycleScope.launch {
                settingsRepository.setRingtoneUri(uri?.toString() ?: "")
                statusMessage = "Alarm ringtone updated."
            }
        }
    }

    override fun onResume() {
        super.onResume()
        permissionRefreshTick++
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        )
        super.onCreate(savedInstanceState)
        settingsRepository = SettingsRepository(applicationContext)

        // Clean up any stale local test-* sessions on app startup so they cannot re-trigger
        lifecycleScope.launch(Dispatchers.IO) {
            val dao = AppDatabase.getInstance(applicationContext).impromptuDao()
            AlarmScheduler.resolveTestSessions(applicationContext, dao)
        }

        setContent {
            TwerskyTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    val ringtoneUriStr by settingsRepository.ringtoneUri.collectAsState(initial = "")
                    val isBridgeEnabled by settingsRepository.isBridgeModeEnabled.collectAsState(initial = false)

                    val ringtoneDisplayName = remember(ringtoneUriStr) {
                        resolveRingtoneTitle(ringtoneUriStr)
                    }

                    val permissions = remember(permissionRefreshTick, isBridgeEnabled) {
                        buildPermissionChecklist(isBridgeEnabled)
                    }

                    SettingsScreen(
                        settingsRepository = settingsRepository,
                        ringtoneDisplayName = ringtoneDisplayName,
                        permissions = permissions,
                        statusMessage = statusMessage,
                        isRegistering = isRegistering,
                        onSaveAndRegister = { serverUrl, apiKey, phoneNumber, bridgeEnabled ->
                            saveAndRegister(serverUrl, apiKey, phoneNumber, bridgeEnabled)
                        },
                        onPickRingtone = { launchRingtonePicker(ringtoneUriStr) },
                        onTriggerTestAlarm = { triggerTestAlarm() }
                    )
                }
            }
        }
    }

    private fun resolveRingtoneTitle(uriStr: String): String {
        val uri = if (uriStr.isNotBlank()) {
            Uri.parse(uriStr)
        } else {
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        }
        return try {
            RingtoneManager.getRingtone(this, uri)?.getTitle(this) ?: "Default Alarm"
        } catch (_: Exception) {
            "Default Alarm"
        }
    }

    private fun launchRingtonePicker(currentUriStr: String) {
        val existingUri = if (currentUriStr.isNotBlank()) {
            Uri.parse(currentUriStr)
        } else {
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        }
        val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER).apply {
            putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_ALARM)
            putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "Select Alarm Ringtone")
            putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, existingUri)
            putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false)
            putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
        }
        ringtonePickerLauncher.launch(intent)
    }

    private fun saveAndRegister(
        serverUrl: String,
        apiKey: String,
        phoneNumber: String,
        bridgeEnabled: Boolean
    ) {
        val trimmedUrl = serverUrl.trim()
        val trimmedKey = apiKey.trim()
        val trimmedPhone = phoneNumber.trim()
        if (trimmedUrl.isBlank() || trimmedKey.isBlank() || trimmedPhone.isBlank()) {
            statusMessage = "Please fill in Server URL, API Key, and Phone Number."
            return
        }

        lifecycleScope.launch {
            isRegistering = true
            statusMessage = null
            try {
                settingsRepository.setServerUrl(trimmedUrl)
                settingsRepository.setApiKey(trimmedKey)
                settingsRepository.setPhoneNumber(trimmedPhone)

                val fcmToken = try {
                    FirebaseMessaging.getInstance().token.await()
                } catch (_: Exception) {
                    "unavailable-fcm-token"
                }

                val response = TwerskyApi.create(trimmedUrl).registerDevice(
                    apiKey = trimmedKey,
                    body = RegisterDeviceRequest(
                        phoneNumber = trimmedPhone,
                        fcmToken = fcmToken,
                        role = if (bridgeEnabled) "sms_bridge" else "recipient"
                    )
                )
                statusMessage = if (response.isSuccessful) {
                    "Settings saved and device registered."
                } else {
                    "Settings saved, but registration failed (HTTP ${response.code()})."
                }
            } catch (e: Exception) {
                statusMessage = "Settings saved, but registration error: ${e.message}"
            } finally {
                isRegistering = false
            }
        }
    }

    private fun triggerTestAlarm() {
        lifecycleScope.launch {
            val sessionId = "test-${System.currentTimeMillis()}"
            val entity = ImpromptuSessionEntity(
                sessionId = sessionId,
                courseCode = "TEST 101",
                title = "Test Impromptu Alarm",
                venue = "Main Hall",
                dueEpochSec = (System.currentTimeMillis() / 1000L) + 300L,
                senderName = "Local Test",
                sourceGroup = "Settings",
                quote = "This is a local test of the Twersky Impromptu Alarm.",
                status = "PENDING"
            )
            AppDatabase.getInstance(applicationContext).impromptuDao().upsert(entity)
            AlarmScheduler.triggerImmediate(applicationContext, sessionId)
            statusMessage = "Test alarm triggered."
        }
    }

    private fun buildPermissionChecklist(isBridgeEnabled: Boolean): List<PermissionStatusItem> {
        val items = mutableListOf<PermissionStatusItem>()

        // POST_NOTIFICATIONS (API 33+)
        val notificationsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        items.add(
            PermissionStatusItem(
                label = "Notifications (POST_NOTIFICATIONS)",
                granted = notificationsGranted,
                onFix = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        runtimePermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }
                }
            )
        )

        // RECEIVE_SMS
        val receiveSmsGranted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECEIVE_SMS
        ) == PackageManager.PERMISSION_GRANTED
        items.add(
            PermissionStatusItem(
                label = "Receive SMS (RECEIVE_SMS)",
                granted = receiveSmsGranted,
                note = "Fallback trigger when FCM is offline",
                onFix = { runtimePermissionLauncher.launch(Manifest.permission.RECEIVE_SMS) }
            )
        )

        // SEND_SMS (relevant when bridge mode is enabled)
        if (isBridgeEnabled) {
            val sendSmsGranted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.SEND_SMS
            ) == PackageManager.PERMISSION_GRANTED
            items.add(
                PermissionStatusItem(
                    label = "Send SMS (SEND_SMS)",
                    granted = sendSmsGranted,
                    note = "Required for SMS Bridge Mode",
                    onFix = { runtimePermissionLauncher.launch(Manifest.permission.SEND_SMS) }
                )
            )
        }

        // SCHEDULE_EXACT_ALARM (API 31+)
        val exactAlarmGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val alarmManager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
            alarmManager.canScheduleExactAlarms()
        } else {
            true
        }
        items.add(
            PermissionStatusItem(
                label = "Exact Alarms (SCHEDULE_EXACT_ALARM)",
                granted = exactAlarmGranted,
                onFix = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        startActivity(
                            Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                                data = Uri.parse("package:$packageName")
                            }
                        )
                    }
                }
            )
        )

        // USE_FULL_SCREEN_INTENT (API 34+)
        val fullScreenGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.canUseFullScreenIntent()
        } else {
            true
        }
        items.add(
            PermissionStatusItem(
                label = "Full-Screen Intent (USE_FULL_SCREEN_INTENT)",
                granted = fullScreenGranted,
                onFix = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        startActivity(
                            Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                                data = Uri.parse("package:$packageName")
                            }
                        )
                    }
                }
            )
        )

        // Battery Optimization
        val ignoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            pm.isIgnoringBatteryOptimizations(packageName)
        } else {
            true
        }
        items.add(
            PermissionStatusItem(
                label = "Unrestricted Battery",
                granted = ignoringBattery,
                note = "Prevents OS from killing background alarm service",
                onFix = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        startActivity(
                            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                        )
                    }
                }
            )
        )

        return items
    }
}
