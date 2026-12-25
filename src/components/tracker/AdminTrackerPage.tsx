/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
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
  LogOut,
  ShieldAlert,
  User as UserIcon,
  PauseCircle,
  PlayCircle,
  Camera,
} from 'lucide-react';
import QRCode from 'react-qr-code';
import TrackerShell from './TrackerShell';
import DepartmentAnalyticsCharts from './DepartmentAnalyticsCharts';
import { PrivateScreenshotThumb, ScreenshotLightbox } from './ScreenshotLightbox';
import {
  DEFAULT_TRACKER_DEPARTMENT,
  getDepartmentMeta,
  getDepartmentOptionsWithCurrent,
  isOfficialDepartment,
  TRACKER_DEPARTMENTS,
} from '../../constants/departments';
import {
  auth,
  detectAuthProvider,
  formatFriendlyAuthError,
  isTotpVerifiedForSession,
  linkPasswordToCurrentUser,
  loginWithGoogle,
  loginWithMicrosoft,
  loginWithUsernameOrEmail,
  logout,
  onAuthStateChanged,
  saveTotpVerifiedSession,
  sendAdminVerificationEmail,
  sendResetPassword,
  verifyEmailActionCode,
  type User,
} from '../../lib/firebase';
import {
  BOOTSTRAP_ADMIN_EMAILS,
  clearPrivateScreenshotCache,
  createOrClaimTrackerUserProfile,
  createOrUpdateTrackerInvite,
  createTrackerAccountByAdmin,
  deleteScreenshotByAdmin,
  deleteTrackerInvite,
  exportReportsToCsv,
  fetchAdminEmployeesAndInvites,
  fetchAdminReports,
  fetchCurrentTrackerProfile,
  fetchMyLoginLogs,
  fetchTrackerConfig,
  isBootstrapAdminEmail,
  recordLoginEvent,
  runExpiredScreenshotCleanup,
  saveTrackerConfig,
  saveUserSecurityConfig,
  subscribeTrackerOverview,
  toggleTrackerInviteActive,
  touchActiveSession,
  updateTrackerUserByAdmin,
  updateUserSecurityAfterVerify,
  type TrackerSecurityRecord,
} from '../../lib/trackerFirestore';
import {
  buildOtpAuthUri,
  formatTotpSecretForDisplay,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from '../../lib/trackerTotp';
import {
  formatBytes,
  formatClockTimer,
  formatHumanDuration,
  formatPktDateLabel,
  formatPktDateTime,
  formatPktTimeOnly,
  getCurrentPktDateInput,
} from '../../lib/trackerTime';
import type {
  AdminLiveStatus,
  AdminOverviewDTO,
  AdminReportsDTO,
  ScreenshotMetaDTO,
  TrackerInviteDTO,
  TrackerLoginLogDTO,
  TrackerSettingsDTO,
  TrackerUserDTO,
  TrackerUserRole,
} from '../../types/tracker';

type AdminTab = 'dashboard' | 'employees' | 'reports' | 'settings';

type AdminAuthGate =
  | 'initializing'
  | 'signed_out'
  | 'verify_email'
  | 'profile_setup'
  | 'totp_setup'
  | 'totp_verify'
  | 'authorized'
  | 'not_invited'
  | 'wrong_role'
  | 'deactivated';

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
  const [authGate, setAuthGate] = useState<AdminAuthGate>('initializing');
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [adminUser, setAdminUser] = useState<TrackerUserDTO | null>(null);
  const [securityRecord, setSecurityRecord] = useState<TrackerSecurityRecord | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);

  // Login form state (static admin login ID)
  const STATIC_ADMIN_LOGIN_EMAIL = 'spatiocoretech@outlook.com';
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<'google' | 'microsoft' | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);

  // Email verification state
  const [verifyLinkInput, setVerifyLinkInput] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  // Profile setup state
  const [pendingInvite, setPendingInvite] = useState<TrackerInviteDTO | null>(null);
  const [setupName, setSetupName] = useState('');
  const [setupDept, setSetupDept] = useState<string>(DEFAULT_TRACKER_DEPARTMENT);
  const [setupTitle, setSetupTitle] = useState('System Administrator');
  const [setupBusy, setSetupBusy] = useState(false);

  // Mandatory TOTP setup & verify state
  const [mandatorySetupSecret, setMandatorySetupSecret] = useState<string | null>(null);
  const [mandatorySetupCode, setMandatorySetupCode] = useState('');
  const [mandatoryRecoveryCodes, setMandatoryRecoveryCodes] = useState<string[] | null>(null);
  const [mandatorySetupBusy, setMandatorySetupBusy] = useState(false);
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [totpBusy, setTotpBusy] = useState(false);

  // Navigation & Global notices
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Live Dashboard state
  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Employees & Invites state
  const [employees, setEmployees] = useState<TrackerUserDTO[]>([]);
  const [invites, setInvites] = useState<TrackerInviteDTO[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<TrackerUserDTO | null>(null);
  const [confirmToggleId, setConfirmToggleId] = useState<string | null>(null);
  const [empFormSubmitting, setEmpFormSubmitting] = useState(false);
  const [employeeDepartmentFilter, setEmployeeDepartmentFilter] = useState<string>('all');
  const [createForm, setCreateForm] = useState({
    name: '',
    usernameOrEmail: '',
    password: '',
    department: DEFAULT_TRACKER_DEPARTMENT as string,
    jobTitle: 'GIS Analyst',
    role: 'employee' as TrackerUserRole,
  });
  const [inviteForm, setInviteForm] = useState({
    name: '',
    email: '',
    department: DEFAULT_TRACKER_DEPARTMENT as string,
    jobTitle: 'GIS Analyst',
    role: 'employee' as TrackerUserRole,
  });
  const [editForm, setEditForm] = useState({
    name: '',
    department: '',
    jobTitle: '',
  });

  // Reports tab state
  const todayDefault = getCurrentPktDateInput(serverOffsetMs);
  const [reportDepartmentFilter, setReportDepartmentFilter] = useState<string>('all');
  const [reportEmployeeFilter, setReportEmployeeFilter] = useState<string>('all');
  const [reportStartDate, setReportStartDate] = useState<string>(todayDefault);
  const [reportEndDate, setReportEndDate] = useState<string>(todayDefault);
  const [reports, setReports] = useState<AdminReportsDTO | null>(null);
  const [loadingReports, setLoadingReports] = useState(false);

  const employeeDepartmentOptions = useMemo<string[]>(() => {
    const extras = new Set<string>();
    for (const emp of employees) {
      const clean = (emp.department || '').trim();
      if (clean && !isOfficialDepartment(clean)) extras.add(clean);
    }
    return [...TRACKER_DEPARTMENTS, ...Array.from(extras).sort()];
  }, [employees]);

  const filteredEmployees = useMemo<TrackerUserDTO[]>(() => {
    if (employeeDepartmentFilter === 'all') return employees;
    return employees.filter(
      (emp) => (emp.department || '').trim() === employeeDepartmentFilter
    );
  }, [employees, employeeDepartmentFilter]);

  const reportDepartmentOptions = useMemo<string[]>(() => {
    const extras = new Set<string>();
    for (const emp of employees) {
      const clean = (emp.department || '').trim();
      if (clean && !isOfficialDepartment(clean)) extras.add(clean);
    }
    if (reports) {
      for (const s of reports.sessions) {
        const clean = (s.department || '').trim();
        if (clean && !isOfficialDepartment(clean)) extras.add(clean);
      }
    }
    return [...TRACKER_DEPARTMENTS, ...Array.from(extras).sort()];
  }, [employees, reports]);

  const reportEmployeeOptions = useMemo<TrackerUserDTO[]>(() => {
    if (reportDepartmentFilter === 'all') return employees;
    return employees.filter(
      (emp) => (emp.department || '').trim() === reportDepartmentFilter
    );
  }, [employees, reportDepartmentFilter]);

  const filteredReports = useMemo<AdminReportsDTO | null>(() => {
    if (!reports) return null;
    if (reportDepartmentFilter === 'all') return reports;
    const sessions = reports.sessions.filter(
      (s) => (s.department || '').trim() === reportDepartmentFilter
    );
    let totalWorkSeconds = 0;
    let totalBreakSeconds = 0;
    for (const s of sessions) {
      totalWorkSeconds += Math.max(0, s.computedWorkSeconds || 0);
      totalBreakSeconds += Math.max(0, s.computedBreakSeconds || 0);
    }
    return {
      ...reports,
      totalWorkSeconds,
      totalBreakSeconds,
      sessions,
    };
  }, [reports, reportDepartmentFilter]);

  // Lightbox state
  const [lightboxShot, setLightboxShot] = useState<{
    screenshot: ScreenshotMetaDTO;
    blobUrl: string;
    employeeName: string;
  } | null>(null);

  // Settings & Security state
  const [settings, setSettings] = useState<TrackerSettingsDTO | null>(null);
  const [retentionDaysInput, setRetentionDaysInput] = useState<number>(30);
  const [timeoutMinutesInput, setTimeoutMinutesInput] = useState<number>(5);
  const [savingSettings, setSavingSettings] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [linkPasswordInput, setLinkPasswordInput] = useState('');
  const [linkingPassword, setLinkingPassword] = useState(false);

  // 2FA re-pairing state in Settings & login audit logs
  const [totpEnrollSecret, setTotpEnrollSecret] = useState<string | null>(null);
  const [totpEnrollCode, setTotpEnrollCode] = useState('');
  const [totpEnrollBusy, setTotpEnrollBusy] = useState(false);
  const [newRecoveryCodes, setNewRecoveryCodes] = useState<string[] | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [loginLogs, setLoginLogs] = useState<TrackerLoginLogDTO[]>([]);
  const [loadingLoginLogs, setLoadingLoginLogs] = useState(false);

  const isFreshLoginRef = useRef(false);
  const totpPassedForUidRef = useRef<string | null>(null);
  const settingsInitializedRef = useRef(false);
  const lastActivityUiUpdateRef = useRef(0);
  const employeesLoadedRef = useRef(false);
  const reportsLoadedRef = useRef(false);
  const logsLoadedRef = useRef(false);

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

  // Resend cooldown countdown (single interval while active)
  const cooldownActive = resendCooldown > 0;
  useEffect(() => {
    if (!cooldownActive) return;
    const id = window.setInterval(() => {
      setResendCooldown((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownActive]);

  const resolveFirebaseAdmin = useCallback(async (fbUser: User, freshLogin: boolean) => {
    const email = (fbUser.email || '').trim().toLowerCase();
    const isSyntheticUsername = email.endsWith('@tracker.spatiocoretech.com');

    // If this is a real email (especially bootstrap admin) and unverified, reload & refresh token claims first
    if (!isSyntheticUsername && isBootstrapAdminEmail(email) && !fbUser.emailVerified) {
      await fbUser.reload().catch(() => {});
      await fbUser.getIdTokenResult(true).catch(() => null);
      if (!auth.currentUser?.emailVerified) {
        setAuthGate('verify_email');
        return;
      }
    }

    const res = await fetchCurrentTrackerProfile(fbUser, { isFreshLogin: freshLogin });
    if (res.status === 'session_expired') {
      await logout();
      setAdminUser(null);
      setSecurityRecord(null);
      setAuthGate('signed_out');
      setAuthError('Your saved login expired after 7 days of inactivity. Please sign in again.');
      return;
    }
    if (res.status === 'deactivated') {
      setAdminUser(res.user);
      setAuthGate('deactivated');
      return;
    }
    if (res.status === 'needs_profile_setup') {
      if (res.suggestedRole !== 'admin') {
        setAuthGate('wrong_role');
        return;
      }
      setPendingInvite(res.invite);
      setSetupName(res.suggestedName);
      setSetupDept(res.suggestedDepartment);
      setSetupTitle(res.suggestedJobTitle);
      setAuthGate('profile_setup');
      return;
    }
    if (res.status === 'not_invited') {
      if (!isSyntheticUsername && !fbUser.emailVerified) {
        setAuthGate('verify_email');
        return;
      }
      setAuthGate('not_invited');
      return;
    }
    if (res.user.role !== 'admin') {
      setAdminUser(res.user);
      setAuthGate('wrong_role');
      return;
    }

    setAdminUser(res.user);
    setSecurityRecord(res.security);

    const hasSavedTotp = Boolean(res.security?.totpEnabled && res.security?.totpSecret);
    const sessionAlreadyVerified =
      !freshLogin && (totpPassedForUidRef.current === fbUser.uid || isTotpVerifiedForSession(fbUser.uid));

    if (!hasSavedTotp) {
      setMandatorySetupSecret((prev) => prev || generateTotpSecret());
      setMandatorySetupCode('');
      setMandatoryRecoveryCodes(null);
      setAuthError(null);
      setAuthGate('totp_setup');
      return;
    }

    if (!sessionAlreadyVerified) {
      setTotpCodeInput('');
      setUseRecoveryMode(false);
      setAuthError(null);
      setAuthGate('totp_verify');
      return;
    }

    const nextExpiryIso = saveTotpVerifiedSession(fbUser.uid);
    totpPassedForUidRef.current = fbUser.uid;
    setAdminUser({ ...res.user, sessionExpiresAt: nextExpiryIso });
    setAuthGate('authorized');
    setAuthError(null);
  }, []);

  // Automatically process ?mode=verifyEmail&oobCode=... links if opened here
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const oobCode = params.get('oobCode');
    if (mode === 'verifyEmail' && oobCode) {
      setVerifyBusy(true);
      verifyEmailActionCode(oobCode)
        .then(async () => {
          setAuthInfo('Your email address has been verified.');
          window.history.replaceState({}, '', window.location.pathname);
          if (auth.currentUser) {
            await resolveFirebaseAdmin(auth.currentUser, true);
          }
        })
        .catch((err) => {
          setAuthError(formatFriendlyAuthError(err));
        })
        .finally(() => {
          setVerifyBusy(false);
        });
    }
  }, [resolveFirebaseAdmin]);

  // Firebase Auth listener with rolling 7-day saved login
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        setAdminUser(null);
        setSecurityRecord(null);
        setOverview(null);
        setReports(null);
        setEmployees([]);
        setInvites([]);
        totpPassedForUidRef.current = null;
        setAuthGate('signed_out');
        return;
      }

      const freshLogin = isFreshLoginRef.current;
      isFreshLoginRef.current = false;

      try {
        await resolveFirebaseAdmin(fbUser, freshLogin);
      } catch (err) {
        setAuthError(formatFriendlyAuthError(err));
        setAuthGate('signed_out');
      }
    });
    return () => unsub();
  }, [resolveFirebaseAdmin]);

  // Real-time Live Dashboard subscription when authorized
  useEffect(() => {
    if (authGate !== 'authorized') return;
    setOverviewError(null);
    const unsub = subscribeTrackerOverview(
      (data) => {
        syncServerTime(data.serverTime);
        setOverview(data);
        setSettings(data.settings);
        setEmployees(data.employees.map((row) => row.employee));
        if (!settingsInitializedRef.current) {
          settingsInitializedRef.current = true;
          setRetentionDaysInput(data.settings.screenshotRetentionDays);
          setTimeoutMinutesInput(data.settings.inactivityTimeoutMinutes);
        }
      },
      (err) => {
        setOverviewError(err.message);
      }
    );
    return () => unsub();
  }, [authGate, syncServerTime]);

  const loadEmployees = useCallback(async () => {
    setLoadingEmployees(true);
    try {
      const data = await fetchAdminEmployeesAndInvites();
      setEmployees(data.employees);
      setInvites(data.invites);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to load employees.');
    } finally {
      setLoadingEmployees(false);
    }
  }, [showNotice]);

  const loadReports = useCallback(
    async (empId = reportEmployeeFilter, start = reportStartDate, end = reportEndDate) => {
      setLoadingReports(true);
      try {
        const res = await fetchAdminReports({ employeeId: empId, startDate: start, endDate: end });
        syncServerTime(res.serverTime);
        setReports(res);
      } catch (err) {
        showNotice('error', err instanceof Error ? err.message : 'Failed to load attendance reports.');
      } finally {
        setLoadingReports(false);
      }
    },
    [reportEmployeeFilter, reportEndDate, reportStartDate, showNotice, syncServerTime]
  );

  const loadSettings = useCallback(async () => {
    const cfg = await fetchTrackerConfig();
    setSettings(cfg);
    setRetentionDaysInput(cfg.screenshotRetentionDays);
    setTimeoutMinutesInput(cfg.inactivityTimeoutMinutes);
  }, []);

  const loadLoginLogs = useCallback(async (uid: string) => {
    setLoadingLoginLogs(true);
    try {
      const logs = await fetchMyLoginLogs(uid);
      setLoginLogs(logs);
      logsLoadedRef.current = true;
    } finally {
      setLoadingLoginLogs(false);
    }
  }, []);

  // Rolling 7-day active-time renewal (throttled so clicks/keystrokes never stutter the UI)
  useEffect(() => {
    if (authGate !== 'authorized' || !firebaseUser?.uid) return;
    const uid = firebaseUser.uid;
    const handleActivity = () => {
      const nextExpiryIso = touchActiveSession(uid);
      const nowMs = Date.now();
      if (nowMs - lastActivityUiUpdateRef.current < 60_000) return;
      lastActivityUiUpdateRef.current = nowMs;
      setAdminUser((prev) =>
        prev && prev.sessionExpiresAt !== nextExpiryIso
          ? { ...prev, sessionExpiresAt: nextExpiryIso, lastActiveAt: new Date(nowMs).toISOString() }
          : prev
      );
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') handleActivity();
    };
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pointerdown', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authGate, firebaseUser?.uid]);

  // Lazy-load secondary tabs only when opened (eliminates redundant startup reads & lag)
  useEffect(() => {
    if (authGate !== 'authorized') return;
    if (activeTab === 'employees' && !employeesLoadedRef.current) {
      employeesLoadedRef.current = true;
      void loadEmployees();
    } else if (activeTab === 'reports' && !reportsLoadedRef.current) {
      reportsLoadedRef.current = true;
      void loadReports();
    } else if (activeTab === 'settings' && !logsLoadedRef.current && firebaseUser?.uid) {
      void loadLoginLogs(firebaseUser.uid);
    }
  }, [authGate, activeTab, firebaseUser?.uid, loadEmployees, loadReports, loadLoginLogs]);

  // Auth handlers
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);
    setAuthBusy(true);
    isFreshLoginRef.current = true;
    try {
      await loginWithUsernameOrEmail(STATIC_ADMIN_LOGIN_EMAIL, password);
      setPassword('');
    } catch (err) {
      isFreshLoginRef.current = false;
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleOAuthLogin = async (provider: 'google' | 'microsoft') => {
    setAuthError(null);
    setAuthInfo(null);
    setOauthBusy(provider);
    isFreshLoginRef.current = true;
    try {
      if (provider === 'google') await loginWithGoogle();
      else await loginWithMicrosoft();
    } catch (err) {
      isFreshLoginRef.current = false;
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setOauthBusy(null);
    }
  };

  const handleForgotPassword = async () => {
    setAuthError(null);
    setAuthInfo(null);
    try {
      await sendResetPassword(STATIC_ADMIN_LOGIN_EMAIL);
      setAuthInfo('Password reset email sent. Check your inbox and junk/spam folder.');
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    }
  };

  const handleResendVerification = async () => {
    if (!auth.currentUser || resendCooldown > 0) return;
    setVerifyBusy(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      await sendAdminVerificationEmail(auth.currentUser);
      setResendCooldown(60);
      setAuthInfo('Verification email sent. Check your inbox and Junk/Spam folder.');
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleCheckEmailVerified = async () => {
    if (!auth.currentUser) return;
    setVerifyBusy(true);
    setAuthError(null);
    try {
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      if (auth.currentUser.emailVerified) {
        setAuthInfo('Email verified!');
        await resolveFirebaseAdmin(auth.currentUser, true);
      } else {
        setAuthError('Still showing unverified. Open the link from your email or paste it below.');
      }
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleVerifyPastedLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyBusy(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      await verifyEmailActionCode(verifyLinkInput);
      setVerifyLinkInput('');
      setAuthInfo('Email verified successfully!');
      if (auth.currentUser) {
        await resolveFirebaseAdmin(auth.currentUser, true);
      }
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleCompleteProfileSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSetupBusy(true);
    setAuthError(null);
    try {
      const profile = await createOrClaimTrackerUserProfile({
        firebaseUser,
        role: 'admin',
        name: setupName,
        department: setupDept,
        jobTitle: setupTitle,
        invite: pendingInvite,
      });
      setAdminUser(profile);
      setPendingInvite(null);
      if (securityRecord?.totpEnabled && securityRecord?.totpSecret) {
        setAuthGate('totp_verify');
      } else {
        setMandatorySetupSecret(generateTotpSecret());
        setMandatorySetupCode('');
        setMandatoryRecoveryCodes(null);
        setAuthGate('totp_setup');
      }
      showNotice('success', 'Admin profile saved. Complete Authenticator setup to open the console.');
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setSetupBusy(false);
    }
  };

  const handleConfirmMandatoryTotpSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !mandatorySetupSecret) return;
    setMandatorySetupBusy(true);
    setAuthError(null);
    try {
      const verify = await verifyTotpCode(mandatorySetupSecret, mandatorySetupCode);
      if (!verify.valid) {
        setAuthError('Invalid 6-digit code. Make sure your phone date & time is set to Automatic.');
        return;
      }
      const provider = detectAuthProvider(firebaseUser);
      const { plainCodes, hashedCodes } = await generateRecoveryCodes(8);
      const nextExpiryIso = await saveUserSecurityConfig({
        uid: firebaseUser.uid,
        totpSecret: mandatorySetupSecret,
        recoveryCodeHashes: hashedCodes,
        totpLastUsedStep: verify.matchedStep,
        provider,
      });
      const nowIso = new Date().toISOString();
      await recordLoginEvent({
        uid: firebaseUser.uid,
        email: adminUser?.email || firebaseUser.email || '',
        provider,
        event: 'authenticator_setup',
        authenticatorVerified: true,
        sessionExpiresAt: nextExpiryIso,
      });
      setSecurityRecord({
        uid: firebaseUser.uid,
        totpEnabled: true,
        totpSecret: mandatorySetupSecret,
        totpLastUsedStep: verify.matchedStep,
        recoveryCodeHashes: hashedCodes,
        setupAt: nowIso,
        lastVerifiedAt: nowIso,
      });
      setAdminUser((u) =>
        u
          ? {
              ...u,
              totpEnabled: true,
              recoveryCodesRemaining: plainCodes.length,
              authenticatorVerifiedAt: nowIso,
              lastLoginAt: nowIso,
              lastActiveAt: nowIso,
              lastAuthProvider: provider,
              sessionExpiresAt: nextExpiryIso,
            }
          : u
      );
      totpPassedForUidRef.current = firebaseUser.uid;
      setMandatoryRecoveryCodes(plainCodes);
      setMandatorySetupCode('');
      showNotice('success', 'Authenticator saved to Firebase Firestore. Save your backup recovery codes.');
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setMandatorySetupBusy(false);
    }
  };

  const handleFinishMandatorySetup = () => {
    setMandatoryRecoveryCodes(null);
    setMandatorySetupSecret(null);
    setAuthError(null);
    setAuthGate('authorized');
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !securityRecord) return;
    setTotpBusy(true);
    setAuthError(null);
    try {
      const provider = detectAuthProvider(firebaseUser);
      let nextExpiryIso = '';
      let eventType: TrackerLoginLogDTO['event'] = 'login_verified';

      if (useRecoveryMode) {
        const hash = await hashRecoveryCode(totpCodeInput);
        const idx = securityRecord.recoveryCodeHashes.indexOf(hash);
        if (idx === -1) {
          setAuthError('Invalid recovery code.');
          return;
        }
        const remaining = securityRecord.recoveryCodeHashes.filter((_, i) => i !== idx);
        nextExpiryIso = await updateUserSecurityAfterVerify({
          uid: firebaseUser.uid,
          recoveryCodeHashes: remaining,
          provider,
        });
        setSecurityRecord({
          ...securityRecord,
          recoveryCodeHashes: remaining,
          lastVerifiedAt: new Date().toISOString(),
        });
        eventType = 'recovery_code_login';
      } else {
        const result = await verifyTotpCode(
          securityRecord.totpSecret,
          totpCodeInput,
          securityRecord.totpLastUsedStep
        );
        if (!result.valid) {
          setAuthError('Invalid 6-digit authenticator code.');
          return;
        }
        nextExpiryIso = await updateUserSecurityAfterVerify({
          uid: firebaseUser.uid,
          totpLastUsedStep: result.matchedStep,
          provider,
        });
        setSecurityRecord({
          ...securityRecord,
          totpLastUsedStep: result.matchedStep,
          lastVerifiedAt: new Date().toISOString(),
        });
      }

      const nowIso = new Date().toISOString();
      await recordLoginEvent({
        uid: firebaseUser.uid,
        email: adminUser?.email || firebaseUser.email || '',
        provider,
        event: eventType,
        authenticatorVerified: true,
        sessionExpiresAt: nextExpiryIso,
      });
      setAdminUser((u) =>
        u
          ? {
              ...u,
              authenticatorVerifiedAt: nowIso,
              lastLoginAt: nowIso,
              lastActiveAt: nowIso,
              lastAuthProvider: provider,
              sessionExpiresAt: nextExpiryIso,
              recoveryCodesRemaining:
                eventType === 'recovery_code_login'
                  ? Math.max(0, (u.recoveryCodesRemaining || 1) - 1)
                  : u.recoveryCodesRemaining,
            }
          : u
      );
      totpPassedForUidRef.current = firebaseUser.uid;
      setTotpCodeInput('');
      setAuthGate('authorized');
    } catch (err) {
      setAuthError(formatFriendlyAuthError(err));
    } finally {
      setTotpBusy(false);
    }
  };

  const handleLogout = async () => {
    totpPassedForUidRef.current = null;
    clearPrivateScreenshotCache();
    await logout();
    setAdminUser(null);
    setSecurityRecord(null);
    setOverview(null);
    setReports(null);
    setEmployees([]);
    setInvites([]);
    setLoginLogs([]);
    setMandatorySetupSecret(null);
    setMandatorySetupCode('');
    setMandatoryRecoveryCodes(null);
    setLightboxShot(null);
    settingsInitializedRef.current = false;
    employeesLoadedRef.current = false;
    reportsLoadedRef.current = false;
    logsLoadedRef.current = false;
    lastActivityUiUpdateRef.current = 0;
    setAuthError(null);
    setAuthInfo(null);
    setAuthGate('signed_out');
  };

  // Employee & Invite handlers
  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmpFormSubmitting(true);
    try {
      const created = await createTrackerAccountByAdmin(createForm);
      setShowCreateModal(false);
      setCreateForm({
        name: '',
        usernameOrEmail: '',
        password: '',
        department: DEFAULT_TRACKER_DEPARTMENT,
        jobTitle: 'GIS Analyst',
        role: 'employee',
      });
      showNotice(
        'success',
        `Account created for ${created.name} (${created.username || created.email}).`
      );
      await loadEmployees();
    } catch (err) {
      showNotice('error', formatFriendlyAuthError(err));
    } finally {
      setEmpFormSubmitting(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setEmpFormSubmitting(true);
    try {
      const invite = await createOrUpdateTrackerInvite({
        ...inviteForm,
        invitedBy: firebaseUser.uid,
      });
      setShowInviteModal(false);
      setInviteForm({
        name: '',
        email: '',
        department: DEFAULT_TRACKER_DEPARTMENT,
        jobTitle: 'GIS Analyst',
        role: 'employee',
      });
      showNotice('success', `Invite saved for ${invite.email}.`);
      await loadEmployees();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to save invite.');
    } finally {
      setEmpFormSubmitting(false);
    }
  };

  const handleUpdateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmployee) return;
    setEmpFormSubmitting(true);
    try {
      await updateTrackerUserByAdmin(editingEmployee.id, editForm);
      setEditingEmployee(null);
      showNotice('success', `Updated ${editForm.name}.`);
      await loadEmployees();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update employee.');
    } finally {
      setEmpFormSubmitting(false);
    }
  };

  const handleToggleEmployeeActive = async (emp: TrackerUserDTO) => {
    try {
      await updateTrackerUserByAdmin(emp.id, { active: !emp.active });
      setConfirmToggleId(null);
      showNotice('success', emp.active ? `${emp.name} deactivated.` : `${emp.name} reactivated.`);
      await loadEmployees();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update account status.');
    }
  };

  const handleToggleInvite = async (inv: TrackerInviteDTO) => {
    try {
      await toggleTrackerInviteActive(inv.emailHash, !inv.active);
      showNotice('success', inv.active ? `Paused invite for ${inv.email}.` : `Resumed invite for ${inv.email}.`);
      await loadEmployees();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update invite.');
    }
  };

  const handleDeleteInvite = async (inv: TrackerInviteDTO) => {
    try {
      await deleteTrackerInvite(inv.emailHash);
      showNotice('success', `Removed invite for ${inv.email}.`);
      await loadEmployees();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to delete invite.');
    }
  };

  // Screenshot & Report handlers
  const handleDeleteScreenshot = async (shot: ScreenshotMetaDTO) => {
    try {
      await deleteScreenshotByAdmin(shot);
      setLightboxShot(null);
      showNotice('success', 'Screenshot removed.');
      await loadReports();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to delete screenshot.');
    }
  };

  const handleExportCsv = () => {
    if (!filteredReports) return;
    exportReportsToCsv(filteredReports);
    showNotice('success', 'Attendance CSV downloaded.');
  };

  // Settings & 2FA handlers
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const updated = await saveTrackerConfig({
        screenshotRetentionDays: Number(retentionDaysInput),
        inactivityTimeoutMinutes: Number(timeoutMinutesInput),
      });
      setSettings(updated);
      showNotice('success', 'Tracker policies saved to Firestore.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRunCleanup = async () => {
    setCleaningUp(true);
    try {
      const res = await runExpiredScreenshotCleanup();
      setSettings(res.settings);
      showNotice('success', `Cleanup finished. Removed ${res.purgedCount} expired capture(s).`);
      await loadReports();
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Cleanup failed.');
    } finally {
      setCleaningUp(false);
    }
  };

  const handleLinkPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLinkingPassword(true);
    try {
      await linkPasswordToCurrentUser(linkPasswordInput);
      setLinkPasswordInput('');
      showNotice('success', 'Password linked! You can now sign in with Email + Password too.');
    } catch (err) {
      showNotice('error', formatFriendlyAuthError(err));
    } finally {
      setLinkingPassword(false);
    }
  };

  const handleStartEnableTotp = () => {
    setTotpEnrollSecret(generateTotpSecret());
    setTotpEnrollCode('');
  };

  const handleConfirmEnableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !totpEnrollSecret) return;
    setTotpEnrollBusy(true);
    try {
      const verify = await verifyTotpCode(totpEnrollSecret, totpEnrollCode);
      if (!verify.valid) {
        showNotice('error', 'Invalid 6-digit code. Make sure your phone time is automatic.');
        return;
      }
      const provider = detectAuthProvider(firebaseUser);
      const { plainCodes, hashedCodes } = await generateRecoveryCodes(8);
      const nextExpiryIso = await saveUserSecurityConfig({
        uid: firebaseUser.uid,
        totpSecret: totpEnrollSecret,
        recoveryCodeHashes: hashedCodes,
        totpLastUsedStep: verify.matchedStep,
        provider,
      });
      const nowIso = new Date().toISOString();
      await recordLoginEvent({
        uid: firebaseUser.uid,
        email: adminUser?.email || firebaseUser.email || '',
        provider,
        event: 'authenticator_setup',
        authenticatorVerified: true,
        sessionExpiresAt: nextExpiryIso,
      });
      setSecurityRecord({
        uid: firebaseUser.uid,
        totpEnabled: true,
        totpSecret: totpEnrollSecret,
        totpLastUsedStep: verify.matchedStep,
        recoveryCodeHashes: hashedCodes,
        setupAt: nowIso,
        lastVerifiedAt: nowIso,
      });
      setAdminUser((u) =>
        u
          ? {
              ...u,
              totpEnabled: true,
              recoveryCodesRemaining: plainCodes.length,
              authenticatorVerifiedAt: nowIso,
              lastLoginAt: nowIso,
              lastActiveAt: nowIso,
              lastAuthProvider: provider,
              sessionExpiresAt: nextExpiryIso,
            }
          : u
      );
      setNewRecoveryCodes(plainCodes);
      setTotpEnrollSecret(null);
      setTotpEnrollCode('');
      totpPassedForUidRef.current = firebaseUser.uid;
      void loadLoginLogs(firebaseUser.uid);
      showNotice('success', 'Authenticator re-paired and saved. Save your new backup recovery codes.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to update Authenticator.');
    } finally {
      setTotpEnrollBusy(false);
    }
  };

  const copyText = async (text: string, which: 'key' | 'codes') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'key') {
        setCopiedKey(true);
        window.setTimeout(() => setCopiedKey(false), 2000);
      } else {
        setCopiedCodes(true);
        window.setTimeout(() => setCopiedCodes(false), 2000);
      }
    } catch {
      showNotice('error', 'Could not copy automatically.');
    }
  };

  // =========================================================================
  // AUTH GATES
  // =========================================================================

  if (authGate === 'initializing') {
    return (
      <TrackerShell
        title="Tracker Admin Console"
        subtitle="Checking your saved admin session…"
        badgeText="Admin RBAC"
      >
        <div className="flex items-center justify-center py-24 text-primary">
          <Loader2 size={28} className="animate-spin" />
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'verify_email' && firebaseUser) {
    return (
      <TrackerShell
        title="Verify Your Admin Email"
        subtitle="One-time email verification required before accessing admin records."
        badgeText="Email Verification"
      >
        <div className="max-w-lg mx-auto mt-8 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-secondary via-primary to-accent" />
          <div className="p-6 sm:p-8 space-y-5">
            <div className="space-y-1.5">
              <h2 className="font-display text-xl font-bold text-text-base">Confirm Your Inbox</h2>
              <p className="text-xs text-text-muted leading-relaxed">
                Signed in as <strong className="text-text-base">{firebaseUser.email}</strong>. Open the verification link we sent (check <strong>Junk / Spam</strong> too), or paste the verification link/code below.
              </p>
            </div>

            {authError && (
              <div className="p-3 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs flex items-start gap-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}
            {authInfo && (
              <div className="p-3 rounded-xl border border-primary/30 bg-primary/10 text-primary text-xs flex items-start gap-2">
                <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
                <span>{authInfo}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={verifyBusy}
                onClick={() => void handleCheckEmailVerified()}
                className="flex-1 py-2.5 px-4 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
              >
                {verifyBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                <span>I Verified My Email</span>
              </button>
              <button
                type="button"
                disabled={verifyBusy || resendCooldown > 0}
                onClick={() => void handleResendVerification()}
                className="flex-1 py-2.5 px-4 rounded-xl border border-secondary/40 bg-secondary/10 text-secondary font-mono text-xs uppercase tracking-wider hover:bg-secondary/20 disabled:opacity-50 cursor-pointer"
              >
                {resendCooldown > 0 ? `Resend (${resendCooldown}s)` : 'Send Email Again'}
              </button>
            </div>

            <form onSubmit={handleVerifyPastedLink} className="space-y-2.5 pt-3 border-t border-black/10 dark:border-white/10">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Or paste verification link / code here
              </label>
              <input
                type="text"
                value={verifyLinkInput}
                onChange={(e) => setVerifyLinkInput(e.target.value)}
                placeholder="https://.../auth/action?mode=verifyEmail&oobCode=..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-xs text-text-base"
              />
              <button
                type="submit"
                disabled={verifyBusy || !verifyLinkInput.trim()}
                className="w-full py-2.5 rounded-xl border border-primary/30 bg-primary/10 text-primary font-mono text-xs uppercase tracking-wider hover:bg-primary/20 disabled:opacity-50 cursor-pointer"
              >
                Verify Pasted Link
              </button>
            </form>

            <div className="pt-3 border-t border-black/10 dark:border-white/10 space-y-2.5">
              <p className="text-[11px] text-text-muted">Or sign in instantly with a verified provider:</p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleOAuthLogin('google')}
                  className="py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-semibold hover:border-primary/40 cursor-pointer"
                >
                  Continue with Google
                </button>
                <button
                  type="button"
                  onClick={() => void handleOAuthLogin('microsoft')}
                  className="py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-semibold hover:border-primary/40 cursor-pointer"
                >
                  Continue with Microsoft
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full py-2 text-xs font-mono text-text-muted hover:text-text-base cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'profile_setup' && firebaseUser) {
    return (
      <TrackerShell
        title="Admin Profile Setup"
        subtitle="Save your administrator profile in Firebase Firestore."
        badgeText="First Login"
      >
        <div className="max-w-md mx-auto mt-10 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
          <form onSubmit={handleCompleteProfileSetup} className="p-6 sm:p-8 space-y-4">
            <h2 className="font-display text-xl font-bold text-text-base">Activate Admin Account</h2>
            <p className="text-xs text-text-muted">
              Verified account: <strong className="text-text-base">{firebaseUser.email}</strong>
            </p>
            {authError && (
              <div className="p-3 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs">
                {authError}
              </div>
            )}
            <div className="space-y-1.5">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Display Name
              </label>
              <input
                required
                value={setupName}
                onChange={(e) => setSetupName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Department
              </label>
              <select
                required
                value={setupDept}
                onChange={(e) => setSetupDept(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
              >
                {getDepartmentOptionsWithCurrent(setupDept).map((dept) => (
                  <option key={dept} value={dept} className="bg-card-base text-text-base">
                    {dept}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Job Title
              </label>
              <input
                required
                value={setupTitle}
                onChange={(e) => setSetupTitle(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
              />
            </div>
            <button
              type="submit"
              disabled={setupBusy}
              className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              {setupBusy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
              <span>Save &amp; Open Console</span>
            </button>
          </form>
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'totp_setup' && firebaseUser && mandatorySetupSecret) {
    const accountLabel = adminUser?.email || firebaseUser.email || 'admin@spatiocoretech.com';
    return (
      <TrackerShell
        title="Authenticator Setup Required"
        subtitle="Set up Google or Microsoft Authenticator once. It will be saved in Firebase Firestore for every future login."
        badgeText="Mandatory 2FA"
      >
        <div className="max-w-lg mx-auto mt-8 bg-card-base border border-primary/35 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
          {!mandatoryRecoveryCodes ? (
            <form onSubmit={handleConfirmMandatoryTotpSetup} className="p-6 sm:p-8 space-y-5">
              <div className="space-y-1.5">
                <h2 className="font-display text-xl font-bold text-text-base">
                  Pair Your Authenticator App
                </h2>
                <p className="text-xs text-text-muted leading-relaxed">
                  Scan this QR code with <strong>Google Authenticator</strong> or{' '}
                  <strong>Microsoft Authenticator</strong> for{' '}
                  <strong className="text-text-base">{accountLabel}</strong>. Once verified, this
                  setup is saved to Firebase and required on every fresh admin sign-in.
                </p>
              </div>

              {authError && (
                <div className="p-3 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs">
                  {authError}
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center gap-5 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                <div className="bg-white p-3 rounded-xl shrink-0">
                  <QRCode value={buildOtpAuthUri(accountLabel, mandatorySetupSecret)} size={152} />
                </div>
                <div className="space-y-2.5 w-full min-w-0">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Or enter this key manually
                  </div>
                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-card-base border border-black/10 dark:border-white/10 font-mono text-[11px] text-text-base">
                    <span className="break-all">
                      {formatTotpSecretForDisplay(mandatorySetupSecret)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(mandatorySetupSecret, 'key')}
                      className="text-primary shrink-0 cursor-pointer"
                      aria-label="Copy setup key"
                    >
                      {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                  <p className="text-[11px] text-text-muted leading-relaxed">
                    After saving, your login stays active for <strong>7 days</strong> from your last
                    login or active time.
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Enter 6-Digit Code From App
                </label>
                <div className="relative">
                  <Smartphone
                    size={15}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted"
                  />
                  <input
                    required
                    autoFocus
                    inputMode="numeric"
                    value={mandatorySetupCode}
                    onChange={(e) => setMandatorySetupCode(e.target.value)}
                    placeholder="123456"
                    className="w-full pl-10 pr-4 py-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none font-mono text-center text-lg tracking-[4px] text-text-base"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={mandatorySetupBusy}
                className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
              >
                {mandatorySetupBusy ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <ShieldCheck size={15} />
                )}
                <span>Verify &amp; Save Authenticator</span>
              </button>

              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full py-2 text-xs font-mono text-text-muted hover:text-text-base cursor-pointer"
              >
                Sign Out
              </button>
            </form>
          ) : (
            <div className="p-6 sm:p-8 space-y-5">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-primary">
                  <CheckCircle2 size={14} /> Authenticator Saved to Firestore
                </div>
                <h2 className="font-display text-xl font-bold text-text-base">
                  Save Your Backup Recovery Codes
                </h2>
                <p className="text-xs text-text-muted leading-relaxed">
                  Each single-use code lets you sign in if you ever lose access to your phone. Store
                  them somewhere safe — they will only be shown once.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-xs text-center">
                {mandatoryRecoveryCodes.map((c) => (
                  <div
                    key={c}
                    className="p-2 rounded-lg bg-black/5 dark:bg-white/5 border border-primary/25 select-all text-text-base"
                  >
                    {c}
                  </div>
                ))}
              </div>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => void copyText(mandatoryRecoveryCodes.join('\n'), 'codes')}
                  className="flex-1 py-2.5 rounded-xl border border-primary/35 bg-primary/10 text-primary font-mono text-xs uppercase cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  {copiedCodes ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedCodes ? 'Copied' : 'Copy Codes'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([mandatoryRecoveryCodes.join('\n') + '\n'], {
                      type: 'text/plain',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'spatiocore-admin-recovery-codes.txt';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="flex-1 py-2.5 rounded-xl border border-secondary/35 bg-secondary/10 text-secondary font-mono text-xs uppercase cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  <Download size={14} />
                  <span>Download</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleFinishMandatorySetup}
                className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 cursor-pointer flex items-center justify-center gap-2"
              >
                <ShieldCheck size={15} />
                <span>I Saved My Codes — Open Dashboard</span>
              </button>
            </div>
          )}
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'totp_verify') {
    return (
      <TrackerShell
        title="Authenticator Verification"
        subtitle="Enter your 6-digit code from Google or Microsoft Authenticator."
        badgeText="2FA Check"
      >
        <div className="max-w-md mx-auto mt-10 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
          <form onSubmit={handleVerifyTotp} className="p-6 sm:p-8 space-y-5">
            <h2 className="font-display text-xl font-bold text-text-base">
              {useRecoveryMode ? 'Enter Recovery Code' : '2-Step Verification'}
            </h2>
            {authError && (
              <div className="p-3 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs">
                {authError}
              </div>
            )}
            <div className="relative">
              <Smartphone size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                required
                autoFocus
                value={totpCodeInput}
                onChange={(e) => setTotpCodeInput(e.target.value)}
                placeholder={useRecoveryMode ? 'XXXX-XXXX-XXXX' : '123456'}
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none font-mono text-center text-lg tracking-[4px] text-text-base"
              />
            </div>
            <button
              type="submit"
              disabled={totpBusy}
              className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              {totpBusy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
              <span>Verify &amp; Enter</span>
            </button>
            <div className="flex items-center justify-between text-[11px] font-mono">
              <button
                type="button"
                onClick={() => {
                  setUseRecoveryMode((v) => !v);
                  setTotpCodeInput('');
                  setAuthError(null);
                }}
                className="text-secondary hover:underline cursor-pointer"
              >
                {useRecoveryMode ? 'Use Authenticator Code' : 'Use Recovery Code'}
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="text-text-muted hover:text-text-base cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          </form>
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'not_invited' || authGate === 'wrong_role' || authGate === 'deactivated') {
    return (
      <TrackerShell
        title="Tracker Admin Console"
        subtitle="Access restriction."
        badgeText="Admin RBAC"
      >
        <div className="max-w-md mx-auto mt-10 bg-card-base border border-amber-500/35 rounded-2xl p-8 text-center space-y-4 shadow-xl">
          <ShieldAlert size={36} className="text-amber-400 mx-auto" />
          <h2 className="font-display text-lg font-bold text-text-base">
            {authGate === 'wrong_role'
              ? 'Employee Account Detected'
              : authGate === 'deactivated'
              ? 'Account Deactivated'
              : 'Not Authorized as Admin'}
          </h2>
          <p className="text-xs text-text-muted leading-relaxed">
            {authGate === 'wrong_role'
              ? 'This account is registered as an employee. Open the Employee Work Tracker instead.'
              : authGate === 'deactivated'
              ? 'This administrator account has been disabled.'
              : `No admin permission found for ${firebaseUser?.email || 'this account'}. Authorized bootstrap admin emails: ${BOOTSTRAP_ADMIN_EMAILS.join(', ')}.`}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            {authGate === 'wrong_role' && (
              <Link
                to="/work-tracker"
                className="px-4 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90"
              >
                Open Employee Tracker
              </Link>
            )}
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-mono text-text-base hover:border-primary/40 cursor-pointer"
            >
              <LogOut size={13} /> Sign Out
            </button>
          </div>
        </div>
      </TrackerShell>
    );
  }

  if (authGate !== 'authorized' || !adminUser) {
    return (
      <TrackerShell
        title="Tracker Admin Console"
        subtitle="Manage employees, live shifts, reports, and captures stored in Firebase."
        badgeText="Admin Only"
        serverOffsetMs={serverOffsetMs}
      >
        <div className="max-w-md mx-auto mt-8 sm:mt-12 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-secondary via-primary to-accent" />
          <div className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <span className="font-mono text-[10px] tracking-[2px] uppercase text-secondary block">
                Firebase Admin Access
              </span>
              <h2 className="font-display text-xl font-bold text-text-base">Admin Sign In</h2>
              <p className="text-xs text-text-muted leading-relaxed">
                Enter your password for <strong>{STATIC_ADMIN_LOGIN_EMAIL}</strong>. Your session stays saved for <strong>7 days</strong> and resets every time you return or log in.
              </p>
            </div>

            {authError && (
              <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs flex items-start gap-2.5">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}
            {authInfo && (
              <div className="p-3.5 rounded-xl border border-primary/30 bg-primary/10 text-primary text-xs flex items-start gap-2.5">
                <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                <span>{authInfo}</span>
              </div>
            )}

            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Admin Login ID
                </label>
                <div className="relative">
                  <UserIcon size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="email"
                    readOnly
                    autoComplete="username"
                    value={STATIC_ADMIN_LOGIN_EMAIL}
                    aria-label="Admin Login ID"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm font-mono text-text-base/85 cursor-not-allowed focus:outline-none select-all"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Password
                </label>
                <div className="relative">
                  <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              >
                {authBusy ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Signing In…</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck size={16} />
                    <span>Sign In to Console</span>
                  </>
                )}
              </button>
            </form>

            <div className="pt-3 border-t border-black/10 dark:border-white/10 flex items-center justify-between text-[11px] font-mono">
              <button
                type="button"
                onClick={() => void handleForgotPassword()}
                className="text-secondary hover:underline cursor-pointer"
              >
                Forgot password?
              </button>
              <span className="text-primary">7-Day Saved Login</span>
            </div>
          </div>
        </div>
      </TrackerShell>
    );
  }

  // =========================================================================
  // AUTHORIZED ADMIN CONSOLE
  // =========================================================================

  const tabs: { id: AdminTab; label: string; icon: React.ReactNode }[] = [
    { id: 'dashboard', label: 'Live Dashboard', icon: <Activity size={15} /> },
    { id: 'employees', label: 'Employees & Accounts', icon: <Users size={15} /> },
    { id: 'reports', label: 'Reports & Captures', icon: <FileBarChart2 size={15} /> },
    { id: 'settings', label: 'Settings & 2FA', icon: <Settings size={15} /> },
  ];

  return (
    <TrackerShell
      title="Tracker Admin Console"
      subtitle={`Signed in as ${adminUser.name} · Real-time Firebase Firestore`}
      badgeText="Admin"
      serverOffsetMs={serverOffsetMs}
      userLabel={adminUser.username || adminUser.email}
      onLogout={handleLogout}
    >
      <div className="space-y-6 mt-4">
        {notice && (
          <div
            className={`p-3.5 rounded-xl border text-xs sm:text-sm flex items-center gap-2.5 ${
              notice.type === 'success'
                ? 'border-primary/35 bg-primary/10 text-primary'
                : 'border-red-500/35 bg-red-500/10 text-red-400'
            }`}
          >
            {notice.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/10 dark:border-white/10 pb-3">
          <div className="flex flex-wrap gap-2">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl font-mono text-xs uppercase tracking-wider border transition-colors cursor-pointer ${
                  activeTab === tab.id
                    ? 'bg-primary text-[#0a0f1e] border-primary font-bold'
                    : 'bg-card-base border-black/10 dark:border-white/10 text-text-muted hover:text-text-base hover:border-primary/35'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
          {adminUser.sessionExpiresAt && (
            <span className="font-mono text-[10px] text-text-muted">
              Saved until {formatPktDateTime(adminUser.sessionExpiresAt)} PKT
            </span>
          )}
        </div>

        {/* LIVE DASHBOARD TAB */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            {overviewError && (
              <div className="p-4 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs">
                {overviewError}
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-card-base border border-primary/25 rounded-2xl p-5 space-y-1">
                <div className="flex items-center justify-between text-text-muted">
                  <span className="font-mono text-[10px] uppercase tracking-wider">Working Now</span>
                  <Activity size={15} className="text-primary" />
                </div>
                <div className="font-mono text-3xl font-bold text-primary">
                  {overview?.kpis.working ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-accent/25 rounded-2xl p-5 space-y-1">
                <div className="flex items-center justify-between text-text-muted">
                  <span className="font-mono text-[10px] uppercase tracking-wider">On Break</span>
                  <Coffee size={15} className="text-accent" />
                </div>
                <div className="font-mono text-3xl font-bold text-accent">
                  {overview?.kpis.onBreak ?? 0}
                </div>
              </div>
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-5 space-y-1">
                <div className="flex items-center justify-between text-text-muted">
                  <span className="font-mono text-[10px] uppercase tracking-wider">Active Staff</span>
                  <Users size={15} className="text-secondary" />
                </div>
                <div className="font-mono text-3xl font-bold text-text-base">
                  {overview?.kpis.activeAccounts ?? 0}
                  <span className="text-sm text-text-muted font-normal">
                    /{overview?.kpis.totalEmployees ?? 0}
                  </span>
                </div>
              </div>
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-5 space-y-1">
                <div className="flex items-center justify-between text-text-muted">
                  <span className="font-mono text-[10px] uppercase tracking-wider">Captures Today</span>
                  <HardDrive size={15} className="text-primary" />
                </div>
                <div className="font-mono text-3xl font-bold text-text-base">
                  {overview?.kpis.activeScreenshotsStored ?? 0}
                </div>
                <p className="font-mono text-[10px] text-text-muted">
                  {formatBytes(overview?.kpis.totalStorageBytes ?? 0)}
                </p>
              </div>
            </div>

            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-black/10 dark:border-white/10 flex items-center justify-between">
                <h2 className="font-display text-sm font-bold uppercase tracking-wider text-text-base">
                  Today&apos;s Live Roster · {overview ? formatPktDateLabel(overview.todayPkt) : 'Loading…'}
                </h2>
                <span className="font-mono text-[10px] uppercase tracking-wider text-primary flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
                  Live Firestore Sync
                </span>
              </div>
              {!overview ? (
                <div className="p-10 flex justify-center text-primary">
                  <Loader2 size={22} className="animate-spin" />
                </div>
              ) : overview.employees.length === 0 ? (
                <div className="p-10 text-center text-sm text-text-muted">
                  No employees yet. Go to <strong>Employees &amp; Accounts</strong> to create or invite staff.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-black/5 dark:bg-white/5 font-mono text-[10px] uppercase tracking-wider text-text-muted">
                      <tr>
                        <th className="px-5 py-3">Employee</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Screen</th>
                        <th className="px-5 py-3">Latest Capture</th>
                        <th className="px-5 py-3">Work Today</th>
                        <th className="px-5 py-3">Break Today</th>
                        <th className="px-5 py-3">Captures</th>
                        <th className="px-5 py-3">Last Heartbeat</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/10 dark:divide-white/10">
                      {overview.employees.map((row) => {
                        const st = LIVE_STATUS_STYLES[row.liveStatus];
                        return (
                          <tr key={row.employee.id} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                            <td className="px-5 py-3.5">
                              <div className="font-semibold text-text-base">{row.employee.name}</div>
                              <div className="font-mono text-[10px] text-text-muted">
                                {row.employee.username || row.employee.email} · {row.employee.department}
                              </div>
                            </td>
                            <td className="px-5 py-3.5">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-mono text-[10px] uppercase ${st.badgeClass}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${st.dotClass}`} />
                                {st.label}
                              </span>
                            </td>
                            <td className="px-5 py-3.5">
                              {row.sharingActive ? (
                                <span className="inline-flex items-center gap-1 text-primary font-mono text-[11px]">
                                  <Monitor size={13} /> Sharing
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-text-muted font-mono text-[11px]">
                                  <MonitorOff size={13} /> Off
                                </span>
                              )}
                            </td>
                            <td className="px-5 py-3">
                              {row.latestScreenshot ? (
                                <PrivateScreenshotThumb
                                  screenshot={row.latestScreenshot}
                                  compact
                                  onOpenFull={(shot, url) =>
                                    setLightboxShot({
                                      screenshot: shot,
                                      blobUrl: url,
                                      employeeName: row.employee.name,
                                    })
                                  }
                                />
                              ) : (
                                <span className="font-mono text-[10px] text-text-muted">No capture yet</span>
                              )}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-text-base">
                              {formatClockTimer(row.todayWorkSeconds)}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-text-muted">
                              {formatClockTimer(row.todayBreakSeconds)}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-text-base">
                              {row.todayScreenshotsCount}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-text-muted">
                              {row.lastHeartbeatAt ? `${formatPktTimeOnly(row.lastHeartbeatAt)} PKT` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Department-Wise & Per-Employee Analytics Graphs (Today) */}
            {overview && (
              <DepartmentAnalyticsCharts
                mode="live"
                title="Live Department Analytics (Today)"
                subtitle="Real-time work and break hours across all 8 departments and individual employees."
                liveEmployees={overview.employees}
                onSelectEmployee={(empId) => {
                  setReportDepartmentFilter('all');
                  setReportEmployeeFilter(empId);
                  setActiveTab('reports');
                  void loadReports(empId);
                }}
              />
            )}

            {/* Latest Live Captures Gallery */}
            {overview && (
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Camera size={15} className="text-primary" />
                    <h2 className="font-display text-sm font-bold uppercase tracking-wider text-text-base">
                      Latest Screen Captures Today
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('reports')}
                    className="font-mono text-[10px] uppercase tracking-wider text-secondary hover:underline cursor-pointer"
                  >
                    Open Full Reports &amp; Captures →
                  </button>
                </div>
                {overview.recentScreenshots.length === 0 ? (
                  <div className="p-8 text-center text-xs text-text-muted">
                    No screen captures recorded today yet. Captures appear here automatically in real time as employees start, break, resume, or stop work.
                  </div>
                ) : (
                  <div className="p-5 space-y-3">
                    {overview.recentScreenshots.some(
                      (sh) =>
                        (sh.storageBackend !== 'server_private' &&
                          sh.storageBackend !== 'firebase_storage') ||
                        !sh.downloadUrl
                    ) && (
                      <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-300 text-xs flex items-start gap-2">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                        <span>
                          Older captures recorded metadata only. New screen captures are now stored securely in the local <code className="font-mono">private_data/screenshots</code> folder and load directly here.
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                      {overview.recentScreenshots.map((sh) => (
                        <div key={sh.id} className="space-y-1.5">
                          <PrivateScreenshotThumb
                            screenshot={sh}
                            caption={sh.employeeName}
                            onOpenFull={(shot, url) =>
                              setLightboxShot({
                                screenshot: shot,
                                blobUrl: url,
                                employeeName: sh.employeeName,
                              })
                            }
                          />
                          <div className="px-0.5">
                            <div className="text-[11px] font-semibold text-text-base truncate">
                              {sh.employeeName}
                            </div>
                            <div className="font-mono text-[9px] text-text-muted">
                              {formatPktTimeOnly(sh.capturedAt)} PKT
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* EMPLOYEES & ACCOUNTS TAB */}
        {activeTab === 'employees' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-text-base">
                  Employees &amp; Accounts
                </h2>
                <p className="text-xs text-text-muted">
                  All accounts and invites are stored in Firebase Firestore with 7-day rolling login sessions.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 cursor-pointer"
                >
                  <UserPlus size={15} /> Create Login Account
                </button>
                <button
                  type="button"
                  onClick={() => setShowInviteModal(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-secondary/40 bg-secondary/10 text-secondary font-bold text-xs uppercase tracking-wider hover:bg-secondary/20 cursor-pointer"
                >
                  <Mail size={15} /> Invite Google/MS Email
                </button>
                <button
                  type="button"
                  onClick={() => void loadEmployees()}
                  className="p-2.5 rounded-xl border border-black/15 dark:border-white/15 hover:border-primary/40 cursor-pointer"
                  aria-label="Refresh list"
                >
                  <RefreshCw size={15} className={loadingEmployees ? 'animate-spin' : ''} />
                </button>
              </div>
            </div>

            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
                <div className="font-mono text-[11px] uppercase tracking-wider text-text-muted">
                  Registered Employees ({filteredEmployees.length}
                  {employeeDepartmentFilter !== 'all' ? ` of ${employees.length}` : ''})
                </div>
                <div className="flex items-center gap-2">
                  <label className="font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Department:
                  </label>
                  <select
                    value={employeeDepartmentFilter}
                    onChange={(e) => setEmployeeDepartmentFilter(e.target.value)}
                    className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base max-w-[260px]"
                  >
                    <option value="all" className="bg-card-base text-text-base">
                      All Departments (8)
                    </option>
                    {employeeDepartmentOptions.map((dept) => (
                      <option key={dept} value={dept} className="bg-card-base text-text-base">
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {filteredEmployees.length === 0 ? (
                <div className="p-8 text-center text-xs text-text-muted">
                  {employees.length === 0 ? (
                    <>
                      No employee accounts yet. Click <strong>Create Login Account</strong> to add one.
                    </>
                  ) : (
                    <>No employees assigned to this department yet.</>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-black/5 dark:bg-white/5 font-mono text-[10px] uppercase tracking-wider text-text-muted">
                      <tr>
                        <th className="px-5 py-3">Name &amp; Login</th>
                        <th className="px-5 py-3">Department / Title</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Last Login (PKT)</th>
                        <th className="px-5 py-3">Session Expires</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/10 dark:divide-white/10">
                      {filteredEmployees.map((emp) => {
                        const deptMeta = getDepartmentMeta(emp.department);
                        return (
                        <tr key={emp.id}>
                          <td className="px-5 py-3.5">
                            <div className="font-semibold text-text-base">{emp.name}</div>
                            <div className="font-mono text-[10px] text-text-muted">
                              {emp.username ? `@${emp.username} · ` : ''}
                              {emp.email}
                            </div>
                          </td>
                          <td className="px-5 py-3.5">
                            <div className="flex items-center gap-1.5 text-text-base font-medium">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: deptMeta.dotColor }}
                              />
                              <span>{emp.department || 'Unassigned'}</span>
                            </div>
                            <div className="font-mono text-[10px] text-text-muted pl-3.5">
                              {emp.jobTitle}
                            </div>
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full font-mono text-[10px] uppercase border ${
                                emp.active
                                  ? 'bg-primary/15 text-primary border-primary/30'
                                  : 'bg-red-500/15 text-red-400 border-red-500/30'
                              }`}
                            >
                              {emp.active ? 'Active' : 'Paused'}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 font-mono text-[11px] text-text-muted">
                            {emp.lastLoginAt ? formatPktDateTime(emp.lastLoginAt) : 'Never'}
                          </td>
                          <td className="px-5 py-3.5 font-mono text-[11px] text-text-muted">
                            {emp.sessionExpiresAt ? formatPktDateTime(emp.sessionExpiresAt) : '—'}
                          </td>
                          <td className="px-5 py-3.5">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingEmployee(emp);
                                  setEditForm({
                                    name: emp.name,
                                    department: emp.department,
                                    jobTitle: emp.jobTitle,
                                  });
                                }}
                                className="p-1.5 rounded-lg border border-black/15 dark:border-white/15 hover:border-primary/40 cursor-pointer"
                                title="Edit employee"
                              >
                                <Edit3 size={14} />
                              </button>
                              {confirmToggleId === emp.id ? (
                                <button
                                  type="button"
                                  onClick={() => void handleToggleEmployeeActive(emp)}
                                  className="px-2.5 py-1 rounded-lg bg-red-500 text-white font-mono text-[10px] uppercase cursor-pointer"
                                >
                                  Confirm
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmToggleId(emp.id)}
                                  className="p-1.5 rounded-lg border border-black/15 dark:border-white/15 hover:border-amber-400/50 cursor-pointer"
                                  title={emp.active ? 'Deactivate' : 'Reactivate'}
                                >
                                  {emp.active ? <UserX size={14} /> : <UserCheck size={14} />}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {invites.length > 0 && (
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-black/10 dark:border-white/10 font-mono text-[11px] uppercase tracking-wider text-text-muted">
                  Email Invites ({invites.length})
                </div>
                <div className="divide-y divide-black/10 dark:divide-white/10">
                  {invites.map((inv) => (
                    <div key={inv.emailHash} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-semibold text-text-base">
                          {inv.name} <span className="font-mono text-[10px] text-primary uppercase">({inv.role})</span>
                        </div>
                        <div className="font-mono text-[10px] text-text-muted">
                          {inv.email} · {inv.department} · {inv.jobTitle}
                          {inv.claimedByUid ? ' · Claimed' : ' · Pending'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleInvite(inv)}
                          className="p-1.5 rounded-lg border border-black/15 dark:border-white/15 hover:border-primary/40 cursor-pointer"
                          title={inv.active ? 'Pause invite' : 'Resume invite'}
                        >
                          {inv.active ? <PauseCircle size={14} /> : <PlayCircle size={14} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteInvite(inv)}
                          className="p-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 cursor-pointer"
                          title="Delete invite"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* REPORTS & CAPTURES TAB */}
        {activeTab === 'reports' && (
          <div className="space-y-6">
            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-5 flex flex-wrap items-end gap-4">
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Department
                </label>
                <select
                  value={reportDepartmentFilter}
                  onChange={(e) => {
                    const nextDept = e.target.value;
                    setReportDepartmentFilter(nextDept);
                    if (nextDept !== 'all' && reportEmployeeFilter !== 'all') {
                      const chosen = employees.find((emp) => emp.id === reportEmployeeFilter);
                      if (chosen && (chosen.department || '').trim() !== nextDept) {
                        setReportEmployeeFilter('all');
                      }
                    }
                  }}
                  className="px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base max-w-[260px]"
                >
                  <option value="all" className="bg-card-base text-text-base">
                    All Departments (8)
                  </option>
                  {reportDepartmentOptions.map((dept) => (
                    <option key={dept} value={dept} className="bg-card-base text-text-base">
                      {dept}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Employee
                </label>
                <select
                  value={reportEmployeeFilter}
                  onChange={(e) => setReportEmployeeFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
                >
                  <option value="all" className="bg-card-base text-text-base">
                    {reportDepartmentFilter === 'all' ? 'All Employees' : 'All in Department'}
                  </option>
                  {reportEmployeeOptions.map((e) => (
                    <option key={e.id} value={e.id} className="bg-card-base text-text-base">
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Start Date (PKT)
                </label>
                <input
                  type="date"
                  value={reportStartDate}
                  onChange={(e) => setReportStartDate(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  End Date (PKT)
                </label>
                <input
                  type="date"
                  value={reportEndDate}
                  onChange={(e) => setReportEndDate(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadReports()}
                disabled={loadingReports}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 cursor-pointer"
              >
                {loadingReports ? <Loader2 size={14} className="animate-spin" /> : <Calendar size={14} />}
                <span>Load Report</span>
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!filteredReports || filteredReports.sessions.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-secondary/40 bg-secondary/10 text-secondary font-bold text-xs uppercase tracking-wider hover:bg-secondary/20 disabled:opacity-45 cursor-pointer"
              >
                <Download size={14} />
                <span>Export CSV</span>
              </button>
            </div>

            {filteredReports && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-card-base border border-primary/20 rounded-2xl p-4">
                  <div className="font-mono text-[10px] uppercase text-text-muted">Total Work</div>
                  <div className="font-mono text-2xl font-bold text-primary mt-1">
                    {formatHumanDuration(filteredReports.totalWorkSeconds)}
                  </div>
                </div>
                <div className="bg-card-base border border-accent/20 rounded-2xl p-4">
                  <div className="font-mono text-[10px] uppercase text-text-muted">Total Break</div>
                  <div className="font-mono text-2xl font-bold text-accent mt-1">
                    {formatHumanDuration(filteredReports.totalBreakSeconds)}
                  </div>
                </div>
                <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-4">
                  <div className="font-mono text-[10px] uppercase text-text-muted">Sessions</div>
                  <div className="font-mono text-2xl font-bold text-text-base mt-1">
                    {filteredReports.sessions.length}
                  </div>
                </div>
              </div>
            )}

            {reports && (
              <DepartmentAnalyticsCharts
                mode="report"
                title="Department-Wise & Employee Report Graphs"
                subtitle={`Work and break breakdown across all 8 departments from ${reports.startDate} to ${reports.endDate} (PKT).`}
                reportSessions={reports.sessions}
                onSelectEmployee={(empId) => {
                  setReportDepartmentFilter('all');
                  setReportEmployeeFilter(empId);
                  void loadReports(empId);
                }}
              />
            )}

            <div className="space-y-4">
              {!filteredReports || filteredReports.sessions.length === 0 ? (
                <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-10 text-center text-sm text-text-muted">
                  No sessions found for the selected filters and date range.
                </div>
              ) : (
                filteredReports.sessions.map((s) => (
                  <div
                    key={s.id}
                    className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-display font-bold text-text-base">{s.employeeName}</div>
                        <div className="font-mono text-[11px] text-text-muted">
                          {s.datePkt} · {formatPktTimeOnly(s.startedAt)} →{' '}
                          {s.stoppedAt ? formatPktTimeOnly(s.stoppedAt) : 'Active'} PKT · {s.department}
                        </div>
                      </div>
                      <div className="flex items-center gap-4 font-mono text-xs">
                        <span className="text-primary">Work: {formatClockTimer(s.computedWorkSeconds)}</span>
                        <span className="text-accent">Break: {formatClockTimer(s.computedBreakSeconds)}</span>
                      </div>
                    </div>

                    {s.screenshots.length > 0 && (
                      <div className="flex flex-wrap gap-3 pt-2 border-t border-black/10 dark:border-white/10">
                        {s.screenshots.map((sh) => (
                          <div key={sh.id}>
                            <PrivateScreenshotThumb
                              screenshot={sh}
                              onOpenFull={(shot, url) =>
                                setLightboxShot({
                                  screenshot: shot,
                                  blobUrl: url,
                                  employeeName: s.employeeName,
                                })
                              }
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* SETTINGS & 2FA TAB */}
        {activeTab === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleSaveSettings}
              className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-6 space-y-4"
            >
              <h2 className="font-display text-base font-bold text-text-base">Tracker Policies</h2>
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Screenshot Auto-Delete (days)
                </label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={retentionDaysInput}
                  onChange={(e) => setRetentionDaysInput(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Inactivity Auto-Stop Timeout (minutes)
                </label>
                <input
                  type="number"
                  min={2}
                  max={60}
                  value={timeoutMinutesInput}
                  onChange={(e) => setTimeoutMinutesInput(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
                />
              </div>
              <div className="flex flex-wrap gap-2.5 pt-2">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-5 py-2.5 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {savingSettings ? 'Saving…' : 'Save Policies'}
                </button>
                <button
                  type="button"
                  disabled={cleaningUp}
                  onClick={() => void handleRunCleanup()}
                  className="px-5 py-2.5 rounded-xl border border-secondary/40 bg-secondary/10 text-secondary font-bold text-xs uppercase tracking-wider hover:bg-secondary/20 disabled:opacity-50 cursor-pointer"
                >
                  {cleaningUp ? 'Cleaning…' : 'Cleanup Expired Now'}
                </button>
              </div>
              {settings?.lastCleanupAt && (
                <p className="font-mono text-[10px] text-text-muted">
                  Last cleanup: {formatPktDateTime(settings.lastCleanupAt)} PKT ({settings.lastCleanupDeletedCount || 0} deleted)
                </p>
              )}
            </form>

            <div className="space-y-6">
              {/* Saved Login & Session Info */}
              <div className="bg-card-base border border-primary/25 rounded-2xl p-6 space-y-3">
                <div className="flex items-center gap-2 text-primary font-mono text-[10px] uppercase tracking-wider">
                  <Clock size={14} /> Rolling 7-Day Session (last login or active time)
                </div>
                <p className="text-xs text-text-muted leading-relaxed">
                  Every user&apos;s login stays saved for <strong>7 days</strong> from their last login or active time across browser restarts, and resets automatically while active.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 text-xs">
                  <div className="p-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                    <div className="font-mono text-[10px] uppercase text-text-muted">Auth Provider</div>
                    <div className="font-semibold text-text-base capitalize mt-0.5">
                      {adminUser.lastAuthProvider || (firebaseUser ? detectAuthProvider(firebaseUser) : 'password')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                    <div className="font-mono text-[10px] uppercase text-text-muted">Authenticator</div>
                    <div className="font-semibold text-primary mt-0.5">
                      {adminUser.totpEnabled ? 'Required & Active' : 'Setup Pending'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                    <div className="font-mono text-[10px] uppercase text-text-muted">Last Login</div>
                    <div className="font-mono text-[11px] text-text-base mt-0.5">
                      {adminUser.lastLoginAt ? `${formatPktDateTime(adminUser.lastLoginAt)} PKT` : '—'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                    <div className="font-mono text-[10px] uppercase text-text-muted">Last Active</div>
                    <div className="font-mono text-[11px] text-text-base mt-0.5">
                      {adminUser.lastActiveAt ? `${formatPktDateTime(adminUser.lastActiveAt)} PKT` : 'Active now'}
                    </div>
                  </div>
                </div>
                {adminUser.sessionExpiresAt && (
                  <p className="font-mono text-xs text-text-base pt-1">
                    Session expires: {formatPktDateTime(adminUser.sessionExpiresAt)} PKT
                  </p>
                )}
              </div>

              {/* Link Password */}
              <form
                onSubmit={handleLinkPassword}
                className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-6 space-y-3"
              >
                <div className="flex items-center gap-2 font-display text-sm font-bold text-text-base">
                  <KeyRound size={15} className="text-secondary" />
                  Link Password Login
                </div>
                <p className="text-xs text-text-muted">
                  If you signed in with Google or Microsoft, optionally set a password to also sign in via Email + Password.
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={linkPasswordInput}
                    onChange={(e) => setLinkPasswordInput(e.target.value)}
                    placeholder="New password (min 6 chars)"
                    className="flex-1 px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
                  />
                  <button
                    type="submit"
                    disabled={linkingPassword}
                    className="px-4 py-2 rounded-xl bg-secondary text-white font-bold text-xs uppercase cursor-pointer disabled:opacity-50"
                  >
                    {linkingPassword ? 'Saving…' : 'Link'}
                  </button>
                </div>
              </form>

              {/* Mandatory Authenticator App */}
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-bold text-text-base">
                    <Smartphone size={15} className="text-primary" />
                    Authenticator App (Required for Admin)
                  </div>
                  <span
                    className={`font-mono text-[10px] uppercase px-2 py-0.5 rounded-full border ${
                      adminUser.totpEnabled
                        ? 'border-primary/30 bg-primary/15 text-primary'
                        : 'border-amber-500/35 bg-amber-500/15 text-amber-400'
                    }`}
                  >
                    {adminUser.totpEnabled ? 'Required & Active' : 'Pending'}
                  </span>
                </div>

                <p className="text-xs text-text-muted leading-relaxed">
                  Your Google / Microsoft Authenticator setup is saved in Firebase Firestore and verified on every fresh admin sign-in.
                </p>

                {!totpEnrollSecret && !newRecoveryCodes && (
                  <button
                    type="button"
                    onClick={handleStartEnableTotp}
                    className="px-4 py-2 rounded-xl border border-primary/35 bg-primary/10 text-primary font-mono text-xs uppercase cursor-pointer"
                  >
                    {adminUser.totpEnabled
                      ? 'Re-pair Authenticator App'
                      : 'Set Up Google / Microsoft Authenticator'}
                  </button>
                )}

                {totpEnrollSecret && (
                  <form onSubmit={handleConfirmEnableTotp} className="space-y-4">
                    <div className="bg-white p-4 rounded-xl inline-block">
                      <QRCode
                        value={buildOtpAuthUri(adminUser.email, totpEnrollSecret)}
                        size={160}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-black/5 dark:bg-white/5 font-mono text-[11px]">
                      <span className="break-all">{formatTotpSecretForDisplay(totpEnrollSecret)}</span>
                      <button
                        type="button"
                        onClick={() => void copyText(totpEnrollSecret, 'key')}
                        className="text-primary shrink-0 cursor-pointer"
                      >
                        {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>
                    <input
                      required
                      value={totpEnrollCode}
                      onChange={(e) => setTotpEnrollCode(e.target.value)}
                      placeholder="Enter 6-digit code"
                      className="w-full px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 font-mono text-center text-sm"
                    />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={totpEnrollBusy}
                        className="px-4 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase cursor-pointer"
                      >
                        Confirm 2FA
                      </button>
                      <button
                        type="button"
                        onClick={() => setTotpEnrollSecret(null)}
                        className="px-4 py-2 rounded-xl border border-black/15 dark:border-white/15 text-xs font-mono cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {newRecoveryCodes && (
                  <div className="space-y-3 p-4 rounded-xl bg-primary/5 border border-primary/25">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] uppercase text-primary font-bold">
                        Save These Recovery Codes
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyText(newRecoveryCodes.join('\n'), 'codes')}
                        className="inline-flex items-center gap-1 font-mono text-[10px] text-primary cursor-pointer"
                      >
                        {copiedCodes ? <Check size={12} /> : <Copy size={12} />} Copy
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-center">
                      {newRecoveryCodes.map((c) => (
                        <div key={c} className="p-1.5 rounded bg-card-base border border-primary/20 select-all">
                          {c}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setNewRecoveryCodes(null)}
                      className="text-[11px] font-mono text-text-muted underline cursor-pointer"
                    >
                      Done saving
                    </button>
                  </div>
                )}
              </div>

              {/* Recent Verified Logins Audit Log */}
              <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-bold text-text-base">
                    <ShieldCheck size={15} className="text-primary" />
                    Recent Verified Logins
                  </div>
                  {firebaseUser && (
                    <button
                      type="button"
                      onClick={() => void loadLoginLogs(firebaseUser.uid)}
                      disabled={loadingLoginLogs}
                      className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-text-muted hover:text-primary cursor-pointer"
                    >
                      <RefreshCw size={11} className={loadingLoginLogs ? 'animate-spin' : ''} />
                      Refresh
                    </button>
                  )}
                </div>
                {loadingLoginLogs && loginLogs.length === 0 ? (
                  <p className="text-xs text-text-muted">Loading login history…</p>
                ) : loginLogs.length === 0 ? (
                  <p className="text-xs text-text-muted">
                    No verified login records yet. Fresh sign-ins will appear here automatically.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {loginLogs.map((log) => (
                      <div
                        key={log.id}
                        className="p-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-text-base capitalize">
                              {log.provider}
                            </span>
                            <span className="font-mono text-[10px] text-text-muted">
                              {log.event.replace(/_/g, ' ')}
                            </span>
                            {log.authenticatorVerified && (
                              <span className="font-mono text-[10px] text-primary bg-primary/10 border border-primary/25 px-1.5 py-0.5 rounded">
                                Authenticator Verified
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-text-muted mt-0.5 truncate">
                            {formatPktDateTime(log.createdAt)} PKT
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* CREATE ACCOUNT MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateAccount}
            className="w-full max-w-md bg-card-base border border-primary/30 rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-text-base">Create Login Account</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <input
              required
              placeholder="Full Name"
              value={createForm.name}
              onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <input
              required
              placeholder="Username (e.g. ali) or Email"
              value={createForm.usernameOrEmail}
              onChange={(e) => setCreateForm({ ...createForm, usernameOrEmail: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <input
              required
              minLength={6}
              type="password"
              placeholder="Password (min 6 characters)"
              value={createForm.password}
              onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Department
                </label>
                <select
                  required
                  value={createForm.department}
                  onChange={(e) => setCreateForm({ ...createForm, department: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
                >
                  {TRACKER_DEPARTMENTS.map((dept) => (
                    <option key={dept} value={dept} className="bg-card-base text-text-base">
                      {dept}
                    </option>
                  ))}
                </select>
              </div>
              <input
                required
                placeholder="Job Title"
                value={createForm.jobTitle}
                onChange={(e) => setCreateForm({ ...createForm, jobTitle: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
              />
            </div>
            <select
              value={createForm.role}
              onChange={(e) =>
                setCreateForm({ ...createForm, role: e.target.value as TrackerUserRole })
              }
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            >
              <option value="employee">Employee</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="submit"
              disabled={empFormSubmitting}
              className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {empFormSubmitting ? 'Creating in Firebase…' : 'Create Account'}
            </button>
          </form>
        </div>
      )}

      {/* INVITE EMAIL MODAL */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateInvite}
            className="w-full max-w-md bg-card-base border border-secondary/35 rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-text-base">Invite Google / MS Email</h3>
              <button type="button" onClick={() => setShowInviteModal(false)} className="cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <input
              required
              placeholder="Full Name"
              value={inviteForm.name}
              onChange={(e) => setInviteForm({ ...inviteForm, name: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <input
              required
              type="email"
              placeholder="Google or Microsoft email address"
              value={inviteForm.email}
              onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Department
                </label>
                <select
                  required
                  value={inviteForm.department}
                  onChange={(e) => setInviteForm({ ...inviteForm, department: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
                >
                  {TRACKER_DEPARTMENTS.map((dept) => (
                    <option key={dept} value={dept} className="bg-card-base text-text-base">
                      {dept}
                    </option>
                  ))}
                </select>
              </div>
              <input
                required
                placeholder="Job Title"
                value={inviteForm.jobTitle}
                onChange={(e) => setInviteForm({ ...inviteForm, jobTitle: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-xs text-text-base"
              />
            </div>
            <select
              value={inviteForm.role}
              onChange={(e) =>
                setInviteForm({ ...inviteForm, role: e.target.value as TrackerUserRole })
              }
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            >
              <option value="employee">Employee</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="submit"
              disabled={empFormSubmitting}
              className="w-full py-3 rounded-xl bg-secondary text-white font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {empFormSubmitting ? 'Saving Invite…' : 'Save Invite'}
            </button>
          </form>
        </div>
      )}

      {/* EDIT EMPLOYEE MODAL */}
      {editingEmployee && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleUpdateEmployee}
            className="w-full max-w-md bg-card-base border border-primary/30 rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-text-base">Edit Employee</h3>
              <button type="button" onClick={() => setEditingEmployee(null)} className="cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <input
              required
              placeholder="Full Name"
              value={editForm.name}
              onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <div className="space-y-1">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Department
              </label>
              <select
                required
                value={editForm.department}
                onChange={(e) => setEditForm({ ...editForm, department: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
              >
                {getDepartmentOptionsWithCurrent(editForm.department).map((dept) => (
                  <option key={dept} value={dept} className="bg-card-base text-text-base">
                    {dept}
                  </option>
                ))}
              </select>
            </div>
            <input
              required
              placeholder="Job Title"
              value={editForm.jobTitle}
              onChange={(e) => setEditForm({ ...editForm, jobTitle: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 text-sm text-text-base"
            />
            <button
              type="submit"
              disabled={empFormSubmitting}
              className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {empFormSubmitting ? 'Saving…' : 'Save Changes'}
            </button>
          </form>
        </div>
      )}

      {/* SCREENSHOT LIGHTBOX */}
      <ScreenshotLightbox
        screenshot={lightboxShot?.screenshot || null}
        blobUrl={lightboxShot?.blobUrl || null}
        employeeName={lightboxShot?.employeeName}
        onClose={() => setLightboxShot(null)}
        onDelete={(shot) => void handleDeleteScreenshot(shot)}
      />
    </TrackerShell>
  );
}
