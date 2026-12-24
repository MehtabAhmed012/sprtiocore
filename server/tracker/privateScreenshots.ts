/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express, { type Request, type Response } from 'express';

function loadFirebaseAppletConfig(): { projectId: string; firestoreDatabaseId: string } {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
    projectId?: string;
    firestoreDatabaseId?: string;
  };
  if (!parsed.projectId || !parsed.firestoreDatabaseId) {
    throw new Error('Missing projectId or firestoreDatabaseId in firebase-applet-config.json');
  }
  return {
    projectId: parsed.projectId,
    firestoreDatabaseId: parsed.firestoreDatabaseId,
  };
}

const firebaseConfig = loadFirebaseAppletConfig();
const PROJECT_ID = firebaseConfig.projectId;
const DATABASE_ID = firebaseConfig.firestoreDatabaseId;
const TOKEN_ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const BOOTSTRAP_ADMIN_EMAILS = new Set([
  'mehtabahmed.isb@gmail.com',
  'spatiocoretech@outlook.com',
]);

const MAX_SCREENSHOT_BYTES = 3_000_000;
const UID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const SHOT_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const DATE_PKT_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILENAME_RE = /^([a-zA-Z0-9_-]{4,128})\.(webp|jpg)$/;

const IS_SERVERLESS_RUNTIME =
  process.env.VERCEL === '1' ||
  Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
  Boolean(process.env.NETLIFY);

let cachedScreenshotsBaseDir: string | null = null;

export function getPrivateScreenshotsDir(): string {
  if (cachedScreenshotsBaseDir) return cachedScreenshotsBaseDir;

  const preferred = IS_SERVERLESS_RUNTIME
    ? path.resolve(os.tmpdir(), 'spatiocore-tracker', 'screenshots')
    : path.resolve(process.cwd(), 'private_data', 'screenshots');

  let chosen = preferred;
  try {
    fs.mkdirSync(preferred, { recursive: true, mode: 0o700 });
    fs.accessSync(preferred, fs.constants.W_OK);
  } catch {
    chosen = path.resolve(os.tmpdir(), 'spatiocore-tracker', 'screenshots');
    try {
      fs.mkdirSync(chosen, { recursive: true, mode: 0o700 });
    } catch {
      // Directory may already exist
    }
  }

  cachedScreenshotsBaseDir = chosen;
  return chosen;
}

function resolveConfinedPath(...segments: string[]): string | null {
  const baseDir = path.resolve(getPrivateScreenshotsDir());
  const resolved = path.resolve(baseDir, ...segments);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Firebase ID Token Verification (RS256 against Google securetoken X.509 certs)
// Zero IAM / zero Admin SDK required.
// ---------------------------------------------------------------------------

interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  rawToken: string;
}

