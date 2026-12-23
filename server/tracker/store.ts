/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import type {
  ActivityEvent,
  AuthSession,
  ScreenshotRecord,
  TrackerDatabase,
  TrackerSettings,
  TrackerUser,
  WorkSession,
} from './types.ts';
import { TRACKER_CONSTANTS } from './types.ts';
import { getPktDateString } from './security.ts';

const IS_SERVERLESS_RUNTIME =
  process.env.VERCEL === '1' ||
  Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
  Boolean(process.env.NETLIFY);

export const STORAGE_MODE: 'persistent' | 'ephemeral' = IS_SERVERLESS_RUNTIME
  ? 'ephemeral'
  : 'persistent';

let resolvedDirs: { baseDir: string; dbFilePath: string; screenshotsDir: string } | null = null;

function getStoragePaths(): { baseDir: string; dbFilePath: string; screenshotsDir: string } {
  if (resolvedDirs) return resolvedDirs;

  const custom = process.env.TRACKER_DATA_DIR?.trim();
  const preferred = custom
    ? path.resolve(process.cwd(), custom)
    : IS_SERVERLESS_RUNTIME
      ? path.resolve(os.tmpdir(), 'spatiocore-tracker')
      : path.resolve(process.cwd(), 'private_data');

  let chosen = preferred;
  try {
    fs.mkdirSync(preferred, { recursive: true, mode: 0o700 });
    fs.accessSync(preferred, fs.constants.W_OK);
  } catch {
    chosen = path.resolve(os.tmpdir(), 'spatiocore-tracker');
    try {
      fs.mkdirSync(chosen, { recursive: true, mode: 0o700 });
    } catch {
      // Directory may already exist or be created on first write
    }
  }

  resolvedDirs = {
    baseDir: chosen,
    dbFilePath: path.resolve(chosen, 'tracker-db.json'),
    screenshotsDir: path.resolve(chosen, 'screenshots'),
  };
  return resolvedDirs;
}

function ensurePrivateDirectories(): void {
  const { baseDir, screenshotsDir } = getStoragePaths();
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }
  if (!fs.existsSync(screenshotsDir)) {
    fs.mkdirSync(screenshotsDir, { recursive: true, mode: 0o700 });
  }
}

function createDefaultDatabase(): TrackerDatabase {
  const now = new Date().toISOString();
  return {
    schemaVersion: TRACKER_CONSTANTS.SCHEMA_VERSION,
    users: [],
    authSessions: [],
    workSessions: [],
    activityEvents: [],
    screenshots: [],
    settings: {
      screenshotRetentionDays: TRACKER_CONSTANTS.DEFAULT_RETENTION_DAYS,
      inactivityTimeoutMinutes: TRACKER_CONSTANTS.DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
      consentVersion: TRACKER_CONSTANTS.CONSENT_VERSION,
      adminSetupCompleted: false,
      lastCleanupAt: null,
      lastCleanupDeletedCount: 0,
      updatedAt: now,
    },
  };
}

let cachedDb: TrackerDatabase | null = null;
let writeQueue: Promise<void> = Promise.resolve();

