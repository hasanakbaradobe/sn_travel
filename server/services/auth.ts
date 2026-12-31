/**
 * SN Travels Agency — Authentication & Security Service
 * Strong password hashing (scrypt with salt), cryptographically signed tokens (HMAC-SHA256),
 * brute-force rate-limiting, and constant-time verification.
 */

import crypto from 'crypto';

function resolveJwtSecret(): string {
  const envSecret = (process.env.JWT_SECRET || '').trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }

  return crypto.randomBytes(48).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

// Single-use short-lived tickets for Server-Sent Events (prevents exposing long-lived JWTs in URLs/logs)
interface SseTicketEntry {
  userId: number;
  expiresAt: number;
}
const sseTickets = new Map<string, SseTicketEntry>();
const SSE_TICKET_TTL_MS = 30_000;

export function createSseTicket(userId: number): string {
  const now = Date.now();
  if (sseTickets.size > 500) {
    for (const [k, v] of sseTickets.entries()) {
      if (v.expiresAt <= now) sseTickets.delete(k);
    }
  }
  const ticket = crypto.randomBytes(24).toString('base64url');
  sseTickets.set(ticket, { userId, expiresAt: now + SSE_TICKET_TTL_MS });
  return ticket;
}

export function consumeSseTicket(ticket: string): number | null {
  if (!ticket || typeof ticket !== 'string') return null;
  const entry = sseTickets.get(ticket.trim());
  if (!entry) return null;
  sseTickets.delete(ticket.trim());
  if (Date.now() > entry.expiresAt) return null;
  return entry.userId;
}

// --------------------------------------------------------------------------
// Password Hashing & Verification (scrypt + salt)
// --------------------------------------------------------------------------

/**
 * Creates a cryptographically strong salted scrypt hash.
 * Format: scrypt:salt:derivedKey
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * Constant-time string comparison using HMAC-SHA256 digests so string length
 * is never leaked via timing side-channels.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hmacA = crypto.createHmac('sha256', JWT_SECRET).update(a).digest();
  const hmacB = crypto.createHmac('sha256', JWT_SECRET).update(b).digest();
  return crypto.timingSafeEqual(hmacA, hmacB);
}

/**
 * Verifies a password against the stored hash in constant time.
 * Seamlessly validates legacy plain-text or SHA-256 for smooth migration.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (
    typeof password !== 'string' ||
    typeof storedHash !== 'string' ||
    !password ||
    !storedHash ||
    password.length > 256
  ) {
    return false;
  }

  if (storedHash.startsWith('scrypt:')) {
    try {
      const parts = storedHash.split(':');
      if (parts.length !== 3) return false;
      const [, salt, expectedHash] = parts;
      const derived = crypto.scryptSync(password, salt, 64).toString('hex');
      const derivedBuf = Buffer.from(derived, 'hex');
      const expectedBuf = Buffer.from(expectedHash, 'hex');
      if (derivedBuf.length !== expectedBuf.length) return false;
      return crypto.timingSafeEqual(derivedBuf, expectedBuf);
    } catch {
      return false;
    }
  }

  // Fallback for initial demo seed or sha256 using constant-time comparison
  const sha256 = crypto.createHash('sha256').update(password).digest('hex');
  const matchesSha256 = timingSafeEqualStrings(storedHash, sha256);
  const matchesPlain = timingSafeEqualStrings(storedHash, password);
  return matchesSha256 || matchesPlain;
}

/**
 * Validates password strength policy
 */
export function validatePasswordStrength(password: string): { valid: boolean; reason?: string } {
  if (!password || typeof password !== 'string') {
    return { valid: false, reason: 'Password is required' };
  }
  if (password.length < 8) {
    return { valid: false, reason: 'Password must be at least 8 characters long for security' };
  }
  if (password.length > 256) {
    return { valid: false, reason: 'Password must be 256 characters or fewer' };
  }
  return { valid: true };
}

// --------------------------------------------------------------------------
// Cryptographic Token Generation & Verification
// --------------------------------------------------------------------------

export interface AuthTokenPayload {
  id: number;
  email: string;
  role: 'super_admin' | 'admin' | 'staff';
  deviceId?: number;
  exp: number;
  iat: number;
}

/**
 * Generates an HMAC-SHA256 signed bearer token
 */