let cachedCerts: { certs: Record<string, string>; expiresAtMs: number } | null = null;
const cachedAdminCheck = new Map<string, { isAdmin: boolean; expiresAtMs: number }>();

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const nowMs = Date.now();
  if (cachedCerts && nowMs < cachedCerts.expiresAtMs) {
    return cachedCerts.certs;
  }
  const resp = await fetch(GOOGLE_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Unable to load Firebase token signing certificates (${resp.status})`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const ttlSec = maxAgeMatch ? Math.min(3600, Math.max(60, Number(maxAgeMatch[1]))) : 300;
  cachedCerts = { certs, expiresAtMs: nowMs + ttlSec * 1000 };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const buf = Buffer.from(segment, 'base64url');
  return JSON.parse(buf.toString('utf8')) as T;
}

async function verifyBearerFirebaseToken(req: Request): Promise<VerifiedFirebaseToken | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const rawToken = authHeader.slice('Bearer '.length).trim();
  const parts = rawToken.split('.');
  if (parts.length !== 3) return null;

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };
  try {
    header = decodeBase64UrlJson(headerSeg);
    payload = decodeBase64UrlJson(payloadSeg);
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== PROJECT_ID ||
    payload.iss !== TOKEN_ISSUER ||
    typeof payload.sub !== 'string' ||
    !UID_RE.test(payload.sub) ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 300
  ) {
    return null;
  }

  let certs = await fetchGooglePublicCerts();
  let certPem = certs[header.kid];
  if (!certPem) {
    // Force refresh once in case Google rotated keys
    cachedCerts = null;
    certs = await fetchGooglePublicCerts();
    certPem = certs[header.kid];
    if (!certPem) return null;
  }

  const signedData = Buffer.from(`${headerSeg}.${payloadSeg}`, 'utf8');
  const signature = Buffer.from(sigSeg, 'base64url');
  const valid = crypto.verify('RSA-SHA256', signedData, certPem, signature);
  if (!valid) return null;

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '',
    emailVerified: payload.email_verified === true,
    rawToken,
  };
}

/**
 * Checks whether the verified caller is an active Tracker Admin.
 * Bootstrap verified admins pass instantly; other admins are verified via
 * Firestore REST using the caller's own Bearer ID token (no IAM needed).
 */
async function isVerifiedTrackerAdmin(token: VerifiedFirebaseToken): Promise<boolean> {
  if (token.emailVerified && BOOTSTRAP_ADMIN_EMAILS.has(token.email)) {
    return true;
  }

  const nowMs = Date.now();
  const cached = cachedAdminCheck.get(token.uid);
  if (cached && nowMs < cached.expiresAtMs) {
    return cached.isAdmin;
  }

  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/databases/${encodeURIComponent(DATABASE_ID)}/documents/tracker_users/${encodeURIComponent(token.uid)}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${token.rawToken}` },
    });
    if (!resp.ok) {
      cachedAdminCheck.set(token.uid, { isAdmin: false, expiresAtMs: nowMs + 15_000 });
      return false;
    }
    const doc = (await resp.json()) as {
      fields?: {
        role?: { stringValue?: string };
        active?: { booleanValue?: boolean };
      };
    };
    const isAdmin =
      doc.fields?.role?.stringValue === 'admin' && doc.fields?.active?.booleanValue === true;
    cachedAdminCheck.set(token.uid, { isAdmin, expiresAtMs: nowMs + 60_000 });
    return isAdmin;
  } catch {
    return false;
  }
}

function detectImageTypeFromMagicBytes(buf: Buffer): { mimeType: 'image/webp' | 'image/jpeg'; ext: 'webp' | 'jpg' } | null {
  if (buf.length >= 12) {
    const riff = buf.subarray(0, 4).toString('ascii');
    const webp = buf.subarray(8, 12).toString('ascii');
    if (riff === 'RIFF' && webp === 'WEBP') {
      return { mimeType: 'image/webp', ext: 'webp' };
    }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  return null;
}

function parseDataUrlImage(raw: unknown): Buffer | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/^data:image\/(?:webp|jpeg);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match?.[1]) return null;
  const compact = match[1].replace(/\s+/g, '');
  if (!compact || compact.length > Math.ceil((MAX_SCREENSHOT_BYTES * 4) / 3) + 64) {
    return null;
  }
  const buf = Buffer.from(compact, 'base64');
  if (buf.length === 0 || buf.length > MAX_SCREENSHOT_BYTES) {
    return null;
  }
  return buf;
}

