// server/tracker/routes.ts
import crypto3 from "crypto";
import fs3 from "fs";

// server/tracker/miniRouter.ts
import fs from "node:fs";
function compilePattern(pattern) {
  const keys = [];
  const escaped = pattern.replace(/\/+$/, "").replace(/([.+*?^${}()|[\]\\])/g, "\\$1").replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_m, key) => {
    keys.push(key);
    return "([^/]+)";
  });
  return {
    regex: new RegExp(`^${escaped || "/"}/?$`),
    keys
  };
}
function parseByteLimit(limit) {
  if (typeof limit === "number" && Number.isFinite(limit)) return limit;
  if (typeof limit !== "string") return 64 * 1024;
  const m = limit.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb)?$/);
  if (!m) return 64 * 1024;
  const num = Number(m[1]);
  const unit = m[2] || "b";
  if (unit === "mb") return Math.floor(num * 1024 * 1024);
  if (unit === "kb") return Math.floor(num * 1024);
  return Math.floor(num);
}
function createMiniJsonParser(options) {
  const maxBytes = parseByteLimit(options?.limit);
  return (req, res, next) => {
    const method = (req.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      req.body = req.body || {};
      return next();
    }
    if (req._body && req.body !== void 0) {
      if (typeof req.body === "string") {
        try {
          req.body = req.body ? JSON.parse(req.body) : {};
        } catch {
          return res.status(400).json({ error: "Invalid JSON request body." });
        }
      }
      return next();
    }
    const existingBody = req.body;
    if (existingBody !== void 0 && existingBody !== null) {
      if (typeof existingBody === "string") {
        try {
          req.body = existingBody ? JSON.parse(existingBody) : {};
        } catch {
          return res.status(400).json({ error: "Invalid JSON request body." });
        }
      } else if (Buffer.isBuffer(existingBody)) {
        try {
          req.body = existingBody.length ? JSON.parse(existingBody.toString("utf-8")) : {};
        } catch {
          return res.status(400).json({ error: "Invalid JSON request body." });
        }
      } else if (typeof existingBody === "object") {
        req.body = existingBody;
      }
      req._body = true;
      return next();
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (status, error) => {
      if (settled) return;
      settled = true;
      res.status(status).json({ error });
    };
    req.on("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        fail(413, "Request payload is too large.");
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("error", () => {
      fail(400, "Unable to read request body.");
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      req._body = true;
      if (total === 0) {
        req.body = {};
        return next();
      }
      try {
        const raw = Buffer.concat(chunks).toString("utf-8");
        const parsed = JSON.parse(raw);
        req.body = parsed && typeof parsed === "object" ? parsed : {};
        return next();
      } catch {
        return res.status(400).json({ error: "Invalid JSON request body." });
      }
    });
  };
}
function decorateResponse(rawRes) {
  const res = rawRes;
  if (typeof res.status !== "function") {
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
  }
  if (typeof res.json !== "function") {
    res.json = (payload) => {
      if (!res.headersSent) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      res.end(JSON.stringify(payload));
      return res;
    };
  }
  if (typeof res.send !== "function") {
    res.send = (payload) => {
      if (Buffer.isBuffer(payload)) {
        res.end(payload);
      } else {
        if (!res.headersSent && !res.getHeader("Content-Type")) {
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
        }
        res.end(String(payload));
      }
      return res;
    };
  }
  if (typeof res.sendFile !== "function") {
    res.sendFile = (filePath) => {
      try {
        const buf = fs.readFileSync(filePath);
        res.end(buf);
      } catch {
        if (!res.headersSent) {
          res.status(404).json({ error: "File not found." });
        }
      }
    };
  }
  return res;
}
function createMiniRouter() {
  const middlewares = [];
  const routes = [];
  const addRoute = (method, pattern, handlers) => {
    const { regex, keys } = compilePattern(pattern);
    routes.push({ method, pattern, regex, keys, handlers });
  };
  const router = {
    use(...handlers) {
      middlewares.push(...handlers);
      return router;
    },
    get(pattern, ...handlers) {
      addRoute("GET", pattern, handlers);
      return router;
    },
    post(pattern, ...handlers) {
      addRoute("POST", pattern, handlers);
      return router;
    },
    patch(pattern, ...handlers) {
      addRoute("PATCH", pattern, handlers);
      return router;
    },
    delete(pattern, ...handlers) {
      addRoute("DELETE", pattern, handlers);
      return router;
    },
    async handle(rawReq, rawRes, basePath = "/api/tracker") {
      const res = decorateResponse(rawRes);
      const req = rawReq;
      const parsedUrl = new URL(req.url || "/", "http://localhost");
      const query = {};
      for (const [k, v] of parsedUrl.searchParams.entries()) {
        if (k === "__path") continue;
        query[k] = v;
      }
      let subPath = parsedUrl.searchParams.get("__path");
      if (subPath !== null) {
        subPath = `/${subPath.replace(/^\/+/, "")}`;
      } else if (parsedUrl.pathname.startsWith(basePath)) {
        subPath = parsedUrl.pathname.slice(basePath.length) || "/";
      } else {
        subPath = parsedUrl.pathname || "/";
      }
      if (!subPath.startsWith("/")) subPath = `/${subPath}`;
      req.path = subPath;
      req.query = query;
      req.params = {};
      const method = (req.method || "GET").toUpperCase();
      let matchedRoute = null;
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
      const stack = matchedRoute ? [...middlewares, ...matchedRoute.handlers] : [...middlewares];
      await new Promise((resolve) => {
        let idx = 0;
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve();
        };
        res.once("finish", done);
        res.once("close", done);
        const next = (err) => {
          if (finished || res.writableEnded) {
            done();
            return;
          }
          if (err) {
            console.error("[TrackerAPI] Route error:", err);
            if (!res.headersSent) {
              res.status(500).json({ error: "Internal tracker server error." });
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
          const handler2 = stack[idx++];
          try {
            const result = handler2(req, res, next);
            if (result && typeof result.then === "function") {
              result.catch((asyncErr) => next(asyncErr));
            }
          } catch (syncErr) {
            next(syncErr);
          }
        };
        next();
      });
    }
  };
  return router;
}

// server/tracker/types.ts
var TRACKER_CONSTANTS = {
  SCHEMA_VERSION: 1,
  TIMEZONE: "Asia/Karachi",
  CONSENT_VERSION: "2026-12-v1",
  DEFAULT_RETENTION_DAYS: 30,
  MIN_RETENTION_DAYS: 1,
  MAX_RETENTION_DAYS: 365,
  DEFAULT_INACTIVITY_TIMEOUT_MINUTES: 5,
  MIN_INACTIVITY_TIMEOUT_MINUTES: 2,
  MAX_INACTIVITY_TIMEOUT_MINUTES: 60,
  SESSION_TTL_HOURS: 16,
  ADMIN_SESSION_TTL_HOURS: 12,
  MAX_SCREENSHOT_BYTES: 25e5,
  // 2.5 MB max compressed image
  MIN_PASSWORD_LENGTH: 8,
  MAX_PASSWORD_LENGTH: 128,
  DEFAULT_ADMIN_EMAIL: "",
  TOTP_ISSUER: "SpatioCore Tech",
  TOTP_PERIOD_SECONDS: 30,
  TOTP_DIGITS: 6,
  TOTP_CHALLENGE_TTL_MS: 5 * 60 * 1e3,
  TOTP_SETUP_TTL_MS: 15 * 60 * 1e3,
  RECOVERY_CODE_COUNT: 8
};

// server/tracker/security.ts
import crypto from "crypto";
var SCRYPT_KEYLEN = 64;
var SCRYPT_N = 16384;
var SCRYPT_R = 8;
var SCRYPT_P = 1;
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise((resolve, reject) => {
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
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString("hex")}`;
}
async function verifyPassword(password, storedHash) {
  if (!password || !storedHash) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  try {
    const expected = Buffer.from(expectedHex, "hex");
    const derived = await new Promise((resolve, reject) => {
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
function generateOpaqueToken() {
  return crypto.randomBytes(32).toString("base64url");
}
function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}
function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
function sanitizeUser(user) {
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
    recoveryCodesRemaining: Array.isArray(user.recoveryCodeHashes) ? user.recoveryCodeHashes.length : 0
  };
}
function normalizeEmail(email) {
  if (typeof email !== "string") return "";
  return email.trim().toLowerCase();
}
function isValidEmail(email) {
  return email.length >= 5 && email.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function sanitizeText(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, maxLen);
}
function isValidId(id) {
  return typeof id === "string" && id.length >= 4 && id.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(id);
}
function isValidDatePkt(dateStr) {
  return typeof dateStr === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}
function getPktDateString(date = /* @__PURE__ */ new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TRACKER_CONSTANTS.TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  return formatter.format(date);
}
function formatPktTime(iso) {
  if (!iso) return "\u2014";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "\u2014";
  return new Intl.DateTimeFormat("en-PK", {
    timeZone: TRACKER_CONSTANTS.TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
  }).format(d);
}
function detectImageMimeFromBytes(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) {
    return "image/jpeg";
  }
  const riff = buf.subarray(0, 4).toString("ascii");
  const webp = buf.subarray(8, 12).toString("ascii");
  if (riff === "RIFF" && webp === "WEBP") {
    return "image/webp";
  }
  return null;
}
function escapeCsvCell(value) {
  let str = value === null || value === void 0 ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}
var attemptBuckets = /* @__PURE__ */ new Map();
function checkRateLimit(key, maxAttempts, windowMs) {
  const now = Date.now();
  const prev = attemptBuckets.get(key) || [];
  const recent = prev.filter((ts) => now - ts < windowMs);
  if (recent.length >= maxAttempts) {
    attemptBuckets.set(key, recent);
    return false;
  }
  recent.push(now);
  attemptBuckets.set(key, recent);
  if (attemptBuckets.size > 1e3) {
    for (const [k, list] of attemptBuckets.entries()) {
      const alive = list.filter((ts) => now - ts < windowMs);
      if (alive.length === 0) attemptBuckets.delete(k);
      else attemptBuckets.set(k, alive);
    }
  }
  return true;
}
function clearRateLimit(key) {
  attemptBuckets.delete(key);
}
var BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < buf.length; i++) {
    value = value << 8 | buf[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[value >>> bits - 5 & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[value << 5 - bits & 31];
  }
  return output;
}
function base32Decode(input) {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = value << 5 | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push(value >>> bits - 8 & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}
function formatTotpSecretForDisplay(secret) {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}
function buildOtpAuthUri(email, secret) {
  const issuer = TRACKER_CONSTANTS.TOTP_ISSUER;
  const label = `${issuer}:${email}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TRACKER_CONSTANTS.TOTP_DIGITS),
    period: String(TRACKER_CONSTANTS.TOTP_PERIOD_SECONDS)
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}
function computeTotpCodeForStep(secret, step) {
  const key = base32Decode(secret);
  const counterBuf = Buffer.alloc(8);
  const hi = Math.floor(step / 4294967296);
  const lo = step >>> 0;
  counterBuf.writeUInt32BE(hi, 0);
  counterBuf.writeUInt32BE(lo, 4);
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binary = (hmac[offset] & 127) << 24 | (hmac[offset + 1] & 255) << 16 | (hmac[offset + 2] & 255) << 8 | hmac[offset + 3] & 255;
  const mod = 10 ** TRACKER_CONSTANTS.TOTP_DIGITS;
  return String(binary % mod).padStart(TRACKER_CONSTANTS.TOTP_DIGITS, "0");
}
function verifyTotpCode(secret, rawCode, lastUsedStep = null, windowSteps = 1) {
  if (typeof rawCode !== "string" && typeof rawCode !== "number") {
    return { valid: false, matchedStep: null };
  }
  const code = String(rawCode).replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code) || !secret) {
    return { valid: false, matchedStep: null };
  }
  const currentStep = Math.floor(Date.now() / 1e3 / TRACKER_CONSTANTS.TOTP_PERIOD_SECONDS);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = currentStep + delta;
    if (lastUsedStep !== null && candidateStep <= lastUsedStep) {
      continue;
    }
    const expected = computeTotpCodeForStep(secret, candidateStep);
    if (timingSafeEqualString(code, expected)) {
      return { valid: true, matchedStep: candidateStep };
    }
  }
  return { valid: false, matchedStep: null };
}
function normalizeRecoveryCode(raw) {
  if (typeof raw !== "string") return "";
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function hashRecoveryCode(rawCode) {
  return crypto.createHash("sha256").update(`spatiocore-recovery:${normalizeRecoveryCode(rawCode)}`).digest("hex");
}
function generateRecoveryCodes(count = TRACKER_CONSTANTS.RECOVERY_CODE_COUNT) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const plainCodes = [];
  const hashedCodes = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(12);
    let raw = "";
    for (let j = 0; j < 12; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    plainCodes.push(formatted);
    hashedCodes.push(hashRecoveryCode(formatted));
  }
  return { plainCodes, hashedCodes };
}
var ephemeralSigningSecret = null;
function getTokenSigningSecret() {
  const envSecret = process.env.TRACKER_SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  const envPass = process.env.TRACKER_ADMIN_PASSWORD?.trim();
  if (envPass) {
    return crypto.createHmac("sha256", envPass).update("spatiocore-tracker-signing-key-v1").digest("hex");
  }
  if (!ephemeralSigningSecret) {
    ephemeralSigningSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralSigningSecret;
}
function signStatelessToken(purpose, payload, ttlMs) {
  const expiresAtMs = Date.now() + ttlMs;
  const envelope = {
    p: purpose,
    exp: expiresAtMs,
    d: payload
  };
  const encoded = Buffer.from(JSON.stringify(envelope), "utf-8").toString("base64url");
  const sig = crypto.createHmac("sha256", getTokenSigningSecret()).update(encoded).digest("base64url");
  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(expiresAtMs).toISOString()
  };
}
function verifyStatelessToken(rawToken, expectedPurpose) {
  if (typeof rawToken !== "string" || rawToken.length < 16 || rawToken.length > 8192) {
    return null;
  }
  const dot = rawToken.indexOf(".");
  if (dot <= 0 || dot === rawToken.length - 1) return null;
  const encoded = rawToken.slice(0, dot);
  const sig = rawToken.slice(dot + 1);
  if (sig.includes(".")) return null;
  const expectedSig = crypto.createHmac("sha256", getTokenSigningSecret()).update(encoded).digest("base64url");
  if (!timingSafeEqualString(sig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8"));
    if (!parsed || parsed.p !== expectedPurpose) return null;
    if (typeof parsed.exp !== "number" || parsed.exp <= Date.now()) return null;
    return parsed.d ?? null;
  } catch {
    return null;
  }
}
function hasPersistentSigningSecret() {
  const envSecret = process.env.TRACKER_SESSION_SECRET?.trim();
  return Boolean(envSecret && envSecret.length >= 16 || process.env.TRACKER_ADMIN_PASSWORD?.trim());
}
function getSecretSealKey() {
  return crypto.createHmac("sha256", getTokenSigningSecret()).update("spatiocore-tracker-seal-key-v1").digest();
}
function sealSecretValue(plaintext) {
  const key = getSecretSealKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
function unsealSecretValue(sealed) {
  if (typeof sealed !== "string") return null;
  const parts = sealed.split(".");
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const data = Buffer.from(parts[2], "base64url");
    if (iv.length !== 12 || tag.length !== 16 || data.length === 0) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", getSecretSealKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf-8");
  } catch {
    return null;
  }
}

