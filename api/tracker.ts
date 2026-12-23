import type { IncomingMessage, ServerResponse } from 'node:http';

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB (supports compressed screenshot uploads)
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

function getValidatedBackendOrigin(): string | null {
  const raw = (process.env.TRACKER_BACKEND_URL || process.env.APP_URL || '').trim();
  if (!raw || raw === 'MY_APP_URL') return null;

  try {
    const parsed = new URL(raw);
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveTrackerSubPath(req: IncomingMessage): { subPath: string; search: string } | null {
  const rawUrl = req.url || '/';
  const parsed = new URL(rawUrl, 'http://localhost');

  let subPath = '';
  const querySubPath = parsed.searchParams.get('__path');
  if (querySubPath !== null) {
    subPath = querySubPath;
    parsed.searchParams.delete('__path');
  } else if (parsed.pathname.startsWith('/api/tracker/')) {
    subPath = parsed.pathname.slice('/api/tracker/'.length);
  } else if (parsed.pathname === '/api/tracker') {
    subPath = '';
  } else {
    subPath = parsed.pathname.replace(/^\/+/, '');
  }

  subPath = subPath.replace(/^\/+/, '');

  // Reject path traversal, backslashes, or control characters
  if (
    subPath.includes('..') ||
    subPath.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(subPath)
  ) {
    return null;
  }

  const remaining = parsed.searchParams.toString();
  return {
    subPath,
    search: remaining ? `?${remaining}` : '',
  };
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Vercel Serverless Function proxy for /api/tracker/*
 *
 * Forwards tracker API requests securely to the persistent Node.js backend
 * running `server.ts` (configured via `TRACKER_BACKEND_URL` in Vercel env vars)
 * so passwords, 2FA state, work sessions, and private screenshots are never
 * stored inside `public/` or ephemeral serverless `/tmp`.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const backendOrigin = getValidatedBackendOrigin();
  if (!backendOrigin) {
    sendJson(res, 503, {
      error:
        'Tracker API backend is not connected yet. Set TRACKER_BACKEND_URL in your hosting environment variables to the live Node.js server URL (running server.ts).',
    });
    return;
  }

  const resolved = resolveTrackerSubPath(req);
  if (!resolved) {
    sendJson(res, 400, { error: 'Invalid tracker API path.' });
    return;
  }

  const targetUrl = `${backendOrigin}/api/tracker/${resolved.subPath}${resolved.search}`;

  // Avoid infinite proxy loop if TRACKER_BACKEND_URL points back at the same public host
  const incomingHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const targetHost = new URL(backendOrigin).host.toLowerCase();
  if (incomingHost && incomingHost === targetHost) {
    sendJson(res, 502, {
      error:
        'TRACKER_BACKEND_URL cannot point to the same static frontend host. Point it to the deployed Node.js backend server.',
    });
    return;
  }

  const headers: Record<string, string> = {};
  const forwardList = ['authorization', 'content-type', 'accept', 'origin'];
  for (const name of forwardList) {
    const val = req.headers[name];
    if (typeof val === 'string' && val.length > 0) {
      headers[name] = val;
    }
  }
  const forwardedFor = req.headers['x-forwarded-for'];
  if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
    headers['x-forwarded-for'] = forwardedFor;
  }

  let body: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    try {
      const buf = await readRequestBody(req);
      if (buf.length > 0) {
        body = buf;
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Request payload exceeds the 5 MB limit.' });
        return;
      }
      sendJson(res, 400, { error: 'Unable to read request body.' });
      return;
    }
  }

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
      redirect: 'manual',
    });

    // Catch auth/cookie-check redirects (e.g. private ais-dev / ais-pre AI Studio preview URLs)
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get('location') || '';
      const isAuthGate =
        location.includes('__cookie_check') ||
        location.includes('accounts.google.com') ||
        location.includes('/_auth') ||
        /^https:\/\/ais-(dev|pre)-/i.test(backendOrigin);

      if (isAuthGate) {
        sendJson(res, 502, {
          error:
            'TRACKER_BACKEND_URL points to a private login-gated preview URL (returned 302 cookie check). Publish the app to get a public Cloud Run URL (or host server.ts publicly) and update TRACKER_BACKEND_URL in Vercel.',
        });
        return;
      }

      sendJson(res, 502, {
        error: `Upstream tracker backend redirected unexpectedly (HTTP ${upstream.status}). Check that TRACKER_BACKEND_URL uses the exact final public https:// origin with no trailing redirect.`,
      });
      return;
    }

    res.statusCode = upstream.status;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', upstream.headers.get('cache-control') || 'no-store, private');

    const contentType = upstream.headers.get('content-type');
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }
    const contentDisposition = upstream.headers.get('content-disposition');
    if (contentDisposition) {
      res.setHeader('Content-Disposition', contentDisposition);
    }

    const responseBuffer = Buffer.from(await upstream.arrayBuffer());
    res.end(responseBuffer);
  } catch (err) {
    console.error('[TrackerProxy] Upstream request failed:', err);
    sendJson(res, 502, {
      error: 'Unable to reach the configured tracker backend server.',
    });
  }
}