function loadDatabase(): TrackerDatabase {
  if (cachedDb) return cachedDb;
  ensurePrivateDirectories();
  const { dbFilePath } = getStoragePaths();

  if (!fs.existsSync(dbFilePath)) {
    cachedDb = createDefaultDatabase();
    persistDatabaseSync(cachedDb);
    return cachedDb;
  }

  try {
    const raw = fs.readFileSync(dbFilePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<TrackerDatabase>;
    const defaults = createDefaultDatabase();
    cachedDb = {
      schemaVersion: TRACKER_CONSTANTS.SCHEMA_VERSION,
      users: Array.isArray(parsed.users) ? parsed.users : [],
      authSessions: Array.isArray(parsed.authSessions) ? parsed.authSessions : [],
      workSessions: Array.isArray(parsed.workSessions) ? parsed.workSessions : [],
      activityEvents: Array.isArray(parsed.activityEvents) ? parsed.activityEvents : [],
      screenshots: Array.isArray(parsed.screenshots) ? parsed.screenshots : [],
      settings: {
        ...defaults.settings,
        ...(parsed.settings || {}),
      },
    };
    return cachedDb;
  } catch (err) {
    console.error('[TrackerStore] Failed to parse database file, starting fresh backup:', err);
    const backupPath = `${dbFilePath}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(dbFilePath, backupPath);
    } catch {
      // Ignore rename error
    }
    cachedDb = createDefaultDatabase();
    persistDatabaseSync(cachedDb);
    return cachedDb;
  }
}

function persistDatabaseSync(db: TrackerDatabase): void {
  ensurePrivateDirectories();
  const { dbFilePath } = getStoragePaths();
  const tmpPath = `${dbFilePath}.tmp-${crypto.randomUUID()}`;
  const serialized = JSON.stringify(db, null, 2);
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, dbFilePath);
}

export function getDb(): TrackerDatabase {
  return loadDatabase();
}

export async function mutateDb<T>(mutator: (db: TrackerDatabase) => T | Promise<T>): Promise<T> {
  let result!: T;
  const run = writeQueue.then(async () => {
    const db = loadDatabase();
    result = await mutator(db);
    persistDatabaseSync(db);
  });
  writeQueue = run.catch(() => {});
  await run;
  return result;
}

export function resolvePrivateScreenshotPath(storageKey: string): string | null {
  if (!storageKey || !/^[a-zA-Z0-9_\-]+\.(webp|jpg)$/.test(storageKey)) {
    return null;
  }
  const { screenshotsDir } = getStoragePaths();
  const resolved = path.resolve(screenshotsDir, storageKey);
  if (!resolved.startsWith(screenshotsDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function writePrivateScreenshotFile(storageKey: string, buffer: Buffer): string {
  ensurePrivateDirectories();
  const resolved = resolvePrivateScreenshotPath(storageKey);
  if (!resolved) {
    throw new Error('Invalid screenshot storage key');
  }
  const tmpPath = `${resolved}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(tmpPath, buffer, { mode: 0o600 });
  fs.renameSync(tmpPath, resolved);
  return resolved;
}

export function deletePrivateScreenshotFile(storageKey: string): boolean {
  const resolved = resolvePrivateScreenshotPath(storageKey);
  if (!resolved) return false;
  if (fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Computes exact elapsed seconds for a session up to `nowMs`.
 * If the session is open, caps the live accrual at `lastHeartbeatAt + timeout`
 * so disconnected browsers never inflate work hours.
 */
export function computeSessionTotals(
  session: WorkSession,
  nowMs: number,
  timeoutMinutes: number
): { workSeconds: number; breakSeconds: number; effectiveNowMs: number } {
  let workSeconds = Math.max(0, Math.floor(session.totalWorkSeconds));
  let breakSeconds = Math.max(0, Math.floor(session.totalBreakSeconds));

  const lastHeartbeatMs = Date.parse(session.lastHeartbeatAt) || nowMs;
  const maxAllowedMs = lastHeartbeatMs + timeoutMinutes * 60 * 1000;
  const effectiveNowMs =
    session.status === 'stopped' ? nowMs : Math.min(nowMs, maxAllowedMs);

  if (session.status !== 'stopped' && session.currentSegmentStartAt) {
    const segStartMs = Date.parse(session.currentSegmentStartAt);
    if (!Number.isNaN(segStartMs) && effectiveNowMs > segStartMs) {
      const deltaSec = Math.floor((effectiveNowMs - segStartMs) / 1000);
      if (session.status === 'working') {
        workSeconds += deltaSec;
      } else if (session.status === 'on_break') {
        breakSeconds += deltaSec;
      }
    }
  }

  return { workSeconds, breakSeconds, effectiveNowMs };
}

/**
 * Sweeps stale open sessions (closed browser / lost internet) and stops them
 * at their `lastHeartbeatAt` server timestamp — preventing endless counted hours.
 * Also purges expired auth sessions.
 */
export function sweepStaleSessionsInPlace(db: TrackerDatabase, nowDate: Date = new Date()): number {
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const timeoutMs = db.settings.inactivityTimeoutMinutes * 60 * 1000;

  // Clean expired auth tokens
  db.authSessions = db.authSessions.filter((s) => Date.parse(s.expiresAt) > nowMs);

  let closedCount = 0;
  for (const session of db.workSessions) {
    if (session.status === 'stopped') continue;

    const lastBeatMs = Date.parse(session.lastHeartbeatAt);
    if (Number.isNaN(lastBeatMs)) continue;

    if (nowMs - lastBeatMs > timeoutMs) {
      const closeIso = new Date(lastBeatMs).toISOString();

      if (session.currentSegmentStartAt) {
        const segStartMs = Date.parse(session.currentSegmentStartAt);
        if (!Number.isNaN(segStartMs) && lastBeatMs > segStartMs) {
          const deltaSec = Math.floor((lastBeatMs - segStartMs) / 1000);
          if (session.status === 'working') {
            session.totalWorkSeconds += deltaSec;
          } else if (session.status === 'on_break') {
            session.totalBreakSeconds += deltaSec;
          }
        }
      }

      session.status = 'stopped';
      session.stoppedAt = closeIso;
      session.currentSegmentStartAt = null;
      session.sharingActive = false;
      session.sharingGapStartedAt = null;
      session.stopReason = 'timeout';
      session.updatedAt = nowIso;

      const event: ActivityEvent = {
        id: crypto.randomUUID(),
        sessionId: session.id,
        employeeId: session.employeeId,
        datePkt: getPktDateString(new Date(lastBeatMs)),
        type: 'auto_stop_timeout',
        timestamp: closeIso,
        note: `Session automatically stopped after ${db.settings.inactivityTimeoutMinutes} minutes without heartbeat (browser closed or offline).`,
        screenshotId: null,
        gapSeconds: null,
      };
      db.activityEvents.push(event);
      closedCount++;
    }
  }

  return closedCount;
}

/**
 * Deletes expired screenshot files from private storage according to
 * `settings.screenshotRetentionDays`, leaving metadata marked as deleted.
 */
export function purgeExpiredScreenshotsInPlace(
  db: TrackerDatabase,
  nowDate: Date = new Date()
): number {
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const retentionMs = db.settings.screenshotRetentionDays * 24 * 60 * 60 * 1000;

  let deletedCount = 0;
  for (const shot of db.screenshots) {
    if (shot.deleted) continue;
    const capturedMs = Date.parse(shot.capturedAt);
    const expiresMs = Date.parse(shot.expiresAt);
    const shouldExpire =
      (!Number.isNaN(expiresMs) && expiresMs <= nowMs) ||
      (!Number.isNaN(capturedMs) && nowMs - capturedMs >= retentionMs);

    if (shouldExpire) {
      deletePrivateScreenshotFile(shot.storageKey);
      shot.deleted = true;
      shot.deletedAt = nowIso;
      deletedCount++;
    }
  }

  db.settings.lastCleanupAt = nowIso;
  db.settings.lastCleanupDeletedCount = deletedCount;
  return deletedCount;
}

export function recalculateScreenshotExpiriesInPlace(db: TrackerDatabase): void {
  const retentionMs = db.settings.screenshotRetentionDays * 24 * 60 * 60 * 1000;
  for (const shot of db.screenshots) {
    if (shot.deleted) continue;
    const capturedMs = Date.parse(shot.capturedAt);
    if (!Number.isNaN(capturedMs)) {
      shot.expiresAt = new Date(capturedMs + retentionMs).toISOString();
    }
  }
}

export function getActiveSessionForEmployee(
  db: TrackerDatabase,
  employeeId: string
): WorkSession | undefined {
  return db.workSessions.find(
    (s) => s.employeeId === employeeId && (s.status === 'working' || s.status === 'on_break')
  );
}

export function getLatestSessionForEmployeeOnDate(
  db: TrackerDatabase,
  employeeId: string,
  datePkt: string
): WorkSession | undefined {
  const matching = db.workSessions
    .filter((s) => s.employeeId === employeeId && s.datePkt === datePkt)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return matching[0];
}

export function getEmployeeSummaryForDate(
  db: TrackerDatabase,
  user: TrackerUser,
  datePkt: string,
  nowMs: number = Date.now()
) {
  const sessions = db.workSessions
    .filter((s) => s.employeeId === user.id && s.datePkt === datePkt)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

  let totalWorkSeconds = 0;
  let totalBreakSeconds = 0;
  let sharingGapCount = 0;

  for (const s of sessions) {
    const totals = computeSessionTotals(s, nowMs, db.settings.inactivityTimeoutMinutes);
    totalWorkSeconds += totals.workSeconds;
    totalBreakSeconds += totals.breakSeconds;
    sharingGapCount += s.sharingGapCount || 0;
  }

  const activeSession = sessions.find((s) => s.status !== 'stopped') || null;
  const lastSession = sessions.length > 0 ? sessions[sessions.length - 1] : null;

  return {
    sessions,
    activeSession,
    lastSession,
    totalWorkSeconds,
    totalBreakSeconds,
    sharingGapCount,
  };
}
