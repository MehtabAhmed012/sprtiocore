/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface MiniRequest extends IncomingMessage {
  params: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
  path: string;
  _body?: boolean;
}

export interface MiniResponse extends ServerResponse {
  status(code: number): MiniResponse;
  json(payload: unknown): MiniResponse;
  send(payload: string | Buffer): MiniResponse;
  sendFile(filePath: string): void;
}

export type MiniNext = (err?: unknown) => void;
export type MiniHandler = (req: MiniRequest, res: MiniResponse, next: MiniNext) => unknown;

export interface MiniRouter {
  use(...handlers: MiniHandler[]): MiniRouter;
  get(path: string, ...handlers: MiniHandler[]): MiniRouter;
  post(path: string, ...handlers: MiniHandler[]): MiniRouter;
  patch(path: string, ...handlers: MiniHandler[]): MiniRouter;
  delete(path: string, ...handlers: MiniHandler[]): MiniRouter;
  handle(rawReq: IncomingMessage, rawRes: ServerResponse, basePath?: string): Promise<void>;
}

interface RouteEntry {
  method: string;
  pattern: string;
  regex: RegExp;
  keys: string[];
  handlers: MiniHandler[];
}

function compilePattern(pattern: string): { regex: RegExp; keys: string[] } {
  const keys: string[] = [];
  const escaped = pattern
    .replace(/\/+$/, '')
    .replace(/([.+*?^${}()|[\]\\])/g, '\\$1')
    .replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_m, key: string) => {
      keys.push(key);
      return '([^/]+)';
    });
  return {
    regex: new RegExp(`^${escaped || '/'}/?$`),
    keys,
  };
}

function parseByteLimit(limit: string | number | undefined): number {
  if (typeof limit === 'number' && Number.isFinite(limit)) return limit;
  if (typeof limit !== 'string') return 64 * 1024;
  const m = limit.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb)?$/);
  if (!m) return 64 * 1024;
  const num = Number(m[1]);
  const unit = m[2] || 'b';
  if (unit === 'mb') return Math.floor(num * 1024 * 1024);
  if (unit === 'kb') return Math.floor(num * 1024);
  return Math.floor(num);
}

export function createMiniJsonParser(options?: { limit?: string | number }): MiniHandler {
  const maxBytes = parseByteLimit(options?.limit);

  return (req: MiniRequest, res: MiniResponse, next: MiniNext) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      req.body = req.body || {};
      return next();
    }

    // Support Vercel / platform pre-parsed req.body objects without hanging
    if (req._body && req.body !== undefined) {
      if (typeof req.body === 'string') {
        try {
          req.body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
        } catch {
          return res.status(400).json({ error: 'Invalid JSON request body.' });
        }
      }
      return next();
    }

    const existingBody = (req as unknown as { body?: unknown }).body;
    if (existingBody !== undefined && existingBody !== null) {
      if (typeof existingBody === 'string') {
        try {
          req.body = existingBody ? (JSON.parse(existingBody) as Record<string, unknown>) : {};
        } catch {
          return res.status(400).json({ error: 'Invalid JSON request body.' });
        }
      } else if (Buffer.isBuffer(existingBody)) {
        try {
          req.body = existingBody.length
            ? (JSON.parse(existingBody.toString('utf-8')) as Record<string, unknown>)
            : {};
        } catch {
          return res.status(400).json({ error: 'Invalid JSON request body.' });
        }
      } else if (typeof existingBody === 'object') {
        req.body = existingBody as Record<string, unknown>;
      }
      req._body = true;
      return next();
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (status: number, error: string) => {
      if (settled) return;
      settled = true;
      res.status(status).json({ error });
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        fail(413, 'Request payload is too large.');
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('error', () => {
      fail(400, 'Unable to read request body.');
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      req._body = true;
      if (total === 0) {
        req.body = {};
        return next();
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        const parsed = JSON.parse(raw);
        req.body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        return next();
      } catch {
        return res.status(400).json({ error: 'Invalid JSON request body.' });
      }
    });
  };
}

