package com.twersky.alarm.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "twersky_settings")

class SettingsRepository(private val context: Context) {

    private object Keys {
        val SERVER_URL = stringPreferencesKey("server_url")
        val API_KEY = stringPreferencesKey("api_key")
        val PHONE_NUMBER = stringPreferencesKey("phone_number")
        val RINGTONE_URI = stringPreferencesKey("ringtone_uri")
        val SNOOZE_MINUTES = intPreferencesKey("snooze_minutes")
        val BRIDGE_MODE_ENABLED = booleanPreferencesKey("bridge_mode_enabled")
    }

    val serverUrl: Flow<String> = context.dataStore.data.map { prefs ->
        prefs[Keys.SERVER_URL] ?: ""
    }

    val apiKey: Flow<String> = context.dataStore.data.map { prefs ->
        prefs[Keys.API_KEY] ?: ""
    }

    val phoneNumber: Flow<String> = context.dataStore.data.map { prefs ->
        prefs[Keys.PHONE_NUMBER] ?: ""
    }

    val ringtoneUri: Flow<String> = context.dataStore.data.map { prefs ->
        prefs[Keys.RINGTONE_URI] ?: ""
    }

    val snoozeMinutes: Flow<Int> = context.dataStore.data.map { prefs ->
        prefs[Keys.SNOOZE_MINUTES] ?: 5
    }

    val isBridgeModeEnabled: Flow<Boolean> = context.dataStore.data.map { prefs ->
        prefs[Keys.BRIDGE_MODE_ENABLED] ?: false
    }

    suspend fun setServerUrl(url: String) {
        context.dataStore.edit { it[Keys.SERVER_URL] = url.trim() }
    }

    suspend fun setApiKey(key: String) {
        context.dataStore.edit { it[Keys.API_KEY] = key.trim() }
    }

    suspend fun setPhoneNumber(phone: String) {
        context.dataStore.edit { it[Keys.PHONE_NUMBER] = phone.trim() }
    }

    suspend fun setRingtoneUri(uri: String) {
        context.dataStore.edit { it[Keys.RINGTONE_URI] = uri }
    }

    suspend fun setSnoozeMinutes(minutes: Int) {
        context.dataStore.edit { it[Keys.SNOOZE_MINUTES] = minutes.coerceIn(1, 60) }
    }

    suspend fun setBridgeModeEnabled(enabled: Boolean) {
        context.dataStore.edit { it[Keys.BRIDGE_MODE_ENABLED] = enabled }
    }
}
