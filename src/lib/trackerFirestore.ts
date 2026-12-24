/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { deleteObject, ref } from 'firebase/storage';
import {
  auth,
  computeNextSessionExpiryIso,
  createAuthUserOnSecondaryApp,
  db,
  detectAuthProvider,
  handleFirestoreError,
  isRollingSessionExpired,
  OperationType,
  saveRollingSessionExpiry,
  saveTotpVerifiedSession,
  storage,
} from './firebase';
import { hashEmailForDocId } from './trackerTotp';
import type {
  ActivityEventDTO,
  ActivityEventType,
  AdminEmployeeOverviewDTO,
  AdminOverviewDTO,
  AdminRecentScreenshotDTO,
  AdminReportSessionDTO,
  AdminReportsDTO,
  EmployeeDashboardDTO,
  ScreenshotEventType,
  ScreenshotMetaDTO,
  TrackerAuthProvider,
  TrackerInviteDTO,
  TrackerLoginLogDTO,
  TrackerSettingsDTO,
  TrackerUserDTO,
  TrackerUserRole,
  WorkSessionDTO,
} from '../types/tracker';

export const BOOTSTRAP_ADMIN_EMAIL = 'spatiocoretech@outlook.com';
export const BOOTSTRAP_ADMIN_EMAILS = [
  'spatiocoretech@outlook.com',
  'mehtabahmed.isb@gmail.com',
];

export function isBootstrapAdminEmail(email: string): boolean {
  return BOOTSTRAP_ADMIN_EMAILS.includes(email.trim().toLowerCase());
}

export const TRACKER_TIMEZONE = 'Asia/Karachi';
export const TRACKER_CONSENT_VERSION = '2026-12-v1';
export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_INACTIVITY_TIMEOUT_MINUTES = 5;

export interface TrackerSecurityRecord {
  uid: string;
  totpEnabled: boolean;
  totpSecret: string;
  totpLastUsedStep: number | null;
  recoveryCodeHashes: string[];
  setupAt?: string | null;
  lastVerifiedAt?: string | null;
}

export type ProfileResolution =
  | {
      status: 'authorized';
      user: TrackerUserDTO;
      security: TrackerSecurityRecord | null;
    }
  | {
      status: 'session_expired';
      email: string;
    }
  | {
      status: 'needs_profile_setup';
      suggestedRole: TrackerUserRole;
      suggestedName: string;
      suggestedDepartment: string;
      suggestedJobTitle: string;
      invite: TrackerInviteDTO | null;
    }
  | {
      status: 'deactivated';
      user: TrackerUserDTO;
    }
  | {
      status: 'not_invited';
      email: string;
    };

function timestampToIso(value: unknown, fallback = new Date().toISOString()): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string' && value.length > 0) return value;
  return fallback;
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeText(value: string, maxLen: number): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen);
}

export function getPktDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TRACKER_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatPktTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: TRACKER_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(d);
}

