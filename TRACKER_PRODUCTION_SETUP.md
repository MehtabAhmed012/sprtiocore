# SpatioCore Tech Work Tracker — Production Setup Guide

This guide explains why the `500 Internal Server Error` (`FUNCTION_INVOCATION_FAILED`) happened on Vercel, what changed in the rebuilt authentication system, and how to deploy the tracker reliably for production.

---

## Why `GET /api/tracker/auth/admin/status` Returned `500`

1. The previous `api/tracker.ts` imported `express` and relative TypeScript files from `../server/tracker/*.ts` inside a `"type": "module"` project, causing Vercel's serverless runtime to crash before returning a response (`FUNCTION_INVOCATION_FAILED`).
2. `server/tracker/store.ts` created directories eagerly at module load time, which fails on read-only serverless filesystems.
3. Pending admin setup and 2FA challenge tokens were stored in in-memory `Map` objects, which reset across serverless cold starts and instances.

## What Was Rebuilt

- **Zero-dependency Vercel API (`api/tracker.js`)**: Compiled directly from `server/tracker/vercel.ts` using `esbuild` with zero external npm dependencies (only built-in Node.js modules). `npm run build` automatically keeps `api/tracker.js` up to date.
- **Stateless HMAC-SHA256 auth tokens**: Pending first-time admin setup (`setupToken`), 2FA challenges (`challengeToken`), and optional serverless sessions are cryptographically signed with HMAC-SHA256 so multi-step sign-in works reliably across instances and cold starts.
- **Lazy, safe storage initialization**: Automatically falls back to the OS temporary directory (`os.tmpdir()/spatiocore-tracker`) on read-only serverless filesystems instead of crashing at startup.
- **Safe reverse-proxy handling**: `TRACKER_BACKEND_URL` never reads `APP_URL`, never self-proxies to `www.spatiocoretech.com`, and returns a clear `502` JSON error if pointed at a login-gated preview URL (`ais-dev-*` / `ais-pre-*`).
- **Optional environment-managed TOTP secret**: Supports `TRACKER_ADMIN_TOTP_SECRET` (Base32) alongside `TRACKER_ADMIN_EMAIL` and `TRACKER_ADMIN_PASSWORD` so admin 2FA can survive serverless cold starts.

---

## Deployment Option A — Recommended for Real Production Data (Vercel Frontend + Persistent Node.js Backend)

Use this setup so employee accounts, attendance logs, work hours, and private screenshots are stored **permanently** on disk.

### Step 1: Deploy the Node.js Backend (`server.ts`)

Deploy this repository to any Node.js 22+ host with a **persistent disk/volume** (for example: Render, Railway, Cloud Run with mounted storage, or a VPS):

- **Build command**: `npm run build`
- **Start command**: `npm start` (runs `node server.ts` on `process.env.PORT`, default `3000`)
- **Required persistent volume**: Mount a writable folder (e.g., `/data/tracker`) and set `TRACKER_DATA_DIR=/data/tracker`.

Set these **server-side environment variables** on the Node.js backend:

| Variable | Purpose |
| --- | --- |
| `TRACKER_DATA_DIR` | Absolute path to your persistent mounted disk outside `public/` and `dist/` (e.g., `/data/tracker`). |
| `TRACKER_ALLOWED_ORIGINS` | Comma-separated frontend origins allowed for API calls (defaults already include `https://www.spatiocoretech.com` and `https://spatiocoretech.com`). |
| `TRACKER_SESSION_SECRET` | Optional random 32+ character string for consistent HMAC-SHA256 token signing across restarts (auto-generated in memory if omitted). |
| `TRACKER_ADMIN_EMAIL` | Optional. Leave blank to choose your admin email during first-time setup in `/tracker-admin`. |
| `TRACKER_ADMIN_PASSWORD` | Optional. Leave blank to set your admin password during first-time setup in `/tracker-admin`. |
| `TRACKER_ADMIN_TOTP_SECRET` | Optional Base32 Authenticator secret (if managing admin 2FA via environment variables). |

> **Important:** Never expose `TRACKER_ADMIN_PASSWORD`, `TRACKER_ADMIN_TOTP_SECRET`, or `TRACKER_SESSION_SECRET` with a `VITE_` prefix.

### Step 2: Connect Vercel (`www.spatiocoretech.com`) to the Backend

In your Vercel project (**Settings → Environment Variables**):

1. Set **`TRACKER_BACKEND_URL`** to your **public Node.js backend origin** (for example, `https://tracker-api.yourcompany.com` — **NOT** `https://www.spatiocoretech.com` and **NOT** an `ais-dev-*` or `ais-pre-*` preview URL).
2. Remove any broken `VITE_TRACKER_API_BASE` unless you intentionally want the browser to call the backend origin directly instead of proxying through `/api/tracker/*`.
3. Redeploy Vercel. Verify `vercel.json` is intact so `/api/tracker/:path*` rewrites to `/api/tracker?__path=:path*` before the SPA catch-all.

---

## Deployment Option B — Vercel-Only (Quick Testing / Demo Only)

Vercel serverless functions do not have a permanent disk (`storageMode: "ephemeral"`). You can run `/api/tracker.js` directly on Vercel **for testing**, or with environment-locked admin login:

1. In Vercel **Settings → Environment Variables**:
   - **Leave `TRACKER_BACKEND_URL` empty (delete it if set)**.
   - **Leave `VITE_TRACKER_API_BASE` empty**.
   - *(Recommended for cold-start survival)* Set:
     - `TRACKER_SESSION_SECRET` (random 32+ char hex string)
     - `TRACKER_ADMIN_EMAIL` (your admin email)
     - `TRACKER_ADMIN_PASSWORD` (strong password)
     - `TRACKER_ADMIN_TOTP_SECRET` (Base32 key matching your Google/Microsoft Authenticator app)
2. Redeploy Vercel. Note that employee rows, work sessions, and screenshots created in Vercel's temporary storage are cleared when the serverless container recycles. Use **Option A** for permanent production records.

---

## Post-Deploy Verification Checklist

1. **API Health & Status**
   Open in your browser:
   ```
   https://www.spatiocoretech.com/api/tracker/auth/admin/status
   ```
   Confirm it returns **HTTP 200 JSON** (no 404, 302, 500, or 502):
   ```json
   {
     "envConfigured": false,
     "envTotpConfigured": false,
     "storageMode": "persistent",
     "hasPersistentSecret": true,
     "adminEmail": "",
     "emailLocked": false,
     "setupRequired": true,
     "totpSetupRequired": false,
     "serverTime": "..."
   }
   ```
2. **First-Time Admin Account & Authenticator 2FA**
   - Visit `https://www.spatiocoretech.com/tracker-admin`.
   - Enter your **Name**, **Admin Email**, and **Password** (8+ characters).
   - Scan the QR code in **Google Authenticator** or **Microsoft Authenticator** (or enter the manual Base32 key).
   - Enter the live 6-digit code to activate 2FA and save your 8 single-use recovery codes in a safe place.
3. **Create Employee & Test Work Tracking**
   - In `/tracker-admin` → **Employees**, create a new employee account.
   - Sign in at `https://www.spatiocoretech.com/work-tracker`.
   - Accept the privacy notice, click **Share Entire Screen**, select your monitor, and click **Start Work** to verify live timer tracking and automatic screenshot capture.
4. **Confirm Settings Banner**
   - In `/tracker-admin` → **Settings**, confirm the **Temporary Serverless Storage Active** warning does **not** appear when running on your persistent Node.js backend (Option A).
