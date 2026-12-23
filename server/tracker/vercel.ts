/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createTrackerRouter } from './routes.ts';
import { STORAGE_MODE } from './store.ts';

const localRouter = createTrackerRouter();

function getRequestHost(req: IncomingMessage): string {
  const xfHost = req.headers['x-forwarded-host'];
  const raw = Array.isArray(xfHost) ? xfHost[0] : xfHost || req.headers.host || '';
  return raw.split(',')[0].trim().toLowerCase();
}

function stripPort(host: string): string {
  return host.replace(/:\d+$/, '');
}

function isPreviewGatedUrl(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  return h.startsWith('ais-dev-') || h.startsWith('ais-pre-');
}

function parseExternalBackendUrl(req: IncomingMessage): URL | null {
  // Never read process.env.APP_URL (preview URLs return 302 auth gates).
  const raw = (process.env.TRACKER_BACKEND_URL || '').trim();
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const reqHost = stripPort(getRequestHost(req));
  const targetHost = stripPort(parsed.hostname.toLowerCase());
  // Avoid self-proxy loops if TRACKER_BACKEND_URL points to the same static frontend host.
  if (reqHost && targetHost === reqHost) {
    return null;
  }

  return parsed;
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

async function readRawRequestBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return undefined;
  }

  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing !== undefined && existing !== null) {
    if (Buffer.isBuffer(existing)) return existing;
    if (typeof existing === 'string') return Buffer.from(existing, 'utf-8');
    return Buffer.from(JSON.stringify(existing), 'utf-8');
  }

  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 4 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request payload is too large.'), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

async function proxyToBackend(
  req: IncomingMessage,
  res: ServerResponse,
  backendOrigin: URL
): Promise<void> {
  if (isPreviewGatedUrl(backendOrigin)) {
    sendJson(res, 502, {
      error:
        'TRACKER_BACKEND_URL points to a login-protected preview URL (ais-dev/ais-pre). Point it to your published Node.js server or leave it empty to use the built-in serverless handler.',
    });
    return;
  }

  const incomingUrl = new URL(req.url || '/', 'http://localhost');
  const querySubPath = incomingUrl.searchParams.get('__path');
  const subPath =
    querySubPath !== null
      ? `/${querySubPath.replace(/^\/+/, '')}`
      : incomingUrl.pathname.replace(/^\/api\/tracker/, '') || '/';

  const forwardParams = new URLSearchParams();
  for (const [k, v] of incomingUrl.searchParams.entries()) {
    if (k === '__path') continue;
    forwardParams.append(k, v);
  }
  const qs = forwardParams.toString();
  const basePath = backendOrigin.pathname.replace(/\/+$/, '').replace(/\/api\/tracker$/, '');
  const targetUrl = `${backendOrigin.origin}${basePath}/api/tracker${subPath}${qs ? `?${qs}` : ''}`;

  const method = (req.method || 'GET').toUpperCase();
  const forwardHeaders: Record<string, string> = {};
  for (const headerName of ['authorization', 'content-type', 'origin', 'accept']) {
    const val = req.headers[headerName];
    if (typeof val === 'string' && val.trim()) {
      forwardHeaders[headerName] = val;
    }
  }

  const body = await readRawRequestBody(req);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers: forwardHeaders,
      body: body ? new Uint8Array(body) : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    const loc = upstream.headers.get('location') || '';
    const isAuthGate =
      loc.includes('__cookie_check') ||
      loc.includes('accounts.google.com') ||
      loc.includes('login');
    sendJson(res, 502, {
      error: isAuthGate
        ? 'The configured TRACKER_BACKEND_URL redirected to a login gate. Use your public production backend URL or remove TRACKER_BACKEND_URL.'
        : `Upstream tracker backend returned an unexpected redirect (${upstream.status}).`,
    });
    return;
  }

  res.statusCode = upstream.status;
  for (const headerName of [
    'content-type',
    'content-disposition',
    'cache-control',
    'pragma',
    'vary',
    'access-control-allow-origin',
    'access-control-allow-methods',
    'access-control-allow-headers',
    'access-control-expose-headers',
    'access-control-max-age',
  ]) {
    const val = upstream.headers.get(headerName);
    if (val) res.setHeader(headerName, val);
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.end(buf);
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const externalBackend = parseExternalBackendUrl(req);
    if (externalBackend) {
      await proxyToBackend(req, res, externalBackend);
      return;
    }

    res.setHeader('X-Tracker-Storage', STORAGE_MODE);
    await localRouter.handle(req, res, '/api/tracker');
  } catch (err) {
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err && Number.isFinite((err as { statusCode?: number }).statusCode)
        ? Number((err as { statusCode: number }).statusCode)
        : 500;
    console.error('[TrackerVercelHandler] Unhandled error:', err);
    sendJson(res, statusCode, {
      error:
        statusCode === 413
          ? 'Request payload is too large.'
          : 'Tracker API failed to process the request.',
    });
  }
}
