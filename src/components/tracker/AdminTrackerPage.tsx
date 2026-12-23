/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Users,
  Activity,
  FileBarChart2,
  Settings,
  UserPlus,
  Edit3,
  KeyRound,
  UserX,
  UserCheck,
  Download,
  RefreshCw,
  Trash2,
  Loader2,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Mail,
  Lock,
  Monitor,
  MonitorOff,
  X,
  Clock,
  Coffee,
  HardDrive,
  Calendar,
  Smartphone,
  Copy,
  Check,
  ArrowLeft,
} from 'lucide-react';
import QRCode from 'react-qr-code';
import TrackerShell from './TrackerShell';
import { PrivateScreenshotThumb, ScreenshotLightbox } from './ScreenshotLightbox';
import { downloadAttendanceCsv, trackerFetch, TrackerApiError } from '../../lib/trackerApi';
import { loginWithGoogle } from '../../lib/firebase';
import {
  formatBytes,
  formatClockTimer,
  formatHumanDuration,
  formatPktDateLabel,
  formatPktDateTime,
  formatPktTimeOnly,
  getCurrentPktDateInput,
  getEventLabel,
} from '../../lib/trackerTime';
import type {
  AdminLiveStatus,
  AdminOverviewDTO,
  AdminReportsDTO,
  ScreenshotMetaDTO,
  TrackerSettingsDTO,
  TrackerUserDTO,
} from '../../types/tracker';

type AdminTab = 'dashboard' | 'employees' | 'reports' | 'settings';

const LIVE_STATUS_STYLES: Record<AdminLiveStatus, { label: string; badgeClass: string; dotClass: string }> = {
  working: {
    label: 'Working',
    badgeClass: 'bg-primary/15 text-primary border-primary/30',
    dotClass: 'bg-primary animate-pulse',
  },
  on_break: {
    label: 'On Break',
    badgeClass: 'bg-accent/15 text-accent border-accent/30',
    dotClass: 'bg-accent animate-pulse',
  },
  offline: {
    label: 'Offline',
    badgeClass: 'bg-slate-500/15 text-slate-400 border-slate-500/25',
    dotClass: 'bg-slate-400',
  },
};

