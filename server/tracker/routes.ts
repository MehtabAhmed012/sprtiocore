/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import fs from 'fs';
import {
  createMiniJsonParser,
  createMiniRouter,
  type MiniHandler,
  type MiniNext,
  type MiniRequest,
  type MiniResponse,
  type MiniRouter,
} from './miniRouter.ts';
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
  hasPersistentSigningSecret,
  isValidDatePkt,
  isValidEmail,
  isValidId,
  normalizeEmail,
  sanitizeText,
  sanitizeUser,
  sealSecretValue,
  signStatelessToken,
  timingSafeEqualString,
  unsealSecretValue,
  verifyPassword,
  verifyStatelessToken,
  verifyTotpCode,
} from './security.ts';
import {
  STORAGE_MODE,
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

interface AuthenticatedRequest extends MiniRequest {
  trackerUser?: TrackerUser;
  trackerSessionId?: string;
}

export interface TrackerRouterDeps {
  Router?: () => unknown;
  json?: (options?: { limit?: string }) => unknown;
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
  const email = getConfiguredAdminEmail();
  if (!password || !email) return null;
  return { email, password };
}

function getEnvAdminTotpSecret(): string | null {
  const raw = (process.env.TRACKER_ADMIN_TOTP_SECRET || '').trim().replace(/\s+/g, '').toUpperCase();
  if (raw.length >= 16 && /^[A-Z2-7]+$/.test(raw)) {
    return raw;
  }
  return null;
}

interface PendingAdminSetup {
  email: string;
  name: string;
  passwordHash: string;
  totpSecret: string;
  mode: 'initial' | 'totp_only_env' | 're_enroll';
  targetAdminId?: string;
}

interface PendingTotpChallenge {
  userId: string;
  email: string;
  sealedTotp?: string;
}

interface StatelessSessionPayload {
  sid: string;
  uid: string;
  role: UserRole;
  email: string;
}

const revokedStatelessSessionIds = new Set<string>();

function getClientIp(req: MiniRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function extractBearerToken(req: MiniRequest): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 20 ? token : null;
}

async function ensureEnvAdminUser(
  db: ReturnType<typeof getDb>,
  envAdmin: { email: string; password: string },
  envTotpSecret: string | null,
  nowIso: string
): Promise<TrackerUser> {
  let adminUser = db.users.find((u) => u.role === 'admin' && u.email === envAdmin.email);
  if (!adminUser) {
    const envPasswordHash = await hashPassword(envAdmin.password);
    adminUser = {
      id: `env-admin-${hashToken(envAdmin.email).slice(0, 16)}`,
      email: envAdmin.email,
      name: 'Admin',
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
      totpEnabled: Boolean(envTotpSecret),
      totpSecret: envTotpSecret || null,
      totpLastUsedStep: null,
      recoveryCodeHashes: [],
    };
    db.users.push(adminUser);
  } else {
    adminUser.active = true;
    if (envTotpSecret && !adminUser.totpSecret) {
      adminUser.totpSecret = envTotpSecret;
      adminUser.totpEnabled = true;
    }
    adminUser.updatedAt = nowIso;
  }
  return adminUser;
}

function createAuthSession(
  db: ReturnType<typeof getDb>,
  userId: string,
  role: UserRole,
  nowDate: Date,
  email?: string
): { token: string; expiresAt: string } {
  const sid = crypto.randomUUID();
  const ttlHours =
    role === 'admin'
      ? TRACKER_CONSTANTS.ADMIN_SESSION_TTL_HOURS
      : TRACKER_CONSTANTS.SESSION_TTL_HOURS;
  const ttlMs = ttlHours * 60 * 60 * 1000;

  let rawToken: string;
  let expiresAt: string;

  if (STORAGE_MODE === 'ephemeral' && hasPersistentSigningSecret()) {
    const signed = signStatelessToken(
      'session',
      { sid, uid: userId, role, email: email || '' },
      ttlMs
    );
    rawToken = signed.token;
    expiresAt = signed.expiresAt;
  } else {
    rawToken = generateOpaqueToken();
    expiresAt = new Date(nowDate.getTime() + ttlMs).toISOString();
  }

  db.authSessions.push({
    id: sid,
    tokenHash: hashToken(rawToken),
    userId,
    role,
    createdAt: nowDate.toISOString(),
    expiresAt,
    lastSeenAt: nowDate.toISOString(),
  });

  return { token: rawToken, expiresAt };
}

async function requireAuth(req: AuthenticatedRequest, res: MiniResponse, next: MiniNext) {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  const tokenHash = hashToken(rawToken);
  const db = getDb();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const session = db.authSessions.find((s) => s.tokenHash === tokenHash);

  if (session) {
    if (Date.parse(session.expiresAt) <= nowMs) {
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
    session.lastSeenAt = nowIso;
    return next();
  }

  // Stateless fallback for serverless cold starts (only active when signing secret is configured)
  if (hasPersistentSigningSecret()) {
    const payload = verifyStatelessToken<StatelessSessionPayload>(rawToken, 'session');
    if (payload && payload.sid && payload.uid && !revokedStatelessSessionIds.has(payload.sid)) {
      let user = db.users.find((u) => u.id === payload.uid);
      if (!user && payload.role === 'admin') {
        const envAdmin = getEnvAdminCredentials();
        const envTotpSecret = getEnvAdminTotpSecret();
        // Token HMAC signature proves both password and 2FA already succeeded on an instance
        if (envAdmin && normalizeEmail(payload.email) === envAdmin.email) {
          user = await mutateDb((mutableDb) =>
            ensureEnvAdminUser(mutableDb, envAdmin, envTotpSecret, nowIso)
          );
        }
      }

      if (user) {
        if (user.role === 'employee' && !user.active) {
          return res.status(403).json({ error: 'Your account has been deactivated by an administrator.' });
        }
        req.trackerUser = user;
        req.trackerSessionId = payload.sid;
        return next();
      }
    }
  }

  return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
}

function requireRole(role: UserRole) {
  return (req: AuthenticatedRequest, res: MiniResponse, next: MiniNext) => {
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

export function createTrackerRouter(deps?: TrackerRouterDeps): MiniRouter {
  const router = (deps?.Router ? deps.Router() : createMiniRouter()) as MiniRouter;

  // Security headers + strict origin-allowlist CORS (never wildcard) for tracker API routes
  const allowedOrigins = new Set<string>([
    'https://www.spatiocoretech.com',
    'https://spatiocoretech.com',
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
  const jsonFactory = deps?.json ?? createMiniJsonParser;
  const standardJson = jsonFactory({ limit: '64kb' }) as MiniHandler;
  const screenshotJson = jsonFactory({ limit: '4mb' }) as MiniHandler;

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
      storageMode: STORAGE_MODE,
      hasPersistentSecret: hasPersistentSigningSecret(),
    });
  });

  router.get('/auth/admin/status', (_req, res) => {
    const envAdmin = getEnvAdminCredentials();
    const envTotpSecret = getEnvAdminTotpSecret();
    const configuredEmail = getConfiguredAdminEmail();
    const db = getDb();
    const dbAdmin = configuredEmail
      ? db.users.find((u) => u.role === 'admin' && u.active && u.email === configuredEmail)
      : db.users.find((u) => u.role === 'admin' && u.active);
    const activeEmail = configuredEmail || dbAdmin?.email || '';
    const hasPassword = Boolean(envAdmin) || Boolean(dbAdmin?.passwordHash);
    const hasTotp =
      Boolean(envAdmin && envTotpSecret) || Boolean(dbAdmin?.totpEnabled && dbAdmin?.totpSecret);

    res.json({
      envConfigured: Boolean(envAdmin),
      envTotpConfigured: Boolean(envTotpSecret),
      storageMode: STORAGE_MODE,
      hasPersistentSecret: hasPersistentSigningSecret(),
      adminEmail: activeEmail,
      emailLocked: Boolean(configuredEmail || dbAdmin?.email),
      setupRequired: !hasPassword,
      totpSetupRequired: hasPassword && !hasTotp,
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
    const ip = getClientIp(req);
    if (!checkRateLimit(`admin-setup:${ip}`, 12, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many setup attempts. Please wait and try again.' });
    }

    const configuredEmail = getConfiguredAdminEmail();
    const envAdmin = getEnvAdminCredentials();
    if (envAdmin) {
      return res.status(403).json({
        error: 'Admin password is managed by server environment variables. Please sign in to pair your authenticator app.',
      });
    }

    const providedEmail = normalizeEmail(req.body?.email || configuredEmail);
    if (!isValidEmail(providedEmail)) {
      return res.status(400).json({
        error: 'Please enter a valid admin email address.',
      });
    }

    if (configuredEmail && !timingSafeEqualString(providedEmail, configuredEmail)) {
      return res.status(400).json({
        error: `Admin setup is restricted exclusively to ${configuredEmail}.`,
      });
    }

    const adminEmail = configuredEmail || providedEmail;
    const name = sanitizeText(req.body?.name, 80) || 'Admin';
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
    const existingAdmin = db.users.find((u) => u.role === 'admin' && u.passwordHash && u.totpEnabled);
    if (existingAdmin) {
      return res.status(409).json({
        error: 'Admin account is already set up with Authenticator 2FA. Please sign in instead.',
      });
    }

    const passwordHash = await hashPassword(password);
    const totpSecret = generateTotpSecret();
    const signedSetup = signStatelessToken(
      'admin_setup',
      {
        email: adminEmail,
        name,
        passwordHash,
        totpSecret,
        mode: 'initial',
      },
      TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS
    );

    return res.status(200).json({
      setupToken: signedSetup.token,
      adminEmail,
      totpSecret,
      totpSecretFormatted: formatTotpSecretForDisplay(totpSecret),
      otpauthUri: buildOtpAuthUri(adminEmail, totpSecret),
      issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
      expiresAt: signedSetup.expiresAt,
    });
  });

  // First-time Admin Setup Step 2: verify live 6-digit code from Google or Microsoft Authenticator
  router.post('/auth/admin/setup-confirm', standardJson, async (req, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit(`admin-setup-confirm:${ip}`, 20, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many verification attempts. Please wait and try again.' });
    }

    const rawSetupToken = typeof req.body?.setupToken === 'string' ? req.body.setupToken.trim() : '';
    const totpCode = req.body?.totpCode;

    if (!rawSetupToken) {
      return res.status(400).json({ error: 'Setup session token is required. Please restart setup.' });
    }

    const pending = verifyStatelessToken<PendingAdminSetup>(rawSetupToken, 'admin_setup');
    if (!pending) {
      return res.status(400).json({ error: 'Setup session expired or invalid. Please restart first-time setup.' });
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

      const session = createAuthSession(db, adminUser.id, 'admin', now, adminUser.email);
      return {
        conflict: false as const,
        token: session.token,
        expiresAt: session.expiresAt,
        user: sanitizeUser(adminUser),
        recoveryCodes: plainCodes,
        serverTime: nowIso,
      };
    });

    if (outcome.conflict) {
      return res.status(409).json({
        error: 'Admin Authenticator 2FA has already been activated. Please sign in normally.',
      });
    }

    return res.status(201).json(outcome);
  });

  // Admin Login Step 1: verify email & password (NEVER grants session token without 2FA verification)
  router.post('/auth/admin/login', standardJson, async (req, res) => {
    const configuredEmail = getConfiguredAdminEmail();
    const email = normalizeEmail(req.body?.email || configuredEmail);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rateKey = `admin-login:${getClientIp(req)}:${email}`;

    if (!checkRateLimit(rateKey, 12, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many login attempts. Please wait 15 minutes.' });
    }

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Valid email and password are required.' });
    }

    if (configuredEmail && !timingSafeEqualString(email, configuredEmail)) {
      return res.status(401).json({
        error: `Invalid admin credentials. Authorized admin email is ${configuredEmail}.`,
      });
    }

    const envAdmin = getEnvAdminCredentials();
    const envTotpSecret = getEnvAdminTotpSecret();
    const now = new Date();
    const nowIso = now.toISOString();

    let verifiedAdmin: TrackerUser | null = null;

    if (envAdmin) {
      const passMatch = timingSafeEqualString(password, envAdmin.password);
      if (!passMatch) {
        return res.status(401).json({ error: 'Invalid admin email or password.' });
      }

      verifiedAdmin = await mutateDb((db) =>
        ensureEnvAdminUser(db, envAdmin, envTotpSecret, nowIso)
      );
    } else {
      const db = getDb();
      const candidate = db.users.find((u) => u.role === 'admin' && u.email === email && u.active);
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

    // If Authenticator 2FA has not been paired yet (e.g., password supplied via env var without TOTP secret), require pairing now
    if (!verifiedAdmin.totpEnabled || !verifiedAdmin.totpSecret) {
      const totpSecret = generateTotpSecret();
      const signedSetup = signStatelessToken(
        'admin_setup',
        {
          email: verifiedAdmin.email,
          name: verifiedAdmin.name,
          passwordHash: verifiedAdmin.passwordHash,
          totpSecret,
          mode: 'totp_only_env',
          targetAdminId: verifiedAdmin.id,
        },
        TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS
      );

      return res.json({
        requiresTotpEnrollment: true,
        setupToken: signedSetup.token,
        adminEmail: verifiedAdmin.email,
        totpSecret,
        totpSecretFormatted: formatTotpSecretForDisplay(totpSecret),
        otpauthUri: buildOtpAuthUri(verifiedAdmin.email, totpSecret),
        issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
        expiresAt: signedSetup.expiresAt,
      });
    }

    // Issue stateless HMAC-signed 5-minute 2FA challenge token (TOTP secret AES-256-GCM sealed server-side)
    const signedChallenge = signStatelessToken(
      'admin_2fa',
      {
        userId: verifiedAdmin.id,
        email: verifiedAdmin.email,
        sealedTotp: sealSecretValue(verifiedAdmin.totpSecret),
      },
      TRACKER_CONSTANTS.TOTP_CHALLENGE_TTL_MS
    );

    return res.json({
      requiresTwoFactor: true,
      challengeToken: signedChallenge.token,
      adminEmail: verifiedAdmin.email,
      expiresAt: signedChallenge.expiresAt,
    });
  });

  // Admin Login Step 2: verify 6-digit code from Google / Microsoft Authenticator OR single-use recovery code
  router.post('/auth/admin/verify-2fa', standardJson, async (req, res) => {
    const ip = getClientIp(req);
    const rateKey = `admin-2fa:${ip}`;
    if (!checkRateLimit(rateKey, 10, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many authenticator attempts. Please wait 15 minutes.' });
    }

    const rawChallengeToken =
      typeof req.body?.challengeToken === 'string' ? req.body.challengeToken.trim() : '';
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const isRecoveryCode = Boolean(req.body?.isRecoveryCode);

    if (!rawChallengeToken || !rawCode) {
      return res.status(400).json({ error: 'Challenge token and verification code are required.' });
    }

    const challenge = verifyStatelessToken<PendingTotpChallenge>(rawChallengeToken, 'admin_2fa');
    if (!challenge) {
      return res.status(401).json({
        error: 'Verification challenge expired or invalid. Please sign in with your password again.',
      });
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const envAdmin = getEnvAdminCredentials();
    const envTotpSecret = getEnvAdminTotpSecret();

    const outcome = await mutateDb(async (db) => {
      let adminUser = db.users.find(
        (u) => u.id === challenge.userId && u.role === 'admin' && u.active
      );

      // Rehydrate env-managed admin seamlessly on serverless cold starts using env or sealed TOTP secret
      if (
        (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) &&
        envAdmin &&
        normalizeEmail(challenge.email) === envAdmin.email
      ) {
        const recoveredTotp = envTotpSecret || unsealSecretValue(challenge.sealedTotp);
        if (recoveredTotp) {
          adminUser = await ensureEnvAdminUser(db, envAdmin, recoveredTotp, nowIso);
        }
      }

      if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
        return {
          error: 'Admin authenticator configuration not found on this server instance. Please sign in again.',
          status: 401 as const,
        };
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
      const session = createAuthSession(db, adminUser.id, 'admin', now, adminUser.email);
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
      const session = createAuthSession(mutableDb, target.id, 'employee', now, target.email);
      return {
        token: session.token,
        expiresAt: session.expiresAt,
        dashboard: buildEmployeeDashboardPayload(mutableDb, target, now),
      };
    });

    clearRateLimit(rateKey);
    return res.json(result);
  });

  router.post('/auth/logout', standardJson, async (req: AuthenticatedRequest, res) => {
    const rawToken = extractBearerToken(req);
    if (rawToken) {
      const tokenHash = hashToken(rawToken);
      const stateless = hasPersistentSigningSecret()
        ? verifyStatelessToken<StatelessSessionPayload>(rawToken, 'session')
        : null;
      if (stateless?.sid) {
        revokedStatelessSessionIds.add(stateless.sid);
        if (revokedStatelessSessionIds.size > 5000) {
          revokedStatelessSessionIds.clear();
        }
      }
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
    const signedSetup = signStatelessToken(
      'admin_setup',
      {
        email: adminUser.email,
        name: adminUser.name,
        passwordHash: adminUser.passwordHash,
        totpSecret: newSecret,
        mode: 're_enroll',
        targetAdminId: adminUser.id,
      },
      TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS
    );

    return res.json({
      setupToken: signedSetup.token,
      adminEmail: adminUser.email,
      totpSecret: newSecret,
      totpSecretFormatted: formatTotpSecretForDisplay(newSecret),
      otpauthUri: buildOtpAuthUri(adminUser.email, newSecret),
      issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
      expiresAt: signedSetup.expiresAt,
    });
  });

  router.post('/admin/security/totp/reset-confirm', requireAuth, requireRole('admin'), standardJson, async (req: AuthenticatedRequest, res) => {
    const rawSetupToken = typeof req.body?.setupToken === 'string' ? req.body.setupToken.trim() : '';
    const newTotpCode = req.body?.totpCode;

    const pending = verifyStatelessToken<PendingAdminSetup>(rawSetupToken, 'admin_setup');
    if (!pending || pending.mode !== 're_enroll' || pending.targetAdminId !== req.trackerUser!.id) {
      return res.status(400).json({ error: 'Re-pairing session expired or invalid. Please start again.' });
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

    if (!outcome) {
      return res.status(404).json({ error: 'Admin account not found.' });
    }
    return res.json(outcome);
  });

  return router;
}
