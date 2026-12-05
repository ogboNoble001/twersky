package com.twersky.alarm.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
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
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.twersky.alarm.data.SettingsRepository
import com.twersky.alarm.ui.theme.LocalTwerskyColors
import kotlinx.coroutines.launch

data class PermissionStatusItem(
    val label: String,
    val granted: Boolean,
    val note: String? = null,
    val onFix: () -> Unit
)

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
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
    val isArmedAndReady = isPaired && missingPermissionsCount == 0

    Scaffold(
        modifier = modifier.fillMaxSize(),
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = "Twersky Alarm",
                        style = MaterialTheme.typography.headlineSmall
                    )
                },
                actions = {
                    Surface(
                        shape = RoundedCornerShape(999.dp),
                        color = if (isArmedAndReady) semantic.armedContainer else semantic.warningContainer,
                        border = BorderStroke(
                            1.dp,
                            if (isArmedAndReady) semantic.armed.copy(alpha = 0.35f) else semantic.warning.copy(alpha = 0.35f)
                        ),
                        modifier = Modifier.padding(end = 16.dp)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(if (isArmedAndReady) semantic.armed else semantic.warning)
                            )
                            Text(
                                text = if (isArmedAndReady) "Armed" else "Setup Needed",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.SemiBold,
                                color = if (isArmedAndReady) semantic.onArmedContainer else semantic.onWarningContainer
                            )
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    titleContentColor = MaterialTheme.colorScheme.onBackground
                )
            )
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .consumeWindowInsets(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(innerPadding)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Readiness Banner
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = if (isArmedAndReady) semantic.armedContainer else semantic.warningContainer,
                border = BorderStroke(
                    1.dp,
                    if (isArmedAndReady) semantic.armed.copy(alpha = 0.3f) else semantic.warning.copy(alpha = 0.3f)
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Icon(
                        imageVector = if (isArmedAndReady) Icons.Rounded.CheckCircle else Icons.Rounded.WarningAmber,
                        contentDescription = null,
                        tint = if (isArmedAndReady) semantic.armed else semantic.warning,
                        modifier = Modifier.size(24.dp)
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = if (isArmedAndReady) {
                                "Ready for Impromptu Alerts"
                            } else {
                                "Finish Setup to Arm Alarms"
                            },
                            style = MaterialTheme.typography.titleMedium,
                            color = if (isArmedAndReady) semantic.onArmedContainer else semantic.onWarningContainer
                        )
                        Text(
                            text = if (isArmedAndReady) {
                                "Paired with Twersky backend. All required wake-up permissions are active."
                            } else if (!isPaired) {
                                "Enter your Server URL, API Key, and Phone Number below to register."
                            } else {
                                "$missingPermissionsCount permission(s) still need attention for reliable lockscreen alarms."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (isArmedAndReady) {
                                semantic.onArmedContainer.copy(alpha = 0.85f)
                            } else {
                                semantic.onWarningContainer.copy(alpha = 0.85f)
                            }
                        )
                    }
                }
            }

            if (!statusMessage.isNullOrBlank()) {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    border = BorderStroke(1.dp, semantic.borderHairline),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = statusMessage,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
                    )
                }
            }

            // Server Pairing Docket
            DocketCard(
                title = "Server Pairing",
                icon = Icons.Rounded.Link,
                borderColor = semantic.borderHairline
            ) {
                OutlinedTextField(
                    value = serverUrl,
                    onValueChange = { serverUrl = it },
                    label = { Text("Server URL") },
                    placeholder = { Text("https://twersky-backend.onrender.com") },
                    singleLine = true,
                    shape = MaterialTheme.shapes.small,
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
                                contentDescription = if (showApiKey) "Hide API Key" else "Show API Key"
                            )
                        }
                    },
                    singleLine = true,
                    shape = MaterialTheme.shapes.small,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = phoneNumber,
                    onValueChange = { phoneNumber = it },
                    label = { Text("Phone Number") },
                    placeholder = { Text("2349150573885") },
                    singleLine = true,
                    shape = MaterialTheme.shapes.small,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(2.dp))
                Button(
                    onClick = {
                        onSaveAndRegister(serverUrl, apiKey, phoneNumber, isBridgeEnabled)
                    },
                    enabled = !isRegistering,
                    shape = MaterialTheme.shapes.small,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                ) {
                    Text(if (isRegistering) "Registering Device..." else "Save & Register Device")
                }
            }

            // Alarm & Snooze Docket
            DocketCard(
                title = "Alarm & Snooze",
                icon = Icons.Rounded.NotificationsActive,
                borderColor = semantic.borderHairline
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "Alarm Ringtone",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium
                        )
                        Text(
                            text = ringtoneDisplayName,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    OutlinedButton(
                        onClick = onPickRingtone,
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Text("Choose")
                    }
                }

                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                Text(
                    text = "Snooze Duration",
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    listOf(5, 10, 15, 30).forEach { minutes ->
                        val selected = savedSnoozeMinutes == minutes
                        FilterChip(
                            selected = selected,
                            onClick = {
                                scope.launch { settingsRepository.setSnoozeMinutes(minutes) }
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = semantic.armedContainer,
                                selectedLabelColor = semantic.onArmedContainer
                            ),
                            label = { Text("$minutes min") },
                            modifier = Modifier.heightIn(min = 40.dp)
                        )
                    }
                }

                Spacer(modifier = Modifier.height(2.dp))
                FilledTonalButton(
                    onClick = onTriggerTestAlarm,
                    shape = MaterialTheme.shapes.small,
                    colors = ButtonDefaults.filledTonalButtonColors(
                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PlayArrow,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Test Alarm")
                }
            }

            // Permissions Docket
            DocketCard(
                title = "Permissions Checklist",
                icon = Icons.Rounded.Security,
                borderColor = semantic.borderHairline
            ) {
                permissions.forEachIndexed { index, item ->
                    if (index > 0) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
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
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Icon(
                                imageVector = if (item.granted) Icons.Rounded.CheckCircle else Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = if (item.granted) semantic.armed else MaterialTheme.colorScheme.error,
                                modifier = Modifier.size(20.dp)
                            )
                            Column {
                                Text(
                                    text = item.label,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium
                                )
                                if (!item.note.isNullOrBlank()) {
                                    Text(
                                        text = item.note,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                        if (!item.granted) {
                            TextButton(
                                onClick = item.onFix,
                                modifier = Modifier.heightIn(min = 48.dp)
                            ) {
                                Text("Grant")
                            }
                        }
                    }
                }
            }

            // Optional Gated SMS Bridge Mode
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = if (isBridgeEnabled) {
                    MaterialTheme.colorScheme.errorContainer
                } else {
                    MaterialTheme.colorScheme.surface
                },
                border = BorderStroke(
                    1.dp,
                    if (isBridgeEnabled) MaterialTheme.colorScheme.error.copy(alpha = 0.45f) else semantic.borderHairline
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Sms,
                                contentDescription = null,
                                tint = if (isBridgeEnabled) {
                                    MaterialTheme.colorScheme.onErrorContainer
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                modifier = Modifier.size(20.dp)
                            )
                            Text(
                                text = "SMS Bridge Mode",
                                style = MaterialTheme.typography.titleMedium
                            )
                        }
                        Switch(
                            checked = isBridgeEnabled,
                            onCheckedChange = { enabled ->
                                scope.launch { settingsRepository.setBridgeModeEnabled(enabled) }
                            }
                        )
                    }
                    Text(
                        text = "Optional gateway mode. Leave OFF on your main phone. Enable only on a dedicated SIM gateway phone.",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (isBridgeEnabled) {
                            MaterialTheme.colorScheme.onErrorContainer
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        }
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))
        }
    }
}

@Composable
private fun DocketCard(
    title: String,
    icon: ImageVector,
    borderColor: androidx.compose.ui.graphics.Color,
    content: @Composable () -> Unit
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp)
                )
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium
                )
            }
            content()
        }
    }
}
