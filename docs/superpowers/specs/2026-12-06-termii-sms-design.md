# Termii Offline SMS Fallback Design

**Date:** 2026-12-06  
**Status:** Proposed (Awaiting Approval)  
**Scope:** Backend Stage 3 SMS dispatch via Termii (`src/services/termii.js`, `src/services/impromptuService.js`)

## Goal
Deliver offline `TWERSKY|IMP|...` wake-up alerts to Nigerian (`+234`) numbers without needing a spare SMS Bridge phone, while spending **₦0** whenever the user's phone is online and acknowledges the Stage 2 FCM push.

## Escalation Timeline
1. **Stage 1 (`T + 0 min`):** WhatsApp 10-minute warning DM.
2. **Stage 2 (`T + 10 min`):** High-priority FCM push (`impromptu_alarm`). When received, the Android app immediately calls `POST /api/impromptu/:sessionId/ack-delivery` (`push_acked`), cancelling Stage 3.
3. **Stage 3 (`T + 15 min`, i.e., 5 minutes after Stage 2):** If the session is still `push_sent_wait_ack`, `impromptuService.processEscalations()` dispatches a single `<= 160`-char `TWERSKY|IMP|...` SMS via Termii.

## Termii Integration Details
- **Endpoint:** `POST https://api.ng.termii.com/api/sms/send` (configurable via `TERMII_BASE_URL`).
- **Channel:** `dnd` (bypasses Nigerian DND and MTN's 8 PM–8 AM promotional block so early-morning/late-night exam alerts deliver 24/7).
- **Env Vars:**
  - `TERMII_API_KEY` (required to enable Termii)
  - `TERMII_SENDER_ID` (optional, defaults to `Twersky` or Termii's approved sender)
  - `TERMII_CHANNEL` (optional, defaults to `dnd`)
- **Phone Formatting:** Normalize `+234...` / `080...` to `234...` digits as Termii expects.
- **Fallback:** If `TERMII_API_KEY` is unset, preserve existing `sms_bridge` dispatch. If Termii fails/errors, leave session in `push_sent_wait_ack` so the next cron tick retries cleanly (or log error without crashing cron).

## Android App
No changes required — `TwerskySmsReceiver.kt` and `SmsPayloadParser.kt` already intercept `TWERSKY|IMP|...` offline and trigger `AlarmForegroundService`.
