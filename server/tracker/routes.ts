/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  TRACKER_CONSTANTS,
  type ActivityEvent,
  type ScreenshotEventType,
  type ScreenshotRecord,
  type TrackerUser,
  type UserRole,
  type WorkSession,
} from './types.ts';
import {
  buildOtpAuthUri,
  checkRateLimit,
  clearRateLimit,
  detectImageMimeFromBytes,
  escapeCsvCell,
  formatPktTime,
  formatTotpSecretForDisplay,
  generateOpaqueToken,
  generateRecoveryCodes,
  generateTotpSecret,
  getPktDateString,
  hashPassword,
  hashRecoveryCode,
  hashToken,
  isValidDatePkt,
  isValidEmail,
  isValidId,
  normalizeEmail,
  sanitizeText,
  sanitizeUser,
  timingSafeEqualString,
  verifyFirebaseIdToken,
  verifyPassword,
  verifyTotpCode,
} from './security.ts';
import {
  computeSessionTotals,
  deletePrivateScreenshotFile,
  getActiveSessionForEmployee,
  getDb,
  getEmployeeSummaryForDate,
  mutateDb,
  purgeExpiredScreenshotsInPlace,
  recalculateScreenshotExpiriesInPlace,
  resolvePrivateScreenshotPath,
  sweepStaleSessionsInPlace,
  writePrivateScreenshotFile,
} from './store.ts';

interface AuthenticatedRequest extends Request {
  trackerUser?: TrackerUser;
  trackerSessionId?: string;
}

const ALLOWED_SCREENSHOT_EVENTS: ReadonlySet<string> = new Set<ScreenshotEventType>([
  'start_work',
  'break_start',
  'resume_work',
  'stop_work',
]);

function getConfiguredAdminEmail(): string {
  return normalizeEmail(
    process.env.TRACKER_ADMIN_EMAIL?.trim() || TRACKER_CONSTANTS.DEFAULT_ADMIN_EMAIL
  );
}

function getEnvAdminCredentials(): { email: string; password: string } | null {
  const password = process.env.TRACKER_ADMIN_PASSWORD?.trim() || '';
  if (!password) return null;
  const email = getConfiguredAdminEmail();
  return { email, password };
}

let cachedFirebaseProjectId: string | null | undefined;
function getFirebaseProjectId(): string | null {
  if (cachedFirebaseProjectId !== undefined) return cachedFirebaseProjectId;
  const envId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envId) {
    cachedFirebaseProjectId = envId;
    return cachedFirebaseProjectId;
  }
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId?: string };
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        cachedFirebaseProjectId = parsed.projectId.trim();
        return cachedFirebaseProjectId;
      }
    }
  } catch {
    // Ignore config read error
  }
  cachedFirebaseProjectId = null;
  return null;
}

function getAuthorizedFirebaseAdminEmails(): Set<string> {
  const emails = new Set<string>([getConfiguredAdminEmail()]);
  const fbOwner = normalizeEmail(
    process.env.TRACKER_FIREBASE_ADMIN_EMAIL || 'mehtabahmed.isb@gmail.com'
  );
  if (fbOwner) emails.add(fbOwner);
  return emails;
}

interface PendingAdminSetup {
  email: string;
  name: string;
  passwordHash: string;
  totpSecret: string;
  expiresAtMs: number;
  mode: 'initial' | 'totp_only_env' | 're_enroll';
  targetAdminId?: string;
}

interface PendingTotpChallenge {
  userId: string;
  email: string;
  expiresAtMs: number;
  attempts: number;
}

const pendingAdminSetups = new Map<string, PendingAdminSetup>();
const pendingTotpChallenges = new Map<string, PendingTotpChallenge>();

function prunePendingAuthMaps(): void {
  const now = Date.now();
  for (const [k, v] of pendingAdminSetups.entries()) {
    if (v.expiresAtMs <= now) pendingAdminSetups.delete(k);
  }
  for (const [k, v] of pendingTotpChallenges.entries()) {
    if (v.expiresAtMs <= now) pendingTotpChallenges.delete(k);
  }
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 20 ? token : null;
}

function createAuthSession(
  db: ReturnType<typeof getDb>,
  userId: string,
  role: UserRole,
  nowDate: Date
): { token: string; expiresAt: string } {
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  const ttlHours =
    role === 'admin'
      ? TRACKER_CONSTANTS.ADMIN_SESSION_TTL_HOURS
      : TRACKER_CONSTANTS.SESSION_TTL_HOURS;
  const expiresAt = new Date(nowDate.getTime() + ttlHours * 60 * 60 * 1000).toISOString();

  db.authSessions.push({
    id: crypto.randomUUID(),
    tokenHash,
    userId,
    role,
    createdAt: nowDate.toISOString(),
    expiresAt,
    lastSeenAt: nowDate.toISOString(),
  });

  return { token: rawToken, expiresAt };
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  const tokenHash = hashToken(rawToken);
  const db = getDb();
  const nowMs = Date.now();
  const session = db.authSessions.find((s) => s.tokenHash === tokenHash);

  if (!session || Date.parse(session.expiresAt) <= nowMs) {
    return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
  }

  const user = db.users.find((u) => u.id === session.userId);
  if (!user) {
    return res.status(401).json({ error: 'Account not found.' });
  }

  if (user.role === 'employee' && !user.active) {
    return res.status(403).json({ error: 'Your account has been deactivated by an administrator.' });
  }

  req.trackerUser = user;
  req.trackerSessionId = session.id;
  session.lastSeenAt = new Date(nowMs).toISOString();
  next();
}

function requireRole(role: UserRole) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.trackerUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.trackerUser.role !== role) {
      return res.status(403).json({ error: 'Access denied for this role.' });
    }
    next();
  };
}

function formatDurationHm(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function buildEmployeeDashboardPayload(
  db: ReturnType<typeof getDb>,
  user: TrackerUser,
  nowDate: Date = new Date()
) {
  const nowMs = nowDate.getTime();
  const todayPkt = getPktDateString(nowDate);
  const summary = getEmployeeSummaryForDate(db, user, todayPkt, nowMs);

  // Determine active session across dates (in case a shift crossed midnight PKT)
  const anyActive = getActiveSessionForEmployee(db, user.id) || null;
  const displaySession = anyActive || summary.lastSession;

  let currentStatus: 'not_working' | 'working' | 'on_break' | 'stopped' = 'not_working';
  if (anyActive) {
    currentStatus = anyActive.status === 'working' ? 'working' : 'on_break';
  } else if (summary.lastSession && summary.lastSession.status === 'stopped') {
    currentStatus = 'stopped';
  }

  // If the active shift started yesterday PKT, ensure its live segment is included cleanly
  const todayEvents = db.activityEvents
    .filter(
      (e) =>
        e.employeeId === user.id &&
        (e.datePkt === todayPkt || (anyActive && e.sessionId === anyActive.id))
    )
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, 100);

  let currentSessionWorkSeconds = 0;
  let currentSessionBreakSeconds = 0;
  if (displaySession) {
    const sTotals = computeSessionTotals(
      displaySession,
      nowMs,
      db.settings.inactivityTimeoutMinutes
    );
    currentSessionWorkSeconds = sTotals.workSeconds;
    currentSessionBreakSeconds = sTotals.breakSeconds;
  }

  return {
    serverTime: nowDate.toISOString(),
    todayPkt,
    timezone: TRACKER_CONSTANTS.TIMEZONE,
    employee: sanitizeUser(user),
    currentStatus,
    activeSession: anyActive,
    currentSessionWorkSeconds,
    currentSessionBreakSeconds,
    todayWorkSeconds: summary.totalWorkSeconds,
    todayBreakSeconds: summary.totalBreakSeconds,
    todayActivityLog: todayEvents,
    settings: {
      screenshotRetentionDays: db.settings.screenshotRetentionDays,
      inactivityTimeoutMinutes: db.settings.inactivityTimeoutMinutes,
      consentVersion: db.settings.consentVersion,
    },
  };
}

let backgroundTimerStarted = false;