// server/tracker/store.ts
import fs2 from "fs";
import os from "os";
import path from "path";
import crypto2 from "crypto";
var IS_SERVERLESS_RUNTIME = process.env.VERCEL === "1" || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) || Boolean(process.env.NETLIFY);
var STORAGE_MODE = IS_SERVERLESS_RUNTIME ? "ephemeral" : "persistent";
var resolvedDirs = null;
function getStoragePaths() {
  if (resolvedDirs) return resolvedDirs;
  const custom = process.env.TRACKER_DATA_DIR?.trim();
  const preferred = custom ? path.resolve(process.cwd(), custom) : IS_SERVERLESS_RUNTIME ? path.resolve(os.tmpdir(), "spatiocore-tracker") : path.resolve(process.cwd(), "private_data");
  let chosen = preferred;
  try {
    fs2.mkdirSync(preferred, { recursive: true, mode: 448 });
    fs2.accessSync(preferred, fs2.constants.W_OK);
  } catch {
    chosen = path.resolve(os.tmpdir(), "spatiocore-tracker");
    try {
      fs2.mkdirSync(chosen, { recursive: true, mode: 448 });
    } catch {
    }
  }
  resolvedDirs = {
    baseDir: chosen,
    dbFilePath: path.resolve(chosen, "tracker-db.json"),
    screenshotsDir: path.resolve(chosen, "screenshots")
  };
  return resolvedDirs;
}
function ensurePrivateDirectories() {
  const { baseDir, screenshotsDir } = getStoragePaths();
  if (!fs2.existsSync(baseDir)) {
    fs2.mkdirSync(baseDir, { recursive: true, mode: 448 });
  }
  if (!fs2.existsSync(screenshotsDir)) {
    fs2.mkdirSync(screenshotsDir, { recursive: true, mode: 448 });
  }
}
function createDefaultDatabase() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    schemaVersion: TRACKER_CONSTANTS.SCHEMA_VERSION,
    users: [],
    authSessions: [],
    workSessions: [],
    activityEvents: [],
    screenshots: [],
    settings: {
      screenshotRetentionDays: TRACKER_CONSTANTS.DEFAULT_RETENTION_DAYS,
      inactivityTimeoutMinutes: TRACKER_CONSTANTS.DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
      consentVersion: TRACKER_CONSTANTS.CONSENT_VERSION,
      adminSetupCompleted: false,
      lastCleanupAt: null,
      lastCleanupDeletedCount: 0,
      updatedAt: now
    }
  };
}
var cachedDb = null;
var writeQueue = Promise.resolve();
function loadDatabase() {
  if (cachedDb) return cachedDb;
  ensurePrivateDirectories();
  const { dbFilePath } = getStoragePaths();
  if (!fs2.existsSync(dbFilePath)) {
    cachedDb = createDefaultDatabase();
    persistDatabaseSync(cachedDb);
    return cachedDb;
  }
  try {
    const raw = fs2.readFileSync(dbFilePath, "utf-8");
    const parsed = JSON.parse(raw);
    const defaults = createDefaultDatabase();
    cachedDb = {
      schemaVersion: TRACKER_CONSTANTS.SCHEMA_VERSION,
      users: Array.isArray(parsed.users) ? parsed.users : [],
      authSessions: Array.isArray(parsed.authSessions) ? parsed.authSessions : [],
      workSessions: Array.isArray(parsed.workSessions) ? parsed.workSessions : [],
      activityEvents: Array.isArray(parsed.activityEvents) ? parsed.activityEvents : [],
      screenshots: Array.isArray(parsed.screenshots) ? parsed.screenshots : [],
      settings: {
        ...defaults.settings,
        ...parsed.settings || {}
      }
    };
    return cachedDb;
  } catch (err) {
    console.error("[TrackerStore] Failed to parse database file, starting fresh backup:", err);
    const backupPath = `${dbFilePath}.corrupt-${Date.now()}`;
    try {
      fs2.renameSync(dbFilePath, backupPath);
    } catch {
    }
    cachedDb = createDefaultDatabase();
    persistDatabaseSync(cachedDb);
    return cachedDb;
  }
}
function persistDatabaseSync(db) {
  ensurePrivateDirectories();
  const { dbFilePath } = getStoragePaths();
  const tmpPath = `${dbFilePath}.tmp-${crypto2.randomUUID()}`;
  const serialized = JSON.stringify(db, null, 2);
  fs2.writeFileSync(tmpPath, serialized, { encoding: "utf-8", mode: 384 });
  fs2.renameSync(tmpPath, dbFilePath);
}
function getDb() {
  return loadDatabase();
}
async function mutateDb(mutator) {
  let result;
  const run = writeQueue.then(async () => {
    const db = loadDatabase();
    result = await mutator(db);
    persistDatabaseSync(db);
  });
  writeQueue = run.catch(() => {
  });
  await run;
  return result;
}
function resolvePrivateScreenshotPath(storageKey) {
  if (!storageKey || !/^[a-zA-Z0-9_\-]+\.(webp|jpg)$/.test(storageKey)) {
    return null;
  }
  const { screenshotsDir } = getStoragePaths();
  const resolved = path.resolve(screenshotsDir, storageKey);
  if (!resolved.startsWith(screenshotsDir + path.sep)) {
    return null;
  }
  return resolved;
}
function writePrivateScreenshotFile(storageKey, buffer) {
  ensurePrivateDirectories();
  const resolved = resolvePrivateScreenshotPath(storageKey);
  if (!resolved) {
    throw new Error("Invalid screenshot storage key");
  }
  const tmpPath = `${resolved}.tmp-${crypto2.randomUUID()}`;
  fs2.writeFileSync(tmpPath, buffer, { mode: 384 });
  fs2.renameSync(tmpPath, resolved);
  return resolved;
}
function deletePrivateScreenshotFile(storageKey) {
  const resolved = resolvePrivateScreenshotPath(storageKey);
  if (!resolved) return false;
  if (fs2.existsSync(resolved)) {
    try {
      fs2.unlinkSync(resolved);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
function computeSessionTotals(session, nowMs, timeoutMinutes) {
  let workSeconds = Math.max(0, Math.floor(session.totalWorkSeconds));
  let breakSeconds = Math.max(0, Math.floor(session.totalBreakSeconds));
  const lastHeartbeatMs = Date.parse(session.lastHeartbeatAt) || nowMs;
  const maxAllowedMs = lastHeartbeatMs + timeoutMinutes * 60 * 1e3;
  const effectiveNowMs = session.status === "stopped" ? nowMs : Math.min(nowMs, maxAllowedMs);
  if (session.status !== "stopped" && session.currentSegmentStartAt) {
    const segStartMs = Date.parse(session.currentSegmentStartAt);
    if (!Number.isNaN(segStartMs) && effectiveNowMs > segStartMs) {
      const deltaSec = Math.floor((effectiveNowMs - segStartMs) / 1e3);
      if (session.status === "working") {
        workSeconds += deltaSec;
      } else if (session.status === "on_break") {
        breakSeconds += deltaSec;
      }
    }
  }
  return { workSeconds, breakSeconds, effectiveNowMs };
}
function sweepStaleSessionsInPlace(db, nowDate = /* @__PURE__ */ new Date()) {
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const timeoutMs = db.settings.inactivityTimeoutMinutes * 60 * 1e3;
  db.authSessions = db.authSessions.filter((s) => Date.parse(s.expiresAt) > nowMs);
  let closedCount = 0;
  for (const session of db.workSessions) {
    if (session.status === "stopped") continue;
    const lastBeatMs = Date.parse(session.lastHeartbeatAt);
    if (Number.isNaN(lastBeatMs)) continue;
    if (nowMs - lastBeatMs > timeoutMs) {
      const closeIso = new Date(lastBeatMs).toISOString();
      if (session.currentSegmentStartAt) {
        const segStartMs = Date.parse(session.currentSegmentStartAt);
        if (!Number.isNaN(segStartMs) && lastBeatMs > segStartMs) {
          const deltaSec = Math.floor((lastBeatMs - segStartMs) / 1e3);
          if (session.status === "working") {
            session.totalWorkSeconds += deltaSec;
          } else if (session.status === "on_break") {
            session.totalBreakSeconds += deltaSec;
          }
        }
      }
      session.status = "stopped";
      session.stoppedAt = closeIso;
      session.currentSegmentStartAt = null;
      session.sharingActive = false;
      session.sharingGapStartedAt = null;
      session.stopReason = "timeout";
      session.updatedAt = nowIso;
      const event = {
        id: crypto2.randomUUID(),
        sessionId: session.id,
        employeeId: session.employeeId,
        datePkt: getPktDateString(new Date(lastBeatMs)),
        type: "auto_stop_timeout",
        timestamp: closeIso,
        note: `Session automatically stopped after ${db.settings.inactivityTimeoutMinutes} minutes without heartbeat (browser closed or offline).`,
        screenshotId: null,
        gapSeconds: null
      };
      db.activityEvents.push(event);
      closedCount++;
    }
  }
  return closedCount;
}
function purgeExpiredScreenshotsInPlace(db, nowDate = /* @__PURE__ */ new Date()) {
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const retentionMs = db.settings.screenshotRetentionDays * 24 * 60 * 60 * 1e3;
  let deletedCount = 0;
  for (const shot of db.screenshots) {
    if (shot.deleted) continue;
    const capturedMs = Date.parse(shot.capturedAt);
    const expiresMs = Date.parse(shot.expiresAt);
    const shouldExpire = !Number.isNaN(expiresMs) && expiresMs <= nowMs || !Number.isNaN(capturedMs) && nowMs - capturedMs >= retentionMs;
    if (shouldExpire) {
      deletePrivateScreenshotFile(shot.storageKey);
      shot.deleted = true;
      shot.deletedAt = nowIso;
      deletedCount++;
    }
  }
  db.settings.lastCleanupAt = nowIso;
  db.settings.lastCleanupDeletedCount = deletedCount;
  return deletedCount;
}
function recalculateScreenshotExpiriesInPlace(db) {
  const retentionMs = db.settings.screenshotRetentionDays * 24 * 60 * 60 * 1e3;
  for (const shot of db.screenshots) {
    if (shot.deleted) continue;
    const capturedMs = Date.parse(shot.capturedAt);
    if (!Number.isNaN(capturedMs)) {
      shot.expiresAt = new Date(capturedMs + retentionMs).toISOString();
    }
  }
}
function getActiveSessionForEmployee(db, employeeId) {
  return db.workSessions.find(
    (s) => s.employeeId === employeeId && (s.status === "working" || s.status === "on_break")
  );
}
function getEmployeeSummaryForDate(db, user, datePkt, nowMs = Date.now()) {
  const sessions = db.workSessions.filter((s) => s.employeeId === user.id && s.datePkt === datePkt).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  let totalWorkSeconds = 0;
  let totalBreakSeconds = 0;
  let sharingGapCount = 0;
  for (const s of sessions) {
    const totals = computeSessionTotals(s, nowMs, db.settings.inactivityTimeoutMinutes);
    totalWorkSeconds += totals.workSeconds;
    totalBreakSeconds += totals.breakSeconds;
    sharingGapCount += s.sharingGapCount || 0;
  }
  const activeSession = sessions.find((s) => s.status !== "stopped") || null;
  const lastSession = sessions.length > 0 ? sessions[sessions.length - 1] : null;
  return {
    sessions,
    activeSession,
    lastSession,
    totalWorkSeconds,
    totalBreakSeconds,
    sharingGapCount
  };
}

// server/tracker/routes.ts
var ALLOWED_SCREENSHOT_EVENTS = /* @__PURE__ */ new Set([
  "start_work",
  "break_start",
  "resume_work",
  "stop_work"
]);
function getConfiguredAdminEmail() {
  return normalizeEmail(
    process.env.TRACKER_ADMIN_EMAIL?.trim() || TRACKER_CONSTANTS.DEFAULT_ADMIN_EMAIL
  );
}
function getEnvAdminCredentials() {
  const password = process.env.TRACKER_ADMIN_PASSWORD?.trim() || "";
  const email = getConfiguredAdminEmail();
  if (!password || !email) return null;
  return { email, password };
}
function getEnvAdminTotpSecret() {
  const raw = (process.env.TRACKER_ADMIN_TOTP_SECRET || "").trim().replace(/\s+/g, "").toUpperCase();
  if (raw.length >= 16 && /^[A-Z2-7]+$/.test(raw)) {
    return raw;
  }
  return null;
}
var revokedStatelessSessionIds = /* @__PURE__ */ new Set();
function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return null;
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length >= 20 ? token : null;
}
async function ensureEnvAdminUser(db, envAdmin, envTotpSecret, nowIso) {
  let adminUser = db.users.find((u) => u.role === "admin" && u.email === envAdmin.email);
  if (!adminUser) {
    const envPasswordHash = await hashPassword(envAdmin.password);
    adminUser = {
      id: `env-admin-${hashToken(envAdmin.email).slice(0, 16)}`,
      email: envAdmin.email,
      name: "Admin",
      department: "Administration",
      jobTitle: "System Administrator",
      role: "admin",
      passwordHash: envPasswordHash,
      active: true,
      consentAccepted: true,
      consentAcceptedAt: nowIso,
      consentVersion: db.settings.consentVersion,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: null,
      totpEnabled: Boolean(envTotpSecret),
      totpSecret: envTotpSecret || null,
      totpLastUsedStep: null,
      recoveryCodeHashes: []
    };
    db.users.push(adminUser);
  } else {
    adminUser.active = true;
    if (envTotpSecret && !adminUser.totpSecret) {
      adminUser.totpSecret = envTotpSecret;
      adminUser.totpEnabled = true;
    }
    adminUser.updatedAt = nowIso;
  }
  return adminUser;
}
function createAuthSession(db, userId, role, nowDate, email) {
  const sid = crypto3.randomUUID();
  const ttlHours = role === "admin" ? TRACKER_CONSTANTS.ADMIN_SESSION_TTL_HOURS : TRACKER_CONSTANTS.SESSION_TTL_HOURS;
  const ttlMs = ttlHours * 60 * 60 * 1e3;
  let rawToken;
  let expiresAt;
  if (STORAGE_MODE === "ephemeral" && hasPersistentSigningSecret()) {
    const signed = signStatelessToken(
      "session",
      { sid, uid: userId, role, email: email || "" },
      ttlMs
    );
    rawToken = signed.token;
    expiresAt = signed.expiresAt;
  } else {
    rawToken = generateOpaqueToken();
    expiresAt = new Date(nowDate.getTime() + ttlMs).toISOString();
  }
  db.authSessions.push({
    id: sid,
    tokenHash: hashToken(rawToken),
    userId,
    role,
    createdAt: nowDate.toISOString(),
    expiresAt,
    lastSeenAt: nowDate.toISOString()
  });
  return { token: rawToken, expiresAt };
}
async function requireAuth(req, res, next) {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    return res.status(401).json({ error: "Authentication required. Please sign in." });
  }
  const tokenHash = hashToken(rawToken);
  const db = getDb();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const session = db.authSessions.find((s) => s.tokenHash === tokenHash);
  if (session) {
    if (Date.parse(session.expiresAt) <= nowMs) {
      return res.status(401).json({ error: "Your session has expired. Please sign in again." });
    }
    const user = db.users.find((u) => u.id === session.userId);
    if (!user) {
      return res.status(401).json({ error: "Account not found." });
    }
    if (user.role === "employee" && !user.active) {
      return res.status(403).json({ error: "Your account has been deactivated by an administrator." });
    }
    req.trackerUser = user;
    req.trackerSessionId = session.id;
    session.lastSeenAt = nowIso;
    return next();
  }
  if (hasPersistentSigningSecret()) {
    const payload = verifyStatelessToken(rawToken, "session");
    if (payload && payload.sid && payload.uid && !revokedStatelessSessionIds.has(payload.sid)) {
      let user = db.users.find((u) => u.id === payload.uid);
      if (!user && payload.role === "admin") {
        const envAdmin = getEnvAdminCredentials();
        const envTotpSecret = getEnvAdminTotpSecret();
        if (envAdmin && normalizeEmail(payload.email) === envAdmin.email) {
          user = await mutateDb(
            (mutableDb) => ensureEnvAdminUser(mutableDb, envAdmin, envTotpSecret, nowIso)
          );
        }
      }
      if (user) {
        if (user.role === "employee" && !user.active) {
          return res.status(403).json({ error: "Your account has been deactivated by an administrator." });
        }
        req.trackerUser = user;
        req.trackerSessionId = payload.sid;
        return next();
      }
    }
  }
  return res.status(401).json({ error: "Your session has expired. Please sign in again." });
}
function requireRole(role) {
  return (req, res, next) => {
    if (!req.trackerUser) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (req.trackerUser.role !== role) {
      return res.status(403).json({ error: "Access denied for this role." });
    }
    next();
  };
}
function formatDurationHm(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor(safe % 3600 / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
function buildEmployeeDashboardPayload(db, user, nowDate = /* @__PURE__ */ new Date()) {
  const nowMs = nowDate.getTime();
  const todayPkt = getPktDateString(nowDate);
  const summary = getEmployeeSummaryForDate(db, user, todayPkt, nowMs);
  const anyActive = getActiveSessionForEmployee(db, user.id) || null;
  const displaySession = anyActive || summary.lastSession;
  let currentStatus = "not_working";
  if (anyActive) {
    currentStatus = anyActive.status === "working" ? "working" : "on_break";
  } else if (summary.lastSession && summary.lastSession.status === "stopped") {
    currentStatus = "stopped";
  }
  const todayEvents = db.activityEvents.filter(
    (e) => e.employeeId === user.id && (e.datePkt === todayPkt || anyActive && e.sessionId === anyActive.id)
  ).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 100);
  let currentSessionWorkSeconds = 0;
  let currentSessionBreakSeconds = 0;
  if (displaySession) {
    const sTotals = computeSessionTotals(
      displaySession,
      nowMs,
      db.settings.inactivityTimeoutMinutes
    );
    currentSessionWorkSeconds = sTotals.workSeconds;
    currentSessionBreakSeconds = sTotals.breakSeconds;
  }
  return {
    serverTime: nowDate.toISOString(),
    todayPkt,
    timezone: TRACKER_CONSTANTS.TIMEZONE,
    employee: sanitizeUser(user),
    currentStatus,
    activeSession: anyActive,
    currentSessionWorkSeconds,
    currentSessionBreakSeconds,
    todayWorkSeconds: summary.totalWorkSeconds,
    todayBreakSeconds: summary.totalBreakSeconds,
    todayActivityLog: todayEvents,
    settings: {
      screenshotRetentionDays: db.settings.screenshotRetentionDays,
      inactivityTimeoutMinutes: db.settings.inactivityTimeoutMinutes,
      consentVersion: db.settings.consentVersion
    }
  };
}
function createTrackerRouter(deps) {
  const router = deps?.Router ? deps.Router() : createMiniRouter();
  const allowedOrigins = /* @__PURE__ */ new Set([
    "https://www.spatiocoretech.com",
    "https://spatiocoretech.com"
  ]);
  const extraOrigins = (process.env.TRACKER_ALLOWED_ORIGINS || "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
  for (const origin of extraOrigins) {
    allowedOrigins.add(origin);
  }
  router.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Pragma", "no-cache");
    const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      res.setHeader("Access-Control-Allow-Origin", reqOrigin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      if (reqOrigin && allowedOrigins.has(reqOrigin)) {
        return res.status(204).end();
      }
      return res.status(403).end();
    }
    next();
  });
  const jsonFactory = deps?.json ?? createMiniJsonParser;
  const standardJson = jsonFactory({ limit: "64kb" });
  const screenshotJson = jsonFactory({ limit: "4mb" });
  router.get("/health", (_req, res) => {
    const db = getDb();
    res.json({
      ok: true,
      serverTime: (/* @__PURE__ */ new Date()).toISOString(),
      timezone: TRACKER_CONSTANTS.TIMEZONE,
      consentVersion: db.settings.consentVersion,
      storageMode: STORAGE_MODE,
      hasPersistentSecret: hasPersistentSigningSecret()
    });
  });
  router.get("/auth/admin/status", (_req, res) => {
    const envAdmin = getEnvAdminCredentials();
    const envTotpSecret = getEnvAdminTotpSecret();
    const configuredEmail = getConfiguredAdminEmail();
    const db = getDb();
    const dbAdmin = configuredEmail ? db.users.find((u) => u.role === "admin" && u.active && u.email === configuredEmail) : db.users.find((u) => u.role === "admin" && u.active);
    const activeEmail = configuredEmail || dbAdmin?.email || "";
    const hasPassword = Boolean(envAdmin) || Boolean(dbAdmin?.passwordHash);
    const hasTotp = Boolean(envAdmin && envTotpSecret) || Boolean(dbAdmin?.totpEnabled && dbAdmin?.totpSecret);
    res.json({
      envConfigured: Boolean(envAdmin),
      envTotpConfigured: Boolean(envTotpSecret),
      storageMode: STORAGE_MODE,
      hasPersistentSecret: hasPersistentSigningSecret(),
      adminEmail: activeEmail,
      emailLocked: Boolean(configuredEmail || dbAdmin?.email),
      setupRequired: !hasPassword,
      totpSetupRequired: hasPassword && !hasTotp,
      serverTime: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  router.post("/auth/admin/setup", standardJson, (_req, res) => {
    return res.status(400).json({
      error: "Admin setup requires setting a password and verifying Google or Microsoft Authenticator via /auth/admin/setup-init and /auth/admin/setup-confirm."
    });
  });
  router.post("/auth/admin/setup-init", standardJson, async (req, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit(`admin-setup:${ip}`, 12, 15 * 60 * 1e3)) {
      return res.status(429).json({ error: "Too many setup attempts. Please wait and try again." });
    }
    const configuredEmail = getConfiguredAdminEmail();
    const envAdmin = getEnvAdminCredentials();
    if (envAdmin) {
      return res.status(403).json({
        error: "Admin password is managed by server environment variables. Please sign in to pair your authenticator app."
      });
    }
    const providedEmail = normalizeEmail(req.body?.email || configuredEmail);
    if (!isValidEmail(providedEmail)) {
      return res.status(400).json({
        error: "Please enter a valid admin email address."
      });
    }
    if (configuredEmail && !timingSafeEqualString(providedEmail, configuredEmail)) {
      return res.status(400).json({
        error: `Admin setup is restricted exclusively to ${configuredEmail}.`
      });
    }
    const adminEmail = configuredEmail || providedEmail;
    const name = sanitizeText(req.body?.name, 80) || "Admin";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (name.length < 2) {
      return res.status(400).json({ error: "Please enter a valid admin name (at least 2 characters)." });
    }
    if (password.length < TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH || password.length > TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `Password must be between ${TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH} and ${TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH} characters.`
      });
    }
    const db = getDb();
    const existingAdmin = db.users.find((u) => u.role === "admin" && u.passwordHash && u.totpEnabled);
    if (existingAdmin) {
      return res.status(409).json({
        error: "Admin account is already set up with Authenticator 2FA. Please sign in instead."
      });
    }
    const passwordHash = await hashPassword(password);
    const totpSecret = generateTotpSecret();
    const signedSetup = signStatelessToken(
      "admin_setup",
      {
        email: adminEmail,
        name,
        passwordHash,
        totpSecret,
        mode: "initial"
      },
      TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS
    );
    return res.status(200).json({
      setupToken: signedSetup.token,
      adminEmail,
      totpSecret,
      totpSecretFormatted: formatTotpSecretForDisplay(totpSecret),
      otpauthUri: buildOtpAuthUri(adminEmail, totpSecret),
      issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
      expiresAt: signedSetup.expiresAt
    });
  });
  router.post("/auth/admin/setup-confirm", standardJson, async (req, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit(`admin-setup-confirm:${ip}`, 20, 15 * 60 * 1e3)) {
      return res.status(429).json({ error: "Too many verification attempts. Please wait and try again." });
    }
    const rawSetupToken = typeof req.body?.setupToken === "string" ? req.body.setupToken.trim() : "";
    const totpCode = req.body?.totpCode;
    if (!rawSetupToken) {
      return res.status(400).json({ error: "Setup session token is required. Please restart setup." });
    }
    const pending = verifyStatelessToken(rawSetupToken, "admin_setup");
    if (!pending) {
      return res.status(400).json({ error: "Setup session expired or invalid. Please restart first-time setup." });
    }
    if (pending.mode === "re_enroll") {
      return res.status(400).json({ error: "Invalid setup flow for this token." });
    }
    const totpCheck = verifyTotpCode(pending.totpSecret, totpCode, null, 1);
    if (!totpCheck.valid || totpCheck.matchedStep === null) {
      return res.status(401).json({
        error: "Invalid 6-digit authenticator code. Check the code in Google or Microsoft Authenticator and try again."
      });
    }
    const { plainCodes, hashedCodes } = generateRecoveryCodes();
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    const outcome = await mutateDb((db) => {
      let adminUser = db.users.find((u) => u.role === "admin" && u.email === pending.email);
      if (adminUser && adminUser.totpEnabled && adminUser.totpSecret) {
        return { conflict: true };
      }
      if (!adminUser) {
        adminUser = {
          id: crypto3.randomUUID(),
          email: pending.email,
          name: pending.name,
          department: "Administration",
          jobTitle: "System Administrator",
          role: "admin",
          passwordHash: pending.passwordHash,
          active: true,
          consentAccepted: true,
          consentAcceptedAt: nowIso,
          consentVersion: db.settings.consentVersion,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastLoginAt: nowIso,
          totpEnabled: true,
          totpSecret: pending.totpSecret,
          totpLastUsedStep: totpCheck.matchedStep,
          recoveryCodeHashes: hashedCodes
        };
        db.users.push(adminUser);
      } else {
        adminUser.name = pending.name || adminUser.name;
        adminUser.passwordHash = pending.passwordHash;
        adminUser.active = true;
        adminUser.totpEnabled = true;
        adminUser.totpSecret = pending.totpSecret;
        adminUser.totpLastUsedStep = totpCheck.matchedStep;
        adminUser.recoveryCodeHashes = hashedCodes;
        adminUser.updatedAt = nowIso;
        adminUser.lastLoginAt = nowIso;
      }
      db.settings.adminSetupCompleted = true;
      db.settings.updatedAt = nowIso;
      const session = createAuthSession(db, adminUser.id, "admin", now, adminUser.email);
      return {
        conflict: false,
        token: session.token,
        expiresAt: session.expiresAt,
        user: sanitizeUser(adminUser),
        recoveryCodes: plainCodes,
        serverTime: nowIso
      };
    });
    if (outcome.conflict) {
      return res.status(409).json({
        error: "Admin Authenticator 2FA has already been activated. Please sign in normally."
      });
    }
    return res.status(201).json(outcome);
  });
  router.post("/auth/admin/login", standardJson, async (req, res) => {
    const configuredEmail = getConfiguredAdminEmail();
    const email = normalizeEmail(req.body?.email || configuredEmail);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const rateKey = `admin-login:${getClientIp(req)}:${email}`;
    if (!checkRateLimit(rateKey, 12, 15 * 60 * 1e3)) {
      return res.status(429).json({ error: "Too many login attempts. Please wait 15 minutes." });
    }
    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: "Valid email and password are required." });
    }
    if (configuredEmail && !timingSafeEqualString(email, configuredEmail)) {
      return res.status(401).json({
        error: `Invalid admin credentials. Authorized admin email is ${configuredEmail}.`
      });
    }
    const envAdmin = getEnvAdminCredentials();
    const envTotpSecret = getEnvAdminTotpSecret();
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    let verifiedAdmin = null;
    if (envAdmin) {
      const passMatch = timingSafeEqualString(password, envAdmin.password);
      if (!passMatch) {
        return res.status(401).json({ error: "Invalid admin email or password." });
      }
      verifiedAdmin = await mutateDb(
        (db) => ensureEnvAdminUser(db, envAdmin, envTotpSecret, nowIso)
      );
    } else {
      const db = getDb();
      const candidate = db.users.find((u) => u.role === "admin" && u.email === email && u.active);
      if (!candidate) {
        return res.status(401).json({ error: "Invalid admin email or password." });
      }
      const ok = await verifyPassword(password, candidate.passwordHash);
      if (!ok) {
        return res.status(401).json({ error: "Invalid admin email or password." });
      }
      verifiedAdmin = candidate;
    }
    clearRateLimit(rateKey);
    if (!verifiedAdmin.totpEnabled || !verifiedAdmin.totpSecret) {
      const totpSecret = generateTotpSecret();
      const signedSetup = signStatelessToken(
        "admin_setup",
        {
          email: verifiedAdmin.email,
          name: verifiedAdmin.name,
          passwordHash: verifiedAdmin.passwordHash,
          totpSecret,
          mode: "totp_only_env",
          targetAdminId: verifiedAdmin.id
        },
        TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS
      );
      return res.json({
        requiresTotpEnrollment: true,
        setupToken: signedSetup.token,
        adminEmail: verifiedAdmin.email,
        totpSecret,
        totpSecretFormatted: formatTotpSecretForDisplay(totpSecret),
        otpauthUri: buildOtpAuthUri(verifiedAdmin.email, totpSecret),
        issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
        expiresAt: signedSetup.expiresAt
      });
    }
    const signedChallenge = signStatelessToken(
      "admin_2fa",
      {
        userId: verifiedAdmin.id,
        email: verifiedAdmin.email,
        sealedTotp: sealSecretValue(verifiedAdmin.totpSecret)
      },
      TRACKER_CONSTANTS.TOTP_CHALLENGE_TTL_MS
    );
    return res.json({
      requiresTwoFactor: true,
      challengeToken: signedChallenge.token,
      adminEmail: verifiedAdmin.email,
      expiresAt: signedChallenge.expiresAt
    });
  });
  router.post("/auth/admin/verify-2fa", standardJson, async (req, res) => {
    const ip = getClientIp(req);
    const rateKey = `admin-2fa:${ip}`;
    if (!checkRateLimit(rateKey, 10, 15 * 60 * 1e3)) {
      return res.status(429).json({ error: "Too many authenticator attempts. Please wait 15 minutes." });
    }
    const rawChallengeToken = typeof req.body?.challengeToken === "string" ? req.body.challengeToken.trim() : "";
    const rawCode = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const isRecoveryCode = Boolean(req.body?.isRecoveryCode);
    if (!rawChallengeToken || !rawCode) {
      return res.status(400).json({ error: "Challenge token and verification code are required." });
    }
    const challenge = verifyStatelessToken(rawChallengeToken, "admin_2fa");
    if (!challenge) {
      return res.status(401).json({
        error: "Verification challenge expired or invalid. Please sign in with your password again."
      });
    }
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    const envAdmin = getEnvAdminCredentials();
    const envTotpSecret = getEnvAdminTotpSecret();
    const outcome = await mutateDb(async (db) => {
      let adminUser = db.users.find(
        (u) => u.id === challenge.userId && u.role === "admin" && u.active
      );
      if ((!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) && envAdmin && normalizeEmail(challenge.email) === envAdmin.email) {
        const recoveredTotp = envTotpSecret || unsealSecretValue(challenge.sealedTotp);
        if (recoveredTotp) {
          adminUser = await ensureEnvAdminUser(db, envAdmin, recoveredTotp, nowIso);
        }
      }
      if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
        return {
          error: "Admin authenticator configuration not found on this server instance. Please sign in again.",
          status: 401
        };
      }
      if (isRecoveryCode) {
        const candidateHash = hashRecoveryCode(rawCode);
        const hashes = Array.isArray(adminUser.recoveryCodeHashes) ? adminUser.recoveryCodeHashes : [];
        const matchIdx = hashes.findIndex((h) => timingSafeEqualString(h, candidateHash));
        if (matchIdx === -1) {
          return { error: "Invalid or already used recovery code.", status: 401 };
        }
        hashes.splice(matchIdx, 1);
        adminUser.recoveryCodeHashes = hashes;
      } else {
        const check = verifyTotpCode(
          adminUser.totpSecret,
          rawCode,
          adminUser.totpLastUsedStep ?? null,
          1
        );
        if (!check.valid || check.matchedStep === null) {
          return {
            error: "Invalid or expired 6-digit code. Wait for the next code in Google or Microsoft Authenticator.",
            status: 401
          };
        }
        adminUser.totpLastUsedStep = check.matchedStep;
      }
      adminUser.lastLoginAt = nowIso;
      adminUser.updatedAt = nowIso;
      const session = createAuthSession(db, adminUser.id, "admin", now, adminUser.email);
      return {
        status: 200,
        token: session.token,
        expiresAt: session.expiresAt,
        user: sanitizeUser(adminUser),
        serverTime: nowIso
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    clearRateLimit(rateKey);
    return res.json(outcome);
  });
  router.post("/auth/employee/login", standardJson, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const rateKey = `emp-login:${getClientIp(req)}:${email}`;
    if (!checkRateLimit(rateKey, 15, 15 * 60 * 1e3)) {
      return res.status(429).json({ error: "Too many login attempts. Please wait 15 minutes." });
    }
    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: "Valid email and password are required." });
    }
    const db = getDb();
    const employee = db.users.find((u) => u.role === "employee" && u.email === email);
    if (!employee) {
      return res.status(401).json({ error: "Invalid employee email or password." });
    }
    if (!employee.active) {
      return res.status(403).json({
        error: "This employee account has been deactivated. Contact your administrator."
      });
    }
    const ok = await verifyPassword(password, employee.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: "Invalid employee email or password." });
    }
    const now = /* @__PURE__ */ new Date();
    const result = await mutateDb((mutableDb) => {
      sweepStaleSessionsInPlace(mutableDb, now);
      const target = mutableDb.users.find((u) => u.id === employee.id);
      target.lastLoginAt = now.toISOString();
      const session = createAuthSession(mutableDb, target.id, "employee", now, target.email);
      return {
        token: session.token,
        expiresAt: session.expiresAt,
        dashboard: buildEmployeeDashboardPayload(mutableDb, target, now)
      };
    });
    clearRateLimit(rateKey);
    return res.json(result);
  });
  router.post("/auth/logout", standardJson, async (req, res) => {
    const rawToken = extractBearerToken(req);
    if (rawToken) {
      const tokenHash = hashToken(rawToken);
      const stateless = hasPersistentSigningSecret() ? verifyStatelessToken(rawToken, "session") : null;
      if (stateless?.sid) {
        revokedStatelessSessionIds.add(stateless.sid);
        if (revokedStatelessSessionIds.size > 5e3) {
          revokedStatelessSessionIds.clear();
        }
      }
      await mutateDb((db) => {
        db.authSessions = db.authSessions.filter((s) => s.tokenHash !== tokenHash);
      });
    }
    return res.json({ ok: true });
  });
  router.get("/employee/me", requireAuth, requireRole("employee"), async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      return buildEmployeeDashboardPayload(db, user, now);
    });
    return res.json(payload);
  });
  router.post("/employee/consent", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    if (req.body?.accepted !== true) {
      return res.status(400).json({ error: "Explicit consent confirmation is required." });
    }
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    const payload = await mutateDb((db) => {
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      user.consentAccepted = true;
      user.consentAcceptedAt = nowIso;
      user.consentVersion = db.settings.consentVersion;
      user.updatedAt = nowIso;
      db.activityEvents.push({
        id: crypto3.randomUUID(),
        sessionId: "consent",
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: "consent_accepted",
        timestamp: nowIso,
        note: `Accepted screenshot & privacy notice (${db.settings.consentVersion}).`,
        screenshotId: null,
        gapSeconds: null
      });
      return buildEmployeeDashboardPayload(db, user, now);
    });
    return res.json(payload);
  });
  router.post("/employee/work/start", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    const todayPkt = getPktDateString(now);
    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      if (!user.consentAccepted || user.consentVersion !== db.settings.consentVersion) {
        return { error: "Please review and accept the screenshot privacy notice before starting work.", status: 403 };
      }
      if (req.body?.displaySurface !== "monitor") {
        return {
          error: "Entire screen sharing is required before starting work. Single tab or window shares are not allowed.",
          status: 400
        };
      }
      const active = getActiveSessionForEmployee(db, user.id);
      if (active) {
        return {
          error: "You already have an active work session. Please resume or stop it first.",
          status: 409
        };
      }
      const session = {
        id: crypto3.randomUUID(),
        employeeId: user.id,
        datePkt: todayPkt,
        status: "working",
        startedAt: nowIso,
        stoppedAt: null,
        lastHeartbeatAt: nowIso,
        currentSegmentStartAt: nowIso,
        totalWorkSeconds: 0,
        totalBreakSeconds: 0,
        stopReason: null,
        sharingActive: true,
        sharingGapStartedAt: null,
        sharingGapCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      db.workSessions.push(session);
      const event = {
        id: crypto3.randomUUID(),
        sessionId: session.id,
        employeeId: user.id,
        datePkt: todayPkt,
        type: "start_work",
        timestamp: nowIso,
        note: "Started work with full-screen sharing active.",
        screenshotId: null,
        gapSeconds: null
      };
      db.activityEvents.push(event);
      return {
        status: 201,
        event,
        session,
        dashboard: buildEmployeeDashboardPayload(db, user, now)
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.status(201).json(outcome);
  });
  router.post("/employee/work/break", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      const active = getActiveSessionForEmployee(db, user.id);
      if (!active || active.status !== "working") {
        return { error: "You can only take a break while actively working.", status: 409 };
      }
      if (active.currentSegmentStartAt) {
        const segStart = Date.parse(active.currentSegmentStartAt);
        if (!Number.isNaN(segStart) && nowMs > segStart) {
          active.totalWorkSeconds += Math.floor((nowMs - segStart) / 1e3);
        }
      }
      active.status = "on_break";
      active.currentSegmentStartAt = nowIso;
      active.lastHeartbeatAt = nowIso;
      active.updatedAt = nowIso;
      const event = {
        id: crypto3.randomUUID(),
        sessionId: active.id,
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: "break_start",
        timestamp: nowIso,
        note: "Started break (no screenshots captured during break).",
        screenshotId: null,
        gapSeconds: null
      };
      db.activityEvents.push(event);
      return {
        status: 200,
        event,
        session: active,
        dashboard: buildEmployeeDashboardPayload(db, user, now)
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.post("/employee/work/resume", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      const active = getActiveSessionForEmployee(db, user.id);
      if (!active || active.status !== "on_break") {
        return { error: "You can only resume work while currently on a break.", status: 409 };
      }
      if (active.currentSegmentStartAt) {
        const segStart = Date.parse(active.currentSegmentStartAt);
        if (!Number.isNaN(segStart) && nowMs > segStart) {
          active.totalBreakSeconds += Math.floor((nowMs - segStart) / 1e3);
        }
      }
      const sharingActive = req.body?.sharingActive === true;
      active.status = "working";
      active.currentSegmentStartAt = nowIso;
      active.lastHeartbeatAt = nowIso;
      active.sharingActive = sharingActive;
      active.updatedAt = nowIso;
      const event = {
        id: crypto3.randomUUID(),
        sessionId: active.id,
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: "resume_work",
        timestamp: nowIso,
        note: sharingActive ? "Resumed work with full-screen sharing active." : "Resumed work (screen sharing pending re-share).",
        screenshotId: null,
        gapSeconds: null
      };
      db.activityEvents.push(event);
      if (!sharingActive && !active.sharingGapStartedAt) {
        active.sharingGapStartedAt = nowIso;
        active.sharingGapCount += 1;
        db.activityEvents.push({
          id: crypto3.randomUUID(),
          sessionId: active.id,
          employeeId: user.id,
          datePkt: getPktDateString(now),
          type: "sharing_gap_start",
          timestamp: nowIso,
          note: "Screen sharing not active on resume.",
          screenshotId: null,
          gapSeconds: null
        });
      }
      return {
        status: 200,
        event,
        session: active,
        dashboard: buildEmployeeDashboardPayload(db, user, now)
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.post("/employee/work/stop", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const outcome = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      const active = getActiveSessionForEmployee(db, user.id);
      if (!active) {
        return { error: "There is no active work session to stop.", status: 409 };
      }
      if (active.currentSegmentStartAt) {
        const segStart = Date.parse(active.currentSegmentStartAt);
        if (!Number.isNaN(segStart) && nowMs > segStart) {
          const delta = Math.floor((nowMs - segStart) / 1e3);
          if (active.status === "working") active.totalWorkSeconds += delta;
          else if (active.status === "on_break") active.totalBreakSeconds += delta;
        }
      }
      if (active.sharingGapStartedAt) {
        const gapStart = Date.parse(active.sharingGapStartedAt);
        const gapSec = !Number.isNaN(gapStart) ? Math.max(0, Math.floor((nowMs - gapStart) / 1e3)) : 0;
        db.activityEvents.push({
          id: crypto3.randomUUID(),
          sessionId: active.id,
          employeeId: user.id,
          datePkt: getPktDateString(now),
          type: "sharing_gap_end",
          timestamp: nowIso,
          note: `Sharing gap ended when work stopped (${gapSec}s).`,
          screenshotId: null,
          gapSeconds: gapSec
        });
        active.sharingGapStartedAt = null;
      }
      active.status = "stopped";
      active.stoppedAt = nowIso;
      active.currentSegmentStartAt = null;
      active.lastHeartbeatAt = nowIso;
      active.sharingActive = false;
      active.stopReason = "manual";
      active.updatedAt = nowIso;
      const event = {
        id: crypto3.randomUUID(),
        sessionId: active.id,
        employeeId: user.id,
        datePkt: getPktDateString(now),
        type: "stop_work",
        timestamp: nowIso,
        note: "Stopped work and ended screen sharing.",
        screenshotId: null,
        gapSeconds: null
      };
      db.activityEvents.push(event);
      return {
        status: 200,
        event,
        session: active,
        dashboard: buildEmployeeDashboardPayload(db, user, now)
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.post("/employee/heartbeat", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    const sharingActive = Boolean(req.body?.sharingActive);
    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      const active = getActiveSessionForEmployee(db, user.id);
      if (active) {
        active.lastHeartbeatAt = nowIso;
        active.sharingActive = sharingActive;
        active.updatedAt = nowIso;
      }
      return {
        ok: true,
        serverTime: nowIso,
        autoStopped: !active && Boolean(req.body?.expectedSessionId),
        dashboard: buildEmployeeDashboardPayload(db, user, now)
      };
    });
    return res.json(payload);
  });
  router.post("/employee/sharing-gap", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const action = req.body?.action;
    const reason = sanitizeText(req.body?.reason, 200);
    if (action !== "start" && action !== "end") {
      return res.status(400).json({ error: "Invalid sharing gap action." });
    }
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const user = db.users.find((u) => u.id === req.trackerUser.id);
      const active = getActiveSessionForEmployee(db, user.id);
      if (!active) {
        return { ok: false, dashboard: buildEmployeeDashboardPayload(db, user, now) };
      }
      if (action === "start") {
        active.sharingActive = false;
        active.lastHeartbeatAt = nowIso;
        active.updatedAt = nowIso;
        if (!active.sharingGapStartedAt) {
          active.sharingGapStartedAt = nowIso;
          active.sharingGapCount += 1;
          db.activityEvents.push({
            id: crypto3.randomUUID(),
            sessionId: active.id,
            employeeId: user.id,
            datePkt: getPktDateString(now),
            type: "sharing_gap_start",
            timestamp: nowIso,
            note: reason || "Screen sharing was cancelled or ended unexpectedly.",
            screenshotId: null,
            gapSeconds: null
          });
        }
      } else {
        active.sharingActive = true;
        active.lastHeartbeatAt = nowIso;
        active.updatedAt = nowIso;
        if (active.sharingGapStartedAt) {
          const gapStartMs = Date.parse(active.sharingGapStartedAt);
          const gapSeconds = !Number.isNaN(gapStartMs) ? Math.max(0, Math.floor((nowMs - gapStartMs) / 1e3)) : 0;
          active.sharingGapStartedAt = null;
          db.activityEvents.push({
            id: crypto3.randomUUID(),
            sessionId: active.id,
            employeeId: user.id,
            datePkt: getPktDateString(now),
            type: "sharing_gap_end",
            timestamp: nowIso,
            note: reason || `Full-screen sharing restored after ${gapSeconds}s gap.`,
            screenshotId: null,
            gapSeconds
          });
        }
      }
      return { ok: true, dashboard: buildEmployeeDashboardPayload(db, user, now) };
    });
    return res.json(payload);
  });
  router.post("/employee/disconnect", requireAuth, requireRole("employee"), standardJson, async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    await mutateDb((db) => {
      const active = getActiveSessionForEmployee(db, req.trackerUser.id);
      if (active) {
        active.lastHeartbeatAt = nowIso;
        active.sharingActive = false;
        active.updatedAt = nowIso;
        if (!active.sharingGapStartedAt && active.status === "working") {
          active.sharingGapStartedAt = nowIso;
          active.sharingGapCount += 1;
        }
        db.activityEvents.push({
          id: crypto3.randomUUID(),
          sessionId: active.id,
          employeeId: req.trackerUser.id,
          datePkt: getPktDateString(now),
          type: "browser_disconnect",
          timestamp: nowIso,
          note: "Browser tab closed or page refreshed while shift was active.",
          screenshotId: null,
          gapSeconds: null
        });
      }
    });
    return res.json({ ok: true });
  });
  router.post("/employee/screenshots", requireAuth, requireRole("employee"), screenshotJson, async (req, res) => {
    const { sessionId, eventId, eventType, imageBase64, width, height } = req.body || {};
    if (!isValidId(sessionId)) {
      return res.status(400).json({ error: "Valid sessionId is required." });
    }
    if (typeof eventType !== "string" || !ALLOWED_SCREENSHOT_EVENTS.has(eventType)) {
      return res.status(400).json({
        error: "Screenshots are only allowed for start_work, break_start, resume_work, or stop_work."
      });
    }
    if (typeof imageBase64 !== "string" || imageBase64.length < 32) {
      return res.status(400).json({ error: "Invalid screenshot image payload." });
    }
    const rawBase64 = imageBase64.replace(/^data:image\/(webp|jpeg|jpg);base64,/, "");
    let imgBuffer;
    try {
      imgBuffer = Buffer.from(rawBase64, "base64");
    } catch {
      return res.status(400).json({ error: "Could not decode screenshot image." });
    }
    if (imgBuffer.length === 0 || imgBuffer.length > TRACKER_CONSTANTS.MAX_SCREENSHOT_BYTES) {
      return res.status(413).json({ error: "Compressed screenshot exceeds the 2.5 MB limit." });
    }
    const detectedMime = detectImageMimeFromBytes(imgBuffer);
    if (!detectedMime) {
      return res.status(400).json({ error: "Only valid WebP or JPEG screenshots are accepted." });
    }
    const safeWidth = Number.isFinite(Number(width)) ? Math.max(0, Math.min(8e3, Math.floor(Number(width)))) : 0;
    const safeHeight = Number.isFinite(Number(height)) ? Math.max(0, Math.min(8e3, Math.floor(Number(height)))) : 0;
    const now = /* @__PURE__ */ new Date();
    const nowIso = now.toISOString();
    const outcome = await mutateDb((db) => {
      const session = db.workSessions.find(
        (s) => s.id === sessionId && s.employeeId === req.trackerUser.id
      );
      if (!session) {
        return { error: "Session not found for this employee.", status: 404 };
      }
      let matchedEvent;
      if (isValidId(eventId)) {
        matchedEvent = db.activityEvents.find(
          (e) => e.id === eventId && e.sessionId === session.id && e.employeeId === req.trackerUser.id && e.type === eventType
        );
        if (!matchedEvent) {
          return { error: "Matching activity event not found for screenshot.", status: 404 };
        }
        if (matchedEvent.screenshotId) {
          return {
            status: 200,
            screenshotId: matchedEvent.screenshotId,
            duplicate: true
          };
        }
      }
      const id = crypto3.randomUUID();
      const ext = detectedMime === "image/webp" ? "webp" : "jpg";
      const storageKey = `${id}.${ext}`;
      writePrivateScreenshotFile(storageKey, imgBuffer);
      const expiresAt = new Date(
        now.getTime() + db.settings.screenshotRetentionDays * 24 * 60 * 60 * 1e3
      ).toISOString();
      const record = {
        id,
        employeeId: req.trackerUser.id,
        sessionId: session.id,
        eventId: matchedEvent ? matchedEvent.id : null,
        eventType,
        datePkt: matchedEvent ? matchedEvent.datePkt : getPktDateString(now),
        capturedAt: nowIso,
        storageKey,
        mimeType: detectedMime,
        sizeBytes: imgBuffer.length,
        width: safeWidth,
        height: safeHeight,
        expiresAt,
        deleted: false,
        deletedAt: null
      };
      db.screenshots.push(record);
      if (matchedEvent) {
        matchedEvent.screenshotId = id;
      }
      return { status: 201, screenshotId: id, duplicate: false };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.status(outcome.status).json(outcome);
  });
  router.get("/admin/overview", requireAuth, requireRole("admin"), async (_req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const todayPkt = getPktDateString(now);
    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      purgeExpiredScreenshotsInPlace(db, now);
      const employees = db.users.filter((u) => u.role === "employee").sort((a, b) => a.name.localeCompare(b.name));
      let workingCount = 0;
      let onBreakCount = 0;
      let offlineCount = 0;
      const employeeStatuses = employees.map((emp) => {
        const summary = getEmployeeSummaryForDate(db, emp, todayPkt, nowMs);
        const anyActive = getActiveSessionForEmployee(db, emp.id) || null;
        let liveStatus = "offline";
        if (anyActive && emp.active) {
          if (anyActive.status === "working") {
            liveStatus = "working";
            workingCount++;
          } else if (anyActive.status === "on_break") {
            liveStatus = "on_break";
            onBreakCount++;
          }
        } else {
          offlineCount++;
        }
        const todayScreenshotsCount = db.screenshots.filter(
          (s) => s.employeeId === emp.id && s.datePkt === todayPkt && !s.deleted
        ).length;
        return {
          employee: sanitizeUser(emp),
          liveStatus,
          todayWorkSeconds: summary.totalWorkSeconds,
          todayBreakSeconds: summary.totalBreakSeconds,
          sharingActive: anyActive ? anyActive.sharingActive : false,
          sharingGapCount: summary.sharingGapCount,
          lastHeartbeatAt: anyActive ? anyActive.lastHeartbeatAt : summary.lastSession?.lastHeartbeatAt || null,
          activeStartedAt: anyActive?.startedAt || null,
          lastStoppedAt: !anyActive ? summary.lastSession?.stoppedAt || null : null,
          todayScreenshotsCount
        };
      });
      const activeScreenshotsStored = db.screenshots.filter((s) => !s.deleted).length;
      const totalStorageBytes = db.screenshots.filter((s) => !s.deleted).reduce((sum, s) => sum + s.sizeBytes, 0);
      return {
        serverTime: now.toISOString(),
        todayPkt,
        timezone: TRACKER_CONSTANTS.TIMEZONE,
        kpis: {
          totalEmployees: employees.length,
          activeAccounts: employees.filter((e) => e.active).length,
          working: workingCount,
          onBreak: onBreakCount,
          offline: offlineCount,
          activeScreenshotsStored,
          totalStorageBytes
        },
        employees: employeeStatuses,
        settings: db.settings
      };
    });
    return res.json(payload);
  });
  router.get("/admin/employees", requireAuth, requireRole("admin"), (_req, res) => {
    const db = getDb();
    const list = db.users.filter((u) => u.role === "employee").sort((a, b) => a.name.localeCompare(b.name)).map(sanitizeUser);
    return res.json({ employees: list });
  });
  router.post("/admin/employees", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const name = sanitizeText(req.body?.name, 80);
    const email = normalizeEmail(req.body?.email);
    const department = sanitizeText(req.body?.department, 80) || "Operations";
    const jobTitle = sanitizeText(req.body?.jobTitle, 80) || "Team Member";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (name.length < 2) {
      return res.status(400).json({ error: "Employee name must be at least 2 characters." });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "Please provide a valid email address." });
    }
    if (password.length < TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH || password.length > TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `Password must be between ${TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH} and ${TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH} characters.`
      });
    }
    const passwordHash = await hashPassword(password);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const outcome = await mutateDb((db) => {
      if (db.users.some((u) => u.email === email)) {
        return { error: "An account with this email already exists.", status: 409 };
      }
      const employee = {
        id: crypto3.randomUUID(),
        email,
        name,
        department,
        jobTitle,
        role: "employee",
        passwordHash,
        active: true,
        consentAccepted: false,
        consentAcceptedAt: null,
        consentVersion: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastLoginAt: null
      };
      db.users.push(employee);
      return { status: 201, employee: sanitizeUser(employee) };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.status(201).json(outcome);
  });
  router.patch("/admin/employees/:id", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: "Invalid employee ID." });
    }
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const outcome = await mutateDb((db) => {
      const emp = db.users.find((u) => u.id === id && u.role === "employee");
      if (!emp) {
        return { error: "Employee not found.", status: 404 };
      }
      if (typeof req.body?.name === "string") {
        const cleanName = sanitizeText(req.body.name, 80);
        if (cleanName.length < 2) {
          return { error: "Employee name must be at least 2 characters.", status: 400 };
        }
        emp.name = cleanName;
      }
      if (typeof req.body?.email === "string") {
        const cleanEmail = normalizeEmail(req.body.email);
        if (!isValidEmail(cleanEmail)) {
          return { error: "Invalid email address.", status: 400 };
        }
        if (db.users.some((u) => u.id !== emp.id && u.email === cleanEmail)) {
          return { error: "Another account already uses this email.", status: 409 };
        }
        emp.email = cleanEmail;
      }
      if (typeof req.body?.department === "string") {
        emp.department = sanitizeText(req.body.department, 80) || "Operations";
      }
      if (typeof req.body?.jobTitle === "string") {
        emp.jobTitle = sanitizeText(req.body.jobTitle, 80) || "Team Member";
      }
      if (typeof req.body?.active === "boolean") {
        const wasActive = emp.active;
        emp.active = req.body.active;
        if (wasActive && !emp.active) {
          db.authSessions = db.authSessions.filter((s) => s.userId !== emp.id);
          const activeSession = getActiveSessionForEmployee(db, emp.id);
          if (activeSession) {
            if (activeSession.currentSegmentStartAt) {
              const segStart = Date.parse(activeSession.currentSegmentStartAt);
              if (!Number.isNaN(segStart) && nowMs > segStart) {
                const delta = Math.floor((nowMs - segStart) / 1e3);
                if (activeSession.status === "working") activeSession.totalWorkSeconds += delta;
                else if (activeSession.status === "on_break") activeSession.totalBreakSeconds += delta;
              }
            }
            activeSession.status = "stopped";
            activeSession.stoppedAt = nowIso;
            activeSession.currentSegmentStartAt = null;
            activeSession.sharingActive = false;
            activeSession.stopReason = "admin_deactivated";
            activeSession.updatedAt = nowIso;
            db.activityEvents.push({
              id: crypto3.randomUUID(),
              sessionId: activeSession.id,
              employeeId: emp.id,
              datePkt: getPktDateString(now),
              type: "stop_work",
              timestamp: nowIso,
              note: "Session stopped because administrator deactivated this account.",
              screenshotId: null,
              gapSeconds: null
            });
          }
        }
      }
      emp.updatedAt = nowIso;
      return { status: 200, employee: sanitizeUser(emp) };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.post("/admin/employees/:id/reset-password", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: "Invalid employee ID." });
    }
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    if (newPassword.length < TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH || newPassword.length > TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New password must be between ${TRACKER_CONSTANTS.MIN_PASSWORD_LENGTH} and ${TRACKER_CONSTANTS.MAX_PASSWORD_LENGTH} characters.`
      });
    }
    const passwordHash = await hashPassword(newPassword);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const outcome = await mutateDb((db) => {
      const emp = db.users.find((u) => u.id === id && u.role === "employee");
      if (!emp) {
        return { error: "Employee not found.", status: 404 };
      }
      emp.passwordHash = passwordHash;
      emp.updatedAt = nowIso;
      db.authSessions = db.authSessions.filter((s) => s.userId !== emp.id);
      return { status: 200, ok: true };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.get("/admin/reports", requireAuth, requireRole("admin"), async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const todayPkt = getPktDateString(now);
    const employeeIdFilter = typeof req.query.employeeId === "string" ? req.query.employeeId.trim() : "";
    const dateFilter = isValidDatePkt(req.query.date) ? req.query.date : "";
    const startDate = isValidDatePkt(req.query.startDate) ? req.query.startDate : dateFilter || todayPkt;
    const endDate = isValidDatePkt(req.query.endDate) ? req.query.endDate : dateFilter || todayPkt;
    const payload = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const userMap = new Map(db.users.map((u) => [u.id, sanitizeUser(u)]));
      const sessions = db.workSessions.filter((s) => {
        if (employeeIdFilter && employeeIdFilter !== "all" && s.employeeId !== employeeIdFilter) return false;
        if (s.datePkt < startDate || s.datePkt > endDate) return false;
        return true;
      }).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).map((s) => {
        const totals = computeSessionTotals(s, nowMs, db.settings.inactivityTimeoutMinutes);
        const events = db.activityEvents.filter((e) => e.sessionId === s.id).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
        const screenshots = db.screenshots.filter((sh) => sh.sessionId === s.id).sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt)).map((sh) => ({
          id: sh.id,
          employeeId: sh.employeeId,
          sessionId: sh.sessionId,
          eventId: sh.eventId,
          eventType: sh.eventType,
          datePkt: sh.datePkt,
          capturedAt: sh.capturedAt,
          mimeType: sh.mimeType,
          sizeBytes: sh.sizeBytes,
          width: sh.width,
          height: sh.height,
          expiresAt: sh.expiresAt,
          deleted: sh.deleted,
          deletedAt: sh.deletedAt
        }));
        return {
          ...s,
          employeeName: userMap.get(s.employeeId)?.name || "Unknown",
          employeeEmail: userMap.get(s.employeeId)?.email || "",
          department: userMap.get(s.employeeId)?.department || "",
          computedWorkSeconds: totals.workSeconds,
          computedBreakSeconds: totals.breakSeconds,
          events,
          screenshots
        };
      });
      const totalWorkSeconds = sessions.reduce((acc, s) => acc + s.computedWorkSeconds, 0);
      const totalBreakSeconds = sessions.reduce((acc, s) => acc + s.computedBreakSeconds, 0);
      return {
        serverTime: now.toISOString(),
        timezone: TRACKER_CONSTANTS.TIMEZONE,
        startDate,
        endDate,
        totalWorkSeconds,
        totalBreakSeconds,
        sessions
      };
    });
    return res.json(payload);
  });
  router.get("/admin/reports/csv", requireAuth, requireRole("admin"), async (req, res) => {
    const now = /* @__PURE__ */ new Date();
    const nowMs = now.getTime();
    const todayPkt = getPktDateString(now);
    const employeeIdFilter = typeof req.query.employeeId === "string" ? req.query.employeeId.trim() : "";
    const dateFilter = isValidDatePkt(req.query.date) ? req.query.date : "";
    const startDate = isValidDatePkt(req.query.startDate) ? req.query.startDate : dateFilter || todayPkt;
    const endDate = isValidDatePkt(req.query.endDate) ? req.query.endDate : dateFilter || todayPkt;
    const csv = await mutateDb((db) => {
      sweepStaleSessionsInPlace(db, now);
      const userMap = new Map(db.users.map((u) => [u.id, u]));
      const sessions = db.workSessions.filter((s) => {
        if (employeeIdFilter && employeeIdFilter !== "all" && s.employeeId !== employeeIdFilter) return false;
        if (s.datePkt < startDate || s.datePkt > endDate) return false;
        return true;
      }).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
      const headers = [
        "Date (PKT)",
        "Employee Name",
        "Email",
        "Department",
        "Status",
        "Start Time (PKT)",
        "Stop Time (PKT)",
        "Total Work (HH:MM:SS)",
        "Total Work (Hours)",
        "Total Break (HH:MM:SS)",
        "Total Break (Hours)",
        "Sharing Gaps",
        "Stop Reason",
        "Screenshots Captured"
      ];
      const rows = sessions.map((s) => {
        const user = userMap.get(s.employeeId);
        const totals = computeSessionTotals(s, nowMs, db.settings.inactivityTimeoutMinutes);
        const shotCount = db.screenshots.filter((sh) => sh.sessionId === s.id).length;
        return [
          s.datePkt,
          user?.name || "Unknown",
          user?.email || "",
          user?.department || "",
          s.status,
          formatPktTime(s.startedAt),
          formatPktTime(s.stoppedAt),
          formatDurationHm(totals.workSeconds),
          (totals.workSeconds / 3600).toFixed(2),
          formatDurationHm(totals.breakSeconds),
          (totals.breakSeconds / 3600).toFixed(2),
          s.sharingGapCount || 0,
          s.stopReason || "active",
          shotCount
        ].map(escapeCsvCell).join(",");
      });
      return [headers.map(escapeCsvCell).join(","), ...rows].join("\r\n");
    });
    const filename = `spatiocore-attendance-${startDate}_to_${endDate}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.send(csv);
  });
  router.get("/admin/screenshots/:id/image", requireAuth, requireRole("admin"), (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: "Invalid screenshot ID." });
    }
    const db = getDb();
    const record = db.screenshots.find((s) => s.id === id);
    if (!record || record.deleted) {
      return res.status(404).json({ error: "Screenshot not found or has been auto-deleted." });
    }
    const filePath = resolvePrivateScreenshotPath(record.storageKey);
    if (!filePath || !fs3.existsSync(filePath)) {
      return res.status(404).json({ error: "Screenshot file is no longer available in storage." });
    }
    res.setHeader("Content-Type", record.mimeType);
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.sendFile(filePath);
  });
  router.delete("/admin/screenshots/:id", requireAuth, requireRole("admin"), async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      return res.status(400).json({ error: "Invalid screenshot ID." });
    }
    const ok = await mutateDb((db) => {
      const record = db.screenshots.find((s) => s.id === id);
      if (!record) return false;
      deletePrivateScreenshotFile(record.storageKey);
      record.deleted = true;
      record.deletedAt = (/* @__PURE__ */ new Date()).toISOString();
      return true;
    });
    if (!ok) {
      return res.status(404).json({ error: "Screenshot not found." });
    }
    return res.json({ ok: true });
  });
  router.get("/admin/settings", requireAuth, requireRole("admin"), (_req, res) => {
    const db = getDb();
    return res.json({ settings: db.settings });
  });
  router.patch("/admin/settings", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const rawDays = req.body?.screenshotRetentionDays;
    const rawTimeout = req.body?.inactivityTimeoutMinutes;
    const outcome = await mutateDb((db) => {
      if (rawDays !== void 0) {
        const parsedDays = Number(rawDays);
        if (!Number.isInteger(parsedDays) || parsedDays < TRACKER_CONSTANTS.MIN_RETENTION_DAYS || parsedDays > TRACKER_CONSTANTS.MAX_RETENTION_DAYS) {
          return {
            error: `Screenshot retention must be an integer between ${TRACKER_CONSTANTS.MIN_RETENTION_DAYS} and ${TRACKER_CONSTANTS.MAX_RETENTION_DAYS} days.`,
            status: 400
          };
        }
        db.settings.screenshotRetentionDays = parsedDays;
      }
      if (rawTimeout !== void 0) {
        const parsedTimeout = Number(rawTimeout);
        if (!Number.isInteger(parsedTimeout) || parsedTimeout < TRACKER_CONSTANTS.MIN_INACTIVITY_TIMEOUT_MINUTES || parsedTimeout > TRACKER_CONSTANTS.MAX_INACTIVITY_TIMEOUT_MINUTES) {
          return {
            error: `Inactivity auto-stop timeout must be an integer between ${TRACKER_CONSTANTS.MIN_INACTIVITY_TIMEOUT_MINUTES} and ${TRACKER_CONSTANTS.MAX_INACTIVITY_TIMEOUT_MINUTES} minutes.`,
            status: 400
          };
        }
        db.settings.inactivityTimeoutMinutes = parsedTimeout;
      }
      db.settings.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      recalculateScreenshotExpiriesInPlace(db);
      const purgedCount = purgeExpiredScreenshotsInPlace(db, /* @__PURE__ */ new Date());
      return {
        status: 200,
        settings: db.settings,
        purgedCount
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.post("/admin/screenshots/cleanup", requireAuth, requireRole("admin"), async (_req, res) => {
    const result = await mutateDb((db) => {
      const purgedCount = purgeExpiredScreenshotsInPlace(db, /* @__PURE__ */ new Date());
      return { purgedCount, settings: db.settings };
    });
    return res.json(result);
  });
  router.post("/admin/security/recovery-codes", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const totpCode = req.body?.totpCode;
    const outcome = await mutateDb((db) => {
      const adminUser = db.users.find((u) => u.id === req.trackerUser.id && u.role === "admin");
      if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
        return { error: "Authenticator 2FA is not enabled.", status: 400 };
      }
      const check = verifyTotpCode(
        adminUser.totpSecret,
        totpCode,
        adminUser.totpLastUsedStep ?? null,
        1
      );
      if (!check.valid || check.matchedStep === null) {
        return { error: "Invalid 6-digit authenticator code.", status: 401 };
      }
      const { plainCodes, hashedCodes } = generateRecoveryCodes();
      adminUser.totpLastUsedStep = check.matchedStep;
      adminUser.recoveryCodeHashes = hashedCodes;
      adminUser.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      return {
        status: 200,
        recoveryCodes: plainCodes,
        user: sanitizeUser(adminUser)
      };
    });
    if ("error" in outcome) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json(outcome);
  });
  router.post("/admin/security/totp/reset-init", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const currentTotpCode = req.body?.currentTotpCode;
    if (!currentPassword || !currentTotpCode) {
      return res.status(400).json({ error: "Current password and authenticator code are required." });
    }
    const db = getDb();
    const adminUser = db.users.find((u) => u.id === req.trackerUser.id && u.role === "admin");
    if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
      return res.status(400).json({ error: "Authenticator 2FA is not enabled." });
    }
    const envAdmin = getEnvAdminCredentials();
    const passOk = envAdmin ? timingSafeEqualString(currentPassword, envAdmin.password) : await verifyPassword(currentPassword, adminUser.passwordHash);
    if (!passOk) {
      return res.status(401).json({ error: "Current password is incorrect." });
    }
    const totpCheck = verifyTotpCode(
      adminUser.totpSecret,
      currentTotpCode,
      adminUser.totpLastUsedStep ?? null,
      1
    );
    if (!totpCheck.valid || totpCheck.matchedStep === null) {
      return res.status(401).json({ error: "Current 6-digit authenticator code is invalid." });
    }
    const newSecret = generateTotpSecret();
    const signedSetup = signStatelessToken(
      "admin_setup",
      {
        email: adminUser.email,
        name: adminUser.name,
        passwordHash: adminUser.passwordHash,
        totpSecret: newSecret,
        mode: "re_enroll",
        targetAdminId: adminUser.id
      },
      TRACKER_CONSTANTS.TOTP_SETUP_TTL_MS
    );
    return res.json({
      setupToken: signedSetup.token,
      adminEmail: adminUser.email,
      totpSecret: newSecret,
      totpSecretFormatted: formatTotpSecretForDisplay(newSecret),
      otpauthUri: buildOtpAuthUri(adminUser.email, newSecret),
      issuer: TRACKER_CONSTANTS.TOTP_ISSUER,
      expiresAt: signedSetup.expiresAt
    });
  });
  router.post("/admin/security/totp/reset-confirm", requireAuth, requireRole("admin"), standardJson, async (req, res) => {
    const rawSetupToken = typeof req.body?.setupToken === "string" ? req.body.setupToken.trim() : "";
    const newTotpCode = req.body?.totpCode;
    const pending = verifyStatelessToken(rawSetupToken, "admin_setup");
    if (!pending || pending.mode !== "re_enroll" || pending.targetAdminId !== req.trackerUser.id) {
      return res.status(400).json({ error: "Re-pairing session expired or invalid. Please start again." });
    }
    const check = verifyTotpCode(pending.totpSecret, newTotpCode, null, 1);
    if (!check.valid || check.matchedStep === null) {
      return res.status(401).json({ error: "Invalid 6-digit code from the new authenticator app." });
    }
    const { plainCodes, hashedCodes } = generateRecoveryCodes();
    const outcome = await mutateDb((db) => {
      const adminUser = db.users.find((u) => u.id === req.trackerUser.id && u.role === "admin");
      if (!adminUser) return null;
      adminUser.totpSecret = pending.totpSecret;
      adminUser.totpEnabled = true;
      adminUser.totpLastUsedStep = check.matchedStep;
      adminUser.recoveryCodeHashes = hashedCodes;
      adminUser.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      return { user: sanitizeUser(adminUser), recoveryCodes: plainCodes };
    });
    if (!outcome) {
      return res.status(404).json({ error: "Admin account not found." });
    }
    return res.json(outcome);
  });
  return router;
}

