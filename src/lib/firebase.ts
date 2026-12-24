import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  OAuthProvider,
  EmailAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  linkWithCredential,
  setPersistence,
  browserLocalPersistence,
  sendPasswordResetEmail,
  sendEmailVerification,
  applyActionCode,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const storage = getStorage(app);

// Keep logins saved across browser restarts (rolling 7-day inactivity expiry enforced below)
setPersistence(auth, browserLocalPersistence).catch(() => {});

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

function createMicrosoftProvider(): OAuthProvider {
  const provider = new OAuthProvider('microsoft.com');
  provider.setCustomParameters({
    prompt: 'select_account',
    tenant: 'common',
  });
  provider.addScope('openid');
  provider.addScope('email');
  provider.addScope('profile');
  return provider;
}

export const TRACKER_USERNAME_DOMAIN = 'tracker.spatiocoretech.com';
const USERNAME_PATTERN = /^[a-z0-9._-]{3,32}$/;

// Rolling 7-day session persistence (resets to +7 days on every login or active interaction)
export const SESSION_DURATION_DAYS = 7;
export const SESSION_DURATION_MS = SESSION_DURATION_DAYS * 24 * 60 * 60 * 1000;
const SESSION_KEY_PREFIX = 'spatiocore_session_exp_';
const TOTP_VERIFIED_KEY_PREFIX = 'spatiocore_totp_ok_';

export function detectAuthProvider(user: User | null): 'google' | 'microsoft' | 'password' {
  const providers = user?.providerData?.map((p) => p.providerId) || [];
  if (providers.includes('microsoft.com')) return 'microsoft';
  if (providers.includes('google.com')) return 'google';
  return 'password';
}

export function computeNextSessionExpiryIso(fromMs = Date.now()): string {
  return new Date(fromMs + SESSION_DURATION_MS).toISOString();
}

export function saveRollingSessionExpiry(uid: string, fromMs = Date.now()): string {
  const iso = computeNextSessionExpiryIso(fromMs);
  try {
    window.localStorage.setItem(`${SESSION_KEY_PREFIX}${uid}`, iso);
    // Keep any already-verified authenticator window in sync with active time
    if (window.localStorage.getItem(`${TOTP_VERIFIED_KEY_PREFIX}${uid}`)) {
      window.localStorage.setItem(`${TOTP_VERIFIED_KEY_PREFIX}${uid}`, iso);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return iso;
}

export function saveTotpVerifiedSession(uid: string, fromMs = Date.now()): string {
  const iso = computeNextSessionExpiryIso(fromMs);
  try {
    window.localStorage.setItem(`${SESSION_KEY_PREFIX}${uid}`, iso);
    window.localStorage.setItem(`${TOTP_VERIFIED_KEY_PREFIX}${uid}`, iso);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return iso;
}

export function isTotpVerifiedForSession(uid: string): boolean {
  try {
    const raw = window.localStorage.getItem(`${TOTP_VERIFIED_KEY_PREFIX}${uid}`);
    if (!raw) return false;
    const ms = Date.parse(raw);
    return !Number.isNaN(ms) && Date.now() <= ms;
  } catch {
    return false;
  }
}

export function clearTotpVerifiedSession(uid?: string | null): void {
  try {
    if (uid) {
      window.localStorage.removeItem(`${TOTP_VERIFIED_KEY_PREFIX}${uid}`);
      return;
    }
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(TOTP_VERIFIED_KEY_PREFIX)) {
        keys.push(k);
      }
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Ignore
  }
}

export function getSavedSessionExpiryMs(uid: string): number | null {
  try {
    const raw = window.localStorage.getItem(`${SESSION_KEY_PREFIX}${uid}`);
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? null : ms;
  } catch {
    return null;
  }
}

export function clearSavedSessionExpiry(uid?: string | null): void {
  clearTotpVerifiedSession(uid);
  try {
    if (uid) {
      window.localStorage.removeItem(`${SESSION_KEY_PREFIX}${uid}`);
      return;
    }
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(SESSION_KEY_PREFIX)) {
        keys.push(k);
      }
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Ignore
  }
}

export function isRollingSessionExpired(uid: string, firestoreExpiresAt?: string | null): boolean {
  const nowMs = Date.now();
  const localMs = getSavedSessionExpiryMs(uid);
  if (localMs !== null && nowMs > localMs) {
    return true;
  }
  if (firestoreExpiresAt) {
    const remoteMs = Date.parse(firestoreExpiresAt);
    if (!Number.isNaN(remoteMs) && nowMs > remoteMs) {
      return true;
    }
  }
  return false;
}

/**
 * Accepts either a plain username (e.g., "ali" or "admin") or a full email address.
 * Plain usernames map deterministically to <username>@tracker.spatiocoretech.com.
 */
export function normalizeLoginIdentifier(raw: string): {
  email: string;
  username: string | null;
  isSyntheticUsername: boolean;
} {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) {
    throw new Error('Please enter your username or email address.');
  }
  if (cleaned.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      throw new Error('Please enter a valid email address or plain username.');
    }
    const isSynthetic = cleaned.endsWith(`@${TRACKER_USERNAME_DOMAIN}`);
    return {
      email: cleaned,
      username: isSynthetic ? cleaned.slice(0, -(`@${TRACKER_USERNAME_DOMAIN}`.length)) : null,
      isSyntheticUsername: isSynthetic,
    };
  }
  if (!USERNAME_PATTERN.test(cleaned)) {
    throw new Error('Usernames must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.');
  }
  return {
    email: `${cleaned}@${TRACKER_USERNAME_DOMAIN}`,
    username: cleaned,
    isSyntheticUsername: true,
  };
}

