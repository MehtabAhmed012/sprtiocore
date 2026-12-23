/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const PKT_TIMEZONE = 'Asia/Karachi';

export function formatPktDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: PKT_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(d);
}

export function formatPktTimeOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: PKT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(d);
}

export function formatPktDateLabel(datePkt: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePkt)) return datePkt;
  const d = new Date(`${datePkt}T12:00:00Z`);
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: PKT_TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function getCurrentPktDateInput(serverOffsetMs = 0): string {
  const now = new Date(Date.now() + serverOffsetMs);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PKT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function formatClockTimer(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatHumanDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getEventLabel(type: string): string {
  switch (type) {
    case 'start_work':
      return 'Started Work';
    case 'break_start':
      return 'Break Started';
    case 'resume_work':
      return 'Resumed Work';
    case 'stop_work':
      return 'Stopped Work';
    case 'auto_stop_timeout':
      return 'Auto-Stopped (Timeout)';
    case 'sharing_gap_start':
      return 'Screen Sharing Gap Started';
    case 'sharing_gap_end':
      return 'Screen Sharing Restored';
    case 'consent_accepted':
      return 'Privacy Consent Accepted';
    case 'browser_disconnect':
      return 'Tab Closed / Refreshed';
    default:
      return type;
  }
}

export function getScreenshotEventLabel(type: string): string {
  switch (type) {
    case 'start_work':
      return 'Start Work';
    case 'break_start':
      return 'Break Start';
    case 'resume_work':
      return 'Resume Work';
    case 'stop_work':
      return 'Stop Work';
    default:
      return type;
  }
}