export function signToken(user: {
  id: number;
  email: string;
  role: 'super_admin' | 'admin' | 'staff';
  deviceId?: number;
}): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const iat = Date.now();
  const exp = iat + 24 * 60 * 60 * 1000; // 24-hour session
  const payload: AuthTokenPayload = {
    id: user.id,
    email: user.email,
    role: user.role,
    ...(typeof user.deviceId === 'number' && user.deviceId > 0 ? { deviceId: user.deviceId } : {}),
    iat,
    exp,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

/**
 * Verifies the token signature and expiration in constant time
 */
export function verifyToken(token: string): AuthTokenPayload | null {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [header, body, signature] = parts;
    const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');

    if (signature.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as AuthTokenPayload;
    if (payload.exp && Date.now() > payload.exp) {
      return null; // Expired token
    }

    return payload;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------
// 7-Day Trusted Device Token Helpers (Opaque Random Token + SHA-256 Hash)
// --------------------------------------------------------------------------

export const SESSION_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours
export const TRUSTED_DEVICE_TTL_DAYS = 7;
export const TRUSTED_DEVICE_MAX_AGE_SECONDS = TRUSTED_DEVICE_TTL_DAYS * 24 * 60 * 60; // 604800 seconds
export const TRUSTED_DEVICE_TTL_MS = TRUSTED_DEVICE_MAX_AGE_SECONDS * 1000;

/**
 * Generates a high-entropy opaque device recognition token.
 * Only its SHA-256 hash is stored in the database.
 */
export function generateTrustedDeviceToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Computes the SHA-256 hex digest of a raw trusted-device token for DB storage/lookup.
 */
export function hashTrustedDeviceToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

/**
 * Produces a concise, readable device label from a User-Agent header (never trusting it for auth).
 */
export function describeUserAgentDevice(userAgent?: string | null): string {
  const ua = String(userAgent || '').trim();
  if (!ua) return 'Unknown device';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = 'Device';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return `${browser} on ${os}`.slice(0, 160);
}

// --------------------------------------------------------------------------
// Rate Limiting & Brute-Force Protection
// --------------------------------------------------------------------------

interface RateLimitRecord {
  attempts: number;
  firstAttempt: number;
  blockedUntil?: number;
}

const loginRateLimitMap = new Map<string, RateLimitRecord>();
const MAX_RATE_LIMIT_ENTRIES = 5000;
const MAX_FAILED_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const BLOCK_MS = 15 * 60 * 1000; // Lock for 15 minutes

function pruneRateLimitMap(map: Map<string, RateLimitRecord>, windowMs: number) {
  if (map.size < MAX_RATE_LIMIT_ENTRIES) return;
  const now = Date.now();
  for (const [key, rec] of map.entries()) {
    const expiredBlock = !rec.blockedUntil || now >= rec.blockedUntil;
    if (expiredBlock && now - rec.firstAttempt > windowMs) {
      map.delete(key);
    }
  }
  if (map.size >= MAX_RATE_LIMIT_ENTRIES) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

export function checkLoginRateLimit(identifier: string): { allowed: boolean; waitSeconds?: number } {
  const now = Date.now();
  const record = loginRateLimitMap.get(identifier);
  if (!record) return { allowed: true };

  if (record.blockedUntil && now < record.blockedUntil) {
    const waitSeconds = Math.ceil((record.blockedUntil - now) / 1000);
    return { allowed: false, waitSeconds };
  }

  // Clear if older than window
  if (now - record.firstAttempt > WINDOW_MS) {
    loginRateLimitMap.delete(identifier);
    return { allowed: true };
  }

  return { allowed: true };
}

export function recordFailedLogin(identifier: string): { remainingAttempts: number; isBlocked: boolean } {
  const now = Date.now();
  pruneRateLimitMap(loginRateLimitMap, WINDOW_MS);
  let record = loginRateLimitMap.get(identifier);

  if (!record || now - record.firstAttempt > WINDOW_MS) {
    record = { attempts: 1, firstAttempt: now };
    loginRateLimitMap.set(identifier, record);
  } else {
    record.attempts += 1;
  }

  if (record.attempts >= MAX_FAILED_ATTEMPTS) {
    record.blockedUntil = now + BLOCK_MS;
    return { remainingAttempts: 0, isBlocked: true };
  }

  return {
    remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - record.attempts),
    isBlocked: false,
  };
}

export function resetLoginAttempts(identifier: string) {
  loginRateLimitMap.delete(identifier);
}

const slidingRateLimitMap = new Map<string, RateLimitRecord>();

/**
 * General-purpose fixed-window rate limiter for sensitive endpoints
 * (e.g., secret key probing, image proxy, external URL resolution).
 */
export function checkEndpointRateLimit(
  bucketKey: string,
  maxRequests: number = 30,
  windowMs: number = 60_000
): { allowed: boolean; waitSeconds?: number } {
  const now = Date.now();
  pruneRateLimitMap(slidingRateLimitMap, windowMs);
  const existing = slidingRateLimitMap.get(bucketKey);

  if (!existing || now - existing.firstAttempt > windowMs) {
    slidingRateLimitMap.set(bucketKey, { attempts: 1, firstAttempt: now });
    return { allowed: true };
  }

  existing.attempts += 1;
  if (existing.attempts > maxRequests) {
    const waitSeconds = Math.max(1, Math.ceil((existing.firstAttempt + windowMs - now) / 1000));
    return { allowed: false, waitSeconds };
  }

  return { allowed: true };
}