function formatDurationHm(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function escapeCsvCell(value: string | number | null | undefined): string {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return `"${str.replace(/"/g, '""')}"`;
}

export function computeSessionTotals(
  session: WorkSessionDTO,
  nowMs: number,
  timeoutMinutes: number
): { workSeconds: number; breakSeconds: number; effectiveNowMs: number } {
  let workSeconds = Math.max(0, Math.floor(session.totalWorkSeconds || 0));
  let breakSeconds = Math.max(0, Math.floor(session.totalBreakSeconds || 0));

  const lastBeatMs = Date.parse(session.lastHeartbeatAt) || nowMs;
  const maxAllowedMs = lastBeatMs + timeoutMinutes * 60 * 1000;
  const effectiveNowMs = session.status === 'stopped' ? nowMs : Math.min(nowMs, maxAllowedMs);

  if (session.status !== 'stopped' && session.currentSegmentStartAt) {
    const segStartMs = Date.parse(session.currentSegmentStartAt);
    if (!Number.isNaN(segStartMs) && effectiveNowMs > segStartMs) {
      const deltaSec = Math.floor((effectiveNowMs - segStartMs) / 1000);
      if (session.status === 'working') workSeconds += deltaSec;
      else if (session.status === 'on_break') breakSeconds += deltaSec;
    }
  }

  return { workSeconds, breakSeconds, effectiveNowMs };
}

function mapUserDoc(id: string, data: Record<string, unknown>): TrackerUserDTO {
  return {
    id,
    username: typeof data.username === 'string' && data.username.length > 0 ? data.username : undefined,
    email: String(data.email || ''),
    name: String(data.name || ''),
    department: String(data.department || 'Operations'),
    jobTitle: String(data.jobTitle || 'Team Member'),
    role: data.role === 'admin' ? 'admin' : 'employee',
    active: Boolean(data.active),
    consentAccepted: Boolean(data.consentAccepted),
    consentAcceptedAt: typeof data.consentAcceptedAt === 'string' ? data.consentAcceptedAt : null,
    consentVersion: typeof data.consentVersion === 'string' ? data.consentVersion : null,
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
    lastLoginAt: typeof data.lastLoginAt === 'string' ? data.lastLoginAt : null,
    lastActiveAt: typeof data.lastActiveAt === 'string' ? data.lastActiveAt : null,
    lastAuthProvider:
      data.lastAuthProvider === 'google' ||
      data.lastAuthProvider === 'microsoft' ||
      data.lastAuthProvider === 'password'
        ? data.lastAuthProvider
        : null,
    authenticatorVerifiedAt:
      typeof data.authenticatorVerifiedAt === 'string' ? data.authenticatorVerifiedAt : null,
    sessionExpiresAt: typeof data.sessionExpiresAt === 'string' ? data.sessionExpiresAt : null,
    totpEnabled: Boolean(data.totpEnabled),
    recoveryCodesRemaining: typeof data.recoveryCodesRemaining === 'number' ? data.recoveryCodesRemaining : 0,
  };
}

function mapInviteDoc(emailHash: string, data: Record<string, unknown>): TrackerInviteDTO {
  return {
    emailHash,
    email: String(data.email || ''),
    name: String(data.name || ''),
    department: String(data.department || 'Operations'),
    jobTitle: String(data.jobTitle || 'Team Member'),
    role: data.role === 'admin' ? 'admin' : 'employee',
    active: Boolean(data.active),
    invitedBy: String(data.invitedBy || ''),
    claimedByUid: typeof data.claimedByUid === 'string' ? data.claimedByUid : null,
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

function mapSessionDoc(id: string, data: Record<string, unknown>): WorkSessionDTO & {
  employeeName?: string;
  employeeEmail?: string;
  department?: string;
} {
  return {
    id,
    employeeId: String(data.employeeId || ''),
    employeeName: typeof data.employeeName === 'string' ? data.employeeName : undefined,
    employeeEmail: typeof data.employeeEmail === 'string' ? data.employeeEmail : undefined,
    department: typeof data.department === 'string' ? data.department : undefined,
    datePkt: String(data.datePkt || ''),
    status: data.status === 'working' || data.status === 'on_break' ? data.status : 'stopped',
    startedAt: String(data.startedAt || ''),
    stoppedAt: typeof data.stoppedAt === 'string' ? data.stoppedAt : null,
    lastHeartbeatAt: String(data.lastHeartbeatAt || ''),
    currentSegmentStartAt: typeof data.currentSegmentStartAt === 'string' ? data.currentSegmentStartAt : null,
    totalWorkSeconds: typeof data.totalWorkSeconds === 'number' ? data.totalWorkSeconds : 0,
    totalBreakSeconds: typeof data.totalBreakSeconds === 'number' ? data.totalBreakSeconds : 0,
    stopReason:
      data.stopReason === 'manual' ||
      data.stopReason === 'timeout' ||
      data.stopReason === 'admin_deactivated' ||
      data.stopReason === 'admin_reset'
        ? data.stopReason
        : null,
    sharingActive: Boolean(data.sharingActive),
    sharingGapStartedAt: typeof data.sharingGapStartedAt === 'string' ? data.sharingGapStartedAt : null,
    sharingGapCount: typeof data.sharingGapCount === 'number' ? data.sharingGapCount : 0,
  };
}

function mapEventDoc(id: string, data: Record<string, unknown>): ActivityEventDTO {
  return {
    id,
    sessionId: String(data.sessionId || ''),
    employeeId: String(data.employeeId || ''),
    datePkt: String(data.datePkt || ''),
    type: String(data.type || 'start_work') as ActivityEventType,
    timestamp: String(data.timestamp || ''),
    note: String(data.note || ''),
    screenshotId: typeof data.screenshotId === 'string' ? data.screenshotId : null,
    gapSeconds: typeof data.gapSeconds === 'number' ? data.gapSeconds : null,
  };
}

function mapScreenshotDoc(id: string, data: Record<string, unknown>): ScreenshotMetaDTO {
  return {
    id,
    employeeId: String(data.employeeId || ''),
    sessionId: String(data.sessionId || ''),
    eventId: typeof data.eventId === 'string' ? data.eventId : null,
    eventType: String(data.eventType || 'start_work') as ScreenshotEventType,
    datePkt: String(data.datePkt || ''),
    capturedAt: String(data.capturedAt || ''),
    storageBackend:
      data.storageBackend === 'firebase_storage' || data.storageBackend === 'server_private'
        ? data.storageBackend
        : 'none',
    storagePath: typeof data.storagePath === 'string' ? data.storagePath : '',
    downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : null,
    mimeType: data.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/webp',
    sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : 0,
    width: typeof data.width === 'number' ? data.width : 0,
    height: typeof data.height === 'number' ? data.height : 0,
    expiresAt: String(data.expiresAt || ''),
    deleted: Boolean(data.deleted),
    deletedAt: typeof data.deletedAt === 'string' ? data.deletedAt : null,
  };
}

function mapConfigDoc(data?: Record<string, unknown> | null): TrackerSettingsDTO {
  if (!data) {
    return {
      screenshotRetentionDays: DEFAULT_RETENTION_DAYS,
      inactivityTimeoutMinutes: DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
      consentVersion: TRACKER_CONSENT_VERSION,
      adminSetupCompleted: true,
      lastCleanupAt: null,
      lastCleanupDeletedCount: 0,
    };
  }
  return {
    screenshotRetentionDays:
      typeof data.screenshotRetentionDays === 'number' ? data.screenshotRetentionDays : DEFAULT_RETENTION_DAYS,
    inactivityTimeoutMinutes:
      typeof data.inactivityTimeoutMinutes === 'number'
        ? data.inactivityTimeoutMinutes
        : DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
    consentVersion:
      typeof data.consentVersion === 'string' && data.consentVersion ? data.consentVersion : TRACKER_CONSENT_VERSION,
    adminSetupCompleted: true,
    lastCleanupAt: typeof data.lastCleanupAt === 'string' ? data.lastCleanupAt : null,
    lastCleanupDeletedCount:
      typeof data.lastCleanupDeletedCount === 'number' ? data.lastCleanupDeletedCount : 0,
    updatedAt: timestampToIso(data.updatedAt),
  };
}

// =========================================================================
// PROFILE, AUTH & ROLLING 7-DAY LOGIN IN FIRESTORE
// =========================================================================

export async function fetchCurrentTrackerProfile(
  firebaseUser: User,
  options?: { isFreshLogin?: boolean }
): Promise<ProfileResolution> {
  const email = (firebaseUser.email || '').trim().toLowerCase();
  const isBootstrap = firebaseUser.emailVerified && isBootstrapAdminEmail(email);
  const userPath = `tracker_users/${firebaseUser.uid}`;

  let userSnap;
  let secSnap: Awaited<ReturnType<typeof getDoc>> | null = null;
  try {
    const [uRes, sRes] = await Promise.all([
      getDoc(doc(db, 'tracker_users', firebaseUser.uid)),
      getDoc(doc(db, 'tracker_users', firebaseUser.uid, 'private', 'security')).catch(() => null),
    ]);
    userSnap = uRes;
    secSnap = sRes;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  if (userSnap.exists()) {
    const user = mapUserDoc(userSnap.id, userSnap.data() as Record<string, unknown>);
    if (!user.active && !isBootstrap) {
      return { status: 'deactivated', user };
    }

    // Enforce rolling 7-day expiry on auto-resumed sessions (never block a fresh sign-in)
    if (!options?.isFreshLogin && isRollingSessionExpired(firebaseUser.uid, user.sessionExpiresAt)) {
      return { status: 'session_expired', email: user.email };
    }

    // Reset the 7-day login/active window in BOTH localStorage and Firestore
    const nowIso = new Date().toISOString();
    const provider = detectAuthProvider(firebaseUser);
    const nextExpiryIso = saveRollingSessionExpiry(firebaseUser.uid);
    if (options?.isFreshLogin) {
      user.lastLoginAt = nowIso;
    }
    user.lastActiveAt = nowIso;
    user.lastAuthProvider = provider;
    user.sessionExpiresAt = nextExpiryIso;

    const patch: Record<string, unknown> = {
      lastActiveAt: nowIso,
      lastAuthProvider: provider,
      sessionExpiresAt: nextExpiryIso,
      updatedAt: serverTimestamp(),
    };
    if (options?.isFreshLogin) {
      patch.lastLoginAt = nowIso;
    }
    updateDoc(doc(db, 'tracker_users', firebaseUser.uid), patch).catch(() => {});

    let security: TrackerSecurityRecord | null = null;
    if (secSnap && secSnap.exists()) {
      const s = secSnap.data() as Record<string, unknown>;
      security = {
        uid: firebaseUser.uid,
        totpEnabled: Boolean(s.totpEnabled),
        totpSecret: String(s.totpSecret || ''),
        totpLastUsedStep: typeof s.totpLastUsedStep === 'number' ? s.totpLastUsedStep : null,
        recoveryCodeHashes: Array.isArray(s.recoveryCodeHashes)
          ? s.recoveryCodeHashes.map(String)
          : [],
        setupAt: typeof s.setupAt === 'string' ? s.setupAt : null,
        lastVerifiedAt: typeof s.lastVerifiedAt === 'string' ? s.lastVerifiedAt : null,
      };
    }

    return { status: 'authorized', user, security };
  }

  if (isBootstrap) {
    return {
      status: 'needs_profile_setup',
      suggestedRole: 'admin',
      suggestedName: sanitizeText(firebaseUser.displayName || 'Admin', 80) || 'Admin',
      suggestedDepartment: 'Administration',
      suggestedJobTitle: 'System Administrator',
      invite: null,
    };
  }

  if (email && firebaseUser.emailVerified) {
    const emailHash = await hashEmailForDocId(email);
    try {
      const inviteSnap = await getDoc(doc(db, 'tracker_invites', emailHash));
      if (inviteSnap.exists()) {
        const invite = mapInviteDoc(inviteSnap.id, inviteSnap.data() as Record<string, unknown>);
        if (invite.active) {
          return {
            status: 'needs_profile_setup',
            suggestedRole: invite.role,
            suggestedName: invite.name || sanitizeText(firebaseUser.displayName || 'Team Member', 80),
            suggestedDepartment: invite.department,
            suggestedJobTitle: invite.jobTitle,
            invite,
          };
        }
      }
    } catch {
      // Fall through to not_invited
    }
  }

  return { status: 'not_invited', email };
}

export async function createOrClaimTrackerUserProfile(params: {
  firebaseUser: User;
  role: TrackerUserRole;
  name: string;
  department: string;
  jobTitle: string;
  invite: TrackerInviteDTO | null;
}): Promise<TrackerUserDTO> {
  const { firebaseUser, role, invite } = params;
  const uid = firebaseUser.uid;
  const email = (firebaseUser.email || '').trim().toLowerCase();
  const cleanName = sanitizeText(params.name, 80) || 'Team Member';
  const cleanDept = sanitizeText(params.department, 80) || 'Operations';
  const cleanTitle = sanitizeText(params.jobTitle, 80) || (role === 'admin' ? 'System Administrator' : 'Team Member');
  const nowIso = new Date().toISOString();
  const provider = detectAuthProvider(firebaseUser);
  const sessionExpiresAt = saveRollingSessionExpiry(uid);

  const payload = {
    uid,
    email,
    name: cleanName,
    department: cleanDept,
    jobTitle: cleanTitle,
    role,
    active: true,
    totpEnabled: false,
    recoveryCodesRemaining: 0,
    consentAccepted: role === 'admin',
    consentAcceptedAt: role === 'admin' ? nowIso : null,
    consentVersion: role === 'admin' ? TRACKER_CONSENT_VERSION : null,
    lastLoginAt: nowIso,
    lastActiveAt: nowIso,
    lastAuthProvider: provider,
    authenticatorVerifiedAt: null,
    sessionExpiresAt,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'tracker_users', uid), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tracker_users/${uid}`);
  }

  if (invite) {
    try {
      await updateDoc(doc(db, 'tracker_invites', invite.emailHash), {
        claimedByUid: uid,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }
  }

  return {
    id: uid,
    email,
    name: cleanName,
    department: cleanDept,
    jobTitle: cleanTitle,
    role,
    active: true,
    consentAccepted: role === 'admin',
    consentAcceptedAt: role === 'admin' ? nowIso : null,
    consentVersion: role === 'admin' ? TRACKER_CONSENT_VERSION : null,
    lastLoginAt: nowIso,
    sessionExpiresAt,
    createdAt: nowIso,
    updatedAt: nowIso,
    totpEnabled: false,
    recoveryCodesRemaining: 0,
  };
}

const lastRemoteActivitySyncMs = new Map<string, number>();
const lastLocalActivitySyncMs = new Map<string, number>();
const cachedExpiryByUid = new Map<string, string>();
const LOCAL_ACTIVITY_SYNC_INTERVAL_MS = 30 * 1000; // Update localStorage at most once per 30s
const ACTIVITY_SYNC_INTERVAL_MS = 10 * 60 * 1000; // Sync lastActiveAt to Firestore at most once per 10 minutes

export function touchActiveSession(uid: string): string {
  const nowMs = Date.now();
  const lastLocal = lastLocalActivitySyncMs.get(uid) || 0;
  let nextExpiryIso = cachedExpiryByUid.get(uid);
  if (!nextExpiryIso || nowMs - lastLocal >= LOCAL_ACTIVITY_SYNC_INTERVAL_MS) {
    lastLocalActivitySyncMs.set(uid, nowMs);
    nextExpiryIso = saveRollingSessionExpiry(uid, nowMs);
    cachedExpiryByUid.set(uid, nextExpiryIso);
  }
  const lastSync = lastRemoteActivitySyncMs.get(uid) || 0;
  if (nowMs - lastSync >= ACTIVITY_SYNC_INTERVAL_MS) {
    lastRemoteActivitySyncMs.set(uid, nowMs);
    const nowIso = new Date(nowMs).toISOString();
    updateDoc(doc(db, 'tracker_users', uid), {
      lastActiveAt: nowIso,
      sessionExpiresAt: nextExpiryIso,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }
  return nextExpiryIso;
}

export async function recordLoginEvent(params: {
  uid: string;
  email: string;
  provider: TrackerAuthProvider;
  event: TrackerLoginLogDTO['event'];
  authenticatorVerified: boolean;
  sessionExpiresAt: string;
}): Promise<void> {
  const logId = generateId();
  const ua = typeof navigator !== 'undefined' ? sanitizeText(navigator.userAgent || '', 230) : '';
  const path = `tracker_users/${params.uid}/login_logs/${logId}`;
  try {
    await setDoc(doc(db, 'tracker_users', params.uid, 'login_logs', logId), {
      id: logId,
      uid: params.uid,
      email: params.email.trim().toLowerCase(),
      provider: params.provider,
      event: params.event,
      authenticatorVerified: params.authenticatorVerified,
      sessionExpiresAt: params.sessionExpiresAt,
      userAgent: ua || null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Could not save login log:', path, err);
  }
}

export async function fetchMyLoginLogs(uid: string): Promise<TrackerLoginLogDTO[]> {
  try {
    const q = query(
      collection(db, 'tracker_users', uid, 'login_logs'),
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        uid: String(data.uid || uid),
        email: String(data.email || ''),
        provider:
          data.provider === 'google' || data.provider === 'microsoft' ? data.provider : 'password',
        event:
          data.event === 'authenticator_setup' ||
          data.event === 'recovery_code_login' ||
          data.event === 'session_resumed'
            ? data.event
            : 'login_verified',
        authenticatorVerified: Boolean(data.authenticatorVerified),
        sessionExpiresAt: String(data.sessionExpiresAt || ''),
        userAgent: typeof data.userAgent === 'string' ? data.userAgent : null,
        createdAt: timestampToIso(data.createdAt),
      };
    });
  } catch {
    // Fallback without orderBy if composite index is not created yet
    try {
      const snap = await getDocs(
        query(collection(db, 'tracker_users', uid, 'login_logs'), where('uid', '==', uid), limit(25))
      );
      return snap.docs
        .map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            uid: String(data.uid || uid),
            email: String(data.email || ''),
            provider: (
              data.provider === 'google' || data.provider === 'microsoft'
                ? data.provider
                : 'password'
            ) as TrackerAuthProvider,
            event: (
              data.event === 'authenticator_setup' ||
              data.event === 'recovery_code_login' ||
              data.event === 'session_resumed'
                ? data.event
                : 'login_verified'
            ) as TrackerLoginLogDTO['event'],
            authenticatorVerified: Boolean(data.authenticatorVerified),
            sessionExpiresAt: String(data.sessionExpiresAt || ''),
            userAgent: typeof data.userAgent === 'string' ? data.userAgent : null,
            createdAt: timestampToIso(data.createdAt),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch {
      return [];
    }
  }
}

export async function saveUserSecurityConfig(params: {
  uid: string;
  totpSecret: string;
  recoveryCodeHashes: string[];
  totpLastUsedStep: number | null;
  provider?: TrackerAuthProvider;
}): Promise<string> {
  const { uid, totpSecret, recoveryCodeHashes, totpLastUsedStep, provider } = params;
  const secPath = `tracker_users/${uid}/private/security`;
  const nowIso = new Date().toISOString();
  const nextExpiryIso = saveTotpVerifiedSession(uid);
  try {
    await setDoc(doc(db, 'tracker_users', uid, 'private', 'security'), {
      uid,
      totpEnabled: true,
      totpSecret,
      totpLastUsedStep,
      recoveryCodeHashes: recoveryCodeHashes.slice(0, 8),
      setupAt: nowIso,
      lastVerifiedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
    const userPatch: Record<string, unknown> = {
      totpEnabled: true,
      recoveryCodesRemaining: recoveryCodeHashes.length,
      authenticatorVerifiedAt: nowIso,
      lastLoginAt: nowIso,
      lastActiveAt: nowIso,
      sessionExpiresAt: nextExpiryIso,
      updatedAt: serverTimestamp(),
    };
    if (provider) userPatch.lastAuthProvider = provider;
    await updateDoc(doc(db, 'tracker_users', uid), userPatch);
    return nextExpiryIso;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, secPath);
  }
}

export async function disableUserSecurityConfig(uid: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'tracker_users', uid, 'private', 'security')).catch(() => {});
    await updateDoc(doc(db, 'tracker_users', uid), {
      totpEnabled: false,
      recoveryCodesRemaining: 0,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_users/${uid}`);
  }
}

export async function updateUserSecurityAfterVerify(params: {
  uid: string;
  totpLastUsedStep?: number | null;
  recoveryCodeHashes?: string[];
  provider?: TrackerAuthProvider;
}): Promise<string> {
  const { uid, totpLastUsedStep, recoveryCodeHashes, provider } = params;
  const secPath = `tracker_users/${uid}/private/security`;
  const nowIso = new Date().toISOString();
  const nextExpiryIso = saveTotpVerifiedSession(uid);
  const patch: Record<string, unknown> = {
    lastVerifiedAt: nowIso,
    updatedAt: serverTimestamp(),
  };
  if (totpLastUsedStep !== undefined) patch.totpLastUsedStep = totpLastUsedStep;
  if (recoveryCodeHashes !== undefined) patch.recoveryCodeHashes = recoveryCodeHashes.slice(0, 8);
  try {
    await updateDoc(doc(db, 'tracker_users', uid, 'private', 'security'), patch);
    const userPatch: Record<string, unknown> = {
      authenticatorVerifiedAt: nowIso,
      lastLoginAt: nowIso,
      lastActiveAt: nowIso,
      sessionExpiresAt: nextExpiryIso,
      updatedAt: serverTimestamp(),
    };
    if (provider) userPatch.lastAuthProvider = provider;
    if (recoveryCodeHashes !== undefined) {
      userPatch.recoveryCodesRemaining = recoveryCodeHashes.length;
    }
    await updateDoc(doc(db, 'tracker_users', uid), userPatch);
    return nextExpiryIso;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, secPath);
  }
}

// =========================================================================
// CONFIG
// =========================================================================

let cachedTrackerConfig: { value: TrackerSettingsDTO; fetchedAtMs: number } | null = null;
const CONFIG_CACHE_TTL_MS = 60 * 1000;

export async function fetchTrackerConfig(forceRefresh = false): Promise<TrackerSettingsDTO> {
  if (
    !forceRefresh &&
    cachedTrackerConfig &&
    Date.now() - cachedTrackerConfig.fetchedAtMs < CONFIG_CACHE_TTL_MS
  ) {
    return cachedTrackerConfig.value;
  }
  try {
    const snap = await getDoc(doc(db, 'tracker_config', 'main'));
    const value = mapConfigDoc(snap.exists() ? (snap.data() as Record<string, unknown>) : null);
    cachedTrackerConfig = { value, fetchedAtMs: Date.now() };
    return value;
  } catch {
    return cachedTrackerConfig?.value || mapConfigDoc(null);
  }
}

export async function saveTrackerConfig(params: {
  screenshotRetentionDays: number;
  inactivityTimeoutMinutes: number;
}): Promise<TrackerSettingsDTO> {
  const retention = Math.min(365, Math.max(1, Math.round(params.screenshotRetentionDays)));
  const timeout = Math.min(60, Math.max(2, Math.round(params.inactivityTimeoutMinutes)));
  try {
    const existingSnap = await getDoc(doc(db, 'tracker_config', 'main'));
    const existingData = existingSnap.exists() ? (existingSnap.data() as Record<string, unknown>) : {};
    await setDoc(doc(db, 'tracker_config', 'main'), {
      screenshotRetentionDays: retention,
      inactivityTimeoutMinutes: timeout,
      consentVersion:
        typeof existingData.consentVersion === 'string' && existingData.consentVersion
          ? existingData.consentVersion
          : TRACKER_CONSENT_VERSION,
      lastCleanupAt: typeof existingData.lastCleanupAt === 'string' ? existingData.lastCleanupAt : null,
      lastCleanupDeletedCount:
        typeof existingData.lastCleanupDeletedCount === 'number' ? existingData.lastCleanupDeletedCount : 0,
      updatedAt: serverTimestamp(),
    });
    cachedTrackerConfig = null;
    return fetchTrackerConfig(true);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'tracker_config/main');
  }
}

