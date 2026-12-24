/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Play,
  Coffee,
  RotateCcw,
  Square,
  Monitor,
  MonitorOff,
  AlertTriangle,
  ShieldCheck,
  Loader2,
  Lock,
  User as UserIcon,
  Clock,
  Camera,
  CloudUpload,
  CheckCircle2,
  RefreshCw,
  Laptop,
  History,
  WifiOff,
  ExternalLink,
  LogOut,
  ShieldAlert,
} from 'lucide-react';
import TrackerShell from './TrackerShell';
import ConsentModal from './ConsentModal';
import {
  auth,
  detectAuthProvider,
  formatFriendlyAuthError,
  loginWithGoogle,
  loginWithMicrosoft,
  loginWithUsernameOrEmail,
  logout,
  onAuthStateChanged,
  type User,
} from '../../lib/firebase';
import {
  acceptEmployeeConsent,
  buildEmployeeDashboard,
  clearPrivateScreenshotCache,
  createOrClaimTrackerUserProfile,
  fetchCurrentTrackerProfile,
  recordEmployeeHeartbeat,
  recordLoginEvent,
  recordSharingGapEvent,
  resumeWorkShift,
  startBreakShift,
  startWorkShift,
  stopWorkShift,
  touchActiveSession,
  uploadScreenshotRecord,
} from '../../lib/trackerFirestore';
import {
  captureAndCompressScreenshot,
  detectTrackerBrowserSupport,
  isEmbeddedInIframe,
  requestEntireScreenShare,
  ScreenShareError,
  stopMediaStream,
} from '../../lib/screenCapture';
import {
  formatBytes,
  formatClockTimer,
  formatHumanDuration,
  formatPktDateLabel,
  formatPktDateTime,
  formatPktTimeOnly,
  getEventLabel,
} from '../../lib/trackerTime';
import type {
  EmployeeDashboardDTO,
  EmployeeStatus,
  PendingScreenshotUpload,
  ScreenshotEventType,
  TrackerInviteDTO,
  TrackerUserDTO,
} from '../../types/tracker';

const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000];

const STATUS_META: Record<
  EmployeeStatus,
  { label: string; dotClass: string; badgeClass: string; ringClass: string }
> = {
  not_working: {
    label: 'Not working',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
    ringClass: 'border-slate-500/20',
  },
  working: {
    label: 'Working',
    dotClass: 'bg-primary animate-pulse',
    badgeClass: 'bg-primary/15 text-primary border-primary/35',
    ringClass: 'border-primary/40 shadow-[0_0_30px_rgba(0,201,167,0.12)]',
  },
  on_break: {
    label: 'On break',
    dotClass: 'bg-accent animate-pulse',
    badgeClass: 'bg-accent/15 text-accent border-accent/35',
    ringClass: 'border-accent/40 shadow-[0_0_30px_rgba(244,166,35,0.12)]',
  },
  stopped: {
    label: 'Stopped',
    dotClass: 'bg-red-400',
    badgeClass: 'bg-red-500/15 text-red-400 border-red-500/30',
    ringClass: 'border-red-500/25',
  },
};

type AuthGate =
  | 'initializing'
  | 'signed_out'
  | 'authorized'
  | 'needs_profile_setup'
  | 'not_invited'
  | 'deactivated'
  | 'wrong_role';

