let cachedMessaging = null;
let initAttempted = false;

/**
 * Lazily initializes firebase-admin from FIREBASE_SERVICE_ACCOUNT_JSON.
 * Returns null if firebase-admin is not installed or credentials are not configured.
 */
function getMessaging() {
  if (cachedMessaging) return cachedMessaging;
  const rawCreds = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawCreds || !rawCreds.trim()) {
    return null;
  }

  let appMod;
  let msgMod;
  try {
    appMod = require('firebase-admin/app');
    msgMod = require('firebase-admin/messaging');
  } catch (err) {
    if (!initAttempted) {
      console.warn('[FCM] firebase-admin is not installed; skipping FCM push.');
      initAttempted = true;
    }
    return null;
  }

  try {
    if (appMod.getApps().length === 0) {
      const trimmed = rawCreds.trim();
      const jsonStr = trimmed.startsWith('{')
        ? trimmed
        : Buffer.from(trimmed, 'base64').toString('utf8');
      const serviceAccount = JSON.parse(jsonStr);
      appMod.initializeApp({
        credential: appMod.cert(serviceAccount)
      });
    }
    cachedMessaging = msgMod.getMessaging();
    return cachedMessaging;
  } catch (err) {
    if (!initAttempted) {
      console.error('[FCM] Failed to initialize firebase-admin:', err.message);
      initAttempted = true;
    }
    return null;
  }
}

/**
 * Normalizes a data payload so all values are strings as required by FCM.
 * @param {object} data
 * @returns {Record<string, string>}
 */
function stringifyDataPayload(data = {}) {
  const result = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (value === undefined || value === null) continue;
    result[key] = typeof value === 'string' ? value : String(value);
  }
  return result;
}

/**
 * Sends a high-priority data-only FCM push message.
 * @param {object} params
 * @param {string} params.fcmToken
 * @param {object} [params.data]
 * @param {'high'|'normal'} [params.priority='high']
 */
async function sendDataPush({ fcmToken, data = {}, priority = 'high' } = {}) {
  if (!fcmToken) {
    return { skipped: true, reason: 'missing_fcm_token' };
  }

  const messaging = getMessaging();
  if (!messaging) {
    return { skipped: true, reason: 'fcm_not_configured' };
  }

  const message = {
    token: fcmToken,
    data: stringifyDataPayload(data),
    android: {
      priority: priority === 'high' ? 'high' : 'normal'
    }
  };

  const messageId = await messaging.send(message);
  return { success: true, messageId };
}

module.exports = {
  sendDataPush
};