// =========================================================================
// ADMIN ACCOUNT CREATION, INVITES & USER MANAGEMENT
// =========================================================================

export async function createTrackerAccountByAdmin(params: {
  usernameOrEmail: string;
  password: string;
  name: string;
  department: string;
  jobTitle: string;
  role: TrackerUserRole;
}): Promise<TrackerUserDTO> {
  const { uid, email, username } = await createAuthUserOnSecondaryApp(
    params.usernameOrEmail,
    params.password
  );
  const cleanName = sanitizeText(params.name, 80);
  const cleanDept = sanitizeText(params.department, 80) || 'Operations';
  const cleanTitle = sanitizeText(params.jobTitle, 80) || (params.role === 'admin' ? 'Administrator' : 'Team Member');
  const nowIso = new Date().toISOString();

  const payload = {
    uid,
    username: username || null,
    email,
    name: cleanName,
    department: cleanDept,
    jobTitle: cleanTitle,
    role: params.role,
    active: true,
    totpEnabled: false,
    recoveryCodesRemaining: 0,
    consentAccepted: params.role === 'admin',
    consentAcceptedAt: params.role === 'admin' ? nowIso : null,
    consentVersion: params.role === 'admin' ? TRACKER_CONSENT_VERSION : null,
    lastLoginAt: null,
    sessionExpiresAt: computeNextSessionExpiryIso(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'tracker_users', uid), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tracker_users/${uid}`);
  }

  return {
    id: uid,
    username: username || undefined,
    email,
    name: cleanName,
    department: cleanDept,
    jobTitle: cleanTitle,
    role: params.role,
    active: true,
    totpEnabled: false,
    recoveryCodesRemaining: 0,
    consentAccepted: params.role === 'admin',
    consentAcceptedAt: params.role === 'admin' ? nowIso : null,
    consentVersion: params.role === 'admin' ? TRACKER_CONSENT_VERSION : null,
    lastLoginAt: null,
    sessionExpiresAt: payload.sessionExpiresAt,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function createOrUpdateTrackerInvite(params: {
  email: string;
  name: string;
  department: string;
  jobTitle: string;
  role: TrackerUserRole;
  invitedBy: string;
}): Promise<TrackerInviteDTO> {
  const email = params.email.trim().toLowerCase();
  const emailHash = await hashEmailForDocId(email);
  const inviteRef = doc(db, 'tracker_invites', emailHash);
  const cleanName = sanitizeText(params.name, 80);
  const cleanDept = sanitizeText(params.department, 80) || 'Operations';
  const cleanTitle = sanitizeText(params.jobTitle, 80) || 'Team Member';

  try {
    const existingSnap = await getDoc(inviteRef);
    if (existingSnap.exists()) {
      await updateDoc(inviteRef, {
        name: cleanName,
        department: cleanDept,
        jobTitle: cleanTitle,
        role: params.role,
        active: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(inviteRef, {
        emailHash,
        email,
        name: cleanName,
        department: cleanDept,
        jobTitle: cleanTitle,
        role: params.role,
        active: true,
        invitedBy: params.invitedBy,
        claimedByUid: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    const fresh = await getDoc(inviteRef);
    return mapInviteDoc(emailHash, fresh.data() as Record<string, unknown>);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `tracker_invites/${emailHash}`);
  }
}

export async function toggleTrackerInviteActive(emailHash: string, active: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'tracker_invites', emailHash), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_invites/${emailHash}`);
  }
}

