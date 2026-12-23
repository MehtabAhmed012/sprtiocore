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
// STATELESS HMAC-SHA256 SIGNED TOKENS (Multi-Instance / Serverless Safe)
// =========================================================================

let ephemeralSigningSecret: string | null = null;

function getTokenSigningSecret(): string {
  const envSecret = process.env.TRACKER_SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  const envPass = process.env.TRACKER_ADMIN_PASSWORD?.trim();
  if (envPass) {
    // Deterministic across serverless instances when password is set in env
    return crypto
      .createHmac('sha256', envPass)
      .update('spatiocore-tracker-signing-key-v1')
      .digest('hex');
  }
  if (!ephemeralSigningSecret) {
    ephemeralSigningSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSigningSecret;
}

export function signStatelessToken(
  purpose: string,
  payload: Record<string, unknown>,
  ttlMs: number
): { token: string; expiresAt: string } {
  const expiresAtMs = Date.now() + ttlMs;
  const envelope = {
    p: purpose,
    exp: expiresAtMs,
    d: payload,
  };
  const encoded = Buffer.from(JSON.stringify(envelope), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSigningSecret())
    .update(encoded)
    .digest('base64url');
  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function verifyStatelessToken<T>(
  rawToken: string,
  expectedPurpose: string
): T | null {
  if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 8192) {
    return null;
  }
  const dot = rawToken.indexOf('.');
  if (dot <= 0 || dot === rawToken.length - 1) return null;

  const encoded = rawToken.slice(0, dot);
  const sig = rawToken.slice(dot + 1);
  if (sig.includes('.')) return null;

  const expectedSig = crypto
    .createHmac('sha256', getTokenSigningSecret())
    .update(encoded)
    .digest('base64url');

  if (!timingSafeEqualString(sig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      p?: string;
      exp?: number;
      d?: T;
    };
    if (!parsed || parsed.p !== expectedPurpose) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return null;
    return (parsed.d ?? null) as T | null;
  } catch {
    return null;
  }
}

export function hasPersistentSigningSecret(): boolean {
  const envSecret = process.env.TRACKER_SESSION_SECRET?.trim();
  return Boolean((envSecret && envSecret.length >= 16) || process.env.TRACKER_ADMIN_PASSWORD?.trim());
}

function getSecretSealKey(): Buffer {
  return crypto
    .createHmac('sha256', getTokenSigningSecret())
    .update('spatiocore-tracker-seal-key-v1')
    .digest();
}

export function sealSecretValue(plaintext: string): string {
  const key = getSecretSealKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealSecretValue(sealed: unknown): string | null {
  if (typeof sealed !== 'string') return null;
  const parts = sealed.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const data = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || data.length === 0) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getSecretSealKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf-8');
  } catch {
    return null;
  }
}