function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_PKT_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (y < 2020 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function createPrivateScreenshotRouter(): express.Router {
  const router = express.Router();

  // Strictly no wildcard CORS on authenticated screenshot routes
  router.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  // Upload a screenshot into private_data/screenshots/<uid>/<datePkt>/<shotId>.<ext>
  router.post(
    '/upload',
    express.json({ limit: '5mb' }),
    async (req: Request, res: Response) => {
      try {
        const token = await verifyBearerFirebaseToken(req);
        if (!token) {
          return res.status(401).json({ error: 'Authentication required.' });
        }

        const body = req.body as {
          shotId?: unknown;
          datePkt?: unknown;
          imageBase64?: unknown;
        };

        const shotId = typeof body?.shotId === 'string' ? body.shotId.trim() : '';
        const datePkt = typeof body?.datePkt === 'string' ? body.datePkt.trim() : '';
        if (!SHOT_ID_RE.test(shotId)) {
          return res.status(400).json({ error: 'Invalid screenshot identifier.' });
        }
        if (!isValidCalendarDate(datePkt)) {
          return res.status(400).json({ error: 'Invalid date format.' });
        }

        const buf = parseDataUrlImage(body?.imageBase64);
        if (!buf) {
          return res.status(400).json({ error: 'Invalid or oversized image payload (max 3 MB WebP/JPEG).' });
        }

        const detected = detectImageTypeFromMagicBytes(buf);
        if (!detected) {
          return res.status(400).json({ error: 'Only valid WebP or JPEG screenshots are allowed.' });
        }

        // Derive owner folder strictly from verified Firebase UID
        const employeeId = token.uid;
        const filename = `${shotId}.${detected.ext}`;
        const targetDir = resolveConfinedPath(employeeId, datePkt);
        const targetFile = resolveConfinedPath(employeeId, datePkt, filename);
        if (!targetDir || !targetFile) {
          return res.status(400).json({ error: 'Invalid storage path.' });
        }

        await fs.promises.mkdir(targetDir, { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(targetFile, buf, { mode: 0o600 });

        const storagePath = `${employeeId}/${datePkt}/${filename}`;
        return res.status(201).json({
          storageBackend: 'server_private',
          storagePath,
          downloadUrl: `/api/tracker-screenshots/${storagePath}`,
          mimeType: detected.mimeType,
          sizeBytes: buf.length,
        });
      } catch (err) {
        console.error('[Private Screenshots] Upload error:', err);
        return res.status(500).json({ error: 'Failed to save screenshot on server.' });
      }
    }
  );

  // Serve a private screenshot only to the owning employee or a verified active admin
  router.get('/:employeeId/:datePkt/:filename', async (req: Request, res: Response) => {
    try {
      const token = await verifyBearerFirebaseToken(req);
      if (!token) {
        return res.status(401).json({ error: 'Authentication required.' });
      }

      const { employeeId, datePkt, filename } = req.params;
      if (!UID_RE.test(employeeId) || !isValidCalendarDate(datePkt)) {
        return res.status(400).json({ error: 'Invalid screenshot path.' });
      }
      const fnMatch = FILENAME_RE.exec(filename);
      if (!fnMatch) {
        return res.status(400).json({ error: 'Invalid filename.' });
      }

      const isOwner = token.uid === employeeId;
      if (!isOwner) {
        const isAdmin = await isVerifiedTrackerAdmin(token);
        if (!isAdmin) {
          return res.status(403).json({ error: 'Forbidden.' });
        }
      }

      const targetFile = resolveConfinedPath(employeeId, datePkt, filename);
      if (!targetFile) {
        return res.status(400).json({ error: 'Invalid path.' });
      }

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(targetFile);
      } catch {
        return res.status(404).json({ error: 'Screenshot not found.' });
      }
      if (!stat.isFile()) {
        return res.status(404).json({ error: 'Screenshot not found.' });
      }

      const mimeType = fnMatch[2] === 'jpg' ? 'image/jpeg' : 'image/webp';
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Content-Length', String(stat.size));
      return fs.createReadStream(targetFile).pipe(res);
    } catch (err) {
      console.error('[Private Screenshots] Read error:', err);
      return res.status(500).json({ error: 'Failed to read screenshot.' });
    }
  });

  // Delete a private screenshot file (verified active admin only)
  router.delete('/:employeeId/:datePkt/:filename', async (req: Request, res: Response) => {
    try {
      const token = await verifyBearerFirebaseToken(req);
      if (!token) {
        return res.status(401).json({ error: 'Authentication required.' });
      }

      const isAdmin = await isVerifiedTrackerAdmin(token);
      if (!isAdmin) {
        return res.status(403).json({ error: 'Admin permission required.' });
      }

      const { employeeId, datePkt, filename } = req.params;
      if (!UID_RE.test(employeeId) || !isValidCalendarDate(datePkt) || !FILENAME_RE.test(filename)) {
        return res.status(400).json({ error: 'Invalid screenshot path.' });
      }

      const targetFile = resolveConfinedPath(employeeId, datePkt, filename);
      if (!targetFile) {
        return res.status(400).json({ error: 'Invalid path.' });
      }

      try {
        await fs.promises.unlink(targetFile);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }

      return res.status(200).json({ deleted: true });
    } catch (err) {
      console.error('[Private Screenshots] Delete error:', err);
      return res.status(500).json({ error: 'Failed to delete screenshot.' });
    }
  });

  return router;
}