export function startTrackerBackgroundJobs(): void {
  if (backgroundTimerStarted) return;
  backgroundTimerStarted = true;

  // Startup sweep & expired screenshot cleanup
  mutateDb((db) => {
    const now = new Date();
    const closed = sweepStaleSessionsInPlace(db, now);
    const purged = purgeExpiredScreenshotsInPlace(db, now);
    if (closed > 0 || purged > 0) {
      console.log(
        `[Tracker] Startup maintenance: auto-stopped ${closed} stale session(s), purged ${purged} expired screenshot(s).`
      );
    }
  }).catch((err) => console.error('[Tracker] Startup maintenance error:', err));

  // Sweep stale sessions every 60 seconds
  setInterval(() => {
    mutateDb((db) => {
      sweepStaleSessionsInPlace(db, new Date());
    }).catch((err) => console.error('[Tracker] Heartbeat sweep error:', err));
  }, 60_000).unref?.();

  // Auto-delete expired screenshots every hour
  setInterval(() => {
    mutateDb((db) => {
      const purged = purgeExpiredScreenshotsInPlace(db, new Date());
      if (purged > 0) {
        console.log(`[Tracker] Retention job purged ${purged} expired screenshot(s).`);
      }
    }).catch((err) => console.error('[Tracker] Retention cleanup error:', err));
  }, 60 * 60 * 1000).unref?.();
}

