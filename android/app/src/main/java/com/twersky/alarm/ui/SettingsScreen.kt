package com.twersky.alarm.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Sms
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.twersky.alarm.R
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.ui.theme.LocalTwerskyColors
import kotlinx.coroutines.launch

data class PermissionStatusItem(
    val label: String,
    val granted: Boolean,
    val note: String? = null,
    val onFix: () -> Unit
)

private enum class ConfigModal {
    PAIRING,
    PERMISSIONS,
    SMS_BRIDGE
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    settingsRepository: SettingsRepository,
    ringtoneDisplayName: String,
    permissions: List<PermissionStatusItem>,
    statusMessage: String?,
    isRegistering: Boolean,
    onSaveAndRegister: (serverUrl: String, apiKey: String, phoneNumber: String, bridgeEnabled: Boolean) -> Unit,
    onPickRingtone: () -> Unit,
    onTriggerTestAlarm: () -> Unit,
    modifier: Modifier = Modifier
) {
    val scope = rememberCoroutineScope()
    val savedServerUrl by settingsRepository.serverUrl.collectAsState(initial = "")
    val savedApiKey by settingsRepository.apiKey.collectAsState(initial = "")
    val savedPhone by settingsRepository.phoneNumber.collectAsState(initial = "")
    val savedSnoozeMinutes by settingsRepository.snoozeMinutes.collectAsState(initial = 5)
    val isBridgeEnabled by settingsRepository.isBridgeModeEnabled.collectAsState(initial = false)

    var serverUrl by remember { mutableStateOf("") }
    var apiKey by remember { mutableStateOf("") }
    var phoneNumber by remember { mutableStateOf("") }
    var showApiKey by remember { mutableStateOf(false) }
    var activeModal by remember { mutableStateOf<ConfigModal?>(null) }

    LaunchedEffect(savedServerUrl) {
        if (serverUrl.isEmpty() && savedServerUrl.isNotEmpty()) serverUrl = savedServerUrl
    }
    LaunchedEffect(savedApiKey) {
        if (apiKey.isEmpty() && savedApiKey.isNotEmpty()) apiKey = savedApiKey
    }
    LaunchedEffect(savedPhone) {
        if (phoneNumber.isEmpty() && savedPhone.isNotEmpty()) phoneNumber = savedPhone
    }

    val semantic = LocalTwerskyColors.current
    val isPaired = savedServerUrl.isNotBlank() && savedApiKey.isNotBlank() && savedPhone.isNotBlank()
    val missingPermissionsCount = permissions.count { !it.granted }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(semantic.oledBlack)
            .safeDrawingPadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Spacer(modifier = Modifier.height(36.dp))

            // Centered Circular App Logo & Wordmark
            Image(
                painter = painterResource(id = R.drawable.twersky_logo),
                contentDescription = "Twersky",
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(84.dp)
                    .clip(CircleShape)
            )

            Spacer(modifier = Modifier.height(14.dp))

            Text(
                text = "Twersky",
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.onBackground,
                letterSpacing = 0.6.sp
            )

            Spacer(modifier = Modifier.height(32.dp))

            // Glassmorphic Alarm & Snooze Card (X-style translucent dark glass)
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = Color.Transparent,
                border = BorderStroke(1.dp, semantic.subtleStroke),
                modifier = Modifier
                    .fillMaxWidth()
                    .background(
                        brush = Brush.verticalGradient(
                            colors = listOf(
                                Color.White.copy(alpha = 0.09f),
                                Color.White.copy(alpha = 0.04f)
                            )
                        ),
                        shape = RoundedCornerShape(22.dp)
                    )
            ) {
                Column(
                    modifier = Modifier.padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp)
                ) {
                    Text(
                        text = "ALARM & SNOOZE",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold,
                        color = semantic.textSecondary,
                        letterSpacing = 1.4.sp
                    )

                    // Ringtone selector row
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(onClick = onPickRingtone)
                            .padding(vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.NotificationsActive,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onBackground,
                                modifier = Modifier.size(20.dp)
                            )
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = "Ringtone",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = MaterialTheme.colorScheme.onBackground
                                )
                                Text(
                                    text = ringtoneDisplayName,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = semantic.textSecondary
                                )
                            }
                        }
                        Icon(
                            imageVector = Icons.Rounded.ChevronRight,
                            contentDescription = "Choose ringtone",
                            tint = semantic.textSecondary
                        )
                    }

                    // Snooze duration segmented squares (no pills)
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = "Snooze Duration",
                            style = MaterialTheme.typography.bodyMedium,
                            color = semantic.textSecondary
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            listOf(5, 10, 15, 30).forEach { minutes ->
                                val selected = savedSnoozeMinutes == minutes
                                Surface(
                                    onClick = {
                                        scope.launch { settingsRepository.setSnoozeMinutes(minutes) }
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                    color = if (selected) Color.White else Color.White.copy(alpha = 0.06f),
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 44.dp)
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Text(
                                            text = "${minutes}m",
                                            style = MaterialTheme.typography.labelLarge,
                                            color = if (selected) Color.Black else Color.White
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Button(
                        onClick = onTriggerTestAlarm,
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color.White,
                            contentColor = Color.Black
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 50.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.PlayArrow,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = "Test Alarm",
                            style = MaterialTheme.typography.labelLarge,
                            letterSpacing = 0.4.sp
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(28.dp))

            // Configuration Section (borderless, no dividers, no excess cards)
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = "CONFIGURATION",
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = semantic.textSecondary,
                    letterSpacing = 1.4.sp,
                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp)
                )

                ConfigurationRow(
                    icon = Icons.Rounded.Link,
                    title = "Server Pairing",
                    subtitle = if (isPaired) savedPhone else "Tap to connect Twersky backend",
                    onClick = { activeModal = ConfigModal.PAIRING }
                )

                ConfigurationRow(
                    icon = Icons.Rounded.Security,
                    title = "Permissions Checklist",
                    subtitle = if (missingPermissionsCount == 0) {
                        "All wake-up permissions granted"
                    } else {
                        "$missingPermissionsCount permission(s) needed"
                    },
                    onClick = { activeModal = ConfigModal.PERMISSIONS }
                )

                ConfigurationRow(
                    icon = Icons.Rounded.Sms,
                    title = "SMS Bridge",
                    subtitle = if (isBridgeEnabled) "Gateway mode active" else "Off (recommended)",
                    onClick = { activeModal = ConfigModal.SMS_BRIDGE }
                )
            }

            Spacer(modifier = Modifier.height(32.dp))
        }
    }

    // Glassmorphic Modals
    if (activeModal != null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { activeModal = null },
            sheetState = sheetState,
            containerColor = semantic.glassModal,
            contentColor = Color.White,
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                when (activeModal) {
                    ConfigModal.PAIRING -> {
                        Text(
                            text = "Server Pairing",
                            style = MaterialTheme.typography.headlineSmall,
                            letterSpacing = 0.2.sp
                        )

                        if (!statusMessage.isNullOrBlank()) {
                            Text(
                                text = statusMessage,
                                style = MaterialTheme.typography.bodySmall,
                                color = Color.White.copy(alpha = 0.85f)
                            )
                        }

                        val fieldColors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = Color.White,
                            unfocusedBorderColor = Color.White.copy(alpha = 0.22f),
                            focusedLabelColor = Color.White,
                            unfocusedLabelColor = semantic.textSecondary,
                            cursorColor = Color.White,
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White
                        )

                        OutlinedTextField(
                            value = serverUrl,
                            onValueChange = { serverUrl = it },
                            label = { Text("Server URL") },
                            placeholder = { Text("https://twersky-backend.onrender.com") },
                            singleLine = true,
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )

                        OutlinedTextField(
                            value = apiKey,
                            onValueChange = { apiKey = it },
                            label = { Text("API Key (X-Impromptu-Key)") },
                            visualTransformation = if (showApiKey) VisualTransformation.None else PasswordVisualTransformation(),
                            trailingIcon = {
                                IconButton(onClick = { showApiKey = !showApiKey }) {
                                    Icon(
                                        imageVector = if (showApiKey) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                        contentDescription = if (showApiKey) "Hide API Key" else "Show API Key",
                                        tint = semantic.textSecondary
                                    )
                                }
                            },
                            singleLine = true,
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )

                        OutlinedTextField(
                            value = phoneNumber,
                            onValueChange = { phoneNumber = it },
                            label = { Text("Phone Number") },
                            placeholder = { Text("2349150573885") },
                            singleLine = true,
                            shape = RoundedCornerShape(12.dp),
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )

                        Button(
                            onClick = {
                                onSaveAndRegister(serverUrl, apiKey, phoneNumber, isBridgeEnabled)
                            },
                            enabled = !isRegistering,
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = Color.White,
                                contentColor = Color.Black
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 50.dp)
                        ) {
                            Text(
                                text = if (isRegistering) "Registering..." else "Save & Register Device",
                                style = MaterialTheme.typography.labelLarge
                            )
                        }
                    }

                    ConfigModal.PERMISSIONS -> {
                        Text(
                            text = "Permissions Checklist",
                            style = MaterialTheme.typography.headlineSmall,
                            letterSpacing = 0.2.sp
                        )
                        permissions.forEach { item ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    Icon(
                                        imageVector = if (item.granted) Icons.Rounded.CheckCircle else Icons.Rounded.WarningAmber,
                                        contentDescription = null,
                                        tint = if (item.granted) Color.White else MaterialTheme.colorScheme.error,
                                        modifier = Modifier.size(20.dp)
                                    )
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = item.label,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.Medium,
                                            color = Color.White
                                        )
                                        if (!item.note.isNullOrBlank()) {
                                            Text(
                                                text = item.note,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = semantic.textSecondary
                                            )
                                        }
                                    }
                                }
                                if (!item.granted) {
                                    TextButton(
                                        onClick = item.onFix,
                                        modifier = Modifier.heightIn(min = 48.dp)
                                    ) {
                                        Text("Grant", color = Color.White)
                                    }
                                }
                            }
                        }
                    }

                    ConfigModal.SMS_BRIDGE -> {
                        Text(
                            text = "SMS Bridge",
                            style = MaterialTheme.typography.headlineSmall,
                            letterSpacing = 0.2.sp
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "Gateway Mode",
                                style = MaterialTheme.typography.titleMedium,
                                color = Color.White
                            )
                            Switch(
                                checked = isBridgeEnabled,
                                onCheckedChange = { enabled ->
                                    scope.launch { settingsRepository.setBridgeModeEnabled(enabled) }
                                },
                                colors = SwitchDefaults.colors(
                                    checkedThumbColor = Color.Black,
                                    checkedTrackColor = Color.White
                                )
                            )
                        }
                        Text(
                            text = "Leave OFF on your main phone. Enable only on a dedicated SIM gateway phone to relay offline SMS alerts.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = semantic.textSecondary
                        )
                    }

                    null -> Unit
                }
            }
        }
    }
}

@Composable
private fun ConfigurationRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    val semantic = LocalTwerskyColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 14.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            modifier = Modifier.weight(1f)
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier.size(22.dp)
            )
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = Color.White,
                    letterSpacing = 0.2.sp
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = semantic.textSecondary
                )
            }
        }
        Icon(
            imageVector = Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = semantic.textSecondary
        )
    }
}