export function formatFriendlyAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled in Firebase Console yet. Open Firebase Console → Authentication → Sign-in method and enable it.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect username/email or password.';
    case 'auth/invalid-email':
      return 'Invalid username or email format.';
    case 'auth/email-already-in-use':
      return 'That username or email is already registered in Firebase Authentication.';
    case 'auth/account-exists-with-different-credential':
      return 'This email is already linked to another sign-in method (Google, Microsoft, or Password). Sign in with that method first.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/provider-already-linked':
      return 'A password is already linked to this account.';
    case 'auth/requires-recent-login':
      return 'Please sign out and sign in again before updating password settings.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Allow popups for this site and try again.';
    case 'auth/unauthorized-domain':
      return 'Add this domain in Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/unauthorized-continue-uri':
    case 'auth/invalid-continue-uri':
    case 'auth/missing-continue-uri':
      return 'Verification return URL is not listed in Firebase Authorized Domains yet.';
    case 'auth/invalid-action-code':
      return 'That verification link or code is invalid or already used.';
    case 'auth/expired-action-code':
      return 'That verification link expired. Send a new verification email.';
    case 'auth/network-request-failed':
      return 'Network error contacting Firebase. Check your connection and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in popup was closed before finishing.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

// Validate Connection to Firestore
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration. Verify database ID:', firebaseConfig.firestoreDatabaseId);
    }
  }
}
testConnection();

export const loginWithGoogle = async () => {
  await setPersistence(auth, browserLocalPersistence);
  const cred = await signInWithPopup(auth, googleProvider);
  // Require fresh Authenticator check after an explicit Google sign-in
  clearTotpVerifiedSession(cred.user.uid);
  saveRollingSessionExpiry(cred.user.uid);
  return cred;
};

export const loginWithMicrosoft = async () => {
  await setPersistence(auth, browserLocalPersistence);
  const cred = await signInWithPopup(auth, createMicrosoftProvider());
  // Require fresh Authenticator check after an explicit Microsoft sign-in
  clearTotpVerifiedSession(cred.user.uid);
  saveRollingSessionExpiry(cred.user.uid);
  return cred;
};

