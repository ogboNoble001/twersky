# Product

<!-- impeccable:product-schema 1 -->

## Platform

android

## Users

University students (personal and small class group via direct APK install) who monitor class WhatsApp groups for sudden, last-minute test or exam announcements and cannot afford to sleep through or miss a notification.

## Product Purpose

Twersky Alarm is the Android companion app for the Twersky academic assistant. When a class test or exam is newly announced or rescheduled within 12 hours and the user does not reply to Twersky's 10-minute WhatsApp DM warning, the app wakes the user up with a loud, persistent lockscreen alarm that cannot be accidentally dismissed.

## Positioning

Unlike passive messaging notifications or generic alarm clocks, Twersky Alarm escalates only for urgent (`<= 12h`) class tests and exams, survives Doze/lockscreen states, enforces anti-evasion on screen-off or reboot, and offers explicit three-way intent resolution.

## Operating Context

- Installed directly via APK (`com.twersky.alarm`, Kotlin + Jetpack Compose, Material 3) on Android 8.0+ (`minSdk 26`, `targetSdk 35`).
- Pairs with `twersky-backend` (`X-Impromptu-Key`, Server URL, phone number, FCM token).
- Used in two distinct moments:
  1. **Setup & Readiness:** Pairing with the backend, choosing an alarm ringtone and snooze duration, verifying Android permissions, and running a local Test Alarm.
  2. **Urgent Lockscreen Wake-up:** Waking a groggy or hurried student on the lockscreen with clear course/venue/time context and explicit action buttons.

## Capabilities and Constraints

- **Alarm Actions:** Must support explicit resolution (*"I'm going to check right now"*, *"Snooze"*, *"Cancel This Impromptu Session"*) synced back to `/api/impromptu/:sessionId/action`.
- **Open to UX/Flow Improvements:** The user is open to improving the flow or adding new screens (e.g., active/history sessions view, clearer readiness dashboard) while keeping backend API compatibility intact.
- **Anti-Evasion:** Unresolved sessions persist in Room, survive `BOOT_COMPLETED`, and re-ring on `ACTION_SCREEN_OFF`.
- **Optional SMS Bridge Mode:** Gated toggle for a gateway device; kept off for single-phone setups.

## Product Principles

1. **Zero Missed Impromptu Exams:** Urgent alarm states must be unmistakable, readable in 1 second on a lockscreen, and impossible to dismiss accidentally.
2. **Calm Readiness, Loud Urgency:** Setup/home surfaces feel composed and trustworthy; active alarm surfaces shift into unmistakable high-contrast urgency.
3. **Fast Direct-APK Onboarding:** Personal and small-group users should pair, verify permissions, and test their alarm in under a minute without clutter.