export function createTrackerRouter(): express.Router {
  const router = express.Router();

  // Security headers + strict origin-allowlist CORS (never wildcard) for tracker API routes
  const allowedOrigins = new Set<string>([
    'https://www.spatiocoretech.com',
    'https://spatiocoretech.com',
    'https://ais-pre-xarzqmasej2r65da232z4a-592444641243.asia-east1.run.app',
    'https://ais-dev-xarzqmasej2r65da232z4a-592444641243.asia-east1.run.app',
  ]);
  const extraOrigins = (process.env.TRACKER_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  for (const origin of extraOrigins) {
    allowedOrigins.add(origin);
  }

  router.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Pragma', 'no-cache');

    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      if (reqOrigin && allowedOrigins.has(reqOrigin)) {
        return res.status(204).end();
      }
      return res.status(403).end();
    }

    next();
  });

  // Strict JSON parser for non-upload routes
  const standardJson = express.json({ limit: '64kb' });
  const screenshotJson = express.json({ limit: '4mb' });

  // =========================================================================
  // PUBLIC HEALTH & AUTH ROUTES
  // =========================================================================

  router.get('/health', (_req, res) => {
    const db = getDb();
    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      timezone: TRACKER_CONSTANTS.TIMEZONE,
      consentVersion: db.settings.consentVersion,
    });
  });

  router.get('/auth/admin/status', (_req, res) => {
    const envAdmin = getEnvAdminCredentials();
    const adminEmail = getConfiguredAdminEmail();
    const db = getDb();
    const dbAdmin = db.users.find(
      (u) => u.role === 'admin' && u.active && u.email === adminEmail
    );
    const hasPassword = Boolean(envAdmin) || Boolean(dbAdmin?.passwordHash);
    const hasTotp = Boolean(dbAdmin?.totpEnabled && dbAdmin?.totpSecret);

    res.json({
      envConfigured: Boolean(envAdmin),
      adminEmail,
      setupRequired: !hasPassword,
      totpSetupRequired: hasPassword && !hasTotp,
      firebaseEnabled: Boolean(getFirebaseProjectId()),
      serverTime: new Date().toISOString(),
    });
  });

  // Disabled direct setup endpoint — enforce 2-step password + authenticator setup
  router.post('/auth/admin/setup', standardJson, (_req, res) => {
    return res.status(400).json({
      error:
        'Admin setup requires setting a password and verifying Google or Microsoft Authenticator via /auth/admin/setup-init and /auth/admin/setup-confirm.',
    });
  });

  // First-time Admin Setup Step 1: validate password & generate QR secret for Google / Microsoft Authenticator
  router.post('/auth/admin/setup-init', standardJson, async (req, res) => {
    prunePendingAuthMaps();
    const ip = getClientIp(req);
    if (!checkRateLimit(`admin-setup:${ip}`, 12, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many setup attempts. Please wait and try again.' });
    }

    const adminEmail = getConfiguredAdminEmail();
    const envAdmin = getEnvAdminCredentials();
    if (envAdmin) {
      return res.status(403).json({
        error: 'Admin password is managed by server environment variables. Please sign in to pair your authenticator app.',
      });
    }

    const providedEmail = req.body?.email ? normalizeEmail(req.body.email) : adminEmail;
    if (!timingSafeEqualString(providedEmail, adminEmail)) {
      return res.status(400).json({
        error: `Admin setup is restricted exclusively to ${adminEmail}.`,
      });
    }

    const name = sanitizeText(req.body?.name, 80) || 'SpatioCore Admin';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2) {
      return res.status(400).json({ error: 'Please enter a valid admin name (at least 2 characters).' });
    }
    if (
      password.length < TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH ||
      password.length > TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH
    ) {
      return res.status(400).json({
        error: `Password must be between ${TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH} and ${TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH} characters.`,
      });
    }

    const db = getDb();
    const existingAdmin = db.users.find((u) => u.role === 'admin' && u.email === adminEmail);
    if (existingAdmin?.passwordHash && existingAdmin?.totpEnabled) {
      return res.status(409).json({
        error: 'Admin account is already set up with Authenticator 2FA. Please sign in instead.',
      });
    }

    const passwordHash = await hashPassword(password);
    const totpSecret = generateTotpSecret();
    const rawSetupToken = generateOpaqueToken();
    const expiresAtMs = Date.now() + TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS;

    pendingAdminSetups.set(hashToken(rawSetupToken), {
      email: adminEmail,
      name,
      passwordHash,
      totpSecret,
      expiresAtMs,
      mode: 'initial',
    });

    return res.status(200).json({
      setupToken: rawSetupToken,
      adminEmail,
      totpSecret,
      totpSecretFormatted: formatTotpSecretForDisplay(totpSecret),
      otpauthUri: buildOtpAuthUri(adminEmail, totpSecret),
      issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  });

  // First-time Admin Setup Step 2: verify live 6-digit code from Google or Microsoft Authenticator
  router.post('/auth/admin/setup-confirm', standardJson, async (req, res) => {
    prunePendingAuthMaps();
    const ip = getClientIp(req);
    if (!checkRateLimit(`admin-setup-confirm:${ip}`, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many verification attempts. Please wait and try again.' });
    }

    const rawSetupToken = typeof req.body?.setupToken === 'string' ? req.body.setupToken.trim() : '';
    const totpCode = req.body?.totpCode;

    if (!rawSetupToken) {
      return res.status(400).json({ error: 'Setup session token is required. Please restart setup.' });
    }

    const setupKey = hashToken(rawSetupToken);
    const pending = pendingAdminSetups.get(setupKey);
    if (!pending || pending.expiresAtMs <= Date.now()) {
      pendingAdminSetups.delete(setupKey);
      return res.status(400).json({ error: 'Setup session expired. Please restart first-time setup.' });
    }

    if (pending.mode === 're_enroll') {
      return res.status(400).json({ error: 'Invalid setup flow for this token.' });
    }

    const totpCheck = verifyTotpCode(pending.totpSecret, totpCode, null, 1);
    if (!totpCheck.valid || totpCheck.matchedStep === null) {
      return res.status(401).json({
        error: 'Invalid 6-digit authenticator code. Check the code in Google or Microsoft Authenticator and try again.',
      });
    }

    const { plainCodes, hashedCodes } = generateRecoveryCodes();
    const now = new Date();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      let adminUser = db.users.find((u) => u.role === 'admin' && u.email === pending.email);

      if (adminUser && adminUser.totpEnabled && adminUser.totpSecret) {
        return { conflict: true as const };
      }

      if (!adminUser) {
        adminUser = {
          id: crypto.randomUUID(),
          email: pending.email,
          name: pending.name,
          department: 'Administration',
          jobTitle: 'System Administrator',
          role: 'admin',
          passwordHash: pending.passwordHash,
          active: true,
          consentAccepted: true,
          consentAcceptedAt: nowIso,
          consentVersion: db.settings.consentVersion,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastLoginAt: nowIso,
          totpEnabled: true,
          totpSecret: pending.totpSecret,
          totpLastUsedStep: totpCheck.matchedStep,
          recoveryCodeHashes: hashedCodes,
        };
        db.users.push(adminUser);
      } else {
        adminUser.name = pending.name || adminUser.name;
        adminUser.passwordHash = pending.passwordHash;
        adminUser.active = true;
        adminUser.totpEnabled = true;
        adminUser.totpSecret = pending.totpSecret;
        adminUser.totpLastUsedStep = totpCheck.matchedStep;
        adminUser.recoveryCodeHashes = hashedCodes;
        adminUser.updatedAt = nowIso;
        adminUser.lastLoginAt = nowIso;
      }

      db.settings.adminSetupCompleted = true;
      db.settings.updatedAt = nowIso;

      const session = createAuthSession(db, adminUser.id, 'admin', now);
      return {
        conflict: false as const,
        token: session.token,
        expiresAt: session.expiresAt,
        user: sanitizeUser(adminUser),
        recoveryCodes: plainCodes,
        serverTime: nowIso,
      };
    });

    pendingAdminSetups.delete(setupKey);

    if (outcome.conflict) {
      return res.status(409).json({
        error: 'Admin Authenticator 2FA has already been activated. Please sign in normally.',
      });
    }

    return res.status(201).json(outcome);
  });

  // Admin Login Step 1: verify email & password (NEVER grants session token without 2FA verification)
  router.post('/auth/admin/login', standardJson, async (req, res) => {
    prunePendingAuthMaps();
    const adminEmail = getConfiguredAdminEmail();
    const email = normalizeEmail(req.body?.email || adminEmail);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rateKey = `admin-login:${getClientIp(req)}:${email}`;

    if (!checkRateLimit(rateKey, 12, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many login attempts. Please wait 15 minutes.' });
    }

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Valid email and password are required.' });
    }

    if (!timingSafeEqualString(email, adminEmail)) {
      return res.status(401).json({
        error: `Invalid admin credentials. Authorized admin email is ${adminEmail}.`,
      });
    }

    const envAdmin = getEnvAdminCredentials();
    const now = new Date();
    const nowIso = now.toISOString();

    let verifiedAdmin: TrackerUser | null = null;

    if (envAdmin) {
      const passMatch = timingSafeEqualString(password, envAdmin.password);
      if (!passMatch) {
        return res.status(401).json({ error: 'Invalid admin email or password.' });
      }

      const envPasswordHash = await hashPassword(envAdmin.password);
      verifiedAdmin = await mutateDb((db) => {
        let adminUser = db.users.find((u) => u.role === 'admin' && u.email === envAdmin.email);
        if (!adminUser) {
          adminUser = {
            id: crypto.randomUUID(),
            email: envAdmin.email,
            name: 'SpatioCore Admin',
            department: 'Administration',
            jobTitle: 'System Administrator',
            role: 'admin',
            passwordHash: envPasswordHash,
            active: true,
            consentAccepted: true,
            consentAcceptedAt: nowIso,
            consentVersion: db.settings.consentVersion,
            createdAt: nowIso,
            updatedAt: nowIso,
            lastLoginAt: null,
            totpEnabled: false,
            totpSecret: null,
            totpLastUsedStep: null,
            recoveryCodeHashes: [],
          };
          db.users.push(adminUser);
        } else {
          adminUser.active = true;
          adminUser.passwordHash = envPasswordHash;
          adminUser.updatedAt = nowIso;
        }
        return adminUser;
      });
    } else {
      const db = getDb();
      const candidate = db.users.find((u) => u.role === 'admin' && u.email === adminEmail && u.active);
      if (!candidate) {
        return res.status(401).json({ error: 'Invalid admin email or password.' });
      }
      const ok = await verifyPassword(password, candidate.passwordHash);
      if (!ok) {
        return res.status(401).json({ error: 'Invalid admin email or password.' });
      }
      verifiedAdmin = candidate;
    }

    clearRateLimit(rateKey);

    // If Authenticator 2FA has not been paired yet (e.g., password supplied via env var), require pairing now
    if (!verifiedAdmin.totpEnabled || !verifiedAdmin.totpSecret) {
      const totpSecret = generateTotpSecret();
      const rawSetupToken = generateOpaqueToken();
      const expiresAtMs = Date.now() + TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS;

      pendingAdminSetups.set(hashToken(rawSetupToken), {
        email: verifiedAdmin.email,
        name: verifiedAdmin.name,
        passwordHash: verifiedAdmin.passwordHash,
        totpSecret,
        expiresAtMs,
        mode: 'totp_only_env',
        targetAdminId: verifiedAdmin.id,
      });

      return res.json({
        requiresTotpEnrollment: true,
        setupToken: rawSetupToken,
        adminEmail: verifiedAdmin.email,
        totpSecret,
        totpSecretFormatted: formatTotpSecretForDisplay(totpSecret),
        otpauthUri: buildOtpAuthUri(verifiedAdmin.email, totpSecret),
        issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
        expiresAt: new Date(expiresAtMs).toISOString(),
      });
    }

    // Issue single-use 5-minute 2FA challenge token
    const rawChallengeToken = generateOpaqueToken();
    const expiresAtMs = Date.now() + TRACKER_CONSTANTS.TOTP_CHALLENGE_TTL_MS;
    pendingTotpChallenges.set(hashToken(rawChallengeToken), {
      userId: verifiedAdmin.id,
      email: verifiedAdmin.email,
      expiresAtMs,
      attempts: 0,
    });

    return res.json({
      requiresTwoFactor: true,
      challengeToken: rawChallengeToken,
      adminEmail: verifiedAdmin.email,
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  });

  // Admin Login Step 2: verify 6-digit code from Google / Microsoft Authenticator OR single-use recovery code
  router.post('/auth/admin/verify-2fa', standardJson, async (req, res) => {
    prunePendingAuthMaps();
    const ip = getClientIp(req);
    const rateKey = `admin-2fa:${ip}`;
    if (!checkRateLimit(rateKey, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many authenticator attempts. Please wait 15 minutes.' });
    }

    const rawChallengeToken =
      typeof req.body?.challengeToken === 'string' ? req.body.challengeToken.trim() : '';
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const isRecoveryCode = Boolean(req.body?.isRecoveryCode);

    if (!rawChallengeToken || !rawCode) {
      return res.status(400).json({ error: 'Challenge token and verification code are required.' });
    }

    const challengeKey = hashToken(rawChallengeToken);
    const challenge = pendingTotpChallenges.get(challengeKey);
    if (!challenge || challenge.expiresAtMs <= Date.now()) {
      pendingTotpChallenges.delete(challengeKey);
      return res.status(401).json({ error: 'Verification challenge expired. Please sign in with your password again.' });
    }

    if (challenge.attempts >= 5) {
      pendingTotpChallenges.delete(challengeKey);
      return res.status(429).json({ error: 'Too many failed codes. Please start sign-in again.' });
    }

    const now = new Date();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      const adminUser = db.users.find((u) => u.id === challenge.userId && u.role === 'admin' && u.active);
      if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
        return { error: 'Admin authenticator configuration not found.', status: 401 as const };
      }

      if (isRecoveryCode) {
        const candidateHash = hashRecoveryCode(rawCode);
        const hashes = Array.isArray(adminUser.recoveryCodeHashes) ? adminUser.recoveryCodeHashes : [];
        const matchIdx = hashes.findIndex((h) => timingSafeEqualString(h, candidateHash));
        if (matchIdx === -1) {
          return { error: 'Invalid or already used recovery code.', status: 401 as const };
        }
        hashes.splice(matchIdx, 1);
        adminUser.recoveryCodeHashes = hashes;
      } else {
        const check = verifyTotpCode(
          adminUser.totpSecret,
          rawCode,
          adminUser.totpLastUsedStep ?? null,
          1
        );
        if (!check.valid || check.matchedStep === null) {
          return {
            error: 'Invalid or expired 6-digit code. Wait for the next code in Google or Microsoft Authenticator.',
            status: 401 as const,
          };
        }
        adminUser.totpLastUsedStep = check.matchedStep;
      }

      adminUser.lastLoginAt = nowIso;
      adminUser.updatedAt = nowIso;
      const session = createAuthSession(db, adminUser.id, 'admin', now);
      return {
        status: 200 as const,
        token: session.token,
        expiresAt: session.expiresAt,
        user: sanitizeUser(adminUser),
        serverTime: nowIso,
      };
    });

    if ('error' in outcome) {
      challenge.attempts += 1;
      return res.status(outcome.status).json({ error: outcome.error });
    }

    pendingTotpChallenges.delete(challengeKey);
    clearRateLimit(rateKey);
    return res.json(outcome);
  });

  router.post('/auth/employee/login', standardJson, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rateKey = `emp-login:${getClientIp(req)}:${email}`;

    if (!checkRateLimit(rateKey, 15, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many login attempts. Please wait 15 minutes.' });
    }

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Valid email and password are required.' });
    }

    const db = getDb();
    const employee = db.users.find((u) => u.role === 'employee' && u.email === email);
    if (!employee) {
      return res.status(401).json({ error: 'Invalid employee email or password.' });
    }

    if (!employee.active) {
      return res.status(403).json({
        error: 'This employee account has been deactivated. Contact your administrator.',
      });
    }

    const ok = await verifyPassword(password, employee.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: 'Invalid employee email or password.' });
    }

    const now = new Date();
    const result = await mutateDb((mutableDb) => {
      sweepStaleSessionsInPlace(mutableDb, now);
      const target = mutableDb.users.find((u) => u.id === employee.id)!;
      target.lastLoginAt = now.toISOString();
      const session = createAuthSession(mutableDb, target.id, 'employee', now);
      return {
        token: session.token,
        expiresAt: session.expiresAt,
        dashboard: buildEmployeeDashboardPayload(mutableDb, target, now),
      };
    });

    clearRateLimit(rateKey);
    return res.json(result);
  });

  // Firebase Google Sign-In for Admin (verifies RS256 ID token + email_verified; enforces 2FA if enabled)
  router.post('/auth/admin/firebase', standardJson, async (req, res) => {
    prunePendingAuthMaps();
    const rateKey = `admin-fb-login:${getClientIp(req)}`;
    if (!checkRateLimit(rateKey, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes.' });
    }

    const projectId = getFirebaseProjectId();
    if (!projectId) {
      return res.status(503).json({ error: 'Firebase authentication is not configured on this server.' });
    }

    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      return res.status(400).json({ error: 'Firebase ID token is required.' });
    }

    let identity;
    try {
      identity = await verifyFirebaseIdToken(idToken, projectId);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Firebase authentication failed.',
      });
    }

    if (!identity.emailVerified) {
      return res.status(403).json({ error: 'Your Google email address must be verified to sign in.' });
    }

    const authorizedAdmins = getAuthorizedFirebaseAdminEmails();
    if (!authorizedAdmins.has(identity.email)) {
      return res.status(403).json({
        error: `Google account ${identity.email} is not authorized for Tracker Admin access.`,
      });
    }

    const now = new Date();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      let adminUser = db.users.find((u) => u.role === 'admin' && u.email === identity.email);
      if (!adminUser) {
        adminUser = {
          id: crypto.randomUUID(),
          email: identity.email,
          name: identity.name || 'SpatioCore Admin',
          department: 'Administration',
          jobTitle: 'System Administrator',
          role: 'admin',
          passwordHash: '',
          active: true,
          consentAccepted: true,
          consentAcceptedAt: nowIso,
          consentVersion: db.settings.consentVersion,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastLoginAt: nowIso,
          totpEnabled: false,
          totpSecret: null,
          totpLastUsedStep: null,
          recoveryCodeHashes: [],
        };
        db.users.push(adminUser);
      } else if (!adminUser.active) {
        return { error: 'This admin account has been deactivated.', status: 403 as const };
      } else {
        adminUser.lastLoginAt = nowIso;
        adminUser.updatedAt = nowIso;
      }

      // If this admin account already has Authenticator 2FA enabled, never bypass it
      if (adminUser.totpEnabled && adminUser.totpSecret) {
        const rawChallengeToken = generateOpaqueToken();
        const expiresAtMs = Date.now() + TRACKER_CONSTANTS.TOTP_CHALLENGE_TTL_MS;
        pendingTotpChallenges.set(hashToken(rawChallengeToken), {
          userId: adminUser.id,
          email: adminUser.email,
          expiresAtMs,
          attempts: 0,
        });
        return {
          status: 200 as const,
          requiresTwoFactor: true,
          challengeToken: rawChallengeToken,
          adminEmail: adminUser.email,
          expiresAt: new Date(expiresAtMs).toISOString(),
        };
      }

      const session = createAuthSession(db, adminUser.id, 'admin', now);
      return {
        status: 200 as const,
        token: session.token,
        expiresAt: session.expiresAt,
        user: sanitizeUser(adminUser),
        serverTime: nowIso,
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }

    clearRateLimit(rateKey);
    return res.json(outcome);
  });

  // Firebase Google Sign-In for Employees (strictly matches existing admin-created active accounts)
  router.post('/auth/employee/firebase', standardJson, async (req, res) => {
    const rateKey = `emp-fb-login:${getClientIp(req)}`;
    if (!checkRateLimit(rateKey, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes.' });
    }

    const projectId = getFirebaseProjectId();
    if (!projectId) {
      return res.status(503).json({ error: 'Firebase authentication is not configured on this server.' });
    }

    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      return res.status(400).json({ error: 'Firebase ID token is required.' });
    }

    let identity;
    try {
      identity = await verifyFirebaseIdToken(idToken, projectId);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Firebase authentication failed.',
      });
    }

    if (!identity.emailVerified) {
      return res.status(403).json({ error: 'Your Google email address must be verified to sign in.' });
    }

    const now = new Date();
    const outcome = await mutateDb((mutableDb) => {
      const employee = mutableDb.users.find(
        (u) => u.role === 'employee' && u.email === identity.email
      );
      if (!employee) {
        return {
          error: `No employee account found for ${identity.email}. Ask your administrator to create your account first.`,
          status: 403 as const,
        };
      }
      if (!employee.active) {
        return {
          error: 'This employee account has been deactivated. Contact your administrator.',
          status: 403 as const,
        };
      }
      sweepStaleSessionsInPlace(mutableDb, now);
      employee.lastLoginAt = now.toISOString();
      const session = createAuthSession(mutableDb, employee.id, 'employee', now);
      return {
        status: 200 as const,
        token: session.token,
        expiresAt: session.expiresAt,
        dashboard: buildEmployeeDashboardPayload(mutableDb, employee, now),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }

    clearRateLimit(rateKey);
    return res.json(outcome);
  });

  router.post('/auth/logout', standardJson, async (req: AuthenticatedRequest, res) => {
    const rawToken = extractBearerToken(req);
    if (rawToken) {
      const tokenHash = hashToken(rawToken);
      await mutateDb((db) => {
        db.authSessions = db.authSessions.filter((s) => s.tokenHash !== tokenHash);
      });
    }
    return res.json({ ok: true });
  });

  // =========================================================================
  // EMPLOYEE ROUTES (STRICTLY ROLE === 'employee')
  // =========================================================================

  router.get('/employee/me', requireAuth, requireRole('employee'), async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      return buildEmployeeDashboardPayload(db, user, now);
    });
    return res.json(payload);
  });

  router.post('/employee/consent', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    if (req.body?.accepted !== true) {
      return res.status(400).json({ error: 'Explicit consent confirmation is required.' });
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const payload = await mutateDb((db) => {
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      user.consentAccepted = true;
      user.consentAcceptedAt = nowIso;
      user.consentVersion = db.settings.consentVersion;
      user.updatedAt = nowIso;

      db.activityEvents.push({
        id: crypto.randomUUID(),
        sessionId: 'consent',
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: 'consent_accepted',
        timestamp: nowIso,
        note: `Accepted screenshot & privacy notice (${db.settings.consentVersion}).`,
        screenshotId: null,
        gapSeconds: null,
      });

      return buildEmployeeDashboardPayload(db, user, now);
    });

    return res.json(payload);
  });

  router.post('/employee/work/start', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const todayPkt = getPktDateString(now);

    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;

      if (!user.consentAccepted || user.consentVersion !== db.settings.consentVersion) {
        return { error: 'Please review and accept the screenshot privacy notice before starting work.', status: 403 as const };
      }

      if (req.body?.displaySurface !== 'monitor') {
        return {
          error: 'Entire screen sharing is required before starting work. Single tab or window shares are not allowed.',
          status: 400 as const,
        };
      }

      const active = getActiveSessionForEmployee(db, user.id);
      if (active) {
        return {
          error: 'You already have an active work session. Please resume or stop it first.',
          status: 409 as const,
        };
      }

      const session: WorkSession = {
        id: crypto.randomUUID(),
        employeeId: user.id,
        datePkt: todayPkt,
        status: 'working',
        startedAt: nowIso,
        stoppedAt: null,
        lastHeartbeatAt: nowIso,
        currentSegmentStartAt: nowIso,
        totalWorkSeconds: 0,
        totalBreakSeconds: 0,
        stopReason: null,
        sharingActive: true,
        sharingGapStartedAt: null,
        sharingGapCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      db.workSessions.push(session);

      const event: ActivityEvent = {
        id: crypto.randomUUID(),
        sessionId: session.id,
        employeeId: user.id,
        datePkt: todayPkt,
        type: 'start_work',
        timestamp: nowIso,
        note: 'Started work with full-screen sharing active.',
        screenshotId: null,
        gapSeconds: null,
      };
      db.activityEvents.push(event);

      return {
        status: 201 as const,
        event,
        session,
        dashboard: buildEmployeeDashboardPayload(db, user, now),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.status(201).json(outcome);
  });

  router.post('/employee/work/break', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      const active = getActiveSessionForEmployee(db, user.id);

      if (!active || active.status !== 'working') {
        return { error: 'You can only take a break while actively working.', status: 409 as const };
      }

      if (active.currentSegmentStartAt) {
        const segStart = Date.parse(active.currentSegmentStartAt);
        if (!Number.isNaN(segStart) && nowMs > segStart) {
          active.totalWorkSeconds += Math.floor((nowMs - segStart) / 1000);
        }
      }

      active.status = 'on_break';
      active.currentSegmentStartAt = nowIso;
      active.lastHeartbeatAt = nowIso;
      active.updatedAt = nowIso;

      const event: ActivityEvent = {
        id: crypto.randomUUID(),
        sessionId: active.id,
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: 'break_start',
        timestamp: nowIso,
        note: 'Started break (no screenshots captured during break).',
        screenshotId: null,
        gapSeconds: null,
      };
      db.activityEvents.push(event);

      return {
        status: 200 as const,
        event,
        session: active,
        dashboard: buildEmployeeDashboardPayload(db, user, now),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.post('/employee/work/resume', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      const active = getActiveSessionForEmployee(db, user.id);

      if (!active || active.status !== 'on_break') {
        return { error: 'You can only resume work while currently on a break.', status: 409 as const };
      }

      if (active.currentSegmentStartAt) {
        const segStart = Date.parse(active.currentSegmentStartAt);
        if (!Number.isNaN(segStart) && nowMs > segStart) {
          active.totalBreakSeconds += Math.floor((nowMs - segStart) / 1000);
        }
      }

      const sharingActive = req.body?.sharingActive === true;
      active.status = 'working';
      active.currentSegmentStartAt = nowIso;
      active.lastHeartbeatAt = nowIso;
      active.sharingActive = sharingActive;
      active.updatedAt = nowIso;

      const event: ActivityEvent = {
        id: crypto.randomUUID(),
        sessionId: active.id,
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: 'resume_work',
        timestamp: nowIso,
        note: sharingActive
          ? 'Resumed work with full-screen sharing active.'
          : 'Resumed work (screen sharing pending re-share).',
        screenshotId: null,
        gapSeconds: null,
      };
      db.activityEvents.push(event);

      if (!sharingActive && !active.sharingGapStartedAt) {
        active.sharingGapStartedAt = nowIso;
        active.sharingGapCount += 1;
        db.activityEvents.push({
          id: crypto.randomUUID(),
          sessionId: active.id,
          employeeId: user.id,
          datePkt: getPktDateString(now),
          type: 'sharing_gap_start',
          timestamp: nowIso,
          note: 'Screen sharing not active on resume.',
          screenshotId: null,
          gapSeconds: null,
        });
      }

      return {
        status: 200 as const,
        event,
        session: active,
        dashboard: buildEmployeeDashboardPayload(db, user, now),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.post('/employee/work/stop', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      const active = getActiveSessionForEmployee(db, user.id);

      if (!active) {
        return { error: 'There is no active work session to stop.', status: 409 as const };
      }

      if (active.currentSegmentStartAt) {
        const segStart = Date.parse(active.currentSegmentStartAt);
        if (!Number.isNaN(segStart) && nowMs > segStart) {
          const delta = Math.floor((nowMs - segStart) / 1000);
          if (active.status === 'working') active.totalWorkSeconds += delta;
          else if (active.status === 'on_break') active.totalBreakSeconds += delta;
        }
      }

      if (active.sharingGapStartedAt) {
        const gapStart = Date.parse(active.sharingGapStartedAt);
        const gapSec = !Number.isNaN(gapStart) ? Math.max(0, Math.floor((nowMs - gapStart) / 1000)) : 0;
        db.activityEvents.push({
          id: crypto.randomUUID(),
          sessionId: active.id,
          employeeId: user.id,
          datePkt: getPktDateString(now),
          type: 'sharing_gap_end',
          timestamp: nowIso,
          note: `Sharing gap ended when work stopped (${gapSec}s).`,
          screenshotId: null,
          gapSeconds: gapSec,
        });
        active.sharingGapStartedAt = null;
      }

      active.status = 'stopped';
      active.stoppedAt = nowIso;
      active.currentSegmentStartAt = null;
      active.lastHeartbeatAt = nowIso;
      active.sharingActive = false;
      active.stopReason = 'manual';
      active.updatedAt = nowIso;

      const event: ActivityEvent = {
        id: crypto.randomUUID(),
        sessionId: active.id,
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: 'stop_work',
        timestamp: nowIso,
        note: 'Stopped work and ended screen sharing.',
        screenshotId: null,
        gapSeconds: null,
      };
      db.activityEvents.push(event);

      return {
        status: 200 as const,
        event,
        session: active,
        dashboard: buildEmployeeDashboardPayload(db, user, now),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.post('/employee/heartbeat', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const sharingActive = Boolean(req.body?.sharingActive);

    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      const active = getActiveSessionForEmployee(db, user.id);

      if (active) {
        active.lastHeartbeatAt = nowIso;
        active.sharingActive = sharingActive;
        active.updatedAt = nowIso;
      }

      return {
        ok: true,
        serverTime: nowIso,
        autoStopped: !active && Boolean(req.body?.expectedSessionId),
        dashboard: buildEmployeeDashboardPayload(db, user, now),
      };
    });

    return res.json(payload);
  });

  router.post('/employee/sharing-gap', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const action = req.body?.action;
    const reason = sanitizeText(req.body?.reason, 200);
    if (action !== 'start' && action !== 'end') {
      return res.status(400).json({ error: 'Invalid sharing gap action.' });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser!.id)!;
      const active = getActiveSessionForEmployee(db, user.id);
      if (!active) {
        return { ok: false, dashboard: buildEmployeeDashboardPayload(db, user, now) };
      }

      if (action === 'start') {
        active.sharingActive = false;
        active.lastHeartbeatAt = nowIso;
        active.updatedAt = nowIso;
        if (!active.sharingGapStartedAt) {
          active.sharingGapStartedAt = nowIso;
          active.sharingGapCount += 1;
          db.activityEvents.push({
            id: crypto.randomUUID(),
            sessionId: active.id,
            employeeId: user.id,
            datePkt: getPktDateString(now),
            type: 'sharing_gap_start',
            timestamp: nowIso,
            note: reason || 'Screen sharing was cancelled or ended unexpectedly.',
            screenshotId: null,
            gapSeconds: null,
          });
        }
      } else {
        active.sharingActive = true;
        active.lastHeartbeatAt = nowIso;
        active.updatedAt = nowIso;
        if (active.sharingGapStartedAt) {
          const gapStartMs = Date.parse(active.sharingGapStartedAt);
          const gapSeconds = !Number.isNaN(gapStartMs)
            ? Math.max(0, Math.floor((nowMs - gapStartMs) / 1000))
            : 0;
          active.sharingGapStartedAt = null;
          db.activityEvents.push({
            id: crypto.randomUUID(),
            sessionId: active.id,
            employeeId: user.id,
            datePkt: getPktDateString(now),
            type: 'sharing_gap_end',
            timestamp: nowIso,
            note: reason || `Full-screen sharing restored after ${gapSeconds}s gap.`,
            screenshotId: null,
            gapSeconds,
          });
        }
      }

      return { ok: true, dashboard: buildEmployeeDashboardPayload(db, user, now) };
    });

    return res.json(payload);
  });

  router.post('/employee/disconnect', requireAuth, requireRole('employee'), standardJson, async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowIso = now.toISOString();

    await mutateDb((db) => {
      const active = getActiveSessionForEmployee(db, req.trackerUser!.id);
      if (active) {
        active.lastHeartbeatAt = nowIso;
        active.sharingActive = false;
        active.updatedAt = nowIso;
        if (!active.sharingGapStartedAt && active.status === 'working') {
          active.sharingGapStartedAt = nowIso;
          active.sharingGapCount += 1;
        }
        db.activityEvents.push({
          id: crypto.randomUUID(),
          sessionId: active.id,
          employeeId: req.trackerUser!.id,
          datePkt: getPktDateString(now),
          type: 'browser_disconnect',
          timestamp: nowIso,
          note: 'Browser tab closed or page refreshed while shift was active.',
          screenshotId: null,
          gapSeconds: null,
        });
      }
    });

    return res.json({ ok: true });
  });

  // Upload compressed screenshot strictly to private storage (never exposed publicly)
  router.post('/employee/screenshots', requireAuth, requireRole('employee'), screenshotJson, async (req: AuthenticatedRequest, res) => {
    const { sessionId, eventId, eventType, imageBase64, width, height } = req.body || {};

    if (!isValidId(sessionId)) {
      return res.status(400).json({ error: 'Valid sessionId is required.' });
    }
    if (typeof eventType !== 'string' || !ALLOWED_SCREENSHOT_EVENTS.has(eventType)) {
      return res.status(400).json({
        error: 'Screenshots are only allowed for start_work, break_start, resume_work, or stop_work.',
      });
    }
    if (typeof imageBase64 !== 'string' || imageBase64.length < 32) {
      return res.status(400).json({ error: 'Invalid screenshot image payload.' });
    }

    // Strip optional data URL prefix safely
    const rawBase64 = imageBase64.replace(/^data:image\/(webp|jpeg|jpg);base64,/, '');
    let imgBuffer: Buffer;
    try {
      imgBuffer = Buffer.from(rawBase64, 'base64');
    } catch {
      return res.status(400).json({ error: 'Could not decode screenshot image.' });
    }

    if (imgBuffer.length === 0 || imgBuffer.length > TRACKER_CONSTANTS.MAX_SCREENSHOT_BYTES) {
      return res.status(413).json({ error: 'Compressed screenshot exceeds the 2.5 MB limit.' });
    }

    const detectedMime = detectImageMimeFromBytes(imgBuffer);
    if (!detectedMime) {
      return res.status(400).json({ error: 'Only valid WebP or JPEG screenshots are accepted.' });
    }

    const safeWidth = Number.isFinite(Number(width)) ? Math.max(0, Math.min(8000, Math.floor(Number(width)))) : 0;
    const safeHeight = Number.isFinite(Number(height)) ? Math.max(0, Math.min(8000, Math.floor(Number(height)))) : 0;
    const now = new Date();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      const session = db.workSessions.find(
        (s) => s.id === sessionId && s.employeeId === req.trackerUser!.id
      );
      if (!session) {
        return { error: 'Session not found for this employee.', status: 404 as const };
      }

      let matchedEvent: ActivityEvent | undefined;
      if (isValidId(eventId)) {
        matchedEvent = db.activityEvents.find(
          (e) =>
            e.id === eventId &&
            e.sessionId === session.id &&
            e.employeeId === req.trackerUser!.id &&
            e.type === eventType
        );
        if (!matchedEvent) {
          return { error: 'Matching activity event not found for screenshot.', status: 404 as const };
        }
        // Idempotent retry handling
        if (matchedEvent.screenshotId) {
          return {
            status: 200 as const,
            screenshotId: matchedEvent.screenshotId,
            duplicate: true,
          };
        }
      }

      const id = crypto.randomUUID();
      const ext = detectedMime === 'image/webp' ? 'webp' : 'jpg';
      const storageKey = `${id}.${ext}`;
      writePrivateScreenshotFile(storageKey, imgBuffer);

      const expiresAt = new Date(
        now.getTime() + db.settings.screenshotRetentionDays * 24 * 60 * 60 * 1000
      ).toISOString();

      const record: ScreenshotRecord = {
        id,
        employeeId: req.trackerUser!.id,
        sessionId: session.id,
        eventId: matchedEvent ? matchedEvent.id : null,
        eventType: eventType as ScreenshotEventType,
        datePkt: matchedEvent ? matchedEvent.datePkt : getPktDateString(now),
        capturedAt: nowIso,
        storageKey,
        mimeType: detectedMime,
        sizeBytes: imgBuffer.length,
        width: safeWidth,
        height: safeHeight,
        expiresAt,
        deleted: false,
        deletedAt: null,
      };
      db.screenshots.push(record);

      if (matchedEvent) {
        matchedEvent.screenshotId = id;
      }

      return { status: 201 as const, screenshotId: id, duplicate: false };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.status(outcome.status).json(outcome);
  });

  // =========================================================================
  // ADMIN ROUTES (STRICTLY ROLE === 'admin')
  // =========================================================================

  router.get('/admin/overview', requireAuth, requireRole('admin'), async (_req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowMs = now.getTime();
    const todayPkt = getPktDateString(now);

    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      purgeExpiredScreenshotsInPlace(db, now);

      const employees = db.users
        .filter((u) => u.role === 'employee')
        .sort((a, b) => a.name.localeCompare(b.name));

      let workingCount = 0;
      let onBreakCount = 0;
      let offlineCount = 0;

      const employeeStatuses = employees.map((emp) => {
        const summary = getEmployeeSummaryForDate(db, emp, todayPkt, nowMs);
        const anyActive = getActiveSessionForEmployee(db, emp.id) || null;
        let liveStatus: 'working' | 'on_break' | 'offline' = 'offline';
        if (anyActive && emp.active) {
          if (anyActive.status === 'working') {
            liveStatus = 'working';
            workingCount++;
          } else if (anyActive.status === 'on_break') {
            liveStatus = 'on_break';
            onBreakCount++;
          }
        } else {
          offlineCount++;
        }

        const todayScreenshotsCount = db.screenshots.filter(
          (s) => s.employeeId === emp.id && s.datePkt === todayPkt && !s.deleted
        ).length;

        return {
          employee: sanitizeUser(emp),
          liveStatus,
          todayWorkSeconds: summary.totalWorkSeconds,
          todayBreakSeconds: summary.totalBreakSeconds,
          sharingActive: anyActive ? anyActive.sharingActive : false,
          sharingGapCount: summary.sharingGapCount,
          lastHeartbeatAt: anyActive
            ? anyActive.lastHeartbeatAt
            : summary.lastSession?.lastHeartbeatAt || null,
          activeStartedAt: anyActive?.startedAt || null,
          lastStoppedAt: !anyActive ? summary.lastSession?.stoppedAt || null : null,
          todayScreenshotsCount,
        };
      });

      const activeScreenshotsStored = db.screenshots.filter((s) => !s.deleted).length;
      const totalStorageBytes = db.screenshots
        .filter((s) => !s.deleted)
        .reduce((sum, s) => sum + s.sizeBytes, 0);

      return {
        serverTime: now.toISOString(),
        todayPkt,
        timezone: TRACKER_CONSTANTS.TIMEZONE,
        kpis: {
          totalEmployees: employees.length,
          activeAccounts: employees.filter((e) => e.active).length,
          working: workingCount,
          onBreak: onBreakCount,
          offline: offlineCount,
          activeScreenshotsStored,
          totalStorageBytes,
        },
        employees: employeeStatuses,
        settings: db.settings,
      };
    });

    return res.json(payload);
  });

  router.get('/admin/employees', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res) => {
    const db = getDb();
    const list = db.users
      .filter((u) => u.role === 'employee')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(sanitizeUser);
    return res.json({ employees: list });
  });

  router.post('/admin/employees', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    const name = sanitizeText(req.body?.name, 80);
    const email = normalizeEmail(req.body?.email);
    const department = sanitizeText(req.body?.department, 80) || 'Operations';
    const jobTitle = sanitizeText(req.body?.jobTitle, 80) || 'Team Member';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2) {
      return res.status(400).json({ error: 'Employee name must be at least 2 characters.' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }
    if (
      password.length < TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH ||
      password.length > TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH
    ) {
      return res.status(400).json({
        error: `Password must be between ${TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH} and ${TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH} characters.`,
      });
    }

    const passwordHash = await hashPassword(password);
    const nowIso = new Date().toISOString();

    const outcome = await mutateDb((db) => {
      if (db.users.some((u) => u.email === email)) {
        return { error: 'An account with this email already exists.', status: 409 as const };
      }

      const employee: TrackerUser = {
        id: crypto.randomUUID(),
        email,
        name,
        department,
        jobTitle,
        role: 'employee',
        passwordHash,
        active: true,
        consentAccepted: false,
        consentAcceptedAt: null,
        consentVersion: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastLoginAt: null,
      };
      db.users.push(employee);
      return { status: 201 as const, employee: sanitizeUser(employee) };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.status(201).json(outcome);
  });

  router.patch('/admin/employees/:id', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: 'Invalid employee ID.' });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const outcome = await mutateDb((db) => {
      const emp = db.users.find((u) => u.id === id && u.role === 'employee');
      if (!emp) {
        return { error: 'Employee not found.', status: 404 as const };
      }

      if (typeof req.body?.name === 'string') {
        const cleanName = sanitizeText(req.body.name, 80);
        if (cleanName.length < 2) {
          return { error: 'Employee name must be at least 2 characters.', status: 400 as const };
        }
        emp.name = cleanName;
      }

      if (typeof req.body?.email === 'string') {
        const cleanEmail = normalizeEmail(req.body.email);
        if (!isValidEmail(cleanEmail)) {
          return { error: 'Invalid email address.', status: 400 as const };
        }
        if (db.users.some((u) => u.id !== emp.id && u.email === cleanEmail)) {
          return { error: 'Another account already uses this email.', status: 409 as const };
        }
        emp.email = cleanEmail;
      }

      if (typeof req.body?.department === 'string') {
        emp.department = sanitizeText(req.body.department, 80) || 'Operations';
      }

      if (typeof req.body?.jobTitle === 'string') {
        emp.jobTitle = sanitizeText(req.body.jobTitle, 80) || 'Team Member';
      }

      if (typeof req.body?.active === 'boolean') {
        const wasActive = emp.active;
        emp.active = req.body.active;

        if (wasActive && !emp.active) {
          // Revoke all active tokens immediately
          db.authSessions = db.authSessions.filter((s) => s.userId !== emp.id);
          // Gracefully close any active work session
          const activeSession = getActiveSessionForEmployee(db, emp.id);
          if (activeSession) {
            if (activeSession.currentSegmentStartAt) {
              const segStart = Date.parse(activeSession.currentSegmentStartAt);
              if (!Number.isNaN(segStart) && nowMs > segStart) {
                const delta = Math.floor((nowMs - segStart) / 1000);
                if (activeSession.status === 'working') activeSession.totalWorkSeconds += delta;
                else if (activeSession.status === 'on_break') activeSession.totalBreakSeconds += delta;
              }
            }
            activeSession.status = 'stopped';
            activeSession.stoppedAt = nowIso;
            activeSession.currentSegmentStartAt = null;
            activeSession.sharingActive = false;
            activeSession.stopReason = 'admin_deactivated';
            activeSession.updatedAt = nowIso;
            db.activityEvents.push({
              id: crypto.randomUUID(),
              sessionId: activeSession.id,
              employeeId: emp.id,
              datePkt: getPktDateString(now),
              type: 'stop_work',
              timestamp: nowIso,
              note: 'Session stopped because administrator deactivated this account.',
              screenshotId: null,
              gapSeconds: null,
            });
          }
        }
      }

      emp.updatedAt = nowIso;
      return { status: 200 as const, employee: sanitizeUser(emp) };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.post('/admin/employees/:id/reset-password', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: 'Invalid employee ID.' });
    }

    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (
      newPassword.length < TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH ||
      newPassword.length > TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH
    ) {
      return res.status(400).json({
        error: `New password must be between ${TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH} and ${TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH} characters.`,
      });
    }

    const passwordHash = await hashPassword(newPassword);
    const nowIso = new Date().toISOString();

    const outcome = await mutateDb((db) => {
      const emp = db.users.find((u) => u.id === id && u.role === 'employee');
      if (!emp) {
        return { error: 'Employee not found.', status: 404 as const };
      }
      emp.passwordHash = passwordHash;
      emp.updatedAt = nowIso;
      // Force re-login with new password
      db.authSessions = db.authSessions.filter((s) => s.userId !== emp.id);
      return { status: 200 as const, ok: true };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.get('/admin/reports', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowMs = now.getTime();
    const todayPkt = getPktDateString(now);

    const employeeIdFilter = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : '';
    const dateFilter = isValidDatePkt(req.query.date) ? req.query.date : '';
    const startDate = isValidDatePkt(req.query.startDate) ? req.query.startDate : dateFilter || todayPkt;
    const endDate = isValidDatePkt(req.query.endDate) ? req.query.endDate : dateFilter || todayPkt;

    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);

      const userMap = new Map(db.users.map((u) => [u.id, sanitizeUser(u)]));

      const sessions = db.workSessions
        .filter((s) => {
          if (employeeIdFilter && employeeIdFilter !== 'all' && s.employeeId !== employeeIdFilter) return false;
          if (s.datePkt < startDate || s.datePkt > endDate) return false;
          return true;
        })
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
        .map((s) => {
          const totals = computeSessionTotals(s, nowMs, db.settings.inactivityTimeoutMinutes);
          const events = db.activityEvents
            .filter((e) => e.sessionId === s.id)
            .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
          const screenshots = db.screenshots
            .filter((sh) => sh.sessionId === s.id)
            .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt))
            .map((sh) => ({
              id: sh.id,
              employeeId: sh.employeeId,
              sessionId: sh.sessionId,
              eventId: sh.eventId,
              eventType: sh.eventType,
              datePkt: sh.datePkt,
              capturedAt: sh.capturedAt,
              mimeType: sh.mimeType,
              sizeBytes: sh.sizeBytes,
              width: sh.width,
              height: sh.height,
              expiresAt: sh.expiresAt,
              deleted: sh.deleted,
              deletedAt: sh.deletedAt,
            }));

          return {
            ...s,
            employeeName: userMap.get(s.employeeId)?.name || 'Unknown',
            employeeEmail: userMap.get(s.employeeId)?.email || '',
            department: userMap.get(s.employeeId)?.department || '',
            computedWorkSeconds: totals.workSeconds,
            computedBreakSeconds: totals.breakSeconds,
            events,
            screenshots,
          };
        });

      const totalWorkSeconds = sessions.reduce((acc, s) => acc + s.computedWorkSeconds, 0);
      const totalBreakSeconds = sessions.reduce((acc, s) => acc + s.computedBreakSeconds, 0);

      return {
        serverTime: now.toISOString(),
        timezone: TRACKER_CONSTANTS.TIMEZONE,
        startDate,
        endDate,
        totalWorkSeconds,
        totalBreakSeconds,
        sessions,
      };
    });

    return res.json(payload);
  });

  router.get('/admin/reports/csv', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const now = new Date();
    const nowMs = now.getTime();
    const todayPkt = getPktDateString(now);

    const employeeIdFilter = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : '';
    const dateFilter = isValidDatePkt(req.query.date) ? req.query.date : '';
    const startDate = isValidDatePkt(req.query.startDate) ? req.query.startDate : dateFilter || todayPkt;
    const endDate = isValidDatePkt(req.query.endDate) ? req.query.endDate : dateFilter || todayPkt;

    const csv = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const userMap = new Map(db.users.map((u) => [u.id, u]));

      const sessions = db.workSessions
        .filter((s) => {
          if (employeeIdFilter && employeeIdFilter !== 'all' && s.employeeId !== employeeIdFilter) return false;
          if (s.datePkt < startDate || s.datePkt > endDate) return false;
          return true;
        })
        .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

      const headers = [
        'Date (PKT)',
        'Employee Name',
        'Email',
        'Department',
        'Status',
        'Start Time (PKT)',
        'Stop Time (PKT)',
        'Total Work (HH:MM:SS)',
        'Total Work (Hours)',
        'Total Break (HH:MM:SS)',
        'Total Break (Hours)',
        'Sharing Gaps',
        'Stop Reason',
        'Screenshots Captured',
      ];

      const rows = sessions.map((s) => {
        const user = userMap.get(s.employeeId);
        const totals = computeSessionTotals(s, nowMs, db.settings.inactivityTimeoutMinutes);
        const shotCount = db.screenshots.filter((sh) => sh.sessionId === s.id).length;
        return [
          s.datePkt,
          user?.name || 'Unknown',
          user?.email || '',
          user?.department || '',
          s.status,
          formatPktTime(s.startedAt),
          formatPktTime(s.stoppedAt),
          formatDurationHm(totals.workSeconds),
          (totals.workSeconds / 3600).toFixed(2),
          formatDurationHm(totals.breakSeconds),
          (totals.breakSeconds / 3600).toFixed(2),
          s.sharingGapCount || 0,
          s.stopReason || 'active',
          shotCount,
        ]
          .map(escapeCsvCell)
          .join(',');
      });

      return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
    });

    const filename = `spatiocore-attendance-${startDate}_to_${endDate}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  });

  // Private screenshot streaming — STRICTLY admin-only, NEVER public URLs
  router.get('/admin/screenshots/:id/image', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: 'Invalid screenshot ID.' });
    }

    const db = getDb();
    const record = db.screenshots.find((s) => s.id === id);
    if (!record || record.deleted) {
      return res.status(404).json({ error: 'Screenshot not found or has been auto-deleted.' });
    }

    const filePath = resolvePrivateScreenshotPath(record.storageKey);
    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Screenshot file is no longer available in storage.' });
    }

    res.setHeader('Content-Type', record.mimeType);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(filePath);
  });

  router.delete('/admin/screenshots/:id', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: 'Invalid screenshot ID.' });
    }

    const ok = await mutateDb((db) => {
      const record = db.screenshots.find((s) => s.id === id);
      if (!record) return false;
      deletePrivateScreenshotFile(record.storageKey);
      record.deleted = true;
      record.deletedAt = new Date().toISOString();
      return true;
    });

    if (!ok) {
      return res.status(404).json({ error: 'Screenshot not found.' });
    }
    return res.json({ ok: true });
  });

  router.get('/admin/settings', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res) => {
    const db = getDb();
    return res.json({ settings: db.settings });
  });

  router.patch('/admin/settings', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    const rawDays = req.body?.screenshotRetentionDays;
    const rawTimeout = req.body?.inactivityTimeoutMinutes;

    const outcome = await mutateDb((db) => {
      if (rawDays !== undefined) {
        const parsedDays = Number(rawDays);
        if (
          !Number.isInteger(parsedDays) ||
          parsedDays < TRACKER_CONSTANTS.MIN_RETENTION_DAYS ||
          parsedDays > TRACKER_CONSTANTS.MAX_RETENTION_DAYS
        ) {
          return {
            error: `Screenshot retention must be an integer between ${TRACKER_CONSTANTS.MIN_RETENTION_DAYS} and ${TRACKER_CONSTANTS.MAX_RETENTION_DAYS} days.`,
            status: 400 as const,
          };
        }
        db.settings.screenshotRetentionDays = parsedDays;
      }

      if (rawTimeout !== undefined) {
        const parsedTimeout = Number(rawTimeout);
        if (
          !Number.isInteger(parsedTimeout) ||
          parsedTimeout < TRACKER_CONSTANTS.MIN_INACTIVITY_TIMEOUT_MINUTES ||
          parsedTimeout > TRACKER_CONSTANTS.MAX_INACTIVITY_TIMEOUT_MINUTES
        ) {
          return {
            error: `Inactivity auto-stop timeout must be an integer between ${TRACKER_CONSTANTS.MIN_INACTIVITY_TIMEOUT_MINUTES} and ${TRACKER_CONSTANTS.MAX_INACTIVITY_TIMEOUT_MINUTES} minutes.`,
            status: 400 as const,
          };
        }
        db.settings.inactivityTimeoutMinutes = parsedTimeout;
      }

      db.settings.updatedAt = new Date().toISOString();
      recalculateScreenshotExpiriesInPlace(db);
      const purgedCount = purgeExpiredScreenshotsInPlace(db, new Date());

      return {
        status: 200 as const,
        settings: db.settings,
        purgedCount,
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.post('/admin/screenshots/cleanup', requireAuth, requireRole('admin'), async (_req: AuthenticatedRequest, res) => {
    const result = await mutateDb((db) => {
      const purgedCount = purgeExpiredScreenshotsInPlace(db, new Date());
      return { purgedCount, settings: db.settings };
    });
    return res.json(result);
  });

  // Admin 2FA Security Management (requires valid active admin Bearer token + current authenticator code)
  router.post('/admin/security/recovery-codes', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    const totpCode = req.body?.totpCode;
    const outcome = await mutateDb((db) => {
      const adminUser = db.users.find((u) => u.id === req.trackerUser!.id && u.role === 'admin');
      if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
        return { error: 'Authenticator 2FA is not enabled.', status: 400 as const };
      }
      const check = verifyTotpCode(
        adminUser.totpSecret,
        totpCode,
        adminUser.totpLastUsedStep ?? null,
        1
      );
      if (!check.valid || check.matchedStep === null) {
        return { error: 'Invalid 6-digit authenticator code.', status: 401 as const };
      }
      const { plainCodes, hashedCodes } = generateRecoveryCodes();
      adminUser.totpLastUsedStep = check.matchedStep;
      adminUser.recoveryCodeHashes = hashedCodes;
      adminUser.updatedAt = new Date().toISOString();
      return {
        status: 200 as const,
        recoveryCodes: plainCodes,
        user: sanitizeUser(adminUser),
      };
    });

    if ('error' in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });

  router.post('/admin/security/totp/reset-init', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    prunePendingAuthMaps();
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const currentTotpCode = req.body?.currentTotpCode;

    if (!currentPassword || !currentTotpCode) {
      return res.status(400).json({ error: 'Current password and authenticator code are required.' });
    }

    const db = getDb();
    const adminUser = db.users.find((u) => u.id === req.trackerUser!.id && u.role === 'admin');
    if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
      return res.status(400).json({ error: 'Authenticator 2FA is not enabled.' });
    }

    const envAdmin = getEnvAdminCredentials();
    const passOk = envAdmin
      ? timingSafeEqualString(currentPassword, envAdmin.password)
      : await verifyPassword(currentPassword, adminUser.passwordHash);
    if (!passOk) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    const totpCheck = verifyTotpCode(
      adminUser.totpSecret,
      currentTotpCode,
      adminUser.totpLastUsedStep ?? null,
      1
    );
    if (!totpCheck.valid || totpCheck.matchedStep === null) {
      return res.status(401).json({ error: 'Current 6-digit authenticator code is invalid.' });
    }

    const newSecret = generateTotpSecret();
    const rawSetupToken = generateOpaqueToken();
    const expiresAtMs = Date.now() + TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS;

    pendingAdminSetups.set(hashToken(rawSetupToken), {
      email: adminUser.email,
      name: adminUser.name,
      passwordHash: adminUser.passwordHash,
      totpSecret: newSecret,
      expiresAtMs,
      mode: 're_enroll',
      targetAdminId: adminUser.id,
    });

    return res.json({
      setupToken: rawSetupToken,
      adminEmail: adminUser.email,
      totpSecret: newSecret,
      totpSecretFormatted: formatTotpSecretForDisplay(newSecret),
      otpauthUri: buildOtpAuthUri(adminUser.email, newSecret),
      issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  });

  router.post('/admin/security/totp/reset-confirm', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    prunePendingAuthMaps();
    const rawSetupToken = typeof req.body?.setupToken === 'string' ? req.body.setupToken.trim() : '';
    const newTotpCode = req.body?.totpCode;

    const setupKey = hashToken(rawSetupToken);
    const pending = pendingAdminSetups.get(setupKey);
    if (!pending || pending.mode !== 're_enroll' || pending.targetAdminId !== req.trackerUser!.id || pending.expiresAtMs <= Date.now()) {
      pendingAdminSetups.delete(setupKey);
      return res.status(400).json({ error: 'Re-pairing session expired. Please start again.' });
    }

    const check = verifyTotpCode(pending.totpSecret, newTotpCode, null, 1);
    if (!check.valid || check.matchedStep === null) {
      return res.status(401).json({ error: 'Invalid 6-digit code from the new authenticator app.' });
    }

    const { plainCodes, hashedCodes } = generateRecoveryCodes();
    const outcome = await mutateDb((db) => {
      const adminUser = db.users.find((u) => u.id === req.trackerUser!.id && u.role === 'admin');
      if (!adminUser) return null;
      adminUser.totpSecret = pending.totpSecret;
      adminUser.totpEnabled = true;
      adminUser.totpLastUsedStep = check.matchedStep;
      adminUser.recoveryCodeHashes = hashedCodes;
      adminUser.updatedAt = new Date().toISOString();
      return { user: sanitizeUser(adminUser), recoveryCodes: plainCodes };
    });

    pendingAdminSetups.delete(setupKey);
    if (!outcome) {
      return res.status(404).json({ error: 'Admin account not found.' });
    }
    return res.json(outcome);
  });

  return router;
}
