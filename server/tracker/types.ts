/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type UserRole = 'admin' | 'employee';

export type WorkSessionStatus = 'working' | 'on_break' | 'stopped';

export type EmployeeLiveStatus = 'not_working' | 'working' | 'on_break' | 'stopped' | 'offline';

export type StopReason = 'manual' | 'timeout' | 'admin_deactivated' | 'admin_reset' | null;

export type ScreenshotEventType = 'start_work' | 'break_start' | 'resume_work' | 'stop_work';

export type ActivityEventType =
  | 'start_work'
  | 'break_start'
  | 'resume_work'
  | 'stop_work'
  | 'auto_stop_timeout'
  | 'sharing_gap_start'
  | 'sharing_gap_end'
  | 'consent_accepted'
  | 'browser_disconnect';

export interface TrackerUser {
  id: string;
  email: string;
  name: string;
  department: string;
  jobTitle: string;
  role: UserRole;
  passwordHash: string;
  active: boolean;
  consentAccepted: boolean;
  consentAcceptedAt: string | null;
  consentVersion: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  totpEnabled?: boolean;
  totpSecret?: string | null;
  totpLastUsedStep?: number | null;
  recoveryCodeHashes?: string[];
}

export interface PublicTrackerUser {
  id: string;
  email: string;
  name: string;
  department: string;
  jobTitle: string;
  role: UserRole;
  active: boolean;
  consentAccepted: boolean;
  consentAcceptedAt: string | null;
  consentVersion: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  totpEnabled: boolean;
  recoveryCodesRemaining: number;
}

export interface AuthSession {
  id: string;
  tokenHash: string;
  userId: string;
  role: UserRole;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
}

export interface WorkSession {
  id: string;
  employeeId: string;
  datePkt: string; // YYYY-MM-DD in Asia/Karachi
  status: WorkSessionStatus;
  startedAt: string; // ISO UTC server time
  stoppedAt: string | null; // ISO UTC server time
  lastHeartbeatAt: string; // ISO UTC server time
  currentSegmentStartAt: string | null; // start of active working or break segment
  totalWorkSeconds: number;
  totalBreakSeconds: number;
  stopReason: StopReason;
  sharingActive: boolean;
  sharingGapStartedAt: string | null;
  sharingGapCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityEvent {
  id: string;
  sessionId: string;
  employeeId: string;
  datePkt: string;
  type: ActivityEventType;
  timestamp: string; // ISO UTC server time
  note: string;
  screenshotId: string | null;
  gapSeconds: number | null;
}

export interface ScreenshotRecord {
  id: string;
  employeeId: string;
  sessionId: string;
  eventId: string | null;
  eventType: ScreenshotEventType;
  datePkt: string;
  capturedAt: string; // ISO UTC server time
  storageKey: string; // private filename inside private_data/screenshots
  mimeType: 'image/webp' | 'image/jpeg';
  sizeBytes: number;
  width: number;
  height: number;
  expiresAt: string;
  deleted: boolean;
  deletedAt: string | null;
}

export interface TrackerSettings {
  screenshotRetentionDays: number;
  inactivityTimeoutMinutes: number;
  consentVersion: string;
  adminSetupCompleted: boolean;
  lastCleanupAt: string | null;
  lastCleanupDeletedCount: number;
  updatedAt: string;
}

export interface TrackerDatabase {
  schemaVersion: number;
  users: TrackerUser[];
  authSessions: AuthSession[];
  workSessions: WorkSession[];
  activityEvents: ActivityEvent[];
  screenshots: ScreenshotRecord[];
  settings: TrackerSettings;
}

export const TRACKER_CONSTANTS = {
  SCHEMA_VERSION: 1,
  TIMEZONE: 'Asia/Karachi',
  CONSENT_VERSION: '2026-12-v1',
  DEFAULT_RETENTION_DAYS: 30,
  MIN_RETENTION_DAYS: 1,
  MAX_RETENTION_DAYS: 365,
  DEFAULT_INACTIVITY_TIMEOUT_MINUTES: 5,
  MIN_INACTIVITY_TIMEOUT_MINUTES: 2,
  MAX_INACTIVITY_TIMEOUT_MINUTES: 60,
  SESSION_TTL_HOURS: 16,
  ADMIN_SESSION_TTL_HOURS: 12,
  MAX_SCREENSHOT_BYTES: 2_500_000, // 2.5 MB max compressed image
  MIN_PASSWORD_LENGTH: 8,
  MAX_PASSWORD_LENGTH: 128,
  DEFAULT_ADMIN_EMAIL: 'spatiocoretech@outlook.com',
  TOTP_ISSUER: 'SpatioCore Tech',
  TOTP_PERIOD_SECONDS: 30,
  TOTP_DIGITS: 6,
  TOTP_CHALLENGE_TTL_MS: 5 * 60 * 1000,
  TOTP_SETUP_TTL_MS: 15 * 60 * 1000,
  RECOVERY_CODE_COUNT: 8,
} as const;