// server/tracker/vercel.ts
var localRouter = createTrackerRouter();
function getRequestHost(req) {
  const xfHost = req.headers["x-forwarded-host"];
  const raw = Array.isArray(xfHost) ? xfHost[0] : xfHost || req.headers.host || "";
  return raw.split(",")[0].trim().toLowerCase();
}
function stripPort(host) {
  return host.replace(/:\d+$/, "");
}
function isPreviewGatedUrl(url) {
  const h = url.hostname.toLowerCase();
  return h.startsWith("ais-dev-") || h.startsWith("ais-pre-");
}
function parseExternalBackendUrl(req) {
  const raw = (process.env.TRACKER_BACKEND_URL || "").trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const reqHost = stripPort(getRequestHost(req));
  const targetHost = stripPort(parsed.hostname.toLowerCase());
  if (reqHost && targetHost === reqHost) {
    return null;
  }
  return parsed;
}
function sendJson(res, statusCode, body) {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
}
async function readRawRequestBody(req) {
  const method = (req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return void 0;
  }
  const existing = req.body;
  if (existing !== void 0 && existing !== null) {
    if (Buffer.isBuffer(existing)) return existing;
    if (typeof existing === "string") return Buffer.from(existing, "utf-8");
    return Buffer.from(JSON.stringify(existing), "utf-8");
  }
  const chunks = [];
  let total = 0;
  const maxBytes = 4 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Request payload is too large."), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  return chunks.length ? Buffer.concat(chunks) : void 0;
}
async function proxyToBackend(req, res, backendOrigin) {
  if (isPreviewGatedUrl(backendOrigin)) {
    sendJson(res, 502, {
      error: "TRACKER_BACKEND_URL points to a login-protected preview URL (ais-dev/ais-pre). Point it to your published Node.js server or leave it empty to use the built-in serverless handler."
    });
    return;
  }
  const incomingUrl = new URL(req.url || "/", "http://localhost");
  const querySubPath = incomingUrl.searchParams.get("__path");
  const subPath = querySubPath !== null ? `/${querySubPath.replace(/^\/+/, "")}` : incomingUrl.pathname.replace(/^\/api\/tracker/, "") || "/";
  const forwardParams = new URLSearchParams();
  for (const [k, v] of incomingUrl.searchParams.entries()) {
    if (k === "__path") continue;
    forwardParams.append(k, v);
  }
  const qs = forwardParams.toString();
  const basePath = backendOrigin.pathname.replace(/\/+$/, "").replace(/\/api\/tracker$/, "");
  const targetUrl = `${backendOrigin.origin}${basePath}/api/tracker${subPath}${qs ? `?${qs}` : ""}`;
  const method = (req.method || "GET").toUpperCase();
  const forwardHeaders = {};
  for (const headerName of ["authorization", "content-type", "origin", "accept"]) {
    const val = req.headers[headerName];
    if (typeof val === "string" && val.trim()) {
      forwardHeaders[headerName] = val;
    }
  }
  const body = await readRawRequestBody(req);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15e3);
  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers: forwardHeaders,
      body: body ? new Uint8Array(body) : void 0,
      redirect: "manual",
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    const loc = upstream.headers.get("location") || "";
    const isAuthGate = loc.includes("__cookie_check") || loc.includes("accounts.google.com") || loc.includes("login");
    sendJson(res, 502, {
      error: isAuthGate ? "The configured TRACKER_BACKEND_URL redirected to a login gate. Use your public production backend URL or remove TRACKER_BACKEND_URL." : `Upstream tracker backend returned an unexpected redirect (${upstream.status}).`
    });
    return;
  }
  res.statusCode = upstream.status;
  for (const headerName of [
    "content-type",
    "content-disposition",
    "cache-control",
    "pragma",
    "vary",
    "access-control-allow-origin",
    "access-control-allow-methods",
    "access-control-allow-headers",
    "access-control-expose-headers",
    "access-control-max-age"
  ]) {
    const val = upstream.headers.get(headerName);
    if (val) res.setHeader(headerName, val);
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.end(buf);
}
async function handler(req, res) {
  try {
    const externalBackend = parseExternalBackendUrl(req);
    if (externalBackend) {
      await proxyToBackend(req, res, externalBackend);
      return;
    }
    res.setHeader("X-Tracker-Storage", STORAGE_MODE);
    await localRouter.handle(req, res, "/api/tracker");
  } catch (err) {
    const statusCode = err && typeof err === "object" && "statusCode" in err && Number.isFinite(err.statusCode) ? Number(err.statusCode) : 500;
    console.error("[TrackerVercelHandler] Unhandled error:", err);
    sendJson(res, statusCode, {
      error: statusCode === 413 ? "Request payload is too large." : "Tracker API failed to process the request."
    });
  }
}
export {
  handler as default
};
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
