/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type TrackerUserRole = 'admin' | 'employee';
export type EmployeeStatus = 'not_working' | 'working' | 'on_break' | 'stopped';
export type AdminLiveStatus = 'working' | 'on_break' | 'offline';
export type ScreenshotEventType = 'start_work' | 'break_start' | 'resume_work' | 'stop_work';
export type ScreenshotStorageBackend = 'firebase_storage' | 'server_private' | 'none';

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

export type TrackerAuthProvider = 'google' | 'microsoft' | 'password';

export interface TrackerLoginLogDTO {
  id: string;
  uid: string;
  email: string;
  provider: TrackerAuthProvider;
  event: 'login_verified' | 'authenticator_setup' | 'recovery_code_login' | 'session_resumed';
  authenticatorVerified: boolean;
  sessionExpiresAt: string;
  userAgent?: string | null;
  createdAt: string;
}

export interface TrackerUserDTO {
  id: string;
  username?: string;
  email: string;
  name: string;
  department: string;
  jobTitle: string;
  role: TrackerUserRole;
  active: boolean;
  consentAccepted: boolean;
  consentAcceptedAt: string | null;
  consentVersion: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  lastActiveAt?: string | null;
  lastAuthProvider?: TrackerAuthProvider | null;
  authenticatorVerifiedAt?: string | null;
  sessionExpiresAt?: string | null;
  totpEnabled?: boolean;
  recoveryCodesRemaining?: number;
}

export interface TrackerInviteDTO {
  emailHash: string;
  email: string;
  name: string;
  department: string;
  jobTitle: string;
  role: TrackerUserRole;
  active: boolean;
  invitedBy: string;
  claimedByUid: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkSessionDTO {
  id: string;
  employeeId: string;
  datePkt: string;
  status: 'working' | 'on_break' | 'stopped';
  startedAt: string;
  stoppedAt: string | null;
  lastHeartbeatAt: string;
  currentSegmentStartAt: string | null;
  totalWorkSeconds: number;
  totalBreakSeconds: number;
  stopReason: 'manual' | 'timeout' | 'admin_deactivated' | 'admin_reset' | null;
  sharingActive: boolean;
  sharingGapStartedAt: string | null;
  sharingGapCount: number;
}

export interface ActivityEventDTO {
  id: string;
  sessionId: string;
  employeeId: string;
  datePkt: string;
  type: ActivityEventType;
  timestamp: string;
  note: string;
  screenshotId: string | null;
  gapSeconds: number | null;
}

export interface ScreenshotMetaDTO {
  id: string;
  employeeId: string;
  sessionId: string;
  eventId: string | null;
  eventType: ScreenshotEventType;
  datePkt: string;
  capturedAt: string;
  storageBackend?: ScreenshotStorageBackend;
  storagePath?: string;
  downloadUrl?: string | null;
  mimeType: 'image/webp' | 'image/jpeg';
  sizeBytes: number;
  width: number;
  height: number;
  expiresAt: string;
  deleted: boolean;
  deletedAt: string | null;
}

export interface TrackerSettingsDTO {
  screenshotRetentionDays: number;
  inactivityTimeoutMinutes: number;
  consentVersion: string;
  adminSetupCompleted?: boolean;
  lastCleanupAt?: string | null;
  lastCleanupDeletedCount?: number;
  updatedAt?: string;
}

export interface EmployeeDashboardDTO {
  serverTime: string;
  todayPkt: string;
  timezone: string;
  employee: TrackerUserDTO;
  currentStatus: EmployeeStatus;
  activeSession: WorkSessionDTO | null;
  currentSessionWorkSeconds: number;
  currentSessionBreakSeconds: number;
  todayWorkSeconds: number;
  todayBreakSeconds: number;
  todayActivityLog: ActivityEventDTO[];
  settings: TrackerSettingsDTO;
}

export interface AdminEmployeeOverviewDTO {
  employee: TrackerUserDTO;
  liveStatus: AdminLiveStatus;
  todayWorkSeconds: number;
  todayBreakSeconds: number;
  sharingActive: boolean;
  sharingGapCount: number;
  lastHeartbeatAt: string | null;
  activeStartedAt: string | null;
  lastStoppedAt: string | null;
  todayScreenshotsCount: number;
  latestScreenshot?: ScreenshotMetaDTO | null;
}

export interface AdminRecentScreenshotDTO extends ScreenshotMetaDTO {
  employeeName: string;
}

export interface AdminOverviewDTO {
  serverTime: string;
  todayPkt: string;
  timezone: string;
  kpis: {
    totalEmployees: number;
    activeAccounts: number;
    working: number;
    onBreak: number;
    offline: number;
    activeScreenshotsStored: number;
    totalStorageBytes: number;
  };
  employees: AdminEmployeeOverviewDTO[];
  recentScreenshots: AdminRecentScreenshotDTO[];
  settings: TrackerSettingsDTO;
}

export interface AdminReportSessionDTO extends WorkSessionDTO {
  employeeName: string;
  employeeEmail: string;
  department: string;
  computedWorkSeconds: number;
  computedBreakSeconds: number;
  events: ActivityEventDTO[];
  screenshots: ScreenshotMetaDTO[];
}

export interface AdminReportsDTO {
  serverTime: string;
  timezone: string;
  startDate: string;
  endDate: string;
  totalWorkSeconds: number;
  totalBreakSeconds: number;
  sessions: AdminReportSessionDTO[];
}

export interface PendingScreenshotUpload {
  id: string;
  sessionId: string;
  eventId: string;
  eventType: ScreenshotEventType;
  imageBase64: string;
  width: number;
  height: number;
  sizeBytes: number;
  capturedAtClient: string;
  attempts: number;
  status: 'queued' | 'uploading' | 'failed';
  lastError: string | null;
}
