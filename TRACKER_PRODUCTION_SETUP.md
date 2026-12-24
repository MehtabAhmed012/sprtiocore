# SpatioCore Tech Work Tracker — Firebase Setup Guide

All Work Tracker authentication, admin/employee accounts, invites, authenticator 2FA records, login logs, work sessions, activity logs, screenshot metadata, and settings now run directly on **Firebase Auth**, **Cloud Firestore**, and **Firebase Storage** configured via `firebase-applet-config.json`.

Legacy environment variables (`TRACKER_ADMIN_EMAIL`, `TRACKER_ADMIN_PASSWORD`, `TRACKER_ADMIN_TOTP_SECRET`, `TRACKER_DATA_DIR`, `TRACKER_BACKEND_URL`, `VITE_TRACKER_API_BASE`, `TRACKER_ALLOWED_ORIGINS`, `GEMINI_API_KEY`) are no longer used and have been removed.

## Required Firebase Console Settings

1. **Authentication → Sign-in method**
   - Enable **Google**
   - Enable **Microsoft** (for `spatiocoretech@outlook.com` and Microsoft accounts)
   - Enable **Email/Password** (for username/password employee and admin logins)
2. **Authentication → Settings → Authorized domains**
   - Ensure your production domain (`www.spatiocoretech.com` / `spatiocoretech.com`) and your AI Studio preview domain are listed.
3. **Authorized Admin Emails**
   - `mehtabahmed.isb@gmail.com`
   - `spatiocoretech@outlook.com`
   - Both accounts are recognized in `firestore.rules` (requiring verified email) and automatically guided through mandatory Google/Microsoft Authenticator setup on first sign-in.

## Session & Authenticator Behavior

- **First-Time Google / Microsoft Admin Login**: Checks Firestore (`tracker_users/{uid}/private/security`) for an existing Authenticator setup. If none exists, prompts QR-code pairing with Google Authenticator or Microsoft Authenticator and saves it permanently to Firestore along with single-use backup recovery codes.
- **Subsequent Logins**: Requires the saved Authenticator 6-digit code (or recovery code) and records each verified sign-in inside `tracker_users/{uid}/login_logs`.
- **Rolling 7-Day Session**: Every user's session is saved for 7 days from their **last login or active time** across browser restarts. Returning within 7 days keeps them signed in and resets the 7-day window. Manual Sign Out or 7+ days of inactivity ends the session and requires sign-in (and Authenticator verification) again.