export default function AdminTrackerPage() {
  // Admin auth token strictly held in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [adminUser, setAdminUser] = useState<TrackerUserDTO | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);

  // Admin bootstrap status
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [totpSetupRequired, setTotpSetupRequired] = useState(false);
  const [adminEmail, setAdminEmail] = useState('spatiocoretech@outlook.com');

  // Login / Setup forms
  const [setupName, setSetupName] = useState('SpatioCore Admin');
  const [authPassword, setAuthPassword] = useState('');
  const [authConfirmPassword, setAuthConfirmPassword] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [firebaseEnabled, setFirebaseEnabled] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  // Two-Factor (Google / Microsoft Authenticator) state
  const [totpEnrollment, setTotpEnrollment] = useState<{
    setupToken: string;
    adminEmail: string;
    totpSecret: string;
    totpSecretFormatted: string;
    otpauthUri: string;
    issuer: string;
  } | null>(null);
  const [totpChallenge, setTotpChallenge] = useState<{
    challengeToken: string;
    adminEmail: string;
  } | null>(null);
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [useRecoveryCodeMode, setUseRecoveryCodeMode] = useState(false);
  const [pendingRecoveryCodes, setPendingRecoveryCodes] = useState<string[] | null>(null);
  const [pendingSessionAfterCodes, setPendingSessionAfterCodes] = useState<{
    token: string;
    user: TrackerUserDTO;
    serverTime: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Settings tab 2FA management state
  const [regenCodeInput, setRegenCodeInput] = useState('');
  const [regenLoading, setRegenLoading] = useState(false);
  const [reEnrollPassword, setReEnrollPassword] = useState('');
  const [reEnrollCurrentCode, setReEnrollCurrentCode] = useState('');
  const [reEnrollData, setReEnrollData] = useState<{
    setupToken: string;
    totpSecret: string;
    totpSecretFormatted: string;
    otpauthUri: string;
  } | null>(null);
  const [reEnrollNewCode, setReEnrollNewCode] = useState('');
  const [reEnrollBusy, setReEnrollBusy] = useState(false);

  // Navigation & Global notices
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Dashboard state
  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Employees tab state
  const [employees, setEmployees] = useState<TrackerUserDTO[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<TrackerUserDTO | null>(null);
  const [resetPasswordEmployee, setResetPasswordEmployee] = useState<TrackerUserDTO | null>(null);
  const [confirmToggleId, setConfirmToggleId] = useState<string | null>(null);
  const [empFormSubmitting, setEmpFormSubmitting] = useState(false);
  const [empForm, setEmpForm] = useState({
    name: '',
    email: '',
    department: 'GIS & Operations',
    jobTitle: 'GIS Analyst',
    password: '',
  });
  const [newPasswordInput, setNewPasswordInput] = useState('');

  // Reports tab state
  const todayDefault = getCurrentPktDateInput(serverOffsetMs);
  const [reportEmployeeFilter, setReportEmployeeFilter] = useState<string>('all');
  const [reportStartDate, setReportStartDate] = useState<string>(todayDefault);
  const [reportEndDate, setReportEndDate] = useState<string>(todayDefault);
  const [reports, setReports] = useState<AdminReportsDTO | null>(null);
  const [loadingReports, setLoadingReports] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Lightbox state
  const [lightboxShot, setLightboxShot] = useState<{
    screenshot: ScreenshotMetaDTO;
    blobUrl: string;
    employeeName: string;
  } | null>(null);

  // Settings state
  const [settings, setSettings] = useState<TrackerSettingsDTO | null>(null);
  const [retentionDaysInput, setRetentionDaysInput] = useState<number>(30);
  const [timeoutMinutesInput, setTimeoutMinutesInput] = useState<number>(5);
  const [savingSettings, setSavingSettings] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    window.setTimeout(() => {
      setNotice((curr) => (curr?.text === text ? null : curr));
    }, 6000);
  }, []);

  const syncServerTime = useCallback((serverTimeIso: string | undefined) => {
    if (!serverTimeIso) return;
    const ms = Date.parse(serverTimeIso);
    if (!Number.isNaN(ms)) {
      setServerOffsetMs(ms - Date.now());
    }
  }, []);

  const handleAuthExpiry = useCallback((err: unknown) => {
    if (err instanceof TrackerApiError && (err.status === 401 || err.status === 403)) {
      setToken(null);
      setAdminUser(null);
      setAuthError(err.message);
      return true;
    }
    return false;
  }, []);

  // Check if first-run admin setup is required
  useEffect(() => {
    let active = true;
    trackerFetch<{
      envConfigured: boolean;
      adminEmail: string;
      setupRequired: boolean;
      totpSetupRequired: boolean;
      firebaseEnabled?: boolean;
      serverTime: string;
    }>('/auth/admin/status')
      .then((res) => {
        if (!active) return;
        setSetupRequired(res.setupRequired);
        setTotpSetupRequired(res.totpSetupRequired);
        if (typeof res.firebaseEnabled === 'boolean') setFirebaseEnabled(res.firebaseEnabled);
        if (res.adminEmail) setAdminEmail(res.adminEmail);
        syncServerTime(res.serverTime);
      })
      .catch((err) => {
        if (!active) return;
        setAuthError(
          err instanceof TrackerApiError
            ? err.message
            : 'Unable to reach the tracker API server.'
        );
      })
      .finally(() => {
        if (active) setCheckingStatus(false);
      });
    return () => {
      active = false;
    };
  }, [syncServerTime]);

  const fetchOverview = useCallback(
    async (authToken: string) => {
      setLoadingOverview(true);
      try {
        const res = await trackerFetch<AdminOverviewDTO>('/admin/overview', {
          token: authToken,
        });
        syncServerTime(res.serverTime);
        setOverview(res);
        setSettings(res.settings);
        setRetentionDaysInput(res.settings.screenshotRetentionDays);
        setTimeoutMinutesInput(res.settings.inactivityTimeoutMinutes);
      } catch (err) {
        if (!handleAuthExpiry(err)) {
          showNotice('error', err instanceof Error ? err.message : 'Failed to load dashboard.');
        }
      } finally {
        setLoadingOverview(false);
      }
    },
    [handleAuthExpiry, showNotice, syncServerTime]
  );

  const fetchEmployees = useCallback(
    async (authToken: string) => {
      setLoadingEmployees(true);
      try {
        const res = await trackerFetch<{ employees: TrackerUserDTO[] }>('/admin/employees', {
          token: authToken,
        });
        setEmployees(res.employees);
      } catch (err) {
        if (!handleAuthExpiry(err)) {
          showNotice('error', err instanceof Error ? err.message : 'Failed to load employees.');
        }
      } finally {
        setLoadingEmployees(false);
      }
    },
    [handleAuthExpiry, showNotice]
  );

  const fetchReports = useCallback(
    async (authToken: string, empId = reportEmployeeFilter, start = reportStartDate, end = reportEndDate) => {
      setLoadingReports(true);
      try {
        const qs = new URLSearchParams();
        if (empId && empId !== 'all') qs.set('employeeId', empId);
        qs.set('startDate', start);
        qs.set('endDate', end);
        const res = await trackerFetch<AdminReportsDTO>(`/admin/reports?${qs.toString()}`, {
          token: authToken,
        });
        syncServerTime(res.serverTime);
        setReports(res);
      } catch (err) {
        if (!handleAuthExpiry(err)) {
          showNotice('error', err instanceof Error ? err.message : 'Failed to load attendance report.');
        }
      } finally {
        setLoadingReports(false);
      }
    },
    [handleAuthExpiry, reportEmployeeFilter, reportEndDate, reportStartDate, showNotice, syncServerTime]
  );

  const fetchSettings = useCallback(
    async (authToken: string) => {
      try {
        const res = await trackerFetch<{ settings: TrackerSettingsDTO }>('/admin/settings', {
          token: authToken,
        });
        setSettings(res.settings);
        setRetentionDaysInput(res.settings.screenshotRetentionDays);
        setTimeoutMinutesInput(res.settings.inactivityTimeoutMinutes);
      } catch (err) {
        handleAuthExpiry(err);
      }
    },
    [handleAuthExpiry]
  );

  // Initial load on login
  useEffect(() => {
    if (!token) return;
    void fetchOverview(token);
    void fetchEmployees(token);
    void fetchReports(token);
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  // Optional 30s live dashboard auto-refresh
  useEffect(() => {
    if (!token || activeTab !== 'dashboard' || !autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchOverview(token);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [token, activeTab, autoRefresh, fetchOverview]);

  // Handlers: Auth (Fixed Email + Password + Google / Microsoft Authenticator 2FA)
  const handleAdminSetupInit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (authPassword !== authConfirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const res = await trackerFetch<{
        setupToken: string;
        adminEmail: string;
        totpSecret: string;
        totpSecretFormatted: string;
        otpauthUri: string;
        issuer: string;
      }>('/auth/admin/setup-init', {
        method: 'POST',
        body: JSON.stringify({
          name: setupName.trim() || 'SpatioCore Admin',
          email: adminEmail,
          password: authPassword,
        }),
      });
      setTotpEnrollment(res);
      setTotpCodeInput('');
      setAuthPassword('');
      setAuthConfirmPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to start admin setup.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleConfirmTotpEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpEnrollment) return;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await trackerFetch<{
        token: string;
        user: TrackerUserDTO;
        recoveryCodes: string[];
        serverTime: string;
      }>('/auth/admin/setup-confirm', {
        method: 'POST',
        body: JSON.stringify({
          setupToken: totpEnrollment.setupToken,
          totpCode: totpCodeInput.replace(/\s+/g, ''),
        }),
      });
      setTotpEnrollment(null);
      setTotpCodeInput('');
      setSetupRequired(false);
      setTotpSetupRequired(false);
      setPendingRecoveryCodes(res.recoveryCodes);
      setPendingSessionAfterCodes({
        token: res.token,
        user: res.user,
        serverTime: res.serverTime,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid authenticator code.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleEnterDashboardAfterRecoveryCodes = () => {
    if (!pendingSessionAfterCodes) return;
    setToken(pendingSessionAfterCodes.token);
    setAdminUser(pendingSessionAfterCodes.user);
    syncServerTime(pendingSessionAfterCodes.serverTime);
    setPendingRecoveryCodes(null);
    setPendingSessionAfterCodes(null);
    showNotice('success', 'Admin account secured with Google / Microsoft Authenticator 2FA.');
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await trackerFetch<{
        requiresTwoFactor?: boolean;
        challengeToken?: string;
        requiresTotpEnrollment?: boolean;
        setupToken?: string;
        adminEmail?: string;
        totpSecret?: string;
        totpSecretFormatted?: string;
        otpauthUri?: string;
        issuer?: string;
      }>('/auth/admin/login', {
        method: 'POST',
        body: JSON.stringify({ email: adminEmail, password: authPassword }),
      });

      setAuthPassword('');

      if (res.requiresTotpEnrollment && res.setupToken && res.otpauthUri && res.totpSecret) {
        setTotpEnrollment({
          setupToken: res.setupToken,
          adminEmail: res.adminEmail || adminEmail,
          totpSecret: res.totpSecret,
          totpSecretFormatted: res.totpSecretFormatted || res.totpSecret,
          otpauthUri: res.otpauthUri,
          issuer: res.issuer || 'SpatioCore Tech',
        });
        setTotpCodeInput('');
        return;
      }

      if (res.requiresTwoFactor && res.challengeToken) {
        setTotpChallenge({
          challengeToken: res.challengeToken,
          adminEmail: res.adminEmail || adminEmail,
        });
        setTotpCodeInput('');
        setUseRecoveryCodeMode(false);
        return;
      }

      setAuthError('Unexpected response from server. Please try again.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid admin credentials.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleAdminGoogleLogin = async () => {
    setAuthError(null);
    setGoogleSubmitting(true);
    try {
      const cred = await loginWithGoogle();
      const idToken = await cred.user.getIdToken();
      const res = await trackerFetch<{
        requiresTwoFactor?: boolean;
        challengeToken?: string;
        adminEmail?: string;
        token?: string;
        user?: TrackerUserDTO;
        serverTime?: string;
      }>('/auth/admin/firebase', {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      });

      if (res.requiresTwoFactor && res.challengeToken) {
        setTotpChallenge({
          challengeToken: res.challengeToken,
          adminEmail: res.adminEmail || cred.user.email || adminEmail,
        });
        setTotpCodeInput('');
        setUseRecoveryCodeMode(false);
        return;
      }

      if (res.token && res.user) {
        setToken(res.token);
        setAdminUser(res.user);
        syncServerTime(res.serverTime);
        return;
      }

      setAuthError('Unexpected response from server. Please try again.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const handleVerifyTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpChallenge) return;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await trackerFetch<{
        token: string;
        user: TrackerUserDTO;
        serverTime: string;
      }>('/auth/admin/verify-2fa', {
        method: 'POST',
        body: JSON.stringify({
          challengeToken: totpChallenge.challengeToken,
          code: totpCodeInput.trim(),
          isRecoveryCode: useRecoveryCodeMode,
        }),
      });
      setToken(res.token);
      setAdminUser(res.user);
      syncServerTime(res.serverTime);
      setTotpChallenge(null);
      setTotpCodeInput('');
      setUseRecoveryCodeMode(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const copyToClipboard = async (text: string, type: 'key' | 'codes') => {
    try {
      await navigator.clipboard.writeText(text);
      if (type === 'key') {
        setCopiedKey(true);
        window.setTimeout(() => setCopiedKey(false), 2500);
      } else {
        setCopiedCodes(true);
        window.setTimeout(() => setCopiedCodes(false), 2500);
      }
    } catch {
      showNotice('error', 'Could not copy automatically. Please select and copy manually.');
    }
  };

  const downloadRecoveryCodesFile = (codes: string[]) => {
    const content = [
      'SpatioCore Tech — Work Tracker Admin Recovery Codes',
      `Account: ${adminEmail}`,
      `Generated: ${new Date().toISOString()}`,
      '',
      'Each code can be used ONCE if you lose access to Google or Microsoft Authenticator.',
      '',
      ...codes,
      '',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'spatiocore-admin-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleRegenerateRecoveryCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setRegenLoading(true);
    try {
      const res = await trackerFetch<{ recoveryCodes: string[]; user: TrackerUserDTO }>(
        '/admin/security/recovery-codes',
        {
          method: 'POST',
          token,
          body: JSON.stringify({ totpCode: regenCodeInput.replace(/\s+/g, '') }),
        }
      );
      setAdminUser(res.user);
      setRegenCodeInput('');
      setPendingRecoveryCodes(res.recoveryCodes);
      showNotice('success', 'New recovery codes generated. Save them securely.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to regenerate recovery codes.');
    } finally {
      setRegenLoading(false);
    }
  };

  const handleStartReEnrollTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setReEnrollBusy(true);
    try {
      const res = await trackerFetch<{
        setupToken: string;
        totpSecret: string;
        totpSecretFormatted: string;
        otpauthUri: string;
      }>('/admin/security/totp/reset-init', {
        method: 'POST',
        token,
        body: JSON.stringify({
          currentPassword: reEnrollPassword,
          currentTotpCode: reEnrollCurrentCode.replace(/\s+/g, ''),
        }),
      });
      setReEnrollData(res);
      setReEnrollPassword('');
      setReEnrollCurrentCode('');
      setReEnrollNewCode('');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not start authenticator re-pairing.');
    } finally {
      setReEnrollBusy(false);
    }
  };

  const handleConfirmReEnrollTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !reEnrollData) return;
    setReEnrollBusy(true);
    try {
      const res = await trackerFetch<{ user: TrackerUserDTO; recoveryCodes: string[] }>(
        '/admin/security/totp/reset-confirm',
        {
          method: 'POST',
          token,
          body: JSON.stringify({
            setupToken: reEnrollData.setupToken,
            totpCode: reEnrollNewCode.replace(/\s+/g, ''),
          }),
        }
      );
      setAdminUser(res.user);
      setReEnrollData(null);
      setReEnrollNewCode('');
      setPendingRecoveryCodes(res.recoveryCodes);
      showNotice('success', 'Authenticator app updated and new recovery codes issued.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setReEnrollBusy(false);
    }
  };

  const handleLogout = async () => {
    const oldToken = token;
    setToken(null);
    setAdminUser(null);
    setOverview(null);
    setReports(null);
    setEmployees([]);
    setLightboxShot(null);
    setTotpChallenge(null);
    setTotpEnrollment(null);
    setPendingRecoveryCodes(null);
    setPendingSessionAfterCodes(null);
    setTotpCodeInput('');
    if (oldToken) {
      try {
        await trackerFetch('/auth/logout', { method: 'POST', token: oldToken });
      } catch {
        // Ignore
      }
    }
  };

  // Handlers: Employees
  const openAddEmployeeModal = () => {
    setEmpForm({
      name: '',
      email: '',
      department: 'GIS & Operations',
      jobTitle: 'GIS Analyst',
      password: '',
    });
    setShowAddModal(true);
  };

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setEmpFormSubmitting(true);
    try {
      await trackerFetch('/admin/employees', {
        method: 'POST',
        token,
        body: JSON.stringify(empForm),
      });
      setShowAddModal(false);
      showNotice('success', `Employee "${empForm.name}" created.`);
      await Promise.all([fetchEmployees(token), fetchOverview(token)]);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to create employee.');
    } finally {
      setEmpFormSubmitting(false);
    }
  };

  const handleUpdateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !editingEmployee) return;
    setEmpFormSubmitting(true);
    try {
      await trackerFetch(`/admin/employees/${editingEmployee.id}`, {
        method: 'PATCH',
        token,
        body: JSON.stringify({
          name: empForm.name,
          email: empForm.email,
          department: empForm.department,
          jobTitle: empForm.jobTitle,
        }),
      });
      setEditingEmployee(null);
      showNotice('success', `Updated "${empForm.name}".`);
      await Promise.all([fetchEmployees(token), fetchOverview(token)]);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update employee.');
    } finally {
      setEmpFormSubmitting(false);
    }
  };

  const handleToggleEmployeeActive = async (emp: TrackerUserDTO) => {
    if (!token) return;
    try {
      await trackerFetch(`/admin/employees/${emp.id}`, {
        method: 'PATCH',
        token,
        body: JSON.stringify({ active: !emp.active }),
      });
      setConfirmToggleId(null);
      showNotice(
        'success',
        emp.active
          ? `${emp.name} has been deactivated and signed out.`
          : `${emp.name} has been reactivated.`
      );
      await Promise.all([fetchEmployees(token), fetchOverview(token)]);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update account status.');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !resetPasswordEmployee) return;
    setEmpFormSubmitting(true);
    try {
      await trackerFetch(`/admin/employees/${resetPasswordEmployee.id}/reset-password`, {
        method: 'POST',
        token,
        body: JSON.stringify({ newPassword: newPasswordInput }),
      });
      const targetName = resetPasswordEmployee.name;
      setResetPasswordEmployee(null);
      setNewPasswordInput('');
      showNotice('success', `Password reset for ${targetName}. They will need to sign in again.`);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to reset password.');
    } finally {
      setEmpFormSubmitting(false);
    }
  };

  // Handlers: Reports & Screenshots
  const handleExportCsv = async () => {
    if (!token) return;
    setExportingCsv(true);
    try {
      await downloadAttendanceCsv(token, {
        employeeId: reportEmployeeFilter,
        startDate: reportStartDate,
        endDate: reportEndDate,
      });
      showNotice('success', 'Attendance CSV downloaded.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to export CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleDeleteScreenshot = async (screenshotId: string) => {
    if (!token) return;
    try {
      await trackerFetch(`/admin/screenshots/${screenshotId}`, {
        method: 'DELETE',
        token,
      });
      setLightboxShot(null);
      showNotice('success', 'Screenshot permanently deleted from private storage.');
      await Promise.all([fetchReports(token), fetchOverview(token)]);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to delete screenshot.');
    }
  };

  // Handlers: Settings
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSavingSettings(true);
    try {
      const res = await trackerFetch<{ settings: TrackerSettingsDTO; purgedCount: number }>(
        '/admin/settings',
        {
          method: 'PATCH',
          token,
          body: JSON.stringify({
            screenshotRetentionDays: Number(retentionDaysInput),
            inactivityTimeoutMinutes: Number(timeoutMinutesInput),
          }),
        }
      );
      setSettings(res.settings);
      showNotice(
        'success',
        `Settings saved.${res.purgedCount > 0 ? ` Purged ${res.purgedCount} expired screenshot(s).` : ''}`
      );
      void fetchOverview(token);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRunCleanupNow = async () => {
    if (!token) return;
    setCleaningUp(true);
    try {
      const res = await trackerFetch<{ purgedCount: number; settings: TrackerSettingsDTO }>(
        '/admin/screenshots/cleanup',
        {
          method: 'POST',
          token,
        }
      );
      setSettings(res.settings);
      showNotice(
        'success',
        `Cleanup finished. Deleted ${res.purgedCount} expired screenshot${res.purgedCount === 1 ? '' : 's'}.`
      );
      await Promise.all([fetchOverview(token), fetchReports(token)]);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Cleanup failed.');
    } finally {
      setCleaningUp(false);
    }
  };

  // Loading state before showing Login vs First-Run Setup
  if (checkingStatus) {
    return (
      <TrackerShell
        title="Tracker Admin Console"
        subtitle="Verifying administrator configuration…"
        badgeText="Admin RBAC"
      >
        <div className="flex items-center justify-center py-24 text-primary">
          <Loader2 size={28} className="animate-spin" />
        </div>
      </TrackerShell>
    );
  }

  // Unauthenticated: First-Run Setup (Password + QR Authenticator), Recovery Codes Step, or 2-Step Login
  if (!token || !adminUser) {
    // One-time Recovery Codes Screen right after completing first-time Authenticator pairing
    if (pendingRecoveryCodes && pendingSessionAfterCodes) {
      return (
        <TrackerShell
          title="Save Recovery Codes"
          subtitle="Store these one-time backup codes somewhere safe in case you lose access to Google or Microsoft Authenticator."
          badgeText="2FA Activated"
          serverOffsetMs={serverOffsetMs}
        >
          <div className="max-w-lg mx-auto mt-8 bg-card-base border border-primary/35 rounded-2xl overflow-hidden shadow-2xl">
            <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
            <div className="p-6 sm:p-8 space-y-5">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary shrink-0">
                  <CheckCircle2 size={22} />
                </div>
                <div>
                  <span className="font-mono text-[10px] tracking-[2px] uppercase text-primary block">
                    Authenticator Verified
                  </span>
                  <h2 className="font-display text-lg font-bold text-text-base">
                    Backup Recovery Codes
                  </h2>
                  <p className="text-xs text-text-muted mt-1 leading-relaxed">
                    Each code works <strong>once</strong> if your phone is lost. They are shown only now.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl p-4 font-mono text-xs sm:text-sm text-text-base text-center">
                {pendingRecoveryCodes.map((code) => (
                  <div
                    key={code}
                    className="py-1.5 px-2 rounded-lg bg-bg-base/70 border border-primary/20 select-all"
                  >
                    {code}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => void copyToClipboard(pendingRecoveryCodes.join('\n'), 'codes')}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-primary/30 bg-primary/10 text-primary font-mono text-xs uppercase tracking-wider hover:bg-primary/20 cursor-pointer"
                >
                  {copiedCodes ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedCodes ? 'Copied' : 'Copy All'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadRecoveryCodesFile(pendingRecoveryCodes)}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-secondary/30 bg-secondary/10 text-secondary font-mono text-xs uppercase tracking-wider hover:bg-secondary/20 cursor-pointer"
                >
                  <Download size={14} />
                  <span>Download .txt</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleEnterDashboardAfterRecoveryCodes}
                className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 cursor-pointer"
              >
                I Have Saved My Codes — Open Dashboard
              </button>
            </div>
          </div>
        </TrackerShell>
      );
    }

    // Step 2 of First-Time Setup (or Env-Password First Pairing): Pair Google or Microsoft Authenticator
    if (totpEnrollment) {
      return (
        <TrackerShell
          title="Pair Authenticator App"
          subtitle="Scan the QR code below with Google Authenticator or Microsoft Authenticator to protect the admin account."
          badgeText="2FA Setup"
          serverOffsetMs={serverOffsetMs}
        >
          <div className="max-w-lg mx-auto mt-8 bg-card-base border border-primary/35 rounded-2xl overflow-hidden shadow-2xl">
            <div className="h-1 w-full bg-gradient-to-r from-secondary via-primary to-accent" />
            <div className="p-6 sm:p-8 space-y-5">
              <div className="space-y-1">
                <span className="font-mono text-[10px] tracking-[2px] uppercase text-primary block">
                  Step 2 of 2 · Google or Microsoft Authenticator
                </span>
                <h2 className="font-display text-xl font-bold text-text-base">
                  Connect Your Authenticator App
                </h2>
                <p className="text-xs text-text-muted leading-relaxed">
                  Open <strong>Google Authenticator</strong> or <strong>Microsoft Authenticator</strong>, tap <strong>+</strong> (Add account → Scan QR code), and scan below for{' '}
                  <strong className="text-text-base">{totpEnrollment.adminEmail}</strong>.
                </p>
              </div>

              {authError && (
                <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs flex items-start gap-2.5">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}

              <div className="flex flex-col items-center gap-3 p-5 rounded-2xl bg-white border border-black/10">
                <QRCode value={totpEnrollment.otpauthUri} size={184} level="M" />
                <span className="font-mono text-[10px] uppercase tracking-wider text-slate-600">
                  Works with Google &amp; Microsoft Authenticator
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Or enter this setup key manually
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyToClipboard(totpEnrollment.totpSecret, 'key')}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-primary hover:underline cursor-pointer"
                  >
                    {copiedKey ? <Check size={12} /> : <Copy size={12} />}
                    {copiedKey ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="font-mono text-xs sm:text-sm tracking-widest text-text-base break-all select-all">
                  {totpEnrollment.totpSecretFormatted}
                </div>
              </div>

              <form onSubmit={handleConfirmTotpEnrollment} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Enter 6-Digit Code From App
                  </label>
                  <div className="relative">
                    <Smartphone size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9\s]{6,7}"
                      required
                      autoFocus
                      maxLength={7}
                      autoComplete="one-time-code"
                      value={totpCodeInput}
                      onChange={(e) => setTotpCodeInput(e.target.value)}
                      placeholder="123456"
                      className="w-full pl-10 pr-4 py-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-lg font-mono tracking-[6px] text-center text-text-base"
                    />
                  </div>
                </div>

                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setTotpEnrollment(null);
                      setTotpCodeInput('');
                      setAuthError(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-3 rounded-xl border border-black/15 dark:border-white/15 text-xs font-mono text-text-muted hover:text-text-base cursor-pointer"
                  >
                    <ArrowLeft size={14} /> Back
                  </button>
                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="flex-1 py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {authSubmitting ? (
                      <>
                        <Loader2 size={15} className="animate-spin" />
                        <span>Verifying…</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck size={16} />
                        <span>Verify &amp; Activate Admin</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </TrackerShell>
      );
    }

    // Step 2 of Login: Enter 6-digit Authenticator Code (Google or Microsoft) OR Recovery Code
    if (totpChallenge) {
      return (
        <TrackerShell
          title="Authenticator Verification"
          subtitle="Enter the 6-digit verification code from Google Authenticator or Microsoft Authenticator."
          badgeText="2FA Required"
          serverOffsetMs={serverOffsetMs}
        >
          <div className="max-w-md mx-auto mt-8 sm:mt-12 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
            <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
            <div className="p-6 sm:p-8 space-y-5">
              <div className="space-y-1.5">
                <span className="font-mono text-[10px] tracking-[2px] uppercase text-primary block">
                  Two-Factor Authentication
                </span>
                <h2 className="font-display text-xl font-bold text-text-base">
                  {useRecoveryCodeMode ? 'Enter Recovery Code' : 'Verify With Authenticator App'}
                </h2>
                <p className="text-xs text-text-muted leading-relaxed">
                  {useRecoveryCodeMode ? (
                    <>Enter one of your single-use backup codes for <strong className="text-text-base">{totpChallenge.adminEmail}</strong>.</>
                  ) : (
                    <>Open <strong>Google Authenticator</strong> or <strong>Microsoft Authenticator</strong> and enter the 6-digit code for <strong className="text-text-base">{totpChallenge.adminEmail}</strong>.</>
                  )}
                </p>
              </div>

              {authError && (
                <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs flex items-start gap-2.5">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}

              <form onSubmit={handleVerifyTwoFactor} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    {useRecoveryCodeMode ? 'Recovery Code' : '6-Digit Code'}
                  </label>
                  <div className="relative">
                    <Smartphone size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
                    <input
                      type="text"
                      required
                      autoFocus
                      autoComplete="one-time-code"
                      inputMode={useRecoveryCodeMode ? 'text' : 'numeric'}
                      value={totpCodeInput}
                      onChange={(e) => setTotpCodeInput(e.target.value)}
                      placeholder={useRecoveryCodeMode ? 'XXXX-XXXX-XXXX' : '123456'}
                      className={`w-full pl-10 pr-4 py-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none font-mono text-center text-text-base ${
                        useRecoveryCodeMode ? 'text-sm tracking-[2px] uppercase' : 'text-lg tracking-[6px]'
                      }`}
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                >
                  {authSubmitting ? (
                    <>
                      <Loader2 size={15} className="animate-spin" />
                      <span>Verifying…</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={16} />
                      <span>Verify &amp; Sign In</span>
                    </>
                  )}
                </button>
              </form>

              <div className="pt-3 border-t border-black/10 dark:border-white/10 flex items-center justify-between text-[11px] font-mono">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecoveryCodeMode((v) => !v);
                    setTotpCodeInput('');
                    setAuthError(null);
                  }}
                  className="text-secondary hover:underline cursor-pointer"
                >
                  {useRecoveryCodeMode ? 'Use Authenticator App' : 'Lost phone? Use Recovery Code'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTotpChallenge(null);
                    setTotpCodeInput('');
                    setAuthError(null);
                  }}
                  className="text-text-muted hover:text-text-base cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </TrackerShell>
      );
    }

    // Step 1: First-Time Password Setup OR Normal Password Sign-In
    return (
      <TrackerShell
        title="Tracker Admin Console"
        subtitle={
          setupRequired
            ? 'Set your first-time admin password and pair Google or Microsoft Authenticator.'
            : 'Administrator sign-in protected by password and Google / Microsoft Authenticator.'
        }
        badgeText="Admin Only"
        serverOffsetMs={serverOffsetMs}
      >
        <div className="max-w-md mx-auto mt-8 sm:mt-12 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-secondary via-primary to-accent" />
          <div className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <span className="font-mono text-[10px] tracking-[2px] uppercase text-secondary block">
                {setupRequired
                  ? 'First-Time Setup · Step 1 of 2'
                  : totpSetupRequired
                  ? 'Authenticator Pairing Pending'
                  : 'Two-Factor Admin Sign In'}
              </span>
              <h2 className="font-display text-xl font-bold text-text-base">
                {setupRequired ? 'Set Admin Password' : 'Admin Sign In'}
              </h2>
              <p className="text-xs text-text-muted leading-relaxed">
                {setupRequired
                  ? 'Create a strong password for the authorized admin email below. Next, you will scan a QR code using Google Authenticator or Microsoft Authenticator to activate the account.'
                  : totpSetupRequired
                  ? 'Enter your admin password to continue to Google or Microsoft Authenticator pairing.'
                  : 'Enter your password first, then verify with Google Authenticator or Microsoft Authenticator.'}
              </p>
            </div>

            {authError && (
              <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs flex items-start gap-2.5">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            <form onSubmit={setupRequired ? handleAdminSetupInit : handleAdminLogin} className="space-y-4">
              {setupRequired && (
                <div className="space-y-1.5">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Admin Display Name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    placeholder="SpatioCore Admin"
                    className="w-full px-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Authorized Admin Email
                </label>
                <div className="relative">
                  <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-primary" />
                  <input
                    type="email"
                    readOnly
                    value={adminEmail}
                    autoComplete="username"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-primary/5 border border-primary/25 text-sm font-mono text-text-base cursor-default focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  {setupRequired ? 'Set New Password' : 'Password'}
                </label>
                <div className="relative">
                  <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="password"
                    required
                    minLength={setupRequired ? 8 : 1}
                    autoComplete={setupRequired ? 'new-password' : 'current-password'}
                    value={authPassword}
                    onChange={(e) => setAuthPassword(e.target.value)}
                    placeholder={setupRequired ? 'Minimum 8 characters' : 'Enter admin password'}
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              </div>

              {setupRequired && (
                <div className="space-y-1.5">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Confirm Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={authConfirmPassword}
                    onChange={(e) => setAuthConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full px-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center justify-center gap-2 cursor-pointer"
              >
                {authSubmitting ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>{setupRequired ? 'Preparing QR Code…' : 'Checking Password…'}</span>
                  </>
                ) : (
                  <>
                    <Smartphone size={16} />
                    <span>
                      {setupRequired ? 'Next: Pair Authenticator App' : 'Continue to Authenticator'}
                    </span>
                  </>
                )}
              </button>
            </form>

            {firebaseEnabled && (
              <div className="space-y-3">
                <div className="relative flex items-center justify-center">
                  <div className="w-full border-t border-black/10 dark:border-white/10" />
                  <span className="absolute bg-card-base px-2.5 font-mono text-[10px] uppercase tracking-widest text-text-muted">
                    Or
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleAdminGoogleLogin()}
                  disabled={googleSubmitting || authSubmitting}
                  className="w-full py-2.5 rounded-xl border border-black/15 dark:border-white/15 bg-black/5 dark:bg-white/5 hover:border-primary/45 text-text-base font-semibold text-xs uppercase tracking-wider disabled:opacity-50 transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  {googleSubmitting ? (
                    <>
                      <Loader2 size={14} className="animate-spin text-primary" />
                      <span>Verifying Google Account…</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={15} className="text-primary" />
                      <span>Continue with Google (Firebase)</span>
                    </>
                  )}
                </button>
              </div>
            )}

            <div className="pt-3 border-t border-black/10 dark:border-white/10 text-center font-mono text-[10px] uppercase tracking-wider text-text-muted">
              Supports Google / Microsoft Authenticator &amp; Firebase Auth
            </div>
          </div>
        </div>
      </TrackerShell>
    );
  }

  return (
    <TrackerShell
      title="Work Tracker Admin"
      subtitle="Live attendance status, employee account management, private screenshot timelines, CSV exports, and retention policy."
      badgeText="Admin RBAC"
      serverOffsetMs={serverOffsetMs}
      userLabel={`${adminUser.name} (Admin)`}
      onLogout={handleLogout}
      rightSlot={
        <button
          type="button"
          onClick={() => {
            void fetchOverview(token);
            void fetchEmployees(token);
            if (activeTab === 'reports') void fetchReports(token);
            if (activeTab === 'settings') void fetchSettings(token);
          }}
          className="p-2 rounded-lg border border-black/10 dark:border-white/10 hover:border-primary/40 hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
          title="Refresh data"
          aria-label="Refresh data"
        >
          <RefreshCw size={16} className={loadingOverview || loadingReports ? 'animate-spin text-primary' : 'text-text-muted'} />
        </button>
      }
    >
      <div className="space-y-6 mt-4">
        {/* Global Inline Toast Notice */}
        {notice && (
          <div
            className={`p-3.5 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
              notice.type === 'success'
                ? 'border-primary/35 bg-primary/10 text-primary'
                : 'border-red-500/35 bg-red-500/10 text-red-400'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {notice.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
              <span>{notice.text}</span>
            </div>
            <button type="button" onClick={() => setNotice(null)} className="cursor-pointer opacity-70 hover:opacity-100">
              <X size={15} />
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-black/10 dark:border-white/10 pb-3">
          {[
            { id: 'dashboard' as const, label: 'Live Dashboard', icon: Activity },
            { id: 'employees' as const, label: 'Employees', icon: Users },
            { id: 'reports' as const, label: 'Attendance & Screenshots', icon: FileBarChart2 },
            { id: 'settings' as const, label: 'Retention Settings', icon: Settings },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  if (tab.id === 'dashboard') void fetchOverview(token);
                  if (tab.id === 'employees') void fetchEmployees(token);
                  if (tab.id === 'reports') void fetchReports(token);
                  if (tab.id === 'settings') void fetchSettings(token);
                }}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl font-mono text-xs uppercase tracking-wider border transition-colors cursor-pointer ${
                  active
                    ? 'bg-primary/15 border-primary/40 text-primary font-bold'
                    : 'bg-transparent border-transparent text-text-muted hover:text-text-base hover:bg-black/5 dark:hover:bg-white/5'
                }`}
              >
                <Icon size={15} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* ============================================================
            TAB 1: LIVE DASHBOARD
        ============================================================ */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            {/* KPI Row */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-xl p-4">
                <div className="font-mono text-[10px] uppercase text-text-muted">Total Staff</div>
                <div className="font-display text-2xl font-bold text-text-base mt-1">
                  {overview?.kpis.totalEmployees ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-primary/25 rounded-xl p-4">
                <div className="font-mono text-[10px] uppercase text-primary">Working Now</div>
                <div className="font-display text-2xl font-bold text-primary mt-1">
                  {overview?.kpis.working ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-accent/25 rounded-xl p-4">
                <div className="font-mono text-[10px] uppercase text-accent">On Break</div>
                <div className="font-display text-2xl font-bold text-accent mt-1">
                  {overview?.kpis.onBreak ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-xl p-4">
                <div className="font-mono text-[10px] uppercase text-text-muted">Offline</div>
                <div className="font-display text-2xl font-bold text-text-base mt-1">
                  {overview?.kpis.offline ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-secondary/25 rounded-xl p-4">
                <div className="font-mono text-[10px] uppercase text-secondary">Screenshots</div>
                <div className="font-display text-2xl font-bold text-text-base mt-1">
                  {overview?.kpis.activeScreenshotsStored ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-xl p-4">
                <div className="font-mono text-[10px] uppercase text-text-muted flex items-center gap-1">
                  <HardDrive size={11} /> Storage
                </div>
                <div className="font-mono text-lg font-bold text-text-base mt-1.5">
                  {formatBytes(overview?.kpis.totalStorageBytes ?? 0)}
                </div>
              </div>
            </div>

            {/* Live Table */}
            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-bold uppercase tracking-wider text-text-base">
                    Live Attendance Board
                  </h2>
                  <p className="font-mono text-[11px] text-text-muted">
                    {overview ? formatPktDateLabel(overview.todayPkt) : 'Loading…'} · Pakistan Standard Time
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 font-mono text-[11px] text-text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRefresh}
                    onChange={(e) => setAutoRefresh(e.target.checked)}
                    className="accent-[#00c9a7]"
                  />
                  Auto-refresh (30s)
                </label>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-black/5 dark:bg-white/5 font-mono text-[10px] uppercase tracking-wider text-text-muted border-b border-black/10 dark:border-white/10">
                    <tr>
                      <th className="px-5 py-3">Employee</th>
                      <th className="px-4 py-3">Live Status</th>
                      <th className="px-4 py-3">Screen Share</th>
                      <th className="px-4 py-3">Today Work</th>
                      <th className="px-4 py-3">Today Break</th>
                      <th className="px-4 py-3">Gaps</th>
                      <th className="px-4 py-3">Last Heartbeat</th>
                      <th className="px-5 py-3 text-right">Timeline</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/10 dark:divide-white/10">
                    {!overview || overview.employees.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-5 py-10 text-center text-text-muted">
                          No employees created yet. Open the <strong>Employees</strong> tab to add your first employee account.
                        </td>
                      </tr>
                    ) : (
                      overview.employees.map((row) => {
                        const style = LIVE_STATUS_STYLES[row.liveStatus];
                        return (
                          <tr
                            key={row.employee.id}
                            className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                          >
                            <td className="px-5 py-3.5">
                              <div className="font-semibold text-text-base flex items-center gap-2">
                                {row.employee.name}
                                {!row.employee.active && (
                                  <span className="font-mono text-[9px] uppercase px-1.5 py-0.5 rounded bg-red-500/15 text-red-400 border border-red-500/25">
                                    Inactive
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[10px] text-text-muted">
                                {row.employee.department} · {row.employee.email}
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-mono text-[10px] uppercase ${style.badgeClass}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${style.dotClass}`} />
                                {style.label}
                              </span>
                            </td>
                            <td className="px-4 py-3.5">
                              {row.liveStatus === 'offline' ? (
                                <span className="text-text-muted font-mono text-[11px]">—</span>
                              ) : row.sharingActive ? (
                                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-primary">
                                  <Monitor size={13} /> Active
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-amber-400">
                                  <MonitorOff size={13} /> Interrupted
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-text-base tabular-nums">
                              {formatClockTimer(row.todayWorkSeconds)}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-text-muted tabular-nums">
                              {formatClockTimer(row.todayBreakSeconds)}
                            </td>
                            <td className="px-4 py-3.5 font-mono">
                              {row.sharingGapCount > 0 ? (
                                <span className="text-amber-400">{row.sharingGapCount}</span>
                              ) : (
                                <span className="text-text-muted">0</span>
                              )}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-[11px] text-text-muted">
                              {row.lastHeartbeatAt ? `${formatPktTimeOnly(row.lastHeartbeatAt)} PKT` : '—'}
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setReportEmployeeFilter(row.employee.id);
                                  setActiveTab('reports');
                                  void fetchReports(token, row.employee.id, reportStartDate, reportEndDate);
                                }}
                                className="font-mono text-[11px] text-primary hover:underline cursor-pointer"
                              >
                                View Report →
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 2: EMPLOYEES MANAGEMENT
        ============================================================ */}
        {activeTab === 'employees' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold uppercase tracking-wider text-text-base">
                  Employee Accounts
                </h2>
                <p className="text-xs text-text-muted">
                  Only administrators can create, edit, deactivate, or reset employee passwords.
                </p>
              </div>
              <button
                type="button"
                onClick={openAddEmployeeModal}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 cursor-pointer"
              >
                <UserPlus size={15} />
                <span>Add Employee</span>
              </button>
            </div>

            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-black/5 dark:bg-white/5 font-mono text-[10px] uppercase tracking-wider text-text-muted border-b border-black/10 dark:border-white/10">
                    <tr>
                      <th className="px-5 py-3">Name &amp; Title</th>
                      <th className="px-4 py-3">Email</th>
                      <th className="px-4 py-3">Department</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Consent</th>
                      <th className="px-4 py-3">Last Login</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/10 dark:divide-white/10">
                    {loadingEmployees && employees.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-primary">
                          <Loader2 size={20} className="animate-spin mx-auto" />
                        </td>
                      </tr>
                    ) : employees.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-text-muted">
                          No employee accounts yet. Click <strong>Add Employee</strong> to create one.
                        </td>
                      </tr>
                    ) : (
                      employees.map((emp) => (
                        <tr key={emp.id} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                          <td className="px-5 py-3.5">
                            <div className="font-semibold text-text-base">{emp.name}</div>
                            <div className="text-[11px] text-text-muted">{emp.jobTitle}</div>
                          </td>
                          <td className="px-4 py-3.5 font-mono text-[11px] text-text-muted">{emp.email}</td>
                          <td className="px-4 py-3.5 text-text-base">{emp.department}</td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded font-mono text-[10px] uppercase border ${
                                emp.active
                                  ? 'bg-primary/10 text-primary border-primary/25'
                                  : 'bg-red-500/10 text-red-400 border-red-500/25'
                              }`}
                            >
                              {emp.active ? 'Active' : 'Deactivated'}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 font-mono text-[11px]">
                            {emp.consentAccepted ? (
                              <span className="text-primary">Accepted</span>
                            ) : (
                              <span className="text-text-muted">Pending</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-[11px] text-text-muted">
                            {emp.lastLoginAt ? `${formatPktDateTime(emp.lastLoginAt)} PKT` : 'Never'}
                          </td>
                          <td className="px-5 py-3.5">
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => {
                                  setEmpForm({
                                    name: emp.name,
                                    email: emp.email,
                                    department: emp.department,
                                    jobTitle: emp.jobTitle,
                                    password: '',
                                  });
                                  setEditingEmployee(emp);
                                }}
                                className="p-1.5 rounded-lg border border-black/15 dark:border-white/15 hover:border-primary/40 text-text-muted hover:text-primary cursor-pointer"
                                title="Edit Employee"
                              >
                                <Edit3 size={14} />
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setNewPasswordInput('');
                                  setResetPasswordEmployee(emp);
                                }}
                                className="p-1.5 rounded-lg border border-black/15 dark:border-white/15 hover:border-secondary/40 text-text-muted hover:text-secondary cursor-pointer"
                                title="Reset Password"
                              >
                                <KeyRound size={14} />
                              </button>

                              {confirmToggleId === emp.id ? (
                                <div className="inline-flex items-center gap-1 bg-black/10 dark:bg-white/10 px-2 py-1 rounded-lg">
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleEmployeeActive(emp)}
                                    className="font-mono text-[10px] text-red-400 hover:underline cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <span className="text-text-muted">/</span>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmToggleId(null)}
                                    className="font-mono text-[10px] text-text-muted hover:text-text-base cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmToggleId(emp.id)}
                                  className={`p-1.5 rounded-lg border cursor-pointer ${
                                    emp.active
                                      ? 'border-black/15 dark:border-white/15 text-text-muted hover:text-red-400 hover:border-red-500/40'
                                      : 'border-primary/30 text-primary hover:bg-primary/10'
                                  }`}
                                  title={emp.active ? 'Deactivate Account' : 'Reactivate Account'}
                                >
                                  {emp.active ? <UserX size={14} /> : <UserCheck size={14} />}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 3: ATTENDANCE TIMELINE & PRIVATE SCREENSHOTS
        ============================================================ */}
        {activeTab === 'reports' && (
          <div className="space-y-6">
            {/* Filters Bar */}
            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-5 flex flex-wrap items-end gap-4">
              <div className="flex-1 min-w-[180px] space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Employee
                </label>
                <select
                  value={reportEmployeeFilter}
                  onChange={(e) => setReportEmployeeFilter(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base focus:border-primary focus:outline-none"
                >
                  <option value="all" className="bg-[#0a0f1e]">All Employees</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id} className="bg-[#0a0f1e]">
                      {e.name} ({e.department})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  From Date (PKT)
                </label>
                <input
                  type="date"
                  value={reportStartDate}
                  onChange={(e) => setReportStartDate(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base focus:border-primary focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  To Date (PKT)
                </label>
                <input
                  type="date"
                  value={reportEndDate}
                  onChange={(e) => setReportEndDate(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base focus:border-primary focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={() => void fetchReports(token, reportEmployeeFilter, reportStartDate, reportEndDate)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 cursor-pointer"
              >
                <Calendar size={14} />
                <span>Apply Filter</span>
              </button>

              <button
                type="button"
                disabled={exportingCsv}
                onClick={() => void handleExportCsv()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-primary/35 bg-primary/10 text-primary font-bold text-xs uppercase tracking-wider hover:bg-primary/20 disabled:opacity-50 cursor-pointer"
              >
                {exportingCsv ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                <span>Export CSV</span>
              </button>
            </div>

            {/* Totals Summary Strip */}
            {reports && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-xl p-4">
                  <span className="font-mono text-[10px] uppercase text-text-muted">Sessions Matched</span>
                  <div className="font-display text-xl font-bold text-text-base mt-1">
                    {reports.sessions.length}
                  </div>
                </div>
                <div className="bg-card-base border border-primary/25 rounded-xl p-4 flex items-center justify-between">
                  <div>
                    <span className="font-mono text-[10px] uppercase text-primary">Total Work Time</span>
                    <div className="font-mono text-xl font-bold text-text-base mt-1">
                      {formatClockTimer(reports.totalWorkSeconds)}
                    </div>
                  </div>
                  <Clock size={20} className="text-primary" />
                </div>
                <div className="bg-card-base border border-accent/25 rounded-xl p-4 flex items-center justify-between">
                  <div>
                    <span className="font-mono text-[10px] uppercase text-accent">Total Break Time</span>
                    <div className="font-mono text-xl font-bold text-text-base mt-1">
                      {formatClockTimer(reports.totalBreakSeconds)}
                    </div>
                  </div>
                  <Coffee size={20} className="text-accent" />
                </div>
              </div>
            )}

            {/* Sessions & Timelines */}
            {loadingReports ? (
              <div className="py-16 text-center text-primary">
                <Loader2 size={26} className="animate-spin mx-auto" />
              </div>
            ) : !reports || reports.sessions.length === 0 ? (
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-10 text-center text-sm text-text-muted">
                No work sessions found for the selected employee and date range.
              </div>
            ) : (
              <div className="space-y-5">
                {reports.sessions.map((session) => (
                  <div
                    key={session.id}
                    className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden"
                  >
                    {/* Session Header */}
                    <div className="px-5 py-4 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3 bg-black/[0.02] dark:bg-white/[0.02]">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-display text-sm font-bold text-text-base">
                            {session.employeeName}
                          </h3>
                          <span className="font-mono text-[10px] text-text-muted">
                            {session.department}
                          </span>
                          <span
                            className={`font-mono text-[10px] uppercase px-2 py-0.5 rounded border ${
                              session.status === 'working'
                                ? 'bg-primary/15 text-primary border-primary/30'
                                : session.status === 'on_break'
                                ? 'bg-accent/15 text-accent border-accent/30'
                                : 'bg-slate-500/15 text-slate-300 border-slate-500/25'
                            }`}
                          >
                            {session.status.replace('_', ' ')}
                          </span>
                          {session.stopReason === 'timeout' && (
                            <span className="font-mono text-[10px] uppercase px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                              Auto-stopped (timeout)
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-[11px] text-text-muted mt-1">
                          {formatPktDateLabel(session.datePkt)} · Start {formatPktTimeOnly(session.startedAt)} PKT →{' '}
                          {session.stoppedAt ? `${formatPktTimeOnly(session.stoppedAt)} PKT` : 'Active'}
                        </p>
                      </div>

                      <div className="flex items-center gap-4 font-mono text-xs">
                        <div>
                          <span className="text-text-muted">Work: </span>
                          <strong className="text-primary">{formatClockTimer(session.computedWorkSeconds)}</strong>
                        </div>
                        <div>
                          <span className="text-text-muted">Break: </span>
                          <strong className="text-accent">{formatClockTimer(session.computedBreakSeconds)}</strong>
                        </div>
                        {session.sharingGapCount > 0 && (
                          <div className="text-amber-400">
                            {session.sharingGapCount} gap{session.sharingGapCount > 1 ? 's' : ''}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
                      {/* Event Timeline */}
                      <div>
                        <h4 className="font-mono text-[10px] uppercase tracking-wider text-text-muted mb-3">
                          Shift Event Timeline (PKT)
                        </h4>
                        <div className="space-y-2.5 border-l border-primary/25 pl-4">
                          {session.events.map((ev) => (
                            <div key={ev.id} className="relative text-xs">
                              <span
                                className={`absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full border-2 border-bg-base ${
                                  ev.type === 'sharing_gap_start' || ev.type === 'auto_stop_timeout'
                                    ? 'bg-amber-400'
                                    : ev.type === 'break_start'
                                    ? 'bg-accent'
                                    : ev.type === 'stop_work'
                                    ? 'bg-red-400'
                                    : 'bg-primary'
                                }`}
                              />
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-text-base">
                                  {getEventLabel(ev.type)}
                                </span>
                                <span className="font-mono text-[10px] text-text-muted">
                                  {formatPktTimeOnly(ev.timestamp)} PKT
                                </span>
                              </div>
                              <p className="text-[11px] text-text-muted mt-0.5">
                                {ev.note}
                                {typeof ev.gapSeconds === 'number' && ` (${formatHumanDuration(ev.gapSeconds)})`}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Private Screenshot Strip */}
                      <div>
                        <h4 className="font-mono text-[10px] uppercase tracking-wider text-text-muted mb-3">
                          Private Screenshots ({session.screenshots.length})
                        </h4>
                        {session.screenshots.length === 0 ? (
                          <p className="text-xs text-text-muted italic">
                            No screenshots recorded for this session.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-3">
                            {session.screenshots.map((shot) => (
                              <div key={shot.id} className="shrink-0">
                                <PrivateScreenshotThumb
                                  screenshot={shot}
                                  adminToken={token}
                                  onOpenFull={(s, blobUrl) =>
                                    setLightboxShot({
                                      screenshot: s,
                                      blobUrl,
                                      employeeName: session.employeeName,
                                    })
                                  }
                                />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            TAB 4: RETENTION & SYSTEM SETTINGS
        ============================================================ */}
        {activeTab === 'settings' && (
          <div className="max-w-2xl space-y-6">
            <form
              onSubmit={handleSaveSettings}
              className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-6 space-y-5"
            >
              <div>
                <h2 className="font-display text-base font-bold uppercase tracking-wider text-text-base">
                  Screenshot Retention &amp; Timeout Policy
                </h2>
                <p className="text-xs text-text-muted mt-1">
                  Configure how long screenshots are kept in private storage before permanent auto-deletion, and how long an unreachable session waits before auto-stopping at the last heartbeat.
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Auto-Delete Screenshots After (Days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    required
                    value={retentionDaysInput}
                    onChange={(e) => setRetentionDaysInput(Number(e.target.value))}
                    className="w-full px-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm font-mono text-text-base"
                  />
                  <p className="text-[11px] text-text-muted">Default: 30 days (allowed: 1–365).</p>
                </div>

                <div className="space-y-1.5">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Inactivity Auto-Stop Timeout (Minutes)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={60}
                    required
                    value={timeoutMinutesInput}
                    onChange={(e) => setTimeoutMinutesInput(Number(e.target.value))}
                    className="w-full px-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm font-mono text-text-base"
                  />
                  <p className="text-[11px] text-text-muted">
                    Prevents endless hours if browser closes or internet drops.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {savingSettings ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                  <span>Save Policy</span>
                </button>

                <button
                  type="button"
                  disabled={cleaningUp}
                  onClick={() => void handleRunCleanupNow()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 font-bold text-xs uppercase tracking-wider hover:bg-red-500/20 disabled:opacity-50 cursor-pointer"
                >
                  {cleaningUp ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  <span>Run Cleanup Now</span>
                </button>
              </div>

              {settings && (
                <div className="pt-4 border-t border-black/10 dark:border-white/10 font-mono text-[11px] text-text-muted space-y-1">
                  <div>
                    Last cleanup run:{' '}
                    {settings.lastCleanupAt ? `${formatPktDateTime(settings.lastCleanupAt)} PKT` : 'Not run yet'}
                  </div>
                  <div>
                    Deleted on last run: {settings.lastCleanupDeletedCount ?? 0} screenshot(s)
                  </div>
                  <div>Active consent version: {settings.consentVersion}</div>
                </div>
              )}
            </form>

            {/* Admin Two-Factor Authentication Security Card */}
            <div className="bg-card-base border border-primary/25 rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold uppercase tracking-wider text-text-base flex items-center gap-2">
                    <Smartphone size={17} className="text-primary" />
                    <span>Admin Authenticator 2FA</span>
                  </h2>
                  <p className="text-xs text-text-muted mt-1">
                    Account: <span className="font-mono text-text-base">{adminUser.email}</span>
                  </p>
                </div>
                <span className="font-mono text-[10px] uppercase tracking-wider px-2.5 py-1 rounded-full bg-primary/15 text-primary border border-primary/30">
                  {adminUser.totpEnabled ? 'Active (Google / Microsoft)' : 'Not Enabled'}
                </span>
              </div>

              <div className="text-xs text-text-muted bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl p-3.5 font-mono">
                Remaining one-time recovery codes:{' '}
                <strong className="text-text-base">{adminUser.recoveryCodesRemaining ?? 0}</strong>
              </div>

              {/* Newly Generated Recovery Codes Inline Display */}
              {pendingRecoveryCodes && !pendingSessionAfterCodes && (
                <div className="p-4 rounded-xl border border-primary/35 bg-primary/5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-primary font-bold">
                      New Recovery Codes (Save Now — Shown Once)
                    </span>
                    <button
                      type="button"
                      onClick={() => setPendingRecoveryCodes(null)}
                      className="text-text-muted hover:text-text-base cursor-pointer"
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 font-mono text-xs text-center">
                    {pendingRecoveryCodes.map((code) => (
                      <div key={code} className="py-1 px-2 rounded bg-bg-base/80 border border-primary/20 select-all">
                        {code}
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void copyToClipboard(pendingRecoveryCodes.join('\n'), 'codes')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/10 text-primary font-mono text-[11px] cursor-pointer"
                    >
                      {copiedCodes ? <Check size={12} /> : <Copy size={12} />}
                      {copiedCodes ? 'Copied' : 'Copy All'}
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadRecoveryCodesFile(pendingRecoveryCodes)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-secondary/30 bg-secondary/10 text-secondary font-mono text-[11px] cursor-pointer"
                    >
                      <Download size={12} /> Download .txt
                    </button>
                  </div>
                </div>
              )}

              {/* Regenerate Recovery Codes Form */}
              <form onSubmit={handleRegenerateRecoveryCodes} className="pt-3 border-t border-black/10 dark:border-white/10 space-y-3">
                <h3 className="font-mono text-[11px] uppercase tracking-wider text-text-base font-bold">
                  Regenerate Recovery Codes
                </h3>
                <div className="flex flex-wrap gap-2.5">
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={regenCodeInput}
                    onChange={(e) => setRegenCodeInput(e.target.value)}
                    placeholder="Current 6-digit code"
                    className="flex-1 min-w-[160px] px-3.5 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 font-mono text-xs text-text-base focus:border-primary focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={regenLoading}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-primary/35 bg-primary/10 text-primary font-bold text-xs uppercase tracking-wider hover:bg-primary/20 disabled:opacity-50 cursor-pointer"
                  >
                    {regenLoading && <Loader2 size={13} className="animate-spin" />}
                    <span>Generate New Codes</span>
                  </button>
                </div>
              </form>

              {/* Re-Pair Authenticator App */}
              <div className="pt-3 border-t border-black/10 dark:border-white/10 space-y-3">
                <h3 className="font-mono text-[11px] uppercase tracking-wider text-text-base font-bold">
                  Re-pair Google / Microsoft Authenticator
                </h3>
                {!reEnrollData ? (
                  <form onSubmit={handleStartReEnrollTotp} className="grid sm:grid-cols-3 gap-2.5">
                    <input
                      type="password"
                      required
                      value={reEnrollPassword}
                      onChange={(e) => setReEnrollPassword(e.target.value)}
                      placeholder="Current password"
                      className="px-3.5 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base focus:border-primary focus:outline-none"
                    />
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={reEnrollCurrentCode}
                      onChange={(e) => setReEnrollCurrentCode(e.target.value)}
                      placeholder="Current 6-digit code"
                      className="px-3.5 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 font-mono text-xs text-text-base focus:border-primary focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={reEnrollBusy}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl border border-secondary/35 bg-secondary/10 text-secondary font-bold text-xs uppercase tracking-wider hover:bg-secondary/20 disabled:opacity-50 cursor-pointer"
                    >
                      {reEnrollBusy && <Loader2 size={13} className="animate-spin" />}
                      <span>New QR Code</span>
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleConfirmReEnrollTotp} className="space-y-4">
                    <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                      <div className="p-2.5 rounded-xl bg-white shrink-0">
                        <QRCode value={reEnrollData.otpauthUri} size={132} level="M" />
                      </div>
                      <div className="space-y-2 text-xs text-text-muted">
                        <p>
                          Scan with your new <strong>Google Authenticator</strong> or <strong>Microsoft Authenticator</strong> app.
                        </p>
                        <div className="font-mono text-text-base break-all select-all">
                          {reEnrollData.totpSecretFormatted}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2.5">
                      <input
                        type="text"
                        inputMode="numeric"
                        required
                        value={reEnrollNewCode}
                        onChange={(e) => setReEnrollNewCode(e.target.value)}
                        placeholder="New 6-digit code"
                        className="flex-1 min-w-[160px] px-3.5 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 font-mono text-xs text-text-base focus:border-primary focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={reEnrollBusy}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        {reEnrollBusy && <Loader2 size={13} className="animate-spin" />}
                        <span>Confirm Re-pair</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setReEnrollData(null)}
                        className="px-3.5 py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-mono text-text-muted hover:text-text-base cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Employee Modal */}
      {(showAddModal || editingEmployee) && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-black/10 dark:border-white/10 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-text-base">
                {editingEmployee ? 'Edit Employee' : 'Add New Employee'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowAddModal(false);
                  setEditingEmployee(null);
                }}
                className="text-text-muted hover:text-text-base cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <form
              onSubmit={editingEmployee ? handleUpdateEmployee : handleCreateEmployee}
              className="p-6 space-y-4"
            >
              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={empForm.name}
                  onChange={(e) => setEmpForm({ ...empForm, name: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                />
              </div>

              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Work Email
                </label>
                <input
                  type="email"
                  required
                  value={empForm.email}
                  onChange={(e) => setEmpForm({ ...empForm, email: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Department
                  </label>
                  <input
                    type="text"
                    value={empForm.department}
                    onChange={(e) => setEmpForm({ ...empForm, department: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Job Title
                  </label>
                  <input
                    type="text"
                    value={empForm.jobTitle}
                    onChange={(e) => setEmpForm({ ...empForm, jobTitle: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              </div>

              {!editingEmployee && (
                <div className="space-y-1">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Initial Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={empForm.password}
                    onChange={(e) => setEmpForm({ ...empForm, password: e.target.value })}
                    placeholder="Minimum 8 characters"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddModal(false);
                    setEditingEmployee(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-mono text-text-muted hover:text-text-base cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={empFormSubmitting}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {empFormSubmitting && <Loader2 size={14} className="animate-spin" />}
                  <span>{editingEmployee ? 'Save Changes' : 'Create Account'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetPasswordEmployee && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-card-base border border-secondary/35 rounded-2xl overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-black/10 dark:border-white/10 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-text-base">
                Reset Password
              </h3>
              <button
                type="button"
                onClick={() => setResetPasswordEmployee(null)}
                className="text-text-muted hover:text-text-base cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleResetPassword} className="p-6 space-y-4">
              <p className="text-xs text-text-muted">
                Set a new password for <strong className="text-text-base">{resetPasswordEmployee.name}</strong> ({resetPasswordEmployee.email}). Their current session will be signed out immediately.
              </p>
              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  New Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-secondary focus:outline-none text-sm text-text-base"
                />
              </div>
              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setResetPasswordEmployee(null)}
                  className="px-4 py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-mono text-text-muted hover:text-text-base cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={empFormSubmitting}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-secondary text-white font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {empFormSubmitting && <Loader2 size={14} className="animate-spin" />}
                  <span>Update Password</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full-Size Private Screenshot Lightbox */}
      <ScreenshotLightbox
        screenshot={lightboxShot?.screenshot || null}
        blobUrl={lightboxShot?.blobUrl || null}
        employeeName={lightboxShot?.employeeName}
        onClose={() => setLightboxShot(null)}
        onDelete={(id) => void handleDeleteScreenshot(id)}
      />
    </TrackerShell>
  );
}