function decorateResponse(rawRes: ServerResponse): MiniResponse {
  const res = rawRes as MiniResponse;
  if (typeof res.status !== 'function') {
    res.status = (code: number) => {
      res.statusCode = code;
      return res;
    };
  }
  if (typeof res.json !== 'function') {
    res.json = (payload: unknown) => {
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(JSON.stringify(payload));
      return res;
    };
  }
  if (typeof res.send !== 'function') {
    res.send = (payload: string | Buffer) => {
      if (Buffer.isBuffer(payload)) {
        res.end(payload);
      } else {
        if (!res.headersSent && !res.getHeader('Content-Type')) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        }
        res.end(String(payload));
      }
      return res;
    };
  }
  if (typeof res.sendFile !== 'function') {
    res.sendFile = (filePath: string) => {
      try {
        const buf = fs.readFileSync(filePath);
        res.end(buf);
      } catch {
        if (!res.headersSent) {
          res.status(404).json({ error: 'File not found.' });
        }
      }
    };
  }
  return res;
}

export function createMiniRouter(): MiniRouter {
  const middlewares: MiniHandler[] = [];
  const routes: RouteEntry[] = [];

  const addRoute = (method: string, pattern: string, handlers: MiniHandler[]) => {
    const { regex, keys } = compilePattern(pattern);
    routes.push({ method, pattern, regex, keys, handlers });
  };

  const router: MiniRouter = {
    use(...handlers: MiniHandler[]) {
      middlewares.push(...handlers);
      return router;
    },
    get(pattern: string, ...handlers: MiniHandler[]) {
      addRoute('GET', pattern, handlers);
      return router;
    },
    post(pattern: string, ...handlers: MiniHandler[]) {
      addRoute('POST', pattern, handlers);
      return router;
    },
    patch(pattern: string, ...handlers: MiniHandler[]) {
      addRoute('PATCH', pattern, handlers);
      return router;
    },
    delete(pattern: string, ...handlers: MiniHandler[]) {
      addRoute('DELETE', pattern, handlers);
      return router;
    },
    async handle(rawReq: IncomingMessage, rawRes: ServerResponse, basePath = '/api/tracker') {
      const res = decorateResponse(rawRes);
      const req = rawReq as MiniRequest;

      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const query: Record<string, string> = {};
      for (const [k, v] of parsedUrl.searchParams.entries()) {
        if (k === '__path') continue;
        query[k] = v;
      }

      let subPath = parsedUrl.searchParams.get('__path');
      if (subPath !== null) {
        subPath = `/${subPath.replace(/^\/+/, '')}`;
      } else if (parsedUrl.pathname.startsWith(basePath)) {
        subPath = parsedUrl.pathname.slice(basePath.length) || '/';
      } else {
        subPath = parsedUrl.pathname || '/';
      }

      if (!subPath.startsWith('/')) subPath = `/${subPath}`;
      req.path = subPath;
      req.query = query;
      req.params = {};

      const method = (req.method || 'GET').toUpperCase();
      let matchedRoute: RouteEntry | null = null;
      for (const entry of routes) {
        if (entry.method !== method) continue;
        const m = subPath.match(entry.regex);
        if (m) {
          matchedRoute = entry;
          entry.keys.forEach((k, i) => {
            try {
              req.params[k] = decodeURIComponent(m[i + 1]);
            } catch {
              req.params[k] = m[i + 1];
            }
          });
          break;
        }
      }

      const stack: MiniHandler[] = matchedRoute
        ? [...middlewares, ...matchedRoute.handlers]
        : [...middlewares];

      await new Promise<void>((resolve) => {
        let idx = 0;
        let finished = false;

        const done = () => {
          if (finished) return;
          finished = true;
          resolve();
        };

        res.once('finish', done);
        res.once('close', done);

        const next: MiniNext = (err?: unknown) => {
          if (finished || res.writableEnded) {
            done();
            return;
          }
          if (err) {
            console.error('[TrackerAPI] Route error:', err);
            if (!res.headersSent) {
              res.status(500).json({ error: 'Internal tracker server error.' });
            }
            done();
            return;
          }
          if (idx >= stack.length) {
            if (!matchedRoute && !res.headersSent) {
              res.status(404).json({ error: `Tracker API route not found: ${method} ${subPath}` });
            }
            done();
            return;
          }

          const handler = stack[idx++];
          try {
            const result = handler(req, res, next);
            if (result && typeof (result as Promise<unknown>).then === 'function') {
              (result as Promise<unknown>).catch((asyncErr) => next(asyncErr));
            }
          } catch (syncErr) {
            next(syncErr);
          }
        };

        next();
      });
    },
  };

  return router;
}
