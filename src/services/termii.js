const DEFAULT_TERMII_BASE_URL = 'https://api.ng.termii.com';

/**
 * Normalizes a Nigerian or international phone number to digits-only (e.g., 2349150573885).
 * Converts leading 0XXXXXXXXXX (11-digit NG local) to 234XXXXXXXXXX.
 * @param {string} phone
 * @returns {string}
 */
function normalizeTermiiPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 11 && digits.startsWith('0')) {
    return `234${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Sends a plain-text SMS via Termii's REST API (`dnd` channel by default for 24/7 NG delivery).
 * @param {object} params
 * @param {string} params.to
 * @param {string} params.sms
 * @param {string} [params.apiKey]
 * @param {string} [params.from]
 * @param {string} [params.channel]
 * @param {string} [params.baseUrl]
 * @param {Function} [params.fetchFn]
 * @returns {Promise<{success?: boolean, skipped?: boolean, reason?: string, messageId?: string|null, error?: string}>}
 */
async function sendTermiiSms({
  to,
  sms,
  apiKey = process.env.TERMII_API_KEY,
  from = process.env.TERMII_SENDER_ID || 'Twersky',
  channel = process.env.TERMII_CHANNEL || 'dnd',
  baseUrl = process.env.TERMII_BASE_URL || DEFAULT_TERMII_BASE_URL,
  fetchFn = fetch
} = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    return { skipped: true, reason: 'termii_not_configured' };
  }

  const normalizedTo = normalizeTermiiPhone(to);
  const bodyText = String(sms || '').trim();
  if (!normalizedTo || !bodyText) {
    return { skipped: true, reason: 'missing_params' };
  }

  const url = `${String(baseUrl).replace(/\/+$/, '')}/api/sms/send`;
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: normalizedTo,
        from: String(from || 'Twersky').trim(),
        sms: bodyText,
        type: 'plain',
        channel: String(channel || 'dnd').trim(),
        api_key: String(apiKey).trim()
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        error: data?.message || `HTTP ${res.status}`
      };
    }

    return {
      success: true,
      messageId: data?.message_id || data?.messageId || null
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  }
}

module.exports = {
  normalizeTermiiPhone,
  sendTermiiSms
};
