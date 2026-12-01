const axios = require('axios');
require('dotenv').config();

const WAHA_API_URL = (process.env.WAHA_API_URL || 'https://twersky-waha.onrender.com').replace(/\/$/, '');
const WAHA_API_KEY = process.env.WAHA_API_KEY || '';
const WAHA_SESSION = process.env.WAHA_SESSION || 'default';

/**
 * Send a plain WhatsApp text message via WAHA
 * @param {string} chatId - recipient phone JID (e.g. 23480...@c.us or @lid)
 * @param {string} text - message body
 */
async function sendTextMessage(chatId, text) {
  try {
    const url = `${WAHA_API_URL}/api/sendText`;
    console.log(`[WAHA] Sending text to ${chatId}...`);
    const response = await axios.post(
      url,
      {
        session: WAHA_SESSION,
        chatId: chatId,
        text: text
      },
      {
        headers: {
          'Content-Type': 'application/json',
          ...(WAHA_API_KEY ? { 'X-Api-Key': WAHA_API_KEY } : {})
        },
        timeout: 15000
      }
    );
    console.log(`[WAHA] Message delivered to WAHA queue for ${chatId}, id=${response.data?.key?.id || 'ok'}`);
    return response.data;
  } catch (error) {
    console.error(`[WAHA] Error sending text to ${chatId}:`, error.response?.data || error.message);
    throw error;
  }
}

/**
 * Fetches all WhatsApp groups that the bot currently participates in, with real titles
 */
async function getWhatsAppGroups() {
  try {
    const url = `${WAHA_API_URL}/api/${WAHA_SESSION}/groups`;
    const response = await axios.get(url, {
      headers: {
        ...(WAHA_API_KEY ? { 'X-Api-Key': WAHA_API_KEY } : {})
      },
      timeout: 10000
    });

    if (!response.data || typeof response.data !== 'object') {
      return [];
    }

    return Object.values(response.data).map(g => ({
      chat_id: g.id,
      name: g.subject || g.name || g.id,
      member_count: g.size || 0
    }));
  } catch (err) {
    console.warn('[WAHA] Failed to fetch groups from WAHA:', err.message);
    return [];
  }
}

/**
 * Fetches recent messages from a specific WhatsApp chat or group via WAHA
 */
async function getChatMessages(chatId, limit = 10) {
  try {
    const url = `${WAHA_API_URL}/api/${WAHA_SESSION}/chats/${encodeURIComponent(chatId)}/messages?limit=${limit}`;
    const response = await axios.get(url, {
      headers: {
        ...(WAHA_API_KEY ? { 'X-Api-Key': WAHA_API_KEY } : {})
      },
      timeout: 10000
    });
    return response.data || [];
  } catch (err) {
    console.warn(`[WAHA] Failed to get messages for chat ${chatId}:`, err.message);
    return [];
  }
}

/**
 * Normalizes a WAHA group participant object across engines (WEBJS / NOWEB / GOWS).
 * @param {object} participant
 */
function normalizeParticipant(participant = {}) {
  const senderId = participant.id || participant.jid || participant.participant || '';
  const altCandidates = [
    participant.pn,
    participant.phoneNumber,
    participant.participantAlt,
    participant.jid,
    participant.lid
  ].filter(v => v && v !== senderId);

  const isSuperAdmin = participant.isSuperAdmin === true || participant.admin === 'superadmin';
  const isAdmin = isSuperAdmin || participant.isAdmin === true || participant.admin === 'admin';
  const role = isSuperAdmin ? 'superadmin' : (isAdmin ? 'group_admin' : 'member');

  return {
    sender_id: senderId,
    sender_alt_id: altCandidates[0] || null,
    sender_name: participant.pushName || participant.name || participant.notifyName || null,
    role,
    is_admin: isAdmin
  };
}

/**
 * Fetches full group metadata from WAHA (/api/{session}/groups/{chatId}).
 * Returns null if WAHA is unreachable or returns an error.
 * @param {string} chatId
 */
async function getGroupInfo(chatId) {
  if (!chatId) return null;
  try {
    const url = `${WAHA_API_URL}/api/${WAHA_SESSION}/groups/${encodeURIComponent(chatId)}`;
    const response = await axios.get(url, {
      headers: {
        ...(WAHA_API_KEY ? { 'X-Api-Key': WAHA_API_KEY } : {})
      },
      timeout: 10000
    });
    if (!response.data || typeof response.data !== 'object') {
      return null;
    }
    return response.data;
  } catch (err) {
    console.warn(`[WAHA] Failed to fetch group info for ${chatId}:`, err.message);
    return null;
  }
}

/**
 * Fetches and normalizes participants for a WhatsApp group via WAHA.
 * Gracefully returns [] if WAHA is unreachable.
 * @param {string} chatId
 */
async function getGroupParticipants(chatId) {
  const info = await getGroupInfo(chatId);
  if (!info) return [];

  const rawList = Array.isArray(info)
    ? info
    : (info.participants || info.groupMetadata?.participants || []);

  if (!Array.isArray(rawList)) return [];

  return rawList
    .map(normalizeParticipant)
    .filter(p => Boolean(p.sender_id));
}

/**
 * Fetches only admin / superadmin participants for a WhatsApp group via WAHA.
 * Gracefully returns [] if WAHA is unreachable.
 * @param {string} chatId
 */
async function getGroupAdmins(chatId) {
  const participants = await getGroupParticipants(chatId);
  return participants.filter(p => p.is_admin);
}

module.exports = {
  sendTextMessage,
  getWhatsAppGroups,
  getChatMessages,
  getGroupInfo,
  getGroupParticipants,
  getGroupAdmins,
  normalizeParticipant,
  WAHA_API_URL,
  WAHA_SESSION
};
