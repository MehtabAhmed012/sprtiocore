/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import type { PublicTrackerUser, TrackerUser } from './types.ts';
import { TRACKER_CONSTANTS } from './types.ts';

const SCRYPT_KEYLEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      }
    );
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!password || !storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];

  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }

  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, expected.length, { N: n, r, p }, (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeUser(user: TrackerUser): PublicTrackerUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    department: user.department,
    jobTitle: user.jobTitle,
    role: user.role,
    active: user.active,
    consentAccepted: user.consentAccepted,
    consentAcceptedAt: user.consentAcceptedAt,
    consentVersion: user.consentVersion,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
    totpEnabled: Boolean(user.totpEnabled),
    recoveryCodesRemaining: Array.isArray(user.recoveryCodeHashes)
      ? user.recoveryCodeHashes.length
      : 0,
  };
}

export function normalizeEmail(email: unknown): string {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length >= 5 && email.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen);
}

export function isValidId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 4 && id.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(id);
}

export function isValidDatePkt(dateStr: unknown): dateStr is string {
  return typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

export function getPktDateString(date: Date = new Date()): string {
  // Returns YYYY-MM-DD strictly in Asia/Karachi (PKT, UTC+5)
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TRACKER_CONSTANTS.TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

export function formatPktTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: TRACKER_CONSTANTS.TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(d);
}

export function detectImageMimeFromBytes(buf: Buffer): 'image/webp' | 'image/jpeg' | null {
  if (buf.length < 12) return null;
  // JPEG magic: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP magic: "RIFF".... "WEBP"
  const riff = buf.subarray(0, 4).toString('ascii');
  const webp = buf.subarray(8, 12).toString('ascii');
  if (riff === 'RIFF' && webp === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  let str = value === null || value === undefined ? '' : String(value);
  // Neutralize CSV formula injection in spreadsheet tools
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

// Simple in-memory sliding window rate limiter for auth routes
const attemptBuckets = new Map<string, number[]>();

export function checkRateLimit(key: string, maxAttempts: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = attemptBuckets.get(key) || [];
  const recent = prev.filter((ts) => now - ts < windowMs);
  if (recent.length >= maxAttempts) {
    attemptBuckets.set(key, recent);
    return false;
  }
  recent.push(now);
  attemptBuckets.set(key, recent);
  // Periodic pruning
  if (attemptBuckets.size > 1000) {
    for (const [k, list] of attemptBuckets.entries()) {
      const alive = list.filter((ts) => now - ts < windowMs);
      if (alive.length === 0) attemptBuckets.delete(k);
      else attemptBuckets.set(k, alive);
    }
  }
  return true;
}

export function clearRateLimit(key: string): void {
  attemptBuckets.delete(key);
}

// =========================================================================
// RFC 6238 TOTP (Google Authenticator & Microsoft Authenticator compatible)
// =========================================================================

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20)); // 160-bit secret per RFC 4226
}