export const loginWithUsernameOrEmail = async (identifier: string, password: string) => {
  const { email } = normalizeLoginIdentifier(identifier);
  await setPersistence(auth, browserLocalPersistence);
  const cred = await signInWithEmailAndPassword(auth, email, password);
  clearTotpVerifiedSession(cred.user.uid);
  saveRollingSessionExpiry(cred.user.uid);
  return cred;
};

export const linkPasswordToCurrentUser = async (password: string) => {
  const current = auth.currentUser;
  if (!current || !current.email) {
    throw new Error('No signed-in user with an email address found.');
  }
  const cred = EmailAuthProvider.credential(current.email, password);
  return linkWithCredential(current, cred);
};

export const sendResetPassword = (identifier: string) => {
  const { email, isSyntheticUsername } = normalizeLoginIdentifier(identifier);
  if (isSyntheticUsername) {
    throw new Error(
      'Username-only accounts do not have a real inbox. Ask your administrator to reset your account in Firebase Console.'
    );
  }
  return sendPasswordResetEmail(auth, email);
};

export const sendAdminVerificationEmail = async (user: User): Promise<void> => {
  const continueUrl = `${window.location.origin}/tracker-admin`;
  try {
    await sendEmailVerification(user, { url: continueUrl, handleCodeInApp: false });
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/unauthorized-continue-uri' ||
      code === 'auth/invalid-continue-uri' ||
      code === 'auth/missing-continue-uri'
    ) {
      await sendEmailVerification(user);
      return;
    }
    throw err;
  }
};

export const extractOobCode = (rawInput: string): string | null => {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed.includes('oobCode=')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.searchParams.get('oobCode')?.trim() || null;
    } catch {
      const match = trimmed.match(/[?&]oobCode=([^&]+)/);
      if (match?.[1]) return decodeURIComponent(match[1]).trim() || null;
    }
  }
  if (/^[A-Za-z0-9\-_]{16,}$/.test(trimmed)) return trimmed;
  return null;
};

export const verifyEmailActionCode = async (rawInput: string): Promise<boolean> => {
  const code = extractOobCode(rawInput);
  if (!code) {
    throw new Error('Paste the full verification link from your email or the verification code.');
  }
  await applyActionCode(auth, code);
  if (auth.currentUser) {
    await auth.currentUser.reload();
    const refreshed = auth.currentUser;
    if (refreshed) {
      const tokenRes = await refreshed.getIdTokenResult(true);
      return Boolean(refreshed.emailVerified || tokenRes.claims.email_verified);
    }
  }
  return true;
};

/**
 * Creates a Firebase Email/Password account on a secondary Firebase app instance
 * so the currently signed-in Admin stays logged in.
 */
export const createAuthUserOnSecondaryApp = async (
  identifier: string,
  password: string
): Promise<{ uid: string; email: string; username: string | null }> => {
  const normalized = normalizeLoginIdentifier(identifier);
  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }
  const SECONDARY_NAME = 'tracker-admin-provisioner';
  const existing = getApps().find((a) => a.name === SECONDARY_NAME);
  const secondaryApp = existing || initializeApp(firebaseConfig, SECONDARY_NAME);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, normalized.email, password);
    const uid = cred.user.uid;
    await signOut(secondaryAuth);
    return { uid, email: normalized.email, username: normalized.username };
  } catch (err) {
    try {
      await signOut(secondaryAuth);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
};

export const logout = async () => {
  clearSavedSessionExpiry(auth.currentUser?.uid);
  await signOut(auth);
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Legacy mock email helper preserved for existing imports
export async function sendEmail(to: string, subject: string, body: string) {
  console.log(`[Email Service Mock] Sending email to ${to}`);
  console.log(`Subject: ${subject}`);
  console.log(`Body: ${body}`);
  return new Promise((resolve) => setTimeout(resolve, 200));
}

export { onAuthStateChanged };
export type { User };