export default function EmployeeTrackerPage() {
  const browserSupport = useMemo(() => detectTrackerBrowserSupport(), []);

  const [authGate, setAuthGate] = useState<AuthGate>('initializing');
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [employee, setEmployee] = useState<TrackerUserDTO | null>(null);
  const [dashboard, setDashboard] = useState<EmployeeDashboardDTO | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);

  // Profile setup for invited employees signing in for first time
  const [pendingInvite, setPendingInvite] = useState<TrackerInviteDTO | null>(null);
  const [setupName, setSetupName] = useState('');
  const [setupDept, setSetupDept] = useState('Operations');
  const [setupTitle, setSetupTitle] = useState('Team Member');
  const [setupSubmitting, setSetupSubmitting] = useState(false);

  // Login form state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<'google' | 'microsoft' | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);

  // UI & Action state
  const [actionBusy, setActionBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [iframeBlocked, setIframeBlocked] = useState(false);
  const isInIframe = useMemo(() => isEmbeddedInIframe(), []);
  const [consentSubmitting, setConsentSubmitting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackInfo, setFeedbackInfo] = useState<string | null>(null);
  const [sharingLive, setSharingLive] = useState(false);
  const [sharingGapWarning, setSharingGapWarning] = useState<string | null>(null);
  const [autoStopNotice, setAutoStopNotice] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Live timer tick
  const [tickNowMs, setTickNowMs] = useState<number>(() => Date.now());
  const snapshotClientMsRef = useRef<number>(Date.now());

  // Upload retry queue
  const [uploadQueue, setUploadQueue] = useState<PendingScreenshotUpload[]>([]);
  const uploadQueueRef = useRef<PendingScreenshotUpload[]>([]);
  const uploadWorkerRunningRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const [uploadedCount, setUploadedCount] = useState(0);

  // Refs
  const streamRef = useRef<MediaStream | null>(null);
  const employeeRef = useRef<TrackerUserDTO | null>(null);
  const dashboardRef = useRef<EmployeeDashboardDTO | null>(null);
  const manualStopRef = useRef(false);
  const gapLoggedForMissingStreamRef = useRef<string | null>(null);
  const isFreshLoginRef = useRef(false);
  const lastActivityUiUpdateRef = useRef(0);

  useEffect(() => {
    employeeRef.current = employee;
  }, [employee]);

  useEffect(() => {
    dashboardRef.current = dashboard;
  }, [dashboard]);

  useEffect(() => {
    uploadQueueRef.current = uploadQueue;
  }, [uploadQueue]);

  const applyDashboard = useCallback((next: EmployeeDashboardDTO) => {
    const parsedServer = Date.parse(next.serverTime);
    const nowClient = Date.now();
    if (!Number.isNaN(parsedServer)) {
      setServerOffsetMs(parsedServer - nowClient);
    }
    snapshotClientMsRef.current = nowClient;
    setEmployee(next.employee);
    setDashboard(next);
  }, []);

  const clearStream = useCallback((isIntentional = false) => {
    if (isIntentional) {
      manualStopRef.current = true;
    }
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    setSharingLive(false);
    if (isIntentional) {
      window.setTimeout(() => {
        manualStopRef.current = false;
      }, 250);
    }
  }, []);

  const resetToSignedOut = useCallback(
    (errorMsg?: string | null) => {
      clearStream(true);
      clearPrivateScreenshotCache();
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      setUploadQueue([]);
      setSharingGapWarning(null);
      setFeedbackError(null);
      setFeedbackInfo(null);
      setEmployee(null);
      setDashboard(null);
      setPendingInvite(null);
      gapLoggedForMissingStreamRef.current = null;
      setAuthGate('signed_out');
      if (errorMsg !== undefined) {
        setLoginError(errorMsg);
      }
    },
    [clearStream]
  );

  // Firebase Auth listener with rolling 7-day session enforcement
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        resetToSignedOut();
        return;
      }

      const freshLogin = isFreshLoginRef.current;
      isFreshLoginRef.current = false;

      try {
        const res = await fetchCurrentTrackerProfile(fbUser, { isFreshLogin: freshLogin });
        if (res.status === 'session_expired') {
          await logout();
          resetToSignedOut(
            'Your saved login expired after 7 days of inactivity. Please sign in again.'
          );
          return;
        }
        if (res.status === 'deactivated') {
          setEmployee(res.user);
          setAuthGate('deactivated');
          return;
        }
        if (res.status === 'needs_profile_setup') {
          if (res.suggestedRole === 'admin') {
            setAuthGate('wrong_role');
            return;
          }
          setPendingInvite(res.invite);
          setSetupName(res.suggestedName);
          setSetupDept(res.suggestedDepartment);
          setSetupTitle(res.suggestedJobTitle);
          setAuthGate('needs_profile_setup');
          return;
        }
        if (res.status === 'not_invited') {
          setAuthGate('not_invited');
          return;
        }
        if (res.user.role !== 'employee') {
          setEmployee(res.user);
          setAuthGate('wrong_role');
          return;
        }

        const dash = await buildEmployeeDashboard(res.user);
        applyDashboard(dash);
        if (freshLogin) {
          void recordLoginEvent({
            uid: fbUser.uid,
            email: res.user.email,
            provider: detectAuthProvider(fbUser),
            event: 'login_verified',
            authenticatorVerified: false,
            sessionExpiresAt: res.user.sessionExpiresAt || '',
          });
        }
        setAuthGate('authorized');
        setLoginError(null);
      } catch (err) {
        setLoginError(formatFriendlyAuthError(err));
        setAuthGate('signed_out');
      }
    });
    return () => unsub();
  }, [applyDashboard, resetToSignedOut]);

  // Rolling 7-day active-time renewal (throttled so clicks/keystrokes stay butter-smooth)
  useEffect(() => {
    if (authGate !== 'authorized' || !firebaseUser?.uid) return;
    const uid = firebaseUser.uid;
    const handleActivity = () => {
      const nextExpiryIso = touchActiveSession(uid);
      const nowMs = Date.now();
      if (nowMs - lastActivityUiUpdateRef.current < 60_000) return;
      lastActivityUiUpdateRef.current = nowMs;
      const nowIso = new Date(nowMs).toISOString();
      setEmployee((prev) =>
        prev && prev.sessionExpiresAt !== nextExpiryIso
          ? { ...prev, sessionExpiresAt: nextExpiryIso, lastActiveAt: nowIso }
          : prev
      );
      setDashboard((prev) =>
        prev && prev.employee.sessionExpiresAt !== nextExpiryIso
          ? {
              ...prev,
              employee: {
                ...prev.employee,
                sessionExpiresAt: nextExpiryIso,
                lastActiveAt: nowIso,
              },
            }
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

  const reportSharingGap = useCallback(
    async (action: 'start' | 'end', reason: string) => {
      const currentEmp = employeeRef.current;
      if (!currentEmp) return;
      try {
        const next = await recordSharingGapEvent(currentEmp, action, reason);
        applyDashboard(next);
      } catch {
        // Non-fatal
      }
    },
    [applyDashboard]
  );

  const attachTrackEndedListener = useCallback(
    (stream: MediaStream) => {
      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) return;

      videoTrack.addEventListener('ended', () => {
        if (manualStopRef.current) return;
        streamRef.current = null;
        setSharingLive(false);

        const activeStatus = dashboardRef.current?.currentStatus;
        if (activeStatus === 'working' || activeStatus === 'on_break') {
          setSharingGapWarning(
            'Screen sharing ended unexpectedly. Please re-share your entire screen immediately. This gap has been logged.'
          );
          void reportSharingGap(
            'start',
            'Employee stopped or cancelled screen sharing during active shift.'
          );
        }
      });
    },
    [reportSharingGap]
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearStream(true);
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
    };
  }, [clearStream]);

  // Network online/offline listeners
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Tick every second while working or on break
  useEffect(() => {
    const status = dashboard?.currentStatus;
    if (status !== 'working' && status !== 'on_break') return;
    const id = window.setInterval(() => setTickNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [dashboard?.currentStatus]);

  // Detect active shift after login/refresh with no live MediaStream
  useEffect(() => {
    if (authGate !== 'authorized' || !dashboard?.activeSession) return;
    const sessionId = dashboard.activeSession.id;
    const hasLiveTrack = Boolean(
      streamRef.current &&
        streamRef.current.getVideoTracks().some((t) => t.readyState === 'live')
    );

    if (!hasLiveTrack && dashboard.currentStatus === 'working') {
      setSharingGapWarning(
        'Your shift is currently active, but screen sharing is not connected (for example after a page refresh). Please re-share your entire screen to continue tracking without gaps.'
      );
      if (gapLoggedForMissingStreamRef.current !== sessionId) {
        gapLoggedForMissingStreamRef.current = sessionId;
        void reportSharingGap('start', 'Screen sharing not active after page load/refresh.');
      }
    }
  }, [authGate, dashboard?.activeSession?.id, dashboard?.currentStatus, reportSharingGap]);

  // Heartbeat every 30 seconds while active session exists
  useEffect(() => {
    if (authGate !== 'authorized' || !dashboard?.activeSession) return;

    const sendHeartbeat = async () => {
      const currentEmp = employeeRef.current;
      if (!currentEmp) return;
      const liveTrack = Boolean(
        streamRef.current &&
          streamRef.current.getVideoTracks().some((t) => t.readyState === 'live')
      );
      try {
        const next = await recordEmployeeHeartbeat(currentEmp, liveTrack);
        applyDashboard(next);
      } catch {
        // Non-fatal
      }
    };

    const id = window.setInterval(() => {
      void sendHeartbeat();
    }, 30_000);

    return () => window.clearInterval(id);
  }, [authGate, dashboard?.activeSession?.id, applyDashboard]);

  // Warn before closing tab while actively working or uploading screenshots
  useEffect(() => {
    const activeWork =
      dashboard?.currentStatus === 'working' || dashboard?.currentStatus === 'on_break';
    const hasPendingUploads = uploadQueue.length > 0;
    if (!activeWork && !hasPendingUploads) return;

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dashboard?.currentStatus, uploadQueue.length]);

  // Refresh dashboard helper
  const refreshDashboard = useCallback(async () => {
    const currentEmp = employeeRef.current;
    if (!currentEmp) return;
    try {
      const next = await buildEmployeeDashboard(currentEmp);
      applyDashboard(next);
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Unable to refresh status.');
    }
  }, [applyDashboard]);

  // Screenshot retry queue processor
  const processUploadQueue = useCallback(async () => {
    if (uploadWorkerRunningRef.current) return;
    const currentEmp = employeeRef.current;
    if (!currentEmp) return;

    uploadWorkerRunningRef.current = true;
    try {
      while (true) {
        const nextItem = uploadQueueRef.current.find(
          (item) => item.status === 'queued' || item.status === 'failed'
        );
        if (!nextItem) break;

        setUploadQueue((prev) =>
          prev.map((q) => (q.id === nextItem.id ? { ...q, status: 'uploading', lastError: null } : q))
        );

        try {
          await uploadScreenshotRecord({
            employee: currentEmp,
            sessionId: nextItem.sessionId,
            eventId: nextItem.eventId,
            eventType: nextItem.eventType,
            imageBase64: nextItem.imageBase64,
            width: nextItem.width,
            height: nextItem.height,
            sizeBytes: nextItem.sizeBytes,
            capturedAtClient: nextItem.capturedAtClient,
          });

          setUploadQueue((prev) => prev.filter((q) => q.id !== nextItem.id));
          setUploadedCount((c) => c + 1);
          void refreshDashboard();
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Upload failed';
          const attempts = nextItem.attempts + 1;
          setUploadQueue((prev) =>
            prev.map((q) =>
              q.id === nextItem.id ? { ...q, status: 'failed', attempts, lastError: message } : q
            )
          );

          const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)];
          if (retryTimerRef.current !== null) {
            window.clearTimeout(retryTimerRef.current);
          }
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            void processUploadQueue();
          }, delay);
          break;
        }
      }
    } finally {
      uploadWorkerRunningRef.current = false;
    }
  }, [refreshDashboard]);

  // Retry failed uploads immediately when internet reconnects
  useEffect(() => {
    if (isOnline && authGate === 'authorized' && uploadQueue.some((q) => q.status === 'failed')) {
      void processUploadQueue();
    }
  }, [isOnline, authGate, uploadQueue, processUploadQueue]);

  const enqueueScreenshot = useCallback(
    (item: Omit<PendingScreenshotUpload, 'id' | 'attempts' | 'status' | 'lastError'>) => {
      const pending: PendingScreenshotUpload = {
        ...item,
        id: `${item.eventId}-${Date.now()}`,
        attempts: 0,
        status: 'queued',
        lastError: null,
      };
      setUploadQueue((prev) => {
        const next = [...prev, pending];
        uploadQueueRef.current = next;
        return next;
      });
      window.setTimeout(() => {
        void processUploadQueue();
      }, 0);
    },
    [processUploadQueue]
  );

  const captureFromLiveStream = useCallback(async () => {
    const stream = streamRef.current;
    if (!stream) return null;
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') return null;
    return captureAndCompressScreenshot(stream, 1280, 0.68);
  }, []);

  // Auth Handlers
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setAutoStopNotice(null);
    setLoginLoading(true);
    isFreshLoginRef.current = true;
    try {
      await loginWithUsernameOrEmail(identifier, password);
      setPassword('');
    } catch (err) {
      isFreshLoginRef.current = false;
      setLoginError(formatFriendlyAuthError(err));
    } finally {
      setLoginLoading(false);
    }
  };

  const handleOAuthLogin = async (provider: 'google' | 'microsoft') => {
    setLoginError(null);
    setAutoStopNotice(null);
    setOauthBusy(provider);
    isFreshLoginRef.current = true;
    try {
      if (provider === 'google') await loginWithGoogle();
      else await loginWithMicrosoft();
    } catch (err) {
      isFreshLoginRef.current = false;
      setLoginError(formatFriendlyAuthError(err));
    } finally {
      setOauthBusy(null);
    }
  };

  const handleCompleteProfileSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSetupSubmitting(true);
    setLoginError(null);
    try {
      const profile = await createOrClaimTrackerUserProfile({
        firebaseUser,
        role: 'employee',
        name: setupName,
        department: setupDept,
        jobTitle: setupTitle,
        invite: pendingInvite,
      });
      const dash = await buildEmployeeDashboard(profile);
      applyDashboard(dash);
      void recordLoginEvent({
        uid: firebaseUser.uid,
        email: profile.email,
        provider: detectAuthProvider(firebaseUser),
        event: 'login_verified',
        authenticatorVerified: false,
        sessionExpiresAt: profile.sessionExpiresAt || '',
      });
      setPendingInvite(null);
      setAuthGate('authorized');
    } catch (err) {
      setLoginError(formatFriendlyAuthError(err));
    } finally {
      setSetupSubmitting(false);
    }
  };

  const handleLogout = async () => {
    clearStream(true);
    await logout();
    resetToSignedOut(null);
  };

  // Work Shift Handlers
  const handleAcceptConsent = async () => {
    if (!employee) return;
    setConsentSubmitting(true);
    setFeedbackError(null);
    try {
      const next = await acceptEmployeeConsent(employee);
      applyDashboard(next);
      setFeedbackInfo('Consent recorded. You can now click Start Work to begin tracking.');
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Failed to record consent.');
    } finally {
      setConsentSubmitting(false);
    }
  };

  const handleReshareScreen = async () => {
    setFeedbackError(null);
    setFeedbackInfo(null);
    setIframeBlocked(false);
    setShareBusy(true);
    try {
      const { stream } = await requestEntireScreenShare();
      clearStream(true);
      streamRef.current = stream;
      setSharingLive(true);
      attachTrackEndedListener(stream);
      gapLoggedForMissingStreamRef.current = null;
      setSharingGapWarning(null);
      if (dashboardRef.current?.activeSession) {
        await reportSharingGap('end', 'Employee re-shared their entire screen.');
        setFeedbackInfo('Entire screen sharing restored.');
      } else {
        setFeedbackInfo(
          'Entire screen sharing is active. Click Start Work to begin tracking and capture your initial screenshot.'
        );
      }
    } catch (err) {
      if (err instanceof ScreenShareError) {
        if (err.code === 'IFRAME_BLOCKED') {
          setIframeBlocked(true);
        }
        setFeedbackError(err.message);
      } else {
        setFeedbackError(
          'Unable to start screen sharing. Please open this page in a standalone Chrome or Edge tab.'
        );
      }
    } finally {
      setShareBusy(false);
    }
  };

  const handleStopPreShare = () => {
    if (dashboardRef.current?.activeSession) return;
    clearStream(true);
    setFeedbackInfo('Screen sharing stopped.');
  };

  const handleStartWork = async () => {
    if (!employee) return;
    setFeedbackError(null);
    setFeedbackInfo(null);
    setAutoStopNotice(null);
    setIframeBlocked(false);
    setActionBusy(true);

    let acquiredStream: MediaStream | null = null;
    let reusedExisting = false;
    try {
      const existing = streamRef.current;
      const existingLive = Boolean(
        existing && existing.getVideoTracks().some((t) => t.readyState === 'live')
      );
      if (existing && existingLive) {
        const trackSettings = existing.getVideoTracks()[0]?.getSettings() as MediaTrackSettings & {
          displaySurface?: string;
        };
        if (
          trackSettings?.displaySurface !== 'browser' &&
          trackSettings?.displaySurface !== 'window'
        ) {
          acquiredStream = existing;
          reusedExisting = true;
        }
      }

      if (!acquiredStream) {
        const share = await requestEntireScreenShare();
        acquiredStream = share.stream;
      }

      const res = await startWorkShift(employee, true);

      streamRef.current = acquiredStream;
      setSharingLive(true);
      setSharingGapWarning(null);
      if (!reusedExisting) {
        attachTrackEndedListener(acquiredStream);
      }
      applyDashboard(res.dashboard);

      const captureInitialScreenshot = async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 250));
        try {
          return await captureAndCompressScreenshot(acquiredStream!, 1280, 0.68);
        } catch {
          await new Promise((resolve) => window.setTimeout(resolve, 500));
          return captureAndCompressScreenshot(acquiredStream!, 1280, 0.68);
        }
      };

      try {
        const shot = await captureInitialScreenshot();
        enqueueScreenshot({
          sessionId: res.session.id,
          eventId: res.event.id,
          eventType: 'start_work' as ScreenshotEventType,
          imageBase64: shot.imageBase64,
          width: shot.width,
          height: shot.height,
          sizeBytes: shot.sizeBytes,
          capturedAtClient: new Date().toISOString(),
        });
        setFeedbackInfo(
          `Work started — screenshot captured automatically (${shot.width}×${shot.height}, ${formatBytes(shot.sizeBytes)}) and saved.`
        );
      } catch (capErr) {
        const detail = capErr instanceof Error ? capErr.message : 'Screen frame was unavailable.';
        setFeedbackError(
          `Work started, but the automatic Start Work screenshot could not be captured: ${detail}`
        );
      }
    } catch (err) {
      if (acquiredStream && streamRef.current !== acquiredStream) {
        stopMediaStream(acquiredStream);
      }
      if (err instanceof ScreenShareError) {
        if (err.code === 'IFRAME_BLOCKED') {
          setIframeBlocked(true);
        }
        setFeedbackError(err.message);
      } else {
        setFeedbackError(err instanceof Error ? err.message : 'Could not start work.');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleStartBreak = async () => {
    if (!employee) return;
    setFeedbackError(null);
    setFeedbackInfo(null);
    setActionBusy(true);

    try {
      let preShot: Awaited<ReturnType<typeof captureFromLiveStream>> = null;
      try {
        preShot = await captureFromLiveStream();
      } catch {
        preShot = null;
      }

      const res = await startBreakShift(employee);
      applyDashboard(res.dashboard);

      if (preShot) {
        enqueueScreenshot({
          sessionId: res.session.id,
          eventId: res.event.id,
          eventType: 'break_start',
          imageBase64: preShot.imageBase64,
          width: preShot.width,
          height: preShot.height,
          sizeBytes: preShot.sizeBytes,
          capturedAtClient: new Date().toISOString(),
        });
      }

      setFeedbackInfo('Break started. No screenshots will be captured while you are on break.');
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Could not start break.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResumeWork = async () => {
    if (!employee) return;
    setFeedbackError(null);
    setFeedbackInfo(null);
    setActionBusy(true);

    try {
      let hasLive = Boolean(
        streamRef.current &&
          streamRef.current.getVideoTracks().some((t) => t.readyState === 'live')
      );

      if (!hasLive) {
        const share = await requestEntireScreenShare();
        clearStream(true);
        streamRef.current = share.stream;
        setSharingLive(true);
        attachTrackEndedListener(share.stream);
        hasLive = true;
        gapLoggedForMissingStreamRef.current = null;
        setSharingGapWarning(null);
      }

      let resumeShot: Awaited<ReturnType<typeof captureFromLiveStream>> = null;
      if (hasLive) {
        try {
          resumeShot = await captureFromLiveStream();
        } catch {
          resumeShot = null;
        }
      }

      const res = await resumeWorkShift(employee, hasLive);
      applyDashboard(res.dashboard);

      if (resumeShot) {
        enqueueScreenshot({
          sessionId: res.session.id,
          eventId: res.event.id,
          eventType: 'resume_work',
          imageBase64: resumeShot.imageBase64,
          width: resumeShot.width,
          height: resumeShot.height,
          sizeBytes: resumeShot.sizeBytes,
          capturedAtClient: new Date().toISOString(),
        });
      }

      if (dashboardRef.current?.activeSession?.sharingGapStartedAt && hasLive) {
        await reportSharingGap('end', 'Screen sharing restored on resume.');
      }

      setFeedbackInfo('Work resumed and screenshot queued.');
    } catch (err) {
      if (err instanceof ScreenShareError) {
        setFeedbackError(err.message);
      } else {
        setFeedbackError(err instanceof Error ? err.message : 'Could not resume work.');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleStopWork = async () => {
    if (!employee) return;
    setFeedbackError(null);
    setFeedbackInfo(null);
    setActionBusy(true);

    try {
      let stopShot: Awaited<ReturnType<typeof captureFromLiveStream>> = null;
      try {
        stopShot = await captureFromLiveStream();
      } catch {
        stopShot = null;
      }

      const res = await stopWorkShift(employee);

      clearStream(true);
      setSharingGapWarning(null);
      gapLoggedForMissingStreamRef.current = null;
      applyDashboard(res.dashboard);

      if (stopShot) {
        enqueueScreenshot({
          sessionId: res.session.id,
          eventId: res.event.id,
          eventType: 'stop_work',
          imageBase64: stopShot.imageBase64,
          width: stopShot.width,
          height: stopShot.height,
          sizeBytes: stopShot.sizeBytes,
          capturedAtClient: new Date().toISOString(),
        });
      }

      setFeedbackInfo('Work stopped and screen sharing has ended completely.');
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Could not stop work.');
    } finally {
      setActionBusy(false);
    }
  };

  const liveTotals = useMemo(() => {
    if (!dashboard) {
      return { workToday: 0, breakToday: 0, sessionTimer: 0 };
    }
    const elapsedSinceSync = Math.max(0, Math.floor((tickNowMs - snapshotClientMsRef.current) / 1000));
    const isWorking = dashboard.currentStatus === 'working';
    const isBreak = dashboard.currentStatus === 'on_break';

    const workToday = dashboard.todayWorkSeconds + (isWorking ? elapsedSinceSync : 0);
    const breakToday = dashboard.todayBreakSeconds + (isBreak ? elapsedSinceSync : 0);
    const sessionTimer = isBreak
      ? dashboard.currentSessionBreakSeconds + elapsedSinceSync
      : dashboard.currentSessionWorkSeconds + (isWorking ? elapsedSinceSync : 0);

    return { workToday, breakToday, sessionTimer };
  }, [dashboard, tickNowMs]);

  const needsConsent = Boolean(
    dashboard &&
      (!dashboard.employee.consentAccepted ||
        dashboard.employee.consentVersion !== dashboard.settings.consentVersion)
  );

  // Mobile / unsupported browser gate
  if (!browserSupport.supported) {
    return (
      <TrackerShell
        title="Employee Work Tracker"
        subtitle="Desktop Google Chrome or Microsoft Edge required for full-screen work tracking."
        badgeText="Employee Portal"
        serverOffsetMs={serverOffsetMs}
      >
        <div className="max-w-xl mx-auto mt-10 bg-card-base border border-accent/40 rounded-2xl p-8 text-center space-y-5 shadow-xl">
          <div className="w-16 h-16 rounded-2xl bg-accent/15 border border-accent/35 text-accent flex items-center justify-center mx-auto">
            <Laptop size={30} />
          </div>
          <div className="space-y-2">
            <span className="font-mono text-[10px] tracking-[2px] uppercase text-accent">
              Unsupported Device / Browser
            </span>
            <h2 className="font-display text-xl sm:text-2xl font-bold text-text-base">
              Desktop Chrome or Edge Required
            </h2>
            <p className="text-sm text-text-muted leading-relaxed">{browserSupport.reason}</p>
          </div>
          <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl p-4 text-left text-xs text-text-muted space-y-1.5 font-mono">
            <div>Detected: {browserSupport.browserName}</div>
            <div>Required: Google Chrome or Microsoft Edge (Desktop, HTTPS)</div>
          </div>
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'initializing') {
    return (
      <TrackerShell
        title="Employee Work Tracker"
        subtitle="Checking your saved login session…"
        badgeText="Employee Portal"
      >
        <div className="flex items-center justify-center py-24 text-primary">
          <Loader2 size={28} className="animate-spin" />
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'needs_profile_setup' && firebaseUser) {
    return (
      <TrackerShell
        title="Complete Your Profile"
        subtitle="Welcome to SpatioCore Tech Work Tracker."
        badgeText="First Sign In"
      >
        <div className="max-w-md mx-auto mt-10 bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
          <form onSubmit={handleCompleteProfileSetup} className="p-6 sm:p-8 space-y-4">
            <h2 className="font-display text-xl font-bold text-text-base">Finish Account Setup</h2>
            <p className="text-xs text-text-muted">
              Signed in as <strong className="text-text-base">{firebaseUser.email}</strong>.
            </p>
            {loginError && (
              <div className="p-3 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs">
                {loginError}
              </div>
            )}
            <div className="space-y-1.5">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Full Name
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
              <input
                required
                value={setupDept}
                onChange={(e) => setSetupDept(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
              />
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
              disabled={setupSubmitting}
              className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              {setupSubmitting ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
              <span>Save &amp; Continue</span>
            </button>
          </form>
        </div>
      </TrackerShell>
    );
  }

  if (authGate === 'not_invited' || authGate === 'deactivated' || authGate === 'wrong_role') {
    return (
      <TrackerShell
        title="Employee Work Tracker"
        subtitle="Account access notice."
        badgeText="Access Check"
      >
        <div className="max-w-md mx-auto mt-10 bg-card-base border border-amber-500/35 rounded-2xl p-8 text-center space-y-4 shadow-xl">
          <ShieldAlert size={36} className="text-amber-400 mx-auto" />
          <h2 className="font-display text-lg font-bold text-text-base">
            {authGate === 'wrong_role'
              ? 'This is an Admin Account'
              : authGate === 'deactivated'
              ? 'Account Deactivated'
              : 'Account Not Authorized Yet'}
          </h2>
          <p className="text-xs text-text-muted leading-relaxed">
            {authGate === 'wrong_role'
              ? 'You are signed in as an administrator. Open the Admin Console to manage employees and view attendance.'
              : authGate === 'deactivated'
              ? 'Your employee account has been paused by your administrator.'
              : `No active employee profile or invite was found for ${firebaseUser?.email || 'this account'}. Ask your admin to create your account or invite your email.`}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            {authGate === 'wrong_role' && (
              <Link
                to="/tracker-admin"
                className="px-4 py-2 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90"
              >
                Open Admin Console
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

  // Login screen
  if (authGate !== 'authorized' || !dashboard) {
    return (
      <TrackerShell
        title="Employee Work Tracker"
        subtitle="Sign in with your SpatioCore Tech account to track attendance and work hours."
        badgeText="Employee Portal"
        serverOffsetMs={serverOffsetMs}
      >
        <div className="max-w-md mx-auto mt-8 sm:mt-12 bg-card-base border border-primary/25 rounded-2xl overflow-hidden shadow-2xl">
          <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />
          <div className="p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5">
              <span className="font-mono text-[10px] tracking-[2px] uppercase text-primary block">
                Authorized Staff Only
              </span>
              <h2 className="font-display text-xl font-bold text-text-base">Employee Sign In</h2>
              <p className="text-xs text-text-muted leading-relaxed">
                Enter the username/email and password provided by your administrator. Your login stays saved for <strong>7 days</strong> and resets every time you open the tracker.
              </p>
            </div>

            {loginError && (
              <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs flex items-start gap-2.5">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">
                  Username or Email
                </label>
                <div className="relative">
                  <UserIcon size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="e.g. ali or name@spatiocoretech.com"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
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
                    placeholder="Enter your password"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/15 dark:border-white/15 focus:border-primary focus:outline-none text-sm text-text-base"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loginLoading || oauthBusy !== null}
                className="w-full py-3 rounded-xl bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-widest hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center justify-center gap-2 cursor-pointer"
              >
                {loginLoading ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Signing In…</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck size={16} />
                    <span>Sign In to Tracker</span>
                  </>
                )}
              </button>
            </form>

            <div className="relative flex items-center gap-3">
              <div className="flex-1 h-px bg-black/10 dark:bg-white/10" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-text-muted">
                Or invited email
              </span>
              <div className="flex-1 h-px bg-black/10 dark:bg-white/10" />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={loginLoading || oauthBusy !== null}
                onClick={() => void handleOAuthLogin('google')}
                className="py-2.5 px-3 rounded-xl border border-black/15 dark:border-white/15 hover:border-primary/50 bg-black/5 dark:bg-white/5 text-xs font-semibold text-text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {oauthBusy === 'google' ? <Loader2 size={14} className="animate-spin" /> : null}
                <span>Google</span>
              </button>
              <button
                type="button"
                disabled={loginLoading || oauthBusy !== null}
                onClick={() => void handleOAuthLogin('microsoft')}
                className="py-2.5 px-3 rounded-xl border border-black/15 dark:border-white/15 hover:border-primary/50 bg-black/5 dark:bg-white/5 text-xs font-semibold text-text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {oauthBusy === 'microsoft' ? <Loader2 size={14} className="animate-spin" /> : null}
                <span>Microsoft</span>
              </button>
            </div>

            <div className="pt-4 border-t border-black/10 dark:border-white/10 flex items-center justify-between text-[11px] font-mono text-text-muted">
              <span>{browserSupport.browserName}</span>
              <span className="text-primary">7-Day Saved Login</span>
            </div>
          </div>
        </div>
      </TrackerShell>
    );
  }

  const statusMeta = STATUS_META[dashboard.currentStatus];
  const pendingCount = uploadQueue.length;
  const failedCount = uploadQueue.filter((q) => q.status === 'failed').length;

  return (
    <TrackerShell
      title={`Welcome, ${dashboard.employee.name}`}
      subtitle={`${dashboard.employee.jobTitle} · ${dashboard.employee.department} · ${formatPktDateLabel(dashboard.todayPkt)}`}
      badgeText="Employee Tracker"
      serverOffsetMs={serverOffsetMs}
      userLabel={dashboard.employee.username || dashboard.employee.email}
      onLogout={handleLogout}
      rightSlot={
        <button
          type="button"
          onClick={() => void refreshDashboard()}
          className="p-2 rounded-lg border border-black/10 dark:border-white/10 hover:border-primary/40 hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
          title="Refresh status"
          aria-label="Refresh status"
        >
          <RefreshCw size={16} className="text-text-muted" />
        </button>
      }
    >
      {needsConsent && (
        <ConsentModal
          employeeName={dashboard.employee.name}
          retentionDays={dashboard.settings.screenshotRetentionDays}
          consentVersion={dashboard.settings.consentVersion}
          submitting={consentSubmitting}
          onAccept={handleAcceptConsent}
          onCancel={handleLogout}
        />
      )}

      <div className="space-y-6 mt-4">
        {!isOnline && (
          <div className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 text-red-400 flex items-center gap-3 text-sm">
            <WifiOff size={18} className="shrink-0" />
            <div>
              <strong>Internet connection lost.</strong> Pending screenshots are queued in memory and will automatically retry once you reconnect.
            </div>
          </div>
        )}

        {autoStopNotice && (
          <div className="p-4 rounded-xl border border-accent/40 bg-accent/10 text-accent flex items-start justify-between gap-3 text-sm">
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <span>{autoStopNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setAutoStopNotice(null)}
              className="text-xs font-mono underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {sharingGapWarning && (
          <div className="p-4 sm:p-5 rounded-2xl border border-amber-500/50 bg-amber-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <MonitorOff size={22} className="text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-sm font-bold text-amber-300 uppercase tracking-wide">
                  Screen Sharing Interrupted — Action Required
                </h3>
                <p className="text-xs text-text-base/85 mt-1 leading-relaxed">
                  {sharingGapWarning}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleReshareScreen()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 shrink-0 cursor-pointer"
            >
              <Monitor size={15} />
              <span>Re-share Entire Screen</span>
            </button>
          </div>
        )}

        {(isInIframe || iframeBlocked) && (
          <div className="p-4 rounded-xl border border-secondary/40 bg-secondary/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm">
            <div className="flex items-start gap-2.5 text-text-base">
              <ExternalLink size={17} className="text-secondary shrink-0 mt-0.5" />
              <span>
                {iframeBlocked ? (
                  <>
                    <strong>Screen sharing is blocked inside this preview frame.</strong> Open the tracker directly in a new Chrome or Edge tab to enable full-screen capture.
                  </>
                ) : (
                  <>
                    Running inside an embedded preview frame. If <strong>Share Entire Screen</strong> does not open the browser screen picker, open this tracker in its own browser tab.
                  </>
                )}
              </span>
            </div>
            <a
              href={typeof window !== 'undefined' ? window.location.href : '/work-tracker'}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-secondary text-white font-mono text-[11px] uppercase tracking-wider hover:opacity-90 shrink-0"
            >
              <ExternalLink size={13} />
              <span>Open in New Tab</span>
            </a>
          </div>
        )}

        {feedbackError && (
          <div className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-400 text-xs sm:text-sm flex items-start gap-2.5">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <span>{feedbackError}</span>
          </div>
        )}

        {feedbackInfo && (
          <div className="p-3.5 rounded-xl border border-primary/30 bg-primary/10 text-primary text-xs sm:text-sm flex items-start gap-2.5">
            <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
            <span>{feedbackInfo}</span>
          </div>
        )}

        {pendingCount > 0 && (
          <div className="p-4 rounded-xl border border-secondary/35 bg-secondary/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 text-text-base">
              <CloudUpload size={17} className="text-secondary shrink-0" />
              <span>
                {failedCount > 0 ? (
                  <>
                    <strong>{failedCount}</strong> screenshot upload{failedCount > 1 ? 's' : ''} failed — retrying automatically (
                    {formatBytes(uploadQueue.reduce((s, q) => s + q.sizeBytes, 0))}). Keep this tab open until complete.
                  </>
                ) : (
                  <>
                    Saving <strong>{pendingCount}</strong> compressed screenshot{pendingCount > 1 ? 's' : ''} to Firebase…
                  </>
                )}
              </span>
            </div>
            {failedCount > 0 && (
              <button
                type="button"
                onClick={() => void processUploadQueue()}
                className="px-3 py-1.5 rounded-lg bg-secondary text-white font-mono text-[11px] uppercase tracking-wider hover:opacity-90 shrink-0 cursor-pointer"
              >
                Retry Now
              </button>
            )}
          </div>
        )}

        {/* Primary Status & Timer Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div
            className={`lg:col-span-2 bg-card-base border rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6 transition-all ${statusMeta.ringClass}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border font-mono text-xs uppercase tracking-wider ${statusMeta.badgeClass}`}
              >
                <span className={`w-2 h-2 rounded-full ${statusMeta.dotClass}`} />
                {statusMeta.label}
              </span>

              <div
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border font-mono text-[11px] ${
                  sharingLive
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-black/15 dark:border-white/15 bg-black/5 dark:bg-white/5 text-text-muted'
                }`}
              >
                {sharingLive ? <Monitor size={14} /> : <MonitorOff size={14} />}
                <span>{sharingLive ? 'Entire Screen Shared' : 'Screen Share Off'}</span>
              </div>
            </div>

            <div className="text-center py-4">
              <p className="font-mono text-[11px] uppercase tracking-[2.5px] text-text-muted mb-2">
                {dashboard.currentStatus === 'on_break'
                  ? 'Current Break Duration'
                  : dashboard.currentStatus === 'working'
                  ? 'Active Work Session Timer'
                  : 'Last Session Work Duration'}
              </p>
              <div
                className={`font-mono text-5xl sm:text-6xl font-bold tracking-wider tabular-nums ${
                  dashboard.currentStatus === 'on_break'
                    ? 'text-accent'
                    : dashboard.currentStatus === 'working'
                    ? 'text-primary'
                    : 'text-text-base'
                }`}
              >
                {formatClockTimer(liveTotals.sessionTimer)}
              </div>
              {dashboard.activeSession && (
                <p className="font-mono text-xs text-text-muted mt-3">
                  Shift started at {formatPktTimeOnly(dashboard.activeSession.startedAt)} PKT
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              {(dashboard.currentStatus === 'not_working' ||
                dashboard.currentStatus === 'stopped') && (
                <>
                  <button
                    type="button"
                    disabled={actionBusy || needsConsent}
                    onClick={() => void handleStartWork()}
                    className="inline-flex items-center justify-center gap-2.5 px-8 py-4 rounded-xl bg-primary text-[#0a0f1e] font-display font-black text-sm uppercase tracking-wider hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed transition-opacity cursor-pointer shadow-lg shadow-primary/20 min-w-[200px]"
                  >
                    {actionBusy ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} />}
                    <span>Start Work</span>
                  </button>

                  {!sharingLive ? (
                    <button
                      type="button"
                      disabled={actionBusy || shareBusy || needsConsent}
                      onClick={() => void handleReshareScreen()}
                      className="inline-flex items-center justify-center gap-2 px-6 py-4 rounded-xl border border-secondary/40 bg-secondary/10 text-secondary font-display font-bold text-xs sm:text-sm uppercase tracking-wider hover:bg-secondary/20 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      {shareBusy ? <Loader2 size={17} className="animate-spin" /> : <Monitor size={17} />}
                      <span>{shareBusy ? 'Opening Screen Picker…' : 'Share Entire Screen'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={actionBusy || shareBusy}
                      onClick={handleStopPreShare}
                      className="inline-flex items-center justify-center gap-2 px-6 py-4 rounded-xl border border-primary/35 bg-primary/10 text-primary font-display font-bold text-xs sm:text-sm uppercase tracking-wider hover:bg-primary/20 disabled:opacity-45 transition-colors cursor-pointer"
                      title="Click to stop pre-shared screen"
                    >
                      <Monitor size={17} />
                      <span>Screen Ready (Stop)</span>
                    </button>
                  )}
                </>
              )}

              {dashboard.currentStatus === 'working' && (
                <>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleStartBreak()}
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl bg-accent text-[#0a0f1e] font-display font-bold text-sm uppercase tracking-wider hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer min-w-[150px]"
                  >
                    {actionBusy ? <Loader2 size={17} className="animate-spin" /> : <Coffee size={17} />}
                    <span>Break</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleStopWork()}
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl bg-red-500 text-white font-display font-bold text-sm uppercase tracking-wider hover:bg-red-600 disabled:opacity-45 transition-colors cursor-pointer min-w-[150px]"
                  >
                    {actionBusy ? <Loader2 size={17} className="animate-spin" /> : <Square size={16} />}
                    <span>Stop Work</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy || shareBusy}
                    onClick={() => void handleReshareScreen()}
                    className={`inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl border font-display font-bold text-xs sm:text-sm uppercase tracking-wider transition-colors cursor-pointer ${
                      sharingLive
                        ? 'border-primary/35 bg-primary/10 text-primary hover:bg-primary/20'
                        : 'border-amber-500/50 bg-amber-400 text-[#0a0f1e] hover:opacity-90'
                    }`}
                  >
                    {shareBusy ? <Loader2 size={17} className="animate-spin" /> : <Monitor size={17} />}
                    <span>
                      {shareBusy
                        ? 'Opening Picker…'
                        : sharingLive
                        ? 'Switch Screen'
                        : 'Share Entire Screen'}
                    </span>
                  </button>
                </>
              )}

              {dashboard.currentStatus === 'on_break' && (
                <>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleResumeWork()}
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl bg-primary text-[#0a0f1e] font-display font-bold text-sm uppercase tracking-wider hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer min-w-[150px]"
                  >
                    {actionBusy ? <Loader2 size={17} className="animate-spin" /> : <RotateCcw size={17} />}
                    <span>Resume</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleStopWork()}
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl bg-red-500 text-white font-display font-bold text-sm uppercase tracking-wider hover:bg-red-600 disabled:opacity-45 transition-colors cursor-pointer min-w-[150px]"
                  >
                    {actionBusy ? <Loader2 size={17} className="animate-spin" /> : <Square size={16} />}
                    <span>Stop Work</span>
                  </button>
                  {!sharingLive && (
                    <button
                      type="button"
                      disabled={actionBusy || shareBusy}
                      onClick={() => void handleReshareScreen()}
                      className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl border border-amber-500/50 bg-amber-400 text-[#0a0f1e] font-display font-bold text-xs sm:text-sm uppercase tracking-wider hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      {shareBusy ? <Loader2 size={17} className="animate-spin" /> : <Monitor size={17} />}
                      <span>{shareBusy ? 'Opening Picker…' : 'Share Entire Screen'}</span>
                    </button>
                  )}
                </>
              )}
            </div>

            <p className="text-center text-[11px] text-text-muted leading-relaxed">
              Screenshots are captured automatically on <strong>Start Work</strong>, <strong>Break</strong>, <strong>Resume</strong>, and <strong>Stop Work</strong> only. Never during breaks. Single tab or window shares are rejected.
            </p>
          </div>

          <div className="space-y-4">
            <div className="bg-card-base border border-primary/20 rounded-2xl p-5 space-y-1">
              <div className="flex items-center justify-between text-text-muted">
                <span className="font-mono text-[10px] uppercase tracking-wider">Today&apos;s Work Total</span>
                <Clock size={15} className="text-primary" />
              </div>
              <div className="font-mono text-2xl sm:text-3xl font-bold text-text-base tabular-nums">
                {formatClockTimer(liveTotals.workToday)}
              </div>
              <p className="text-xs text-text-muted">{formatHumanDuration(liveTotals.workToday)} logged today (PKT)</p>
            </div>

            <div className="bg-card-base border border-accent/20 rounded-2xl p-5 space-y-1">
              <div className="flex items-center justify-between text-text-muted">
                <span className="font-mono text-[10px] uppercase tracking-wider">Today&apos;s Break Total</span>
                <Coffee size={15} className="text-accent" />
              </div>
              <div className="font-mono text-2xl sm:text-3xl font-bold text-text-base tabular-nums">
                {formatClockTimer(liveTotals.breakToday)}
              </div>
              <p className="text-xs text-text-muted">{formatHumanDuration(liveTotals.breakToday)} on break today</p>
            </div>

            <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl p-5 space-y-2.5 text-xs">
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-text-muted">
                <ShieldCheck size={14} className="text-primary" />
                <span>Privacy &amp; Sync</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-muted">Consent Status</span>
                <span className="font-mono text-primary">
                  {dashboard.employee.consentAccepted ? 'Accepted' : 'Pending'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-muted">Auto-Delete Policy</span>
                <span className="font-mono text-text-base">
                  {dashboard.settings.screenshotRetentionDays} days
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-muted">Session Uploads</span>
                <span className="font-mono text-text-base">
                  {uploadedCount} saved{pendingCount > 0 ? ` · ${pendingCount} pending` : ''}
                </span>
              </div>
              {dashboard.employee.sessionExpiresAt && (
                <div className="pt-2 border-t border-black/10 dark:border-white/10 text-[11px] text-text-muted">
                  Login saved until{' '}
                  <span className="font-mono text-text-base">
                    {formatPktDateTime(dashboard.employee.sessionExpiresAt)} PKT
                  </span>{' '}
                  (resets from last login or active time)
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Today's Activity Log */}
        <section className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-black/10 dark:border-white/10 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <History size={17} className="text-primary" />
              <h2 className="font-display text-sm sm:text-base font-bold uppercase tracking-wider text-text-base">
                Today&apos;s Activity Log
              </h2>
            </div>
            <span className="font-mono text-[11px] text-text-muted">
              {dashboard.todayActivityLog.length} event{dashboard.todayActivityLog.length === 1 ? '' : 's'}
            </span>
          </div>

          {dashboard.todayActivityLog.length === 0 ? (
            <div className="p-8 text-center text-sm text-text-muted">
              No activity recorded yet today. Click <strong>Start Work</strong> to begin tracking.
            </div>
          ) : (
            <div className="divide-y divide-black/10 dark:divide-white/10">
              {dashboard.todayActivityLog.map((ev) => {
                const isGap = ev.type === 'sharing_gap_start' || ev.type === 'browser_disconnect';
                const isWarning = ev.type === 'auto_stop_timeout';
                return (
                  <div
                    key={ev.id}
                    className="px-5 sm:px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                  >
                    <div className="flex items-start gap-3">
                      <span
                        className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${
                          isGap || isWarning
                            ? 'bg-amber-400'
                            : ev.type === 'break_start'
                            ? 'bg-accent'
                            : ev.type === 'stop_work'
                            ? 'bg-red-400'
                            : 'bg-primary'
                        }`}
                      />
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-text-base">
                            {getEventLabel(ev.type)}
                          </span>
                          {ev.screenshotId && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-primary bg-primary/10 border border-primary/25 px-1.5 py-0.5 rounded">
                              <Camera size={10} /> Screenshot saved
                            </span>
                          )}
                          {typeof ev.gapSeconds === 'number' && (
                            <span className="font-mono text-[10px] text-amber-400 bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 rounded">
                              Gap: {formatHumanDuration(ev.gapSeconds)}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-text-muted mt-0.5">{ev.note}</p>
                      </div>
                    </div>

                    <div className="font-mono text-xs text-text-muted shrink-0 pl-5 sm:pl-0">
                      {formatPktTimeOnly(ev.timestamp)} PKT
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </TrackerShell>
  );
}
