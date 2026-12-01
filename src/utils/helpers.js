/**
 * Normalizes a phone number/JID to digits only for comparison
 * @param {string} jidOrNumber
 */
function normalizePhone(jidOrNumber) {
  if (!jidOrNumber) return '';
  return jidOrNumber.replace(/@.*$/, '').replace(/[^0-9]/g, '');
}

/**
 * Checks if the incoming message is from the authorized user.
 * Supports standard phone numbers and WhatsApp's modern LID addressing (using remoteJidAlt / participantAlt).
 * @param {object} payload - WAHA incoming payload
 * @param {string} authorizedUserConfig
 */
function isAuthorizedUser(payload, authorizedUserConfig) {
  const normAuth = normalizePhone(authorizedUserConfig);
  if (!normAuth) return false;

  const actualSender = payload.sender || payload.participant || payload._data?.key?.participant || payload.from || '';
  const altSender = payload._data?.key?.participantAlt || payload._data?.key?.remoteJidAlt || payload.participantAlt || payload.remoteJidAlt || '';

  const normSender = normalizePhone(actualSender);
  const normAlt = normalizePhone(altSender);

  return normSender === normAuth || normAlt === normAuth;
}

/**
 * Normalizes an incoming WAHA message payload into a canonical structure,
 * resolving @lid / @c.us / participantAlt / remoteJidAlt identities.
 * @param {object} payload - WAHA incoming message payload
 */
function normalizeWahaMessage(payload = {}) {
  const chatId = payload.from || payload._data?.key?.remoteJid || '';
  const isNewsletter = chatId.endsWith('@newsletter');
  const isGroup = chatId.endsWith('@g.us');
  const isDirectMessage = Boolean(chatId) && !isGroup && !isNewsletter;

  const rawSender = payload.sender || payload.participant || payload._data?.key?.participant || (isGroup ? '' : chatId);
  const senderId = rawSender || chatId;

  const rawAlt =
    payload._data?.key?.participantAlt ||
    payload._data?.key?.remoteJidAlt ||
    payload.participantAlt ||
    payload.remoteJidAlt ||
    null;
  const senderAltId = rawAlt && rawAlt !== senderId ? rawAlt : null;

  const senderName =
    payload._data?.pushName ||
    payload._data?.notifyName ||
    payload.notifyName ||
    payload.pushName ||
    null;

  const replyToMessageId =
    payload.replyTo?.id ||
    payload._data?.contextInfo?.stanzaId ||
    payload._data?.message?.extendedTextMessage?.contextInfo?.stanzaId ||
    null;

  return {
    messageId: payload.id || payload._data?.key?.id || null,
    chatId,
    fromMe: Boolean(payload.fromMe || payload._data?.key?.fromMe),
    isGroup,
    isNewsletter,
    isDirectMessage,
    senderId,
    senderAltId,
    senderName,
    replyToMessageId,
    body: typeof payload.body === 'string' ? payload.body : '',
    hasMedia: Boolean(payload.hasMedia),
    mediaUrl: payload.media?.url || null,
    mediaMimetype: payload.media?.mimetype || null,
    timestamp: payload.timestamp || Math.floor(Date.now() / 1000)
  };
}

/**
 * Verifies if an extracted quote actually exists verbatim inside the source message.
 * Strict rule: If it does not exist verbatim, throw it away.
 * @param {string} originalMessage
 * @param {string} quote
 */
function verifyQuoteInMessage(originalMessage, quote) {
  if (!originalMessage || !quote) return false;
  const cleanOriginal = originalMessage.toLowerCase().replace(/\s+/g, ' ').trim();
  const cleanQuote = quote.toLowerCase().replace(/\s+/g, ' ').trim();
  return cleanOriginal.includes(cleanQuote);
}

module.exports = {
  normalizePhone,
  isAuthorizedUser,
  normalizeWahaMessage,
  verifyQuoteInMessage
};