export function formatTotpSecretForDisplay(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

export function buildOtpAuthUri(email: string, secret: string): string {
  const issuer = TRACKER_CONSTANTS.TOTP_ISSUER;
  const label = `${issuer}:${email}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TRACKER_CONSTANTS.TOTP_DIGITS),
    period: String(TRACKER_CONSTANTS.TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

export function computeTotpCodeForStep(secret: string, step: number): string {
  const key = base32Decode(secret);
  const counterBuf = Buffer.alloc(8);
  const hi = Math.floor(step / 0x100000000);
  const lo = step >>> 0;
  counterBuf.writeUInt32BE(hi, 0);
  counterBuf.writeUInt32BE(lo, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const mod = 10 ** TRACKER_CONSTANTS.TOTP_DIGITS;
  return String(binary % mod).padStart(TRACKER_CONSTANTS.TOTP_DIGITS, '0');
}

/**
 * Verifies a 6-digit TOTP code with ±1 step drift tolerance (30s each side)
 * and optional replay protection against `lastUsedStep`.
 */
export function verifyTotpCode(
  secret: string,
  rawCode: unknown,
  lastUsedStep: number | null = null,
  windowSteps = 1
): { valid: boolean; matchedStep: number | null } {
  if (typeof rawCode !== 'string' && typeof rawCode !== 'number') {
    return { valid: false, matchedStep: null };
  }
  const code = String(rawCode).replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code) || !secret) {
    return { valid: false, matchedStep: null };
  }

  const currentStep = Math.floor(Date.now() / 1000 / TRACKER_CONSTANTS.TOTP_PERIOD_SECONDS);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = currentStep + delta;
    if (lastUsedStep !== null && candidateStep <= lastUsedStep) {
      continue; // Prevent reusing the same 6-digit code within the window
    }
    const expected = computeTotpCodeForStep(secret, candidateStep);
    if (timingSafeEqualString(code, expected)) {
      return { valid: true, matchedStep: candidateStep };
    }
  }
  return { valid: false, matchedStep: null };
}

export function normalizeRecoveryCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(rawCode: string): string {
  return crypto
    .createHash('sha256')
    .update(`spatiocore-recovery:${normalizeRecoveryCode(rawCode)}`)
    .digest('hex');
}

export function generateRecoveryCodes(
  count: number = TRACKER_CONSTANTS.RECOVERY_CODE_COUNT
): { plainCodes: string[]; hashedCodes: string[] } {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // omits ambiguous 0/O/1/I
  const plainCodes: string[] = [];
  const hashedCodes: string[] = [];

  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(12);
    let raw = '';
    for (let j = 0; j < 12; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    plainCodes.push(formatted);
    hashedCodes.push(hashRecoveryCode(formatted));
  }

  return { plainCodes, hashedCodes };
}

// =========================================================================
// FIREBASE ID TOKEN VERIFICATION (Zero-IAM, Official Google X.509 Certs)
// =========================================================================

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> = {};
let cachedCertsExpiryMs = 0;

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const buf = Buffer.from(segment, 'base64url');
    return JSON.parse(buf.toString('utf-8')) as T;
  } catch {
    return null;
  }
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCertsExpiryMs > now && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }

  const res = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public certificates (HTTP ${res.status}).`);
  }

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(86_400, Math.max(60, Number(maxAgeMatch[1]))) : 3600;

  const data = (await res.json()) as Record<string, string>;
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid Firebase certificate payload.');
  }

  cachedCerts = data;
  cachedCertsExpiryMs = now + ttlSec * 1000;
  return cachedCerts;
}

export interface VerifiedFirebaseIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId: string
): Promise<VerifiedFirebaseIdentity> {
  if (!expectedProjectId) {
    throw new Error('Firebase project ID is not configured on the server.');
  }
  if (typeof idToken !== 'string' || idToken.length < 100 || idToken.length > 8192) {
    throw new Error('Invalid Firebase ID token.');
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(parts[0]);
  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  }>(parts[1]);

  if (!header || !payload || header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new Error('Unsupported or invalid Firebase token header.');
  }

  let certs = await fetchGooglePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await fetchGooglePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem || typeof certPem !== 'string') {
    throw new Error('Unable to match Firebase token signing key.');
  }

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf-8');
  const signature = Buffer.from(parts[2], 'base64url');
  const isValidSig = crypto.verify('RSA-SHA256', signingInput, certPem, signature);
  if (!isValidSig) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;

  if (payload.aud !== expectedProjectId) {
    throw new Error('Firebase token audience does not match this project.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Firebase token issuer does not match this project.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase session token has expired. Please sign in again.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
    throw new Error('Firebase token issue time is invalid.');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 60) {
    throw new Error('Firebase authentication time is invalid.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Firebase token subject is invalid.');
  }

  const email = normalizeEmail(payload.email);
  if (!isValidEmail(email)) {
    throw new Error('Google account did not provide a valid email address.');
  }

  return {
    uid: payload.sub,
    email,
    emailVerified: payload.email_verified === true,
    name: sanitizeText(payload.name, 80) || email.split('@')[0],
  };
}


