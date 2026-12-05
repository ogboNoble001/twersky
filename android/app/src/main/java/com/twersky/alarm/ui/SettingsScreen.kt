package com.twersky.alarm.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.twersky.alarm.data.SettingsRepository
import kotlinx.coroutines.launch

data class PermissionStatusItem(
    val label: String,
    val granted: Boolean,
    val note: String? = null,
    val onFix: () -> Unit
)

@OptIn(ExperimentalLayoutApi::class)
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

    LaunchedEffect(savedServerUrl) {
        if (serverUrl.isEmpty() && savedServerUrl.isNotEmpty()) serverUrl = savedServerUrl
    }
    LaunchedEffect(savedApiKey) {
        if (apiKey.isEmpty() && savedApiKey.isNotEmpty()) apiKey = savedApiKey
    }
    LaunchedEffect(savedPhone) {
        if (phoneNumber.isEmpty() && savedPhone.isNotEmpty()) phoneNumber = savedPhone
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text(
            text = "Twersky Impromptu Alarm",
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold
        )

        if (!statusMessage.isNullOrBlank()) {
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.secondaryContainer
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = statusMessage,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(12.dp)
                )
            }
        }

        // Pairing Section
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = "Server Pairing",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                OutlinedTextField(
                    value = serverUrl,
                    onValueChange = { serverUrl = it },
                    label = { Text("Server URL") },
                    placeholder = { Text("https://your-twersky-server.example.com") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = { Text("API Key (X-Impromptu-Key)") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = phoneNumber,
                    onValueChange = { phoneNumber = it },
                    label = { Text("Phone Number") },
                    placeholder = { Text("+2348012345678") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Button(
                    onClick = {
                        onSaveAndRegister(serverUrl, apiKey, phoneNumber, isBridgeEnabled)
                    },
                    enabled = !isRegistering,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(if (isRegistering) "Registering..." else "Save & Register Device")
                }
            }
        }

        // Alarm Sound & Snooze Section
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(
                    text = "Alarm & Snooze",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Alarm Ringtone", style = MaterialTheme.typography.bodyMedium)
                        Text(
                            text = ringtoneDisplayName,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    OutlinedButton(onClick = onPickRingtone) {
                        Text("Choose")
                    }
                }

                HorizontalDivider()

                Text("Snooze Duration", style = MaterialTheme.typography.bodyMedium)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    listOf(5, 10, 15, 30).forEach { minutes ->
                        FilterChip(
                            selected = savedSnoozeMinutes == minutes,
                            onClick = {
                                scope.launch { settingsRepository.setSnoozeMinutes(minutes) }
                            },
                            label = { Text("$minutes min") }
                        )
                    }
                }

                Button(
                    onClick = onTriggerTestAlarm,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("Test Alarm")
                }
            }
        }

        // Permissions Checklist
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = "Permissions Checklist",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                permissions.forEach { item ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${if (item.granted) "OK" else "MISSING"} - ${item.label}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (item.granted) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    MaterialTheme.colorScheme.error
                                }
                            )
                            if (!item.note.isNullOrBlank()) {
                                Text(
                                    text = item.note,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        if (!item.granted) {
                            TextButton(onClick = item.onFix) {
                                Text("Grant")
                            }
                        }
                    }
                }
            }
        }

        // Gated SMS Bridge Mode
        Card(
            colors = CardDefaults.cardColors(
                containerColor = if (isBridgeEnabled) {
                    MaterialTheme.colorScheme.errorContainer
                } else {
                    MaterialTheme.colorScheme.surfaceVariant
                }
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
                    Text(
                        text = "SMS Bridge Mode",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold
                    )
                    Switch(
                        checked = isBridgeEnabled,
                        onCheckedChange = { enabled ->
                            scope.launch { settingsRepository.setBridgeModeEnabled(enabled) }
                        }
                    )
                }
                Text(
                    text = "WARNING: Enable ONLY on a dedicated gateway phone. When enabled, this device will send fallback SMS alerts to other users using its own SIM plan.",
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }

        Spacer(modifier = Modifier.height(24.dp))
    }
}
