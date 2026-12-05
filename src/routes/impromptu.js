const express = require('express');
const supabase = require('../db/client');
const impromptuService = require('../services/impromptuService');

const router = express.Router();

// Auth middleware: require X-Impromptu-Key matching IMPROMPTU_API_KEY when configured
router.use((req, res, next) => {
  const expectedKey = process.env.IMPROMPTU_API_KEY;
  if (expectedKey) {
    const provided = req.get('X-Impromptu-Key');
    if (!provided || provided !== expectedKey) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing X-Impromptu-Key' });
    }
  }
  return next();
});

// POST /api/impromptu/register — upserts alert_recipients
router.post('/register', async (req, res) => {
  try {
    const {
      label = null,
      phone_number,
      fcm_token = null,
      device_id = null,
      role = 'receiver',
      label = null,
      subscribed_types = ['test', 'exam']
    } = req.body || {};

    const normalizedRole = role === 'recipient' ? 'receiver' : role;
    const resolvedLabel = (label && String(label).trim()) || String(phone_number).trim();

    if (!phone_number) {
      return res.status(400).json({ error: 'phone_number is required' });
    }

    const { data, error } = await supabase
      .from('alert_recipients')
      .upsert(
        {
          label,
          phone_number: String(phone_number).trim(),
          fcm_token,
          device_id,
          role: normalizedRole,
          label: resolvedLabel,
          subscribed_types: Array.isArray(subscribed_types) ? subscribed_types : ['test', 'exam'],
          is_active: true,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'phone_number' }
      )
      .select()
      .single();

    if (error) {
      return res.status(500).json({ error: error.message });
    }

    return res.json({ success: true, recipient: data });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/impromptu/:sessionId/ack-delivery
router.post('/:sessionId/ack-delivery', async (req, res) => {
  try {
    const result = await impromptuService.ackDelivery(req.params.sessionId);
    if (!result || result.error) {
      const status = result?.error?.toLowerCase().includes('not found') ? 404 : 400;
      return res.status(status).json(result || { error: 'Failed to acknowledge delivery' });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    const status = err.message?.toLowerCase().includes('not found') ? 404 : 500;
    return res.status(status).json({ error: err.message });
  }
});

// POST /api/impromptu/:sessionId/action
router.post('/:sessionId/action', async (req, res) => {
  try {
    const { action, snooze_minutes } = req.body || {};
    if (!action) {
      return res.status(400).json({ error: 'action is required' });
    }
    const result = await impromptuService.recordAction(req.params.sessionId, {
      action,
      snooze_minutes
    });
    if (!result || result.error) {
      const status = result?.error?.toLowerCase().includes('not found') ? 404 : 400;
      return res.status(status).json(result || { error: 'Failed to record action' });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    const status = err.message?.toLowerCase().includes('not found') ? 404 : 500;
    return res.status(status).json({ error: err.message });
  }
});

// GET /api/impromptu/bridge/pending
router.get('/bridge/pending', async (req, res) => {
  try {
    const pending = await impromptuService.getPendingSmsDispatches();
    return res.json({ success: true, pending });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/impromptu/bridge/:sessionId/sent
router.post('/bridge/:sessionId/sent', async (req, res) => {
  try {
    const result = await impromptuService.markSmsDispatched(req.params.sessionId);
    if (!result || result.error) {
      const status = result?.error?.toLowerCase().includes('not found') ? 404 : 400;
      return res.status(status).json(result || { error: 'Failed to mark SMS dispatched' });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    const status = err.message?.toLowerCase().includes('not found') ? 404 : 500;
    return res.status(status).json({ error: err.message });
  }
});

module.exports = router;