export async function deleteTrackerInvite(emailHash: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'tracker_invites', emailHash));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tracker_invites/${emailHash}`);
  }
}

export async function updateTrackerUserByAdmin(
  uid: string,
  updates: Partial<{ name: string; department: string; jobTitle: string; active: boolean }>
): Promise<void> {
  const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.name !== undefined) patch.name = sanitizeText(updates.name, 80);
  if (updates.department !== undefined) patch.department = sanitizeText(updates.department, 80);
  if (updates.jobTitle !== undefined) patch.jobTitle = sanitizeText(updates.jobTitle, 80);
  if (updates.active !== undefined) patch.active = updates.active;

  try {
    await updateDoc(doc(db, 'tracker_users', uid), patch);
    if (updates.active === false) {
      const q = query(
        collection(db, 'tracker_sessions'),
        where('employeeId', '==', uid),
        where('status', 'in', ['working', 'on_break']),
        limit(10)
      );
      const snap = await getDocs(q);
      const nowIso = new Date().toISOString();
      for (const sDoc of snap.docs) {
        await updateDoc(sDoc.ref, {
          status: 'stopped',
          stoppedAt: nowIso,
          currentSegmentStartAt: null,
          sharingActive: false,
          stopReason: 'admin_deactivated',
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_users/${uid}`);
  }
}

export async function fetchAdminEmployeesAndInvites(): Promise<{
  employees: TrackerUserDTO[];
  invites: TrackerInviteDTO[];
}> {
  try {
    const [usersSnap, invitesSnap] = await Promise.all([
      getDocs(query(collection(db, 'tracker_users'), limit(200))),
      getDocs(query(collection(db, 'tracker_invites'), limit(200))),
    ]);
    const employees = usersSnap.docs
      .map((d) => mapUserDoc(d.id, d.data() as Record<string, unknown>))
      .filter((u) => u.role === 'employee')
      .sort((a, b) => a.name.localeCompare(b.name));
    const invites = invitesSnap.docs
      .map((d) => mapInviteDoc(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { employees, invites };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'tracker_users');
  }
}

// =========================================================================
// EMPLOYEE WORKFLOWS (FIRESTORE)
// =========================================================================

async function findActiveEmployeeSession(employeeId: string): Promise<WorkSessionDTO | null> {
  const q = query(
    collection(db, 'tracker_sessions'),
    where('employeeId', '==', employeeId),
    where('status', 'in', ['working', 'on_break']),
    limit(5)
  );
  const snap = await getDocs(q);
  if (snap.empty) return null;
  const sorted = snap.docs
    .map((d) => mapSessionDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return sorted[0];
}

export async function buildEmployeeDashboard(employee: TrackerUserDTO): Promise<EmployeeDashboardDTO> {
  const settings = await fetchTrackerConfig();
  const todayPkt = getPktDateString();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const [todaySessionsSnap, todayEventsSnap, activeSession] = await Promise.all([
    getDocs(
      query(
        collection(db, 'tracker_sessions'),
        where('employeeId', '==', employee.id),
        where('datePkt', '==', todayPkt),
        limit(50)
      )
    ),
    getDocs(
      query(
        collection(db, 'tracker_events'),
        where('employeeId', '==', employee.id),
        where('datePkt', '==', todayPkt),
        limit(200)
      )
    ),
    findActiveEmployeeSession(employee.id),
  ]);

  let todayWorkSeconds = 0;
  let todayBreakSeconds = 0;
  for (const sDoc of todaySessionsSnap.docs) {
    const s = mapSessionDoc(sDoc.id, sDoc.data() as Record<string, unknown>);
    const totals = computeSessionTotals(s, nowMs, settings.inactivityTimeoutMinutes);
    todayWorkSeconds += totals.workSeconds;
    todayBreakSeconds += totals.breakSeconds;
  }

  let currentSessionWorkSeconds = 0;
  let currentSessionBreakSeconds = 0;
  let currentStatus: EmployeeDashboardDTO['currentStatus'] = 'not_working';

  if (activeSession) {
    const t = computeSessionTotals(activeSession, nowMs, settings.inactivityTimeoutMinutes);
    currentSessionWorkSeconds = t.workSeconds;
    currentSessionBreakSeconds = t.breakSeconds;
    currentStatus = activeSession.status;
  } else if (!todaySessionsSnap.empty) {
    const latest = todaySessionsSnap.docs
      .map((d) => mapSessionDoc(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    currentSessionWorkSeconds = latest.totalWorkSeconds;
    currentSessionBreakSeconds = latest.totalBreakSeconds;
    currentStatus = 'stopped';
  }

  const todayActivityLog = todayEventsSnap.docs
    .map((d) => mapEventDoc(d.id, d.data() as Record<string, unknown>))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  return {
    serverTime: nowIso,
    todayPkt,
    timezone: TRACKER_TIMEZONE,
    employee,
    currentStatus,
    activeSession,
    currentSessionWorkSeconds,
    currentSessionBreakSeconds,
    todayWorkSeconds,
    todayBreakSeconds,
    todayActivityLog,
    settings,
  };
}

export async function acceptEmployeeConsent(employee: TrackerUserDTO): Promise<EmployeeDashboardDTO> {
  const settings = await fetchTrackerConfig();
  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'tracker_users', employee.id), {
      consentAccepted: true,
      consentAcceptedAt: nowIso,
      consentVersion: settings.consentVersion,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_users/${employee.id}`);
  }
  const updated: TrackerUserDTO = {
    ...employee,
    consentAccepted: true,
    consentAcceptedAt: nowIso,
    consentVersion: settings.consentVersion,
  };
  return buildEmployeeDashboard(updated);
}

export async function startWorkShift(
  employee: TrackerUserDTO,
  sharingConfirmed: boolean
): Promise<{ event: ActivityEventDTO; session: WorkSessionDTO; dashboard: EmployeeDashboardDTO }> {
  const todayPkt = getPktDateString();
  const nowIso = new Date().toISOString();
  const existingActive = await findActiveEmployeeSession(employee.id);
  if (existingActive) {
    const dashboard = await buildEmployeeDashboard(employee);
    return {
      event: dashboard.todayActivityLog[0],
      session: existingActive,
      dashboard,
    };
  }

  const sessionId = generateId();
  const eventId = generateId();

  try {
    await setDoc(doc(db, 'tracker_sessions', sessionId), {
      id: sessionId,
      employeeId: employee.id,
      employeeName: sanitizeText(employee.name, 80),
      employeeEmail: employee.email,
      department: sanitizeText(employee.department, 80),
      datePkt: todayPkt,
      status: 'working',
      startedAt: nowIso,
      stoppedAt: null,
      lastHeartbeatAt: nowIso,
      currentSegmentStartAt: nowIso,
      totalWorkSeconds: 0,
      totalBreakSeconds: 0,
      stopReason: null,
      sharingActive: sharingConfirmed,
      sharingGapStartedAt: null,
      sharingGapCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await setDoc(doc(db, 'tracker_events', eventId), {
      id: eventId,
      sessionId,
      employeeId: employee.id,
      datePkt: todayPkt,
      type: 'start_work',
      timestamp: nowIso,
      note: 'Started work shift with entire screen shared.',
      screenshotId: null,
      gapSeconds: null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tracker_sessions/${sessionId}`);
  }

  const session: WorkSessionDTO = {
    id: sessionId,
    employeeId: employee.id,
    datePkt: todayPkt,
    status: 'working',
    startedAt: nowIso,
    stoppedAt: null,
    lastHeartbeatAt: nowIso,
    currentSegmentStartAt: nowIso,
    totalWorkSeconds: 0,
    totalBreakSeconds: 0,
    stopReason: null,
    sharingActive: sharingConfirmed,
    sharingGapStartedAt: null,
    sharingGapCount: 0,
  };
  const event: ActivityEventDTO = {
    id: eventId,
    sessionId,
    employeeId: employee.id,
    datePkt: todayPkt,
    type: 'start_work',
    timestamp: nowIso,
    note: 'Started work shift with entire screen shared.',
    screenshotId: null,
    gapSeconds: null,
  };
  const dashboard = await buildEmployeeDashboard(employee);
  return { event, session, dashboard };
}

export async function startBreakShift(
  employee: TrackerUserDTO
): Promise<{ event: ActivityEventDTO; session: WorkSessionDTO; dashboard: EmployeeDashboardDTO }> {
  const settings = await fetchTrackerConfig();
  const active = await findActiveEmployeeSession(employee.id);
  if (!active || active.status !== 'working') {
    throw new Error('You must be actively working to start a break.');
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const totals = computeSessionTotals(active, nowMs, settings.inactivityTimeoutMinutes);
  const eventId = generateId();

  try {
    await updateDoc(doc(db, 'tracker_sessions', active.id), {
      status: 'on_break',
      lastHeartbeatAt: nowIso,
      currentSegmentStartAt: nowIso,
      totalWorkSeconds: totals.workSeconds,
      totalBreakSeconds: totals.breakSeconds,
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'tracker_events', eventId), {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: 'break_start',
      timestamp: nowIso,
      note: 'Started break.',
      screenshotId: null,
      gapSeconds: null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_sessions/${active.id}`);
  }

  const dashboard = await buildEmployeeDashboard(employee);
  return {
    event: {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: 'break_start',
      timestamp: nowIso,
      note: 'Started break.',
      screenshotId: null,
      gapSeconds: null,
    },
    session: dashboard.activeSession || active,
    dashboard,
  };
}

export async function resumeWorkShift(
  employee: TrackerUserDTO,
  sharingConfirmed: boolean
): Promise<{ event: ActivityEventDTO; session: WorkSessionDTO; dashboard: EmployeeDashboardDTO }> {
  const settings = await fetchTrackerConfig();
  const active = await findActiveEmployeeSession(employee.id);
  if (!active || active.status !== 'on_break') {
    throw new Error('No active break found to resume.');
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const totals = computeSessionTotals(active, nowMs, settings.inactivityTimeoutMinutes);
  const eventId = generateId();

  try {
    await updateDoc(doc(db, 'tracker_sessions', active.id), {
      status: 'working',
      lastHeartbeatAt: nowIso,
      currentSegmentStartAt: nowIso,
      totalWorkSeconds: totals.workSeconds,
      totalBreakSeconds: totals.breakSeconds,
      sharingActive: sharingConfirmed,
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'tracker_events', eventId), {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: 'resume_work',
      timestamp: nowIso,
      note: 'Resumed work from break.',
      screenshotId: null,
      gapSeconds: null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_sessions/${active.id}`);
  }

  const dashboard = await buildEmployeeDashboard(employee);
  return {
    event: {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: 'resume_work',
      timestamp: nowIso,
      note: 'Resumed work from break.',
      screenshotId: null,
      gapSeconds: null,
    },
    session: dashboard.activeSession || active,
    dashboard,
  };
}

export async function stopWorkShift(
  employee: TrackerUserDTO
): Promise<{ event: ActivityEventDTO; session: WorkSessionDTO; dashboard: EmployeeDashboardDTO }> {
  const settings = await fetchTrackerConfig();
  const active = await findActiveEmployeeSession(employee.id);
  if (!active) {
    throw new Error('No active shift to stop.');
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const totals = computeSessionTotals(active, nowMs, settings.inactivityTimeoutMinutes);
  const eventId = generateId();

  try {
    await updateDoc(doc(db, 'tracker_sessions', active.id), {
      status: 'stopped',
      stoppedAt: nowIso,
      lastHeartbeatAt: nowIso,
      currentSegmentStartAt: null,
      totalWorkSeconds: totals.workSeconds,
      totalBreakSeconds: totals.breakSeconds,
      stopReason: 'manual',
      sharingActive: false,
      sharingGapStartedAt: null,
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'tracker_events', eventId), {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: 'stop_work',
      timestamp: nowIso,
      note: 'Stopped work shift and ended screen sharing.',
      screenshotId: null,
      gapSeconds: null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_sessions/${active.id}`);
  }

  const dashboard = await buildEmployeeDashboard(employee);
  return {
    event: {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: 'stop_work',
      timestamp: nowIso,
      note: 'Stopped work shift and ended screen sharing.',
      screenshotId: null,
      gapSeconds: null,
    },
    session: { ...active, status: 'stopped', stoppedAt: nowIso },
    dashboard,
  };
}

export async function recordEmployeeHeartbeat(
  employee: TrackerUserDTO,
  sharingActive: boolean
): Promise<EmployeeDashboardDTO> {
  const active = await findActiveEmployeeSession(employee.id);
  if (active) {
    const nowIso = new Date().toISOString();
    try {
      await updateDoc(doc(db, 'tracker_sessions', active.id), {
        lastHeartbeatAt: nowIso,
        sharingActive,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }
  }
  return buildEmployeeDashboard(employee);
}

export async function recordSharingGapEvent(
  employee: TrackerUserDTO,
  action: 'start' | 'end',
  reason: string
): Promise<EmployeeDashboardDTO> {
  const active = await findActiveEmployeeSession(employee.id);
  if (!active) return buildEmployeeDashboard(employee);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const eventId = generateId();
  let gapSeconds: number | null = null;

  try {
    if (action === 'start') {
      await updateDoc(doc(db, 'tracker_sessions', active.id), {
        sharingActive: false,
        sharingGapStartedAt: active.sharingGapStartedAt || nowIso,
        sharingGapCount: (active.sharingGapCount || 0) + 1,
        lastHeartbeatAt: nowIso,
        updatedAt: serverTimestamp(),
      });
    } else {
      if (active.sharingGapStartedAt) {
        const startedMs = Date.parse(active.sharingGapStartedAt);
        if (!Number.isNaN(startedMs) && nowMs > startedMs) {
          gapSeconds = Math.floor((nowMs - startedMs) / 1000);
        }
      }
      await updateDoc(doc(db, 'tracker_sessions', active.id), {
        sharingActive: true,
        sharingGapStartedAt: null,
        lastHeartbeatAt: nowIso,
        updatedAt: serverTimestamp(),
      });
    }

    await setDoc(doc(db, 'tracker_events', eventId), {
      id: eventId,
      sessionId: active.id,
      employeeId: employee.id,
      datePkt: active.datePkt,
      type: action === 'start' ? 'sharing_gap_start' : 'sharing_gap_end',
      timestamp: nowIso,
      note: sanitizeText(reason || (action === 'start' ? 'Screen share interrupted.' : 'Screen share resumed.'), 280),
      screenshotId: null,
      gapSeconds,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal
  }

  return buildEmployeeDashboard(employee);
}

// =========================================================================
// SCREENSHOT UPLOAD & FETCH (LOCAL private_data/screenshots VIA BEARER AUTH)
// =========================================================================

const privateShotObjectUrlCache = new Map<string, string>();
const privateShotInFlight = new Map<string, Promise<string>>();

async function getCurrentBearerToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('You must be signed in to access screenshots.');
  }
  return user.getIdToken();
}

export async function fetchPrivateScreenshotBlobUrl(downloadUrl: string): Promise<string> {
  const cached = privateShotObjectUrlCache.get(downloadUrl);
  if (cached) return cached;

  const existing = privateShotInFlight.get(downloadUrl);
  if (existing) return existing;

  const pending = (async () => {
    const token = await getCurrentBearerToken();
    const resp = await fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) {
      throw new Error(`Screenshot fetch failed (${resp.status})`);
    }
    const blob = await resp.blob();
    const objectUrl = URL.createObjectURL(blob);
    privateShotObjectUrlCache.set(downloadUrl, objectUrl);
    return objectUrl;
  })().finally(() => {
    privateShotInFlight.delete(downloadUrl);
  });

  privateShotInFlight.set(downloadUrl, pending);
  return pending;
}

export function evictPrivateScreenshotBlobUrl(downloadUrl?: string | null): void {
  if (!downloadUrl) return;
  const cached = privateShotObjectUrlCache.get(downloadUrl);
  if (cached) {
    URL.revokeObjectURL(cached);
    privateShotObjectUrlCache.delete(downloadUrl);
  }
}

export function clearPrivateScreenshotCache(): void {
  privateShotObjectUrlCache.forEach((url) => URL.revokeObjectURL(url));
  privateShotObjectUrlCache.clear();
  privateShotInFlight.clear();
}

async function deletePrivateScreenshotFile(downloadUrl: string): Promise<void> {
  const token = await getCurrentBearerToken();
  await fetch(downloadUrl, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => {});
}

export async function uploadScreenshotRecord(params: {
  employee: TrackerUserDTO;
  sessionId: string;
  eventId: string;
  eventType: ScreenshotEventType;
  imageBase64: string;
  width: number;
  height: number;
  sizeBytes: number;
  capturedAtClient: string;
}): Promise<ScreenshotMetaDTO> {
  const settings = await fetchTrackerConfig();
  const shotId = generateId();
  const datePkt = getPktDateString(new Date(params.capturedAtClient || Date.now()));
  const expiresAt = new Date(
    Date.now() + settings.screenshotRetentionDays * 24 * 60 * 60 * 1000
  ).toISOString();

  let storageBackend: 'server_private' | 'none' = 'none';
  let storagePath = '';
  let downloadUrl: string | null = null;
  let mimeType: 'image/webp' | 'image/jpeg' = params.imageBase64.includes('image/jpeg')
    ? 'image/jpeg'
    : 'image/webp';
  let sizeBytes = Math.min(3000000, Math.max(0, Math.round(params.sizeBytes || 0)));

  try {
    const token = await getCurrentBearerToken();
    const resp = await fetch('/api/tracker-screenshots/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        shotId,
        datePkt,
        imageBase64: params.imageBase64,
      }),
    });
    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({} as { error?: string }));
      throw new Error(errBody.error || `Server screenshot upload failed (${resp.status})`);
    }
    const saved = (await resp.json()) as {
      storageBackend: 'server_private';
      storagePath: string;
      downloadUrl: string;
      mimeType: 'image/webp' | 'image/jpeg';
      sizeBytes: number;
    };
    storageBackend = saved.storageBackend;
    storagePath = saved.storagePath;
    downloadUrl = saved.downloadUrl;
    mimeType = saved.mimeType;
    sizeBytes = Math.min(3000000, Math.max(0, Math.round(saved.sizeBytes || sizeBytes)));
  } catch (uploadErr) {
    console.warn(
      'Local private_data screenshot upload failed; saving metadata only:',
      uploadErr
    );
    storageBackend = 'none';
    storagePath = '';
    downloadUrl = null;
  }

  const payload = {
    id: shotId,
    employeeId: params.employee.id,
    sessionId: params.sessionId,
    eventId: params.eventId || null,
    eventType: params.eventType,
    datePkt,
    capturedAt: params.capturedAtClient || new Date().toISOString(),
    storageBackend,
    storagePath,
    downloadUrl,
    mimeType,
    sizeBytes,
    width: Math.min(10000, Math.max(0, Math.round(params.width || 0))),
    height: Math.min(10000, Math.max(0, Math.round(params.height || 0))),
    expiresAt,
    deleted: false,
    deletedAt: null,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'tracker_screenshots', shotId), payload);
    if (params.eventId) {
      await updateDoc(doc(db, 'tracker_events', params.eventId), { screenshotId: shotId }).catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tracker_screenshots/${shotId}`);
  }

  return {
    id: shotId,
    employeeId: params.employee.id,
    sessionId: params.sessionId,
    eventId: params.eventId || null,
    eventType: params.eventType,
    datePkt,
    capturedAt: payload.capturedAt,
    storageBackend,
    storagePath,
    downloadUrl,
    mimeType,
    sizeBytes: payload.sizeBytes,
    width: payload.width,
    height: payload.height,
    expiresAt,
    deleted: false,
    deletedAt: null,
  };
}

// =========================================================================
// ADMIN REAL-TIME DASHBOARD, REPORTS, CSV & CLEANUP
// =========================================================================

export function subscribeTrackerOverview(
  onData: (overview: AdminOverviewDTO) => void,
  onError: (error: Error) => void
): () => void {
  const todayPkt = getPktDateString();
  let users: TrackerUserDTO[] = [];
  let sessions: WorkSessionDTO[] = [];
  let shots: ScreenshotMetaDTO[] = [];
  let settings: TrackerSettingsDTO = cachedTrackerConfig?.value || mapConfigDoc(null);
  let hasUsers = false;
  let hasSessions = false;
  let hasShots = false;
  let initialEmitted = false;
  let emitScheduled = false;
  let cancelled = false;

  const flush = () => {
    emitScheduled = false;
    if (cancelled) return;
    initialEmitted = true;
    const nowMs = Date.now();
    const userNameMap = new Map<string, string>();
    users.forEach((u) => userNameMap.set(u.id, u.name));

    const employees = users.filter((u) => u.role === 'employee');
    let working = 0;
    let onBreak = 0;
    let offline = 0;
    let activeAccounts = 0;

    const sessionsByEmp = new Map<string, WorkSessionDTO[]>();
    for (const s of sessions) {
      const list = sessionsByEmp.get(s.employeeId);
      if (list) list.push(s);
      else sessionsByEmp.set(s.employeeId, [s]);
    }

    const activeShots: ScreenshotMetaDTO[] = [];
    const shotsByEmp = new Map<string, ScreenshotMetaDTO[]>();
    for (const sh of shots) {
      if (sh.deleted) continue;
      activeShots.push(sh);
      const list = shotsByEmp.get(sh.employeeId);
      if (list) list.push(sh);
      else shotsByEmp.set(sh.employeeId, [sh]);
    }

    const rows: AdminEmployeeOverviewDTO[] = employees.map((emp) => {
      if (emp.active) activeAccounts += 1;
      const empSessions = sessionsByEmp.get(emp.id) || [];
      const empShots = shotsByEmp.get(emp.id) || [];
      let latestShot: ScreenshotMetaDTO | null = null;
      for (const sh of empShots) {
        if (!latestShot || (sh.capturedAt || '') > (latestShot.capturedAt || '')) {
          latestShot = sh;
        }
      }

      let todayWorkSeconds = 0;
      let todayBreakSeconds = 0;
      let activeRow: WorkSessionDTO | null = null;
      let latestStopped: WorkSessionDTO | null = null;

      for (const s of empSessions) {
        const t = computeSessionTotals(s, nowMs, settings.inactivityTimeoutMinutes);
        todayWorkSeconds += t.workSeconds;
        todayBreakSeconds += t.breakSeconds;
        if (s.status === 'working' || s.status === 'on_break') {
          activeRow = s;
        } else if (!latestStopped || (s.stoppedAt || '') > (latestStopped.stoppedAt || '')) {
          latestStopped = s;
        }
      }

      const liveStatus: AdminEmployeeOverviewDTO['liveStatus'] = activeRow
        ? activeRow.status === 'working'
          ? 'working'
          : 'on_break'
        : 'offline';

      if (liveStatus === 'working') working += 1;
      else if (liveStatus === 'on_break') onBreak += 1;
      else offline += 1;

      return {
        employee: emp,
        liveStatus,
        todayWorkSeconds,
        todayBreakSeconds,
        sharingActive: Boolean(activeRow?.sharingActive),
        sharingGapCount: empSessions.reduce((acc, s) => acc + (s.sharingGapCount || 0), 0),
        lastHeartbeatAt: activeRow?.lastHeartbeatAt || latestStopped?.lastHeartbeatAt || null,
        activeStartedAt: activeRow?.startedAt || null,
        lastStoppedAt: latestStopped?.stoppedAt || null,
        todayScreenshotsCount: empShots.length,
        latestScreenshot: latestShot,
      };
    });

    const totalStorageBytes = activeShots.reduce((sum, s) => sum + (s.sizeBytes || 0), 0);
    const recentScreenshots: AdminRecentScreenshotDTO[] = activeShots
      .slice()
      .sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''))
      .slice(0, 12)
      .map((sh) => ({
        ...sh,
        employeeName: userNameMap.get(sh.employeeId) || 'Employee',
      }));

    onData({
      serverTime: new Date(nowMs).toISOString(),
      todayPkt,
      timezone: TRACKER_TIMEZONE,
      kpis: {
        totalEmployees: employees.length,
        activeAccounts,
        working,
        onBreak,
        offline,
        activeScreenshotsStored: activeShots.length,
        totalStorageBytes,
      },
      employees: rows.sort((a, b) => a.employee.name.localeCompare(b.employee.name)),
      recentScreenshots,
      settings,
    });
  };

  // Coalesce initial snapshot burst so the dashboard paints once smoothly instead of flashing 0 -> N
  const scheduleEmit = (force = false) => {
    if (cancelled) return;
    if (!force && !initialEmitted && !(hasUsers && hasSessions && hasShots)) {
      return;
    }
    if (emitScheduled) return;
    emitScheduled = true;
    queueMicrotask(flush);
  };

  const fallbackTimer = window.setTimeout(() => {
    if (!initialEmitted && (hasUsers || hasSessions || hasShots)) {
      scheduleEmit(true);
    }
  }, 180);

  const unsubs = [
    onSnapshot(
      query(collection(db, 'tracker_users'), limit(200)),
      (snap) => {
        users = snap.docs.map((d) => mapUserDoc(d.id, d.data() as Record<string, unknown>));
        hasUsers = true;
        scheduleEmit();
      },
      (err) => onError(err)
    ),
    onSnapshot(
      query(collection(db, 'tracker_sessions'), where('datePkt', '==', todayPkt), limit(300)),
      (snap) => {
        sessions = snap.docs.map((d) => mapSessionDoc(d.id, d.data() as Record<string, unknown>));
        hasSessions = true;
        scheduleEmit();
      },
      (err) => onError(err)
    ),
    onSnapshot(
      query(collection(db, 'tracker_screenshots'), where('datePkt', '==', todayPkt), limit(500)),
      (snap) => {
        shots = snap.docs.map((d) => mapScreenshotDoc(d.id, d.data() as Record<string, unknown>));
        hasShots = true;
        scheduleEmit();
      },
      (err) => onError(err)
    ),
    onSnapshot(
      doc(db, 'tracker_config', 'main'),
      (snap) => {
        settings = mapConfigDoc(snap.exists() ? (snap.data() as Record<string, unknown>) : null);
        cachedTrackerConfig = { value: settings, fetchedAtMs: Date.now() };
        if (initialEmitted) scheduleEmit();
      },
      () => {}
    ),
  ];

  return () => {
    cancelled = true;
    window.clearTimeout(fallbackTimer);
    unsubs.forEach((u) => u());
  };
}

export async function fetchAdminReports(params: {
  employeeId: string;
  startDate: string;
  endDate: string;
}): Promise<AdminReportsDTO> {
  const settings = await fetchTrackerConfig();
  const nowMs = Date.now();

  try {
    const [usersSnap, sessionsSnap, eventsSnap, shotsSnap] = await Promise.all([
      getDocs(query(collection(db, 'tracker_users'), limit(200))),
      getDocs(
        query(
          collection(db, 'tracker_sessions'),
          where('datePkt', '>=', params.startDate),
          where('datePkt', '<=', params.endDate),
          limit(500)
        )
      ),
      getDocs(
        query(
          collection(db, 'tracker_events'),
          where('datePkt', '>=', params.startDate),
          where('datePkt', '<=', params.endDate),
          limit(1000)
        )
      ),
      getDocs(
        query(
          collection(db, 'tracker_screenshots'),
          where('datePkt', '>=', params.startDate),
          where('datePkt', '<=', params.endDate),
          limit(1000)
        )
      ),
    ]);

    const userMap = new Map<string, TrackerUserDTO>();
    usersSnap.docs.forEach((d) => userMap.set(d.id, mapUserDoc(d.id, d.data() as Record<string, unknown>)));

    const eventsBySession = new Map<string, ActivityEventDTO[]>();
    eventsSnap.docs.forEach((d) => {
      const ev = mapEventDoc(d.id, d.data() as Record<string, unknown>);
      const list = eventsBySession.get(ev.sessionId) || [];
      list.push(ev);
      eventsBySession.set(ev.sessionId, list);
    });

    const shotsBySession = new Map<string, ScreenshotMetaDTO[]>();
    shotsSnap.docs.forEach((d) => {
      const sh = mapScreenshotDoc(d.id, d.data() as Record<string, unknown>);
      const list = shotsBySession.get(sh.sessionId) || [];
      list.push(sh);
      shotsBySession.set(sh.sessionId, list);
    });

    let totalWorkSeconds = 0;
    let totalBreakSeconds = 0;
    const reportSessions: AdminReportSessionDTO[] = [];

    sessionsSnap.docs.forEach((d) => {
      const raw = mapSessionDoc(d.id, d.data() as Record<string, unknown>);
      if (params.employeeId !== 'all' && raw.employeeId !== params.employeeId) return;
      const emp = userMap.get(raw.employeeId);
      const totals = computeSessionTotals(raw, nowMs, settings.inactivityTimeoutMinutes);
      totalWorkSeconds += totals.workSeconds;
      totalBreakSeconds += totals.breakSeconds;

      reportSessions.push({
        ...raw,
        employeeName: emp?.name || raw.employeeName || 'Employee',
        employeeEmail: emp?.email || raw.employeeEmail || '',
        department: emp?.department || raw.department || 'Operations',
        computedWorkSeconds: totals.workSeconds,
        computedBreakSeconds: totals.breakSeconds,
        events: (eventsBySession.get(raw.id) || []).sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
        screenshots: (shotsBySession.get(raw.id) || []).sort((a, b) => a.capturedAt.localeCompare(b.capturedAt)),
      });
    });

    reportSessions.sort((a, b) => b.startedAt.localeCompare(a.startedAt));

    return {
      serverTime: new Date(nowMs).toISOString(),
      timezone: TRACKER_TIMEZONE,
      startDate: params.startDate,
      endDate: params.endDate,
      totalWorkSeconds,
      totalBreakSeconds,
      sessions: reportSessions,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'tracker_sessions');
  }
}

export async function deleteScreenshotByAdmin(shot: ScreenshotMetaDTO): Promise<void> {
  try {
    if (shot.storageBackend === 'server_private' && shot.downloadUrl) {
      evictPrivateScreenshotBlobUrl(shot.downloadUrl);
      await deletePrivateScreenshotFile(shot.downloadUrl);
    } else if (shot.storageBackend === 'firebase_storage' && shot.storagePath) {
      await deleteObject(ref(storage, shot.storagePath)).catch(() => {});
    }
    await updateDoc(doc(db, 'tracker_screenshots', shot.id), {
      deleted: true,
      deletedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tracker_screenshots/${shot.id}`);
  }
}

export async function runExpiredScreenshotCleanup(): Promise<{
  purgedCount: number;
  settings: TrackerSettingsDTO;
}> {
  const nowIso = new Date().toISOString();
  let purgedCount = 0;

  try {
    const snap = await getDocs(
      query(
        collection(db, 'tracker_screenshots'),
        where('deleted', '==', false),
        limit(500)
      )
    );
    for (const d of snap.docs) {
      const shot = mapScreenshotDoc(d.id, d.data() as Record<string, unknown>);
      if (shot.expiresAt && shot.expiresAt <= nowIso) {
        if (shot.storageBackend === 'server_private' && shot.downloadUrl) {
          evictPrivateScreenshotBlobUrl(shot.downloadUrl);
          await deletePrivateScreenshotFile(shot.downloadUrl);
        } else if (shot.storageBackend === 'firebase_storage' && shot.storagePath) {
          await deleteObject(ref(storage, shot.storagePath)).catch(() => {});
        }
        await updateDoc(d.ref, {
          deleted: true,
          deletedAt: nowIso,
        });
        purgedCount += 1;
      }
    }

    const cfg = await fetchTrackerConfig();
    await setDoc(doc(db, 'tracker_config', 'main'), {
      screenshotRetentionDays: cfg.screenshotRetentionDays,
      inactivityTimeoutMinutes: cfg.inactivityTimeoutMinutes,
      consentVersion: cfg.consentVersion,
      lastCleanupAt: nowIso,
      lastCleanupDeletedCount: purgedCount,
      updatedAt: serverTimestamp(),
    });

    cachedTrackerConfig = null;
    return { purgedCount, settings: await fetchTrackerConfig(true) };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'tracker_screenshots');
  }
}

export function exportReportsToCsv(reports: AdminReportsDTO): void {
  const header = [
    'Date (PKT)',
    'Employee',
    'Email',
    'Department',
    'Started (PKT)',
    'Stopped (PKT)',
    'Work Duration',
    'Break Duration',
    'Status',
    'Screenshots',
    'Sharing Gaps',
  ].join(',');

  const lines = reports.sessions.map((s) =>
    [
      escapeCsvCell(s.datePkt),
      escapeCsvCell(s.employeeName),
      escapeCsvCell(s.employeeEmail),
      escapeCsvCell(s.department),
      escapeCsvCell(formatPktTime(s.startedAt)),
      escapeCsvCell(s.stoppedAt ? formatPktTime(s.stoppedAt) : 'Active'),
      escapeCsvCell(formatDurationHm(s.computedWorkSeconds)),
      escapeCsvCell(formatDurationHm(s.computedBreakSeconds)),
      escapeCsvCell(s.status),
      escapeCsvCell(s.screenshots.filter((sh) => !sh.deleted).length),
      escapeCsvCell(s.sharingGapCount),
    ].join(',')
  );

  const csv = [header, ...lines].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `spatiocore-attendance-${reports.startDate}-to-${reports.endDate}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
