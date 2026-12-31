/**
 * SN Travels Agency — REST API Router
 * All business logic, authorization, input validation, and database operations
 */

import { Router, Request, Response, NextFunction } from 'express';
import { dbService } from '../database/db.ts';
import {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  checkLoginRateLimit,
  recordFailedLogin,
  resetLoginAttempts,
  validatePasswordStrength,
  timingSafeEqualStrings,
  checkEndpointRateLimit,
  createSseTicket,
  consumeSseTicket,
  SESSION_TOKEN_TTL_SECONDS,
  TRUSTED_DEVICE_TTL_DAYS,
  TRUSTED_DEVICE_MAX_AGE_SECONDS,
  TRUSTED_DEVICE_TTL_MS,
  generateTrustedDeviceToken,
  hashTrustedDeviceToken,
  describeUserAgentDevice,
} from '../services/auth.ts';
import dns from 'dns';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { publicSiteExportRouter, publicSiteAdminRouter } from './publicSiteRoutes.ts';

export const apiRouter = Router();

// --------------------------------------------------------------------------
// SSRF & Redirect-Safe External URL Validator
// Blocks loopback, RFC1918 private IPs, link-local metadata, IPv6 private ranges,
// IPv4-mapped IPv6 addresses, octal/hex IP encodings, and validates DNS resolution
// and every HTTP redirect hop manually.
// --------------------------------------------------------------------------
export function isSafeIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return false;

  // Block any IPv4-mapped or IPv4-compatible IPv6 address (e.g., ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:') || ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
    return false;
  }

  if (net.isIPv6(ip)) {
    if (
      /^fe[89ab][0-9a-f]:/i.test(ip) || // fe80::/10 link-local
      /^fc[0-9a-f]{2}:/i.test(ip) ||    // fc00::/7 unique local
      /^fd[0-9a-f]{2}:/i.test(ip) ||    // fd00::/8 unique local
      /^ff[0-9a-f]{2}:/i.test(ip) ||    // multicast
      /^2001:db8:/i.test(ip) ||         // documentation
      /^100::/i.test(ip)
    ) {
      return false;
    }
    return true;
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = parts;
    if (
      a === 0 ||                                // 0.0.0.0/8
      a === 10 ||                               // 10.0.0.0/8
      a === 127 ||                              // 127.0.0.0/8 loopback
      (a === 169 && b === 254) ||               // 169.254.0.0/16 link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||      // 172.16.0.0/12 private
      (a === 192 && b === 168) ||               // 192.168.0.0/16 private
      (a === 100 && b >= 64 && b <= 127) ||     // 100.64.0.0/10 CGNAT
      (a === 198 && (b === 18 || b === 19)) ||  // 198.18.0.0/15 benchmarking
      a >= 224                                  // Multicast & reserved
    ) {
      return false;
    }
    return true;
  }

  return false;
}

export function isSafeExternalUrl(input: string | URL): boolean {
  try {
    const parsed = typeof input === 'string' ? new URL(input) : input;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!rawHost) return false;

    if (
      rawHost === 'localhost' ||
      rawHost === '0.0.0.0' ||
      rawHost === '::1' ||
      rawHost === '::' ||
      rawHost === 'metadata.google.internal' ||
      rawHost === 'metadata' ||
      rawHost.endsWith('.internal') ||
      rawHost.endsWith('.local') ||
      rawHost.endsWith('.localhost') ||
      rawHost.endsWith('.nip.io') ||
      rawHost.endsWith('.sslip.io') ||
      rawHost.endsWith('.xip.io')
    ) {
      return false;
    }

    // Block any IPv6 literal that is private/loopback/mapped
    if (rawHost.includes(':')) {
      return isSafeIpAddress(rawHost);
    }

    // Block single-integer, hex, or octal dotted IPv4 notations (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
    if (/^(0x[0-9a-f]+|\d+)$/i.test(rawHost)) {
      return false;
    }
    if (/^[0-9.x]+$/i.test(rawHost)) {
      const octets = rawHost.split('.');
      if (octets.some((o) => /^0\d+$/.test(o) || /^0x/i.test(o))) {
        return false;
      }
      return isSafeIpAddress(rawHost);
    }

    return true;
  } catch {
    return false;
  }
}

async function assertSafeResolvedHostname(targetUrl: string): Promise<void> {
  const parsed = new URL(targetUrl);
  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (net.isIP(rawHost)) {
    if (!isSafeIpAddress(rawHost)) {
      throw new Error('Blocked unsafe IP destination');
    }
    return;
  }
  const records = await dns.promises.lookup(rawHost, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Unable to resolve external hostname');
  }
  for (const rec of records) {
    if (!isSafeIpAddress(rec.address)) {
      throw new Error('External hostname resolved to a restricted internal IP address');
    }
  }
}

export async function fetchSafeExternal(
  initialUrl: string,
  options: RequestInit & { timeoutMs?: number; maxRedirects?: number } = {}
): Promise<globalThis.Response> {
  const { timeoutMs = 4500, maxRedirects = 4, ...fetchOpts } = options;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isSafeExternalUrl(currentUrl)) {
      throw new Error('Blocked unsafe external URL destination');
    }
    await assertSafeResolvedHostname(currentUrl);

    const response = await fetch(currentUrl, {
      ...fetchOpts,
      redirect: 'manual',
      signal: fetchOpts.signal || AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`Redirect HTTP ${response.status} missing Location header`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isSafeExternalUrl(nextUrl)) {
        throw new Error('Redirect target blocked by SSRF policy');
      }
      currentUrl = nextUrl;
      continue;
    }

    return response;
  }

  throw new Error('Too many redirects');
}

// --------------------------------------------------------------------------
// Server-Sent Events (SSE) Real-Time Broadcast Infrastructure
// --------------------------------------------------------------------------
const sseClients = new Set<Response>();

// --------------------------------------------------------------------------
// High-Performance Micro-Cache for Static & Reference Tables
// Prevents redundant DB querying and re-serialization for reference data
// --------------------------------------------------------------------------
const referenceCache = new Map<string, { data: any; expiresAt: number }>();

export function getCachedReference<T>(key: string): T | null {
  const item = referenceCache.get(key);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    referenceCache.delete(key);
    return null;
  }
  return item.data as T;
}

export function setCachedReference<T>(key: string, data: T, ttlMs = 45000): void {
  referenceCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

export function invalidateReferenceCache(prefix?: string): void {
  if (!prefix) {
    referenceCache.clear();
    return;
  }
  for (const key of referenceCache.keys()) {
    if (key.startsWith(prefix)) {
      referenceCache.delete(key);
    }
  }
}

export function broadcastDataChange(eventType: string = 'data_changed', data?: any) {
  invalidateReferenceCache();
  const payload = `data: ${JSON.stringify({ type: eventType, timestamp: Date.now(), ...(data || {}) })}\n\n`;
  sseClients.forEach((clientRes) => {
    try {
      clientRes.write(payload);
      if (typeof (clientRes as any).flush === 'function') {
        (clientRes as any).flush();
      }
    } catch {
      sseClients.delete(clientRes);
    }
  });
}

const AUTH_COOKIE_NAME = 'sn_auth_token';
const TRUSTED_DEVICE_COOKIE_NAME = 'sn_trusted_device';

function getCookieValue(req: Request, cookieName: string): string {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === cookieName) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return '';
}

function getCookieToken(req: Request): string {
  return getCookieValue(req, AUTH_COOKIE_NAME);
}

function getTrustedDeviceCookie(req: Request): string {
  return getCookieValue(req, TRUSTED_DEVICE_COOKIE_NAME);
}

function buildCookie(req: Request, name: string, value: string, maxAgeSeconds: number): string {
  const isSecure =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const base = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Max-Age=${maxAgeSeconds}`;
  return isSecure ? `${base}; SameSite=None; Secure; Partitioned` : `${base}; SameSite=Lax`;
}

function buildAuthCookie(req: Request, value: string, maxAgeSeconds: number): string {
  return buildCookie(req, AUTH_COOKIE_NAME, value, maxAgeSeconds);
}

function buildTrustedDeviceCookie(req: Request, value: string, maxAgeSeconds: number): string {
  return buildCookie(req, TRUSTED_DEVICE_COOKIE_NAME, value, maxAgeSeconds);
}

function appendSetCookie(res: Response, cookieStr: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

function getClientIpAddress(req: Request): string {
  // Rely on Express's req.ip (computed safely via `app.set('trust proxy', 1)`) instead of raw spoofable X-Forwarded-For
  return String(req.ip || req.socket.remoteAddress || '').slice(0, 64);
}

function parsePositiveId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return null;
  const num = Number(raw.trim());
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

// Invalidate API caches and notify connected browsers whenever a MySQL sync pulls fresh changes
dbService.onSyncCompleted(() => {
  broadcastDataChange('data_changed', { endpoint: '/db/sync' });
});

// Middleware: Disable client/proxy HTTP caching, ensure initial MySQL load completes on cold start,
// and trigger non-blocking background MySQL sync for subsequent requests
apiRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');

  if (req.path !== '/health' && req.path !== '/proxy-image') {
    await dbService.waitForInitialSync(4500);
    const needsSecondary =
      req.path.startsWith('/invoices') ||
      req.path.startsWith('/invoice-') ||
      req.path.startsWith('/custom-fields') ||
      req.path.startsWith('/comments') ||
      req.path.startsWith('/activity') ||
      req.path.startsWith('/data-cleanup') ||
      req.path.startsWith('/db/backup') ||
      /^\/clients\/\d+/.test(req.path) ||
      /^\/applications\/\d+/.test(req.path) ||
      /^\/hotels\/\d+\/rooms/.test(req.path);
    if (needsSecondary) {
      await dbService.waitForSecondarySync(5000);
    }
    dbService.triggerBackgroundSync();
  }
  next();
});

// Middleware: Auto-broadcast SSE event on successful write mutations (POST, PUT, PATCH, DELETE)
apiRouter.use((req: Request, res: Response, next: NextFunction) => {
  const method = req.method.toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const originalJson = res.json;
    res.json = function (body: any) {
      if (
        res.statusCode < 400 &&
        req.path !== '/auth/login' &&
        req.path !== '/auth/me' &&
        req.path !== '/auth/logout' &&
        req.path !== '/events/ticket'
      ) {
        broadcastDataChange('data_changed', { endpoint: req.path });
      }
      return originalJson.call(this, body);
    };
  }
  next();
});

// Health Check & Render Keep-Alive (Public, supports GET and HEAD, warms MySQL pool in background)
apiRouter.all('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString(), sse_clients: sseClients.size });
  setImmediate(() => {
    try {
      dbService.triggerBackgroundSync();
    } catch {}
  });
});

// Real-Time Server-Sent Events Stream (placed after initial DB sync middleware; uses short-lived ticket or cookie/header auth)
apiRouter.get('/events', async (req: Request, res: Response) => {
  let user = null;

  // 1. Prefer short-lived single-use opaque ticket (?ticket=...) — never exposes long-lived JWT in URLs/logs
  if (typeof req.query.ticket === 'string' && req.query.ticket.trim()) {
    const ticketUserId = consumeSseTicket(req.query.ticket.trim());
    if (ticketUserId) {
      user = dbService.getUserById(ticketUserId);
    }
  }

  // 2. Fallback to Authorization header, HttpOnly session cookie, or 7-day trusted device cookie
  if (!user) {
    const resolved = await resolveCurrentUserWithDevice(req, res);
    user = resolved?.user || null;
  }

  if (!user || user.is_active !== 1) {
    return res.status(401).json({ error: 'Authentication required for real-time event stream.' });
  }

  // Bound maximum concurrent SSE connections
  if (sseClients.size >= 100) {
    const oldest = sseClients.values().next().value;
    if (oldest) {
      try {
        oldest.end();
      } catch {}
      sseClients.delete(oldest);
    }
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as any).flushHeaders === 'function') {
    (res as any).flushHeaders();
  }

  res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: Date.now() })}\n\n`);
  if (typeof (res as any).flush === 'function') {
    (res as any).flush();
  }
  sseClients.add(res);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// --------------------------------------------------------------------------
// Authentication & Security Middleware
// --------------------------------------------------------------------------

/**
 * Extracts and cryptographically verifies the current authenticated user from Bearer token
 */
async function resolveCurrentUserWithDevice(
  req: Request,
  res?: Response
): Promise<{
  user: any;
  activeToken: string;
  viaTrustedDevice: boolean;
  trustedDeviceExpiresAt: string | null;
} | null> {
  let token = '';
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else {
    token = getCookieToken(req);
  }

  if (token) {
    const payload = verifyToken(token);
    if (payload && payload.id) {
      const user = dbService.getUserById(payload.id);
      if (user && user.is_active === 1) {
        // If this JWT is bound to a trusted device, confirm that device has not been revoked or expired
        if (typeof payload.deviceId === 'number' && payload.deviceId > 0) {
          const boundDevice = await dbService.findActiveTrustedDeviceById(payload.deviceId, user.id);
          if (!boundDevice) {
            if (res) {
              appendSetCookie(res, buildAuthCookie(req, '', 0));
            }
            // Also check cookie below only if it belongs to a different still-active device
          } else {
            dbService.touchTrustedDevice(boundDevice.id, getClientIpAddress(req));
            return {
              user,
              activeToken: token,
              viaTrustedDevice: false,
              trustedDeviceExpiresAt: boundDevice.expires_at,
            };
          }
        } else {
          const rawDeviceCookie = getTrustedDeviceCookie(req);
          let trustedDeviceExpiresAt: string | null = null;
          if (rawDeviceCookie) {
            const deviceHash = hashTrustedDeviceToken(rawDeviceCookie);
            const matchedDevice = await dbService.findActiveTrustedDeviceByHash(deviceHash);
            if (matchedDevice && matchedDevice.user_id === user.id) {
              trustedDeviceExpiresAt = matchedDevice.expires_at;
              dbService.touchTrustedDevice(matchedDevice.id, getClientIpAddress(req));
            }
          }
          return {
            user,
            activeToken: token,
            viaTrustedDevice: false,
            trustedDeviceExpiresAt,
          };
        }
      }
    }
  }

  // Fallback: verify 7-day HttpOnly trusted device cookie (survives server restarts & 24h JWT expiry)
  const rawDeviceCookie = getTrustedDeviceCookie(req);
  if (!rawDeviceCookie) return null;

  // Enforce CSRF verification on mutations BEFORE accepting cookie-based device recognition
  if (!isCookieRequestCsrfSafe(req)) {
    return null;
  }

  const deviceHash = hashTrustedDeviceToken(rawDeviceCookie);
  const deviceRecord = await dbService.findActiveTrustedDeviceByHash(deviceHash);
  if (!deviceRecord) {
    if (res) {
      appendSetCookie(res, buildTrustedDeviceCookie(req, '', 0));
    }
    return null;
  }

  const user = dbService.getUserById(deviceRecord.user_id);
  if (!user || user.is_active !== 1) {
    await dbService.revokeTrustedDeviceByHash(deviceHash);
    if (res) {
      appendSetCookie(res, buildTrustedDeviceCookie(req, '', 0));
    }
    return null;
  }

  // Refresh the short-lived 24h session token (bound to this device) without extending the fixed 7-day device expiry
  const refreshedToken = signToken({
    id: user.id,
    email: user.email,
    role: user.role,
    deviceId: deviceRecord.id,
  });
  dbService.touchTrustedDevice(deviceRecord.id, getClientIpAddress(req));
  if (res) {
    appendSetCookie(res, buildAuthCookie(req, refreshedToken, SESSION_TOKEN_TTL_SECONDS));
  }

  return {
    user,
    activeToken: refreshedToken,
    viaTrustedDevice: true,
    trustedDeviceExpiresAt: deviceRecord.expires_at,
  };
}

function isCookieRequestCsrfSafe(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return true;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return true;
  }
  const xRequestedWith = req.headers['x-requested-with'];
  if (typeof xRequestedWith === 'string' && xRequestedWith.trim().length > 0) {
    return true;
  }
  const originHeader = req.headers.origin;
  const hostHeader = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
  if (originHeader && hostHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      const expectedHost = String(hostHeader).split(',')[0].trim().toLowerCase();
      if (originHost === expectedHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Middleware: Requires a valid, active authenticated user session (or valid 7-day trusted device).
 * Rejects unauthenticated requests with 401 Unauthorized and enforces CSRF checks on cookie-authenticated mutations.
 */
async function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/proxy-image') {
    return next();
  }
  try {
    const resolved = await resolveCurrentUserWithDevice(req, res);
    if (!resolved) {
      return res.status(401).json({
        error: 'Authentication required. Your session may have expired. Please sign in.',
      });
    }
    if (!isCookieRequestCsrfSafe(req)) {
      return res.status(403).json({
        error: 'Cross-site request blocked by security policy.',
      });
    }
    (req as any).user = resolved.user;
    (req as any).activeToken = resolved.activeToken;
    (req as any).trustedDeviceExpiresAt = resolved.trustedDeviceExpiresAt;
    next();
  } catch (err) {
    console.error('[Auth] Session verification error:', err);
    return res.status(401).json({
      error: 'Authentication required. Please sign in.',
    });
  }
}

/**
 * Middleware: Requires Super Admin privileges.
 */
function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user;
  if (!user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  if (user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Super Admin access required for this action.' });
  }
  (req as any).user = user;
  next();
}

/**
 * Middleware: Requires Admin or Super Admin privileges.
 */
function requireAdminOrSuperAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user;
  if (!user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  if (user.role !== 'super_admin' && user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator or Super Admin access required for this action.' });
  }
  (req as any).user = user;
  next();
}

// --------------------------------------------------------------------------
// Public Auth Endpoints
// --------------------------------------------------------------------------

// Check if secret login URL protection is enabled, and validate candidate key
apiRouter.get('/auth/secret-check', (req: Request, res: Response) => {
  const clientIp = getClientIpAddress(req) || 'unknown';
  const rl = checkEndpointRateLimit(`secret_check:${clientIp}`, 30, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({
      error: `Too many verification requests. Please wait ${rl.waitSeconds || 60} seconds.`,
    });
  }

  const { key } = req.query;
  const config = dbService.getSecretLoginSettings();

  if (!config.enabled) {
    return res.json({ protected: false, valid: true });
  }

  const candidate = String(key || '').trim().toLowerCase();
  const expected = String(config.secretKey || '').trim().toLowerCase();
  const isValid = candidate.length > 0 && expected.length > 0 && timingSafeEqualStrings(candidate, expected);

  return res.json({
    protected: true,
    valid: isValid,
    key: isValid ? config.secretKey : undefined,
  });
});

apiRouter.post('/auth/login', async (req: Request, res: Response) => {
  const { email, password, secretKey, rememberDevice } = req.body || {};
  if (
    typeof email !== 'string' ||
    typeof password !== 'string' ||
    !email.trim() ||
    !password ||
    email.length > 254 ||
    password.length > 256
  ) {
    return res.status(400).json({ error: 'Valid email and password are required' });
  }

  // Enforce Secret Login URL verification if enabled
  const secretSettings = dbService.getSecretLoginSettings();
  if (secretSettings.enabled) {
    const providedSecret =
      (typeof secretKey === 'string' ? secretKey : '') ||
      (req.headers['x-secret-key'] as string) ||
      (req.headers['x-login-secret'] as string) ||
      '';
    const cleanProvided = String(providedSecret).trim().toLowerCase();
    const cleanExpected = String(secretSettings.secretKey || '').trim().toLowerCase();
    if (!cleanProvided || !timingSafeEqualStrings(cleanProvided, cleanExpected)) {
      return res.status(403).json({
        error: 'Access denied: Valid secret login URL is required to sign in. Direct logins are blocked.',
      });
    }
  }

  const normalizedEmail = email.trim().toLowerCase();
  const clientIp = getClientIpAddress(req) || 'unknown';
  const rateLimitKey = `${clientIp}:${normalizedEmail}`;

  // Per-IP ceiling blocks credential spraying across many emails
  const ipRateCheck = checkEndpointRateLimit(`login_ip:${clientIp}`, 30, 15 * 60_000);
  if (!ipRateCheck.allowed) {
    return res.status(429).json({
      error: `Too many login attempts from this network. Please try again in ${ipRateCheck.waitSeconds || 60} seconds.`,
      waitSeconds: ipRateCheck.waitSeconds,
    });
  }

  // Rate Limiting check per IP + email
  const rateCheck = checkLoginRateLimit(rateLimitKey);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      error: `Too many failed login attempts. Account temporarily locked for security. Please try again in ${rateCheck.waitSeconds} seconds.`,
      waitSeconds: rateCheck.waitSeconds,
    });
  }

  const user = dbService.getUserByEmail(normalizedEmail);
  if (!user) {
    const rateInfo = recordFailedLogin(rateLimitKey);
    return res.status(401).json({
      error: 'Invalid email or password.',
      remainingAttempts: rateInfo.remainingAttempts,
    });
  }

  const isPasswordValid = verifyPassword(password, user.password_hash);
  if (!isPasswordValid) {
    const rateInfo = recordFailedLogin(rateLimitKey);
    return res.status(401).json({
      error: 'Invalid email or password.',
      remainingAttempts: rateInfo.remainingAttempts,
    });
  }

  if (!user.is_active) {
    return res.status(403).json({
      error: 'This account has been deactivated. Please contact Super Admin.',
    });
  }

  // Transparently upgrade legacy plain-text or SHA256 hashes to scrypt and persist to MySQL + disk
  if (!user.password_hash.startsWith('scrypt:')) {
    const upgradedHash = hashPassword(password);
    await dbService.updateUser(user.id, { password_hash: upgradedHash }, user.id);
  }

  // Reset failed login tracking on success
  resetLoginAttempts(rateLimitKey);

  // Update last login timestamp
  dbService.updateUserLastLogin(user.id);

  // Rotate any prior trusted device cookie on explicit password sign-in
  const existingDeviceCookie = getTrustedDeviceCookie(req);
  if (existingDeviceCookie) {
    await dbService.revokeTrustedDeviceByHash(hashTrustedDeviceToken(existingDeviceCookie)).catch(() => {});
  }

  const shouldTrustDevice = typeof rememberDevice === 'boolean' ? rememberDevice : true;
  let trustedDeviceExpiresAt: string | null = null;
  let createdDeviceId: number | undefined;
  let deviceCookieHeader = buildTrustedDeviceCookie(req, '', 0);

  if (shouldTrustDevice) {
    const rawDeviceToken = generateTrustedDeviceToken();
    const deviceHash = hashTrustedDeviceToken(rawDeviceToken);
    const ua = String(req.headers['user-agent'] || '').slice(0, 255);
    const deviceName = describeUserAgentDevice(ua);
    const expiresAtIso = new Date(Date.now() + TRUSTED_DEVICE_TTL_MS).toISOString();

    const createdDevice = await dbService.createTrustedDevice({
      user_id: user.id,
      device_token_hash: deviceHash,
      device_name: deviceName,
      ip_address: clientIp,
      user_agent: ua,
      expires_at: expiresAtIso,
    });

    createdDeviceId = createdDevice.id;
    trustedDeviceExpiresAt = expiresAtIso;
    deviceCookieHeader = buildTrustedDeviceCookie(req, rawDeviceToken, TRUSTED_DEVICE_MAX_AGE_SECONDS);
  }

  // Sign cryptographic token (HMAC-SHA256, 24-hour session, bound to deviceId when trusted)
  const token = signToken({
    id: user.id,
    email: user.email,
    role: user.role,
    deviceId: createdDeviceId,
  });

  res.setHeader('Set-Cookie', [
    buildAuthCookie(req, token, SESSION_TOKEN_TTL_SECONDS),
    deviceCookieHeader,
  ]);

  return res.json({
    token,
    trusted_device_expires_at: trustedDeviceExpiresAt,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      last_login_at: user.last_login_at || new Date().toISOString(),
    },
    bootstrap: buildBootstrapPayload(user),
  });
});

apiRouter.post('/auth/logout', async (req: Request, res: Response) => {
  if (!isCookieRequestCsrfSafe(req)) {
    return res.status(403).json({ error: 'Cross-site logout request rejected.' });
  }
  const existingDeviceCookie = getTrustedDeviceCookie(req);
  if (existingDeviceCookie) {
    await dbService.revokeTrustedDeviceByHash(hashTrustedDeviceToken(existingDeviceCookie)).catch(() => {});
  }
  res.setHeader('Set-Cookie', [
    buildAuthCookie(req, '', 0),
    buildTrustedDeviceCookie(req, '', 0),
  ]);
  return res.json({ success: true });
});

// Server-to-Server Protected Public Website Export Endpoint (Authenticated via PUBLIC_SITE_EXPORT_TOKEN)
apiRouter.use('/public-site', publicSiteExportRouter);

// --------------------------------------------------------------------------
// Protected Routes — All endpoints below require a valid authentication token
// --------------------------------------------------------------------------
apiRouter.use(requireAuth);

// Public Website CMS Administrative Endpoints (Restricted to Admin & Super Admin)
apiRouter.use('/public-site/admin', publicSiteAdminRouter);

// Issue short-lived single-use SSE stream ticket (30s TTL) so EventSource never sends JWTs in URLs
apiRouter.post('/events/ticket', (req: Request, res: Response) => {
  const user = (req as any).user;
  const ticket = createSseTicket(user.id);
  return res.json({ ticket });
});

apiRouter.get('/auth/me', (req: Request, res: Response) => {
  const user = (req as any).user;
  const activeToken = (req as any).activeToken || '';
  const trustedDeviceExpiresAt = (req as any).trustedDeviceExpiresAt || null;

  return res.json({
    token: activeToken || undefined,
    trusted_device_expires_at: trustedDeviceExpiresAt,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      last_login_at: user.last_login_at || null,
      created_at: user.created_at,
    },
  });
});

// List active trusted devices for the signed-in user (never exposes raw tokens or hashes)
apiRouter.get('/auth/trusted-devices', (req: Request, res: Response) => {
  const user = (req as any).user;
  const rawDeviceCookie = getTrustedDeviceCookie(req);
  const currentHash = rawDeviceCookie ? hashTrustedDeviceToken(rawDeviceCookie) : '';
  const devices = dbService.getTrustedDevicesForUser(user.id).map((d) => ({
    id: d.id,
    device_name: d.device_name,
    ip_address: d.ip_address || null,
    last_used_at: d.last_used_at,
    expires_at: d.expires_at,
    created_at: d.created_at,
    is_current: Boolean(currentHash && d.device_token_hash === currentHash),
  }));
  return res.json({ devices, ttl_days: TRUSTED_DEVICE_TTL_DAYS });
});

// Revoke a single trusted device belonging to the signed-in user
apiRouter.delete('/auth/trusted-devices/:id', async (req: Request, res: Response) => {
  const user = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid device ID' });
  }

  const rawDeviceCookie = getTrustedDeviceCookie(req);
  const currentHash = rawDeviceCookie ? hashTrustedDeviceToken(rawDeviceCookie) : '';
  const target = dbService.getTrustedDevicesForUser(user.id).find((d) => d.id === id);
  if (!target) {
    return res.status(404).json({ error: 'Trusted device not found' });
  }

  const isCurrent = Boolean(currentHash && target.device_token_hash === currentHash);
  await dbService.revokeTrustedDeviceById(user.id, id);

  if (isCurrent) {
    appendSetCookie(res, buildAuthCookie(req, '', 0));
    appendSetCookie(res, buildTrustedDeviceCookie(req, '', 0));
  }

  return res.json({ success: true, removed_current: isCurrent, message: 'Device removed.' });
});

// Revoke all other trusted devices belonging to the signed-in user
apiRouter.post('/auth/trusted-devices/revoke-others', async (req: Request, res: Response) => {
  const user = (req as any).user;
  const rawDeviceCookie = getTrustedDeviceCookie(req);
  const currentHash = rawDeviceCookie ? hashTrustedDeviceToken(rawDeviceCookie) : null;
  const removed = await dbService.revokeAllTrustedDevicesForUser(user.id, currentHash);
  return res.json({
    success: true,
    revoked_count: removed,
    message: removed > 0 ? `Signed out ${removed} other trusted ${removed === 1 ? 'device' : 'devices'}.` : 'No other trusted devices were active.',
  });
});

function buildBootstrapPayload(currentUser: any) {
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const dataVersion = dbService.getDataVersion();
  const cacheKey = `bootstrap_${isSuperAdmin ? 'super' : 'staff'}_v${dataVersion}`;

  const cached = getCachedReference<any>(cacheKey);
  if (cached) {
    return cached;
  }

  const allUsers = dbService.getUsers();
  const usersPayload = isSuperAdmin
    ? allUsers
    : allUsers
        .filter((u) => u.is_active === 1)
        .map((u) => ({
          id: u.id,
          name: u.name,
          role: u.role,
        }));

  const payload = {
    dataVersion,
    metrics: dbService.getDashboardMetrics(),
    clients: dbService.getClients(),
    applications: dbService.getApplications(),
    tasks: dbService.getTasks(),
    hotels: dbService.getHotels(),
    hotelBookings: dbService.getHotelBookings(),
    followUps: dbService.getFollowUps(),
    visaTypes: dbService.getVisaTypes(),
    countries: dbService.getCountries(),
    customFields: dbService.getCustomFields(),
    requirementTags: dbService.getRequirementTags(),
    dbStatus: dbService.getStatus(),
    users: usersPayload,
  };

  setCachedReference(cacheKey, payload, 15000);
  return payload;
}

// Unified Bootstrap Endpoint — Fetches all core workspace datasets in 1 HTTP request
// Uses versioned micro-caching so repeated polls / multi-tab loads return in <1ms
apiRouter.get('/bootstrap', (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  return res.json(buildBootstrapPayload(currentUser));
});

apiRouter.post('/auth/change-password', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { current_password, new_password } = req.body || {};

  if (
    typeof current_password !== 'string' ||
    typeof new_password !== 'string' ||
    !current_password ||
    !new_password ||
    current_password.length > 256
  ) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }

  const isCurrentValid = verifyPassword(current_password, currentUser.password_hash);
  if (!isCurrentValid) {
    // Return 400 (not 401) so the user's active session is not forcibly logged out on a typo
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  const strength = validatePasswordStrength(new_password);
  if (!strength.valid) {
    return res.status(400).json({ error: strength.reason });
  }

  const newHash = hashPassword(new_password);
  await dbService.updateUser(currentUser.id, { password_hash: newHash }, currentUser.id);
  // Revoke all trusted devices after a password change so other devices must re-authenticate
  await dbService.revokeAllTrustedDevicesForUser(currentUser.id);
  appendSetCookie(res, buildTrustedDeviceCookie(req, '', 0));

  return res.json({ message: 'Password changed successfully. Trusted devices have been reset for security.' });
});

// --------------------------------------------------------------------------
// Passport Scanner Endpoint (High-Accuracy Multimodal + Fallback)
// --------------------------------------------------------------------------
apiRouter.post('/scan-passport', async (req: Request, res: Response) => {
  try {
    const { image, imageData, mimeType, engine } = req.body;
    const targetImage = image || imageData;
    if (!targetImage) {
      return res.status(400).json({ error: 'No image provided for passport scan' });
    }

    const { scanPassportDocument } = await import('../services/passportScanner.ts');
    const result = await scanPassportDocument(targetImage, mimeType, engine || 'auto');
    return res.json(result);
  } catch (err: any) {
    console.error('[API /scan-passport] Error:', err);
    return res.status(500).json({
      error: err?.expose ? err.message : 'Failed to scan passport image. Please try again.',
    });
  }
});

// --------------------------------------------------------------------------
// Client Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/clients', (req: Request, res: Response) => {
  const { search, country, page, limit, sortBy, sortOrder } = req.query;

  if (page !== undefined || limit !== undefined) {
    const result = dbService.getClientsPaginated({
      search: typeof search === 'string' ? search : undefined,
      country: typeof country === 'string' ? country : undefined,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 25,
      sortBy: typeof sortBy === 'string' ? sortBy : undefined,
      sortOrder: sortOrder === 'asc' || sortOrder === 'desc' ? sortOrder : undefined,
    });
    return res.json(result);
  }

  const clients = dbService.getClients(
    typeof search === 'string' ? search : undefined,
    typeof country === 'string' ? country : undefined
  );
  return res.json(clients);
});

apiRouter.post('/clients/check-duplicate', (req: Request, res: Response) => {
  const { passport_number, full_name } = req.body;
  if (!passport_number) {
    return res.status(400).json({ error: 'Passport number is required for duplicate check' });
  }
  const result = dbService.checkDuplicate(passport_number, full_name);
  return res.json(result);
});

apiRouter.get('/clients/next-serial', (req: Request, res: Response) => {
  const result = dbService.getNextClientSerial();
  return res.json(result);
});

apiRouter.get('/clients/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid client ID' });
  }
  const client = dbService.getClientById(id);
  if (!client) {
    return res.status(404).json({ error: 'Client not found' });
  }
  return res.json(client);
});

apiRouter.post('/clients', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const {
    client_id,
    full_name,
    passport_number,
    country,
    phone,
    whatsapp,
    email,
    date_of_birth,
    address,
    occupation,
    notes,
    google_drive_url,
    photo_url,
    ignore_duplicate,
    custom_fields,
  } = req.body;

  if (!full_name || !passport_number || !country) {
    return res.status(400).json({ error: 'Full Name, Passport Number, and Country are required' });
  }

  // Duplicate check unless explicitly acknowledged
  if (!ignore_duplicate) {
    const dupCheck = dbService.checkDuplicate(passport_number, full_name);
    if (dupCheck.has_duplicate) {
      return res.status(409).json({
        error: 'Possible existing client found with this passport number or name.',
        matches: dupCheck.matches,
      });
    }
  }

  const client = await dbService.createClient(
    {
      client_id,
      full_name,
      passport_number,
      country,
      phone,
      whatsapp,
      email,
      date_of_birth,
      address,
      occupation,
      notes,
      google_drive_url,
      photo_url,
      custom_fields,
    },
    currentUser.id
  );

  return res.status(201).json(client);
});

apiRouter.put('/clients/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid client ID' });
  }
  const updated = await dbService.updateClient(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Client not found' });
  }
  return res.json(updated);
});

apiRouter.delete('/clients/:id', async (req: Request, res: Response) => {
  try {
    const currentUser = (req as any).user;
    const id = parsePositiveId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'Invalid client ID' });
    }
    const success = await dbService.deleteClient(id, currentUser.id);
    if (!success) {
      return res.status(404).json({ error: 'Client not found' });
    }
    return res.json({ message: 'Client deleted successfully' });
  } catch (err: any) {
    console.error('[API] Error deleting client:', err);
    const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
    return res.status(status).json({
      error: err?.expose ? err.message : 'Failed to delete client. Please try again.',
    });
  }
});

// --------------------------------------------------------------------------
// Visa Applications Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/applications', (req: Request, res: Response) => {
  const { status, visa_type_id, staff_id, search, page, limit } = req.query;

  if (page !== undefined || limit !== undefined) {
    const result = dbService.getApplicationsPaginated({
      status: typeof status === 'string' ? status : undefined,
      visa_type_id: visa_type_id ? Number(visa_type_id) : undefined,
      staff_id: staff_id ? Number(staff_id) : undefined,
      search: typeof search === 'string' ? search : undefined,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 25,
    });
    return res.json(result);
  }

  const list = dbService.getApplications({
    status: typeof status === 'string' ? status : undefined,
    visa_type_id: visa_type_id ? Number(visa_type_id) : undefined,
    staff_id: staff_id ? Number(staff_id) : undefined,
    search: typeof search === 'string' ? search : undefined,
  });
  return res.json(list);
});

apiRouter.get('/applications/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid application ID' });
  }
  const app = dbService.getApplicationById(id);
  if (!app) {
    return res.status(404).json({ error: 'Application not found' });
  }
  return res.json(app);
});

apiRouter.post('/applications', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { client_id, visa_type_id, status, delivery_date, notes, assigned_user_id } = req.body;

  if (!client_id || !visa_type_id) {
    return res.status(400).json({ error: 'Client and Visa Type are required' });
  }

  const app = await dbService.createApplication(
    {
      client_id: Number(client_id),
      visa_type_id: Number(visa_type_id),
      status,
      delivery_date,
      notes,
      assigned_user_id: assigned_user_id ? Number(assigned_user_id) : undefined,
    },
    currentUser.id
  );

  return res.status(201).json(app);
});

apiRouter.patch('/applications/:id/status', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid application ID' });
  }
  const { status, delivery_date, notes } = req.body;

  if (!status) {
    return res.status(400).json({ error: 'Status is required' });
  }

  const updated = await dbService.updateApplicationStatus(
    id,
    status,
    delivery_date,
    notes,
    currentUser.id
  );

  if (!updated) {
    return res.status(404).json({ error: 'Application not found' });
  }

  return res.json(updated);
});

apiRouter.patch('/applications/batch-status', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { applicationIds, status, deliveryDate, notes } = req.body;

  if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
    return res.status(400).json({ error: 'Please select at least one application to update' });
  }

  if (!status) {
    return res.status(400).json({ error: 'Target status is required' });
  }

  const result = await dbService.batchUpdateApplicationStatus(
    applicationIds.map(id => Number(id)),
    status,
    deliveryDate,
    notes,
    currentUser.id
  );

  return res.json({
    message: result.message,
    count: result.updatedCount,
  });
});

apiRouter.put('/applications/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid application ID' });
  }
  const updated = await dbService.updateApplication(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Application not found' });
  }
  broadcastDataChange('data_changed', { endpoint: req.path, applicationId: id });
  return res.json(updated);
});

apiRouter.delete('/applications/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid application ID' });
  }
  const ok = await dbService.deleteApplication(id, currentUser.id);
  if (!ok) {
    return res.status(404).json({ error: 'Application not found' });
  }
  return res.json({ success: true, message: 'Application deleted successfully' });
});

// --------------------------------------------------------------------------
// Tasks Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/tasks', (req: Request, res: Response) => {
  const { status, priority, user_id, client_id, due_date } = req.query;
  const list = dbService.getTasks({
    status: typeof status === 'string' ? status : undefined,
    priority: typeof priority === 'string' ? priority : undefined,
    user_id: user_id ? Number(user_id) : undefined,
    client_id: client_id ? Number(client_id) : undefined,
    due_date: typeof due_date === 'string' ? due_date : undefined,
  });
  return res.json(list);
});

apiRouter.post('/tasks', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { title, description, client_id, application_id, assigned_user_id, due_date, priority } = req.body;

  if (!title || !due_date) {
    return res.status(400).json({ error: 'Task Title and Due Date are required' });
  }

  const task = await dbService.createTask(
    {
      title,
      description,
      client_id: client_id ? Number(client_id) : null,
      application_id: application_id ? Number(application_id) : null,
      assigned_user_id: assigned_user_id ? Number(assigned_user_id) : currentUser.id,
      due_date,
      priority,
    },
    currentUser.id
  );

  return res.status(201).json(task);
});

apiRouter.put('/tasks/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid task ID' });
  }
  const updated = await dbService.updateTask(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Task not found' });
  }
  return res.json(updated);
});

apiRouter.patch('/tasks/:id/toggle', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid task ID' });
  }
  const currentTask = dbService.getTaskById(id);
  if (!currentTask) {
    return res.status(404).json({ error: 'Task not found' });
  }
  const nextStatus = currentTask.status === 'Completed' ? 'Pending' : 'Completed';
  const updated = await dbService.updateTask(id, { status: nextStatus }, currentUser.id);
  return res.json(updated);
});

apiRouter.delete('/tasks/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid task ID' });
  }
  await dbService.deleteTask(id, currentUser.id);
  return res.json({ message: 'Task deleted successfully' });
});

// --------------------------------------------------------------------------
// Calendar Endpoint
// --------------------------------------------------------------------------
apiRouter.get('/calendar', (req: Request, res: Response) => {
  const tasks = dbService.getTasks();
  return res.json(tasks);
});

// --------------------------------------------------------------------------
// Comments Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/comments', (req: Request, res: Response) => {
  const { client_id, application_id } = req.query;
  if (!client_id) {
    return res.status(400).json({ error: 'client_id is required' });
  }
  const comments = dbService.getComments(
    Number(client_id),
    application_id ? Number(application_id) : undefined
  );
  return res.json(comments);
});

apiRouter.post('/comments', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { client_id, application_id, message } = req.body;

  if (!client_id || !message) {
    return res.status(400).json({ error: 'client_id and message are required' });
  }

  const comment = await dbService.createComment({
    client_id: Number(client_id),
    application_id: application_id ? Number(application_id) : null,
    user_id: currentUser.id,
    message,
  });

  return res.status(201).json(comment);
});

apiRouter.put('/comments/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid comment ID' });
  }

  const existing = dbService.getCommentById(id);
  if (!existing) {
    return res.status(404).json({ error: 'Comment not found' });
  }
  const isOwnerOrAdmin =
    Number(existing.user_id) === Number(currentUser.id) ||
    currentUser.role === 'super_admin' ||
    currentUser.role === 'admin';
  if (!isOwnerOrAdmin) {
    return res.status(403).json({ error: 'You can only edit your own internal notes.' });
  }

  const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!rawMessage) {
    return res.status(400).json({ error: 'Comment message is required' });
  }
  if (rawMessage.length > 5000) {
    return res.status(400).json({ error: 'Comment message is too long (max 5000 characters)' });
  }

  try {
    const updated = await dbService.updateComment(id, rawMessage, currentUser.id);
    if (!updated) {
      return res.status(404).json({ error: 'Comment not found' });
    }
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update comment' });
  }
});

apiRouter.delete('/comments/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid comment ID' });
  }

  const existing = dbService.getCommentById(id);
  if (!existing) {
    return res.status(404).json({ error: 'Comment not found' });
  }
  const isOwnerOrAdmin =
    Number(existing.user_id) === Number(currentUser.id) ||
    currentUser.role === 'super_admin' ||
    currentUser.role === 'admin';
  if (!isOwnerOrAdmin) {
    return res.status(403).json({ error: 'You can only delete your own internal notes.' });
  }

  const deleted = await dbService.deleteComment(id, currentUser.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Comment not found' });
  }
  return res.json({ success: true, message: 'Comment deleted successfully' });
});

// --------------------------------------------------------------------------
// Custom Fields Endpoints (Super Admin)
// --------------------------------------------------------------------------
apiRouter.get('/custom-fields', (req: Request, res: Response) => {
  const { active_only } = req.query;
  const cacheKey = `custom_fields_${active_only === 'true'}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const fields = dbService.getCustomFields(active_only === 'true');
  setCachedReference(cacheKey, fields, 60000);
  return res.json(fields);
});

apiRouter.post('/custom-fields', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;

  const { field_name, field_label, field_type, field_options, is_required, display_order } = req.body;
  if (!field_name || !field_label || !field_type) {
    return res.status(400).json({ error: 'Field name, label, and type are required' });
  }

  const field = await dbService.createCustomField(
    { field_name, field_label, field_type, field_options, is_required, display_order },
    currentUser.id
  );
  invalidateReferenceCache('custom_fields_');
  return res.status(201).json(field);
});

apiRouter.put('/custom-fields/:id', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;

  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid custom field ID' });
  }
  const updated = await dbService.updateCustomField(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Field not found' });
  }
  invalidateReferenceCache('custom_fields_');
  return res.json(updated);
});

apiRouter.delete('/custom-fields/:id', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;

  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid custom field ID' });
  }
  const success = await dbService.deleteCustomField(id, currentUser.id);
  if (!success) {
    return res.status(404).json({ error: 'Field not found' });
  }
  invalidateReferenceCache('custom_fields_');
  return res.json({ message: 'Field deleted successfully' });
});

// --------------------------------------------------------------------------
// Client Email Text Templates Endpoints (Admin & Super Admin manage, all staff read)
// --------------------------------------------------------------------------
apiRouter.get('/email-templates', (req: Request, res: Response) => {
  const { active_only } = req.query;
  const cacheKey = `email_templates_${active_only === 'true'}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const templates = dbService.getEmailTemplates(active_only === 'true');
  setCachedReference(cacheKey, templates, 60000);
  return res.json(templates);
});

apiRouter.post('/email-templates', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { name, category, subject, body, is_active, display_order } = req.body;

  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Template name is required' });
  }
  if (!body || typeof body !== 'string' || !body.trim()) {
    return res.status(400).json({ error: 'Email body text is required' });
  }

  const created = await dbService.createEmailTemplate(
    {
      name: name.trim(),
      category: typeof category === 'string' && category.trim() ? category.trim() : 'General',
      subject: typeof subject === 'string' ? subject.trim() : '',
      body,
      is_active: is_active !== undefined ? (Number(is_active) ? 1 : 0) : 1,
      display_order: display_order !== undefined ? Number(display_order) : undefined,
    },
    currentUser.id
  );
  invalidateReferenceCache('email_templates_');
  return res.status(201).json(created);
});

apiRouter.put('/email-templates/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid email template ID' });
  }

  const { name, category, subject, body, is_active, display_order } = req.body;
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'Template name cannot be empty' });
  }
  if (body !== undefined && (typeof body !== 'string' || !body.trim())) {
    return res.status(400).json({ error: 'Email body text cannot be empty' });
  }

  const updated = await dbService.updateEmailTemplate(
    id,
    {
      ...(name !== undefined ? { name: name.trim() } : {}),
      ...(category !== undefined ? { category: String(category).trim() || 'General' } : {}),
      ...(subject !== undefined ? { subject: String(subject).trim() } : {}),
      ...(body !== undefined ? { body: String(body) } : {}),
      ...(is_active !== undefined ? { is_active: Number(is_active) ? 1 : 0 } : {}),
      ...(display_order !== undefined ? { display_order: Number(display_order) } : {}),
    },
    currentUser.id
  );
  if (!updated) {
    return res.status(404).json({ error: 'Email template not found' });
  }
  invalidateReferenceCache('email_templates_');
  return res.json(updated);
});

apiRouter.delete('/email-templates/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid email template ID' });
  }

  const success = await dbService.deleteEmailTemplate(id, currentUser.id);
  if (!success) {
    return res.status(404).json({ error: 'Email template not found' });
  }
  invalidateReferenceCache('email_templates_');
  return res.json({ message: 'Email template deleted successfully' });
});

// --------------------------------------------------------------------------
// Visa Types Endpoints (Admin & Super Admin)
// --------------------------------------------------------------------------
apiRouter.get('/visa-types', (req: Request, res: Response) => {
  const { active_only } = req.query;
  const cacheKey = `visa_types_${active_only === 'true'}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const list = dbService.getVisaTypes(active_only === 'true');
  setCachedReference(cacheKey, list, 60000);
  return res.json(list);
});

apiRouter.post('/visa-types', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;

  const { name, description } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Visa type name is required' });
  }

  const vt = await dbService.createVisaType(
    { name: String(name).trim(), description: description ? String(description).trim() : null },
    currentUser.id
  );
  invalidateReferenceCache('visa_types_');
  return res.status(201).json(vt);
});

apiRouter.put('/visa-types/reorder', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { ordered_ids } = req.body;
  if (!Array.isArray(ordered_ids) || ordered_ids.length === 0) {
    return res.status(400).json({ error: 'ordered_ids array is required' });
  }
  const cleanIds = ordered_ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  const reordered = await dbService.reorderVisaTypes(cleanIds, currentUser.id);
  invalidateReferenceCache('visa_types_');
  return res.json(reordered);
});

apiRouter.put('/visa-types/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;

  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid visa type ID' });
  }
  const updated = await dbService.updateVisaType(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Visa type not found' });
  }
  invalidateReferenceCache('visa_types_');
  return res.json(updated);
});

apiRouter.delete('/visa-types/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;

  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid visa type ID' });
  }
  try {
    const success = await dbService.deleteVisaType(id, currentUser.id);
    if (!success) {
      return res.status(404).json({ error: 'Visa type not found' });
    }
    invalidateReferenceCache('visa_types_');
    return res.json({ message: 'Visa type deleted' });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Cannot delete visa type' });
  }
});

// --------------------------------------------------------------------------
// Countries Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/countries', (req: Request, res: Response) => {
  const { active_only } = req.query;
  const cacheKey = `countries_${active_only === 'true'}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const list = dbService.getCountries(active_only === 'true');
  setCachedReference(cacheKey, list, 60000);
  return res.json(list);
});

apiRouter.post('/countries', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { name, code } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Country name is required' });
  }

  const country = await dbService.createCountry({ name: name.trim(), code }, currentUser.id);
  invalidateReferenceCache('countries_');
  return res.status(201).json(country);
});

apiRouter.put('/countries/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid country ID' });
  }
  const updated = await dbService.updateCountry(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Country not found' });
  }
  invalidateReferenceCache('countries_');
  return res.json(updated);
});

apiRouter.delete('/countries/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid country ID' });
  }
  const success = await dbService.deleteCountry(id, currentUser.id);
  if (!success) {
    return res.status(404).json({ error: 'Country not found' });
  }
  invalidateReferenceCache('countries_');
  return res.json({ message: 'Country deleted' });
});

// --------------------------------------------------------------------------
// Custom Reminder Tags Endpoints (Visa / Nationality Requirement Rules)
// --------------------------------------------------------------------------
apiRouter.get('/requirement-tags', (req: Request, res: Response) => {
  const { active_only } = req.query;
  const cacheKey = `requirement_tags_${active_only === 'true'}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const list = dbService.getRequirementTags(active_only === 'true');
  setCachedReference(cacheKey, list, 60000);
  return res.json(list);
});

apiRouter.post('/requirement-tags', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { tag_label, description, countries, visa_type_ids, visa_keywords, color_theme, is_active } = req.body || {};

  if (!tag_label || !String(tag_label).trim()) {
    return res.status(400).json({ error: 'Reminder tag label is required' });
  }
  if (String(tag_label).trim().length > 150) {
    return res.status(400).json({ error: 'Reminder tag label cannot exceed 150 characters' });
  }

  const tag = await dbService.createRequirementTag(
    {
      tag_label: String(tag_label).trim(),
      description: description ? String(description).trim().slice(0, 500) : null,
      countries: Array.isArray(countries) ? countries : [],
      visa_type_ids: Array.isArray(visa_type_ids) ? visa_type_ids : [],
      visa_keywords: Array.isArray(visa_keywords) ? visa_keywords : [],
      color_theme,
      is_active: is_active !== undefined ? (Number(is_active) ? 1 : 0) : 1,
    },
    currentUser.id
  );
  invalidateReferenceCache('requirement_tags_');
  return res.status(201).json(tag);
});

apiRouter.put('/requirement-tags/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid reminder tag ID' });
  }

  const { tag_label, description, countries, visa_type_ids, visa_keywords, color_theme, is_active } = req.body || {};
  if (tag_label !== undefined && !String(tag_label).trim()) {
    return res.status(400).json({ error: 'Reminder tag label cannot be empty' });
  }

  const updated = await dbService.updateRequirementTag(
    id,
    {
      ...(tag_label !== undefined ? { tag_label: String(tag_label).trim().slice(0, 150) } : {}),
      ...(description !== undefined ? { description: description ? String(description).trim().slice(0, 500) : null } : {}),
      ...(Array.isArray(countries) ? { countries } : {}),
      ...(Array.isArray(visa_type_ids) ? { visa_type_ids } : {}),
      ...(Array.isArray(visa_keywords) ? { visa_keywords } : {}),
      ...(color_theme !== undefined ? { color_theme } : {}),
      ...(is_active !== undefined ? { is_active: Number(is_active) ? 1 : 0 } : {}),
    },
    currentUser.id
  );
  if (!updated) {
    return res.status(404).json({ error: 'Reminder tag not found' });
  }
  invalidateReferenceCache('requirement_tags_');
  return res.json(updated);
});

apiRouter.delete('/requirement-tags/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid reminder tag ID' });
  }

  const deleted = await dbService.deleteRequirementTag(id, currentUser.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Reminder tag not found' });
  }
  invalidateReferenceCache('requirement_tags_');
  return res.json({ message: 'Reminder tag deleted successfully' });
});

// --------------------------------------------------------------------------
// User Management Endpoints (Super Admin)
// --------------------------------------------------------------------------
apiRouter.get('/users', (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const cacheKey = `users_${isSuperAdmin ? 'admin' : 'staff'}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const users = dbService.getUsers();

  // If super admin, return full user management data
  if (isSuperAdmin) {
    setCachedReference(cacheKey, users, 45000);
    return res.json(users);
  }

  // Non-super-admin staff can only see active staff members for assignment purposes
  const directory = users
    .filter(u => u.is_active === 1)
    .map(u => ({
      id: u.id,
      name: u.name,
      role: u.role,
    }));
  setCachedReference(cacheKey, directory, 45000);
  return res.json(directory);
});

apiRouter.post('/users', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { name, email, password, role } = req.body;

  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: 'Name, email, password, and role are required' });
  }

  const validRoles = ['super_admin', 'admin', 'staff'];
  if (!validRoles.includes(role)) {
    return res.status(400).json({ error: 'Invalid user role specified' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const existing = dbService.getUserByEmail(normalizedEmail);
  if (existing) {
    return res.status(409).json({ error: 'A user account with this email address already exists' });
  }

  // Password validation
  const strength = validatePasswordStrength(password);
  if (!strength.valid) {
    return res.status(400).json({ error: strength.reason });
  }

  const user = await dbService.createUser({
    name: name.trim(),
    email: normalizedEmail,
    password_hash: hashPassword(password),
    role,
    is_active: 1,
  }, currentUser.id);

  return res.status(201).json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    is_active: user.is_active,
    last_login_at: user.last_login_at || null,
    created_at: user.created_at,
  });
});

apiRouter.put('/users/:id', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }
  const { name, email, password, role, is_active } = req.body;

  const targetUser = dbService.getUserById(id);
  if (!targetUser) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Prevent self-deactivation or self-demotion
  if (currentUser.id === id) {
    if (is_active !== undefined && is_active === 0) {
      return res.status(400).json({ error: 'You cannot deactivate your own Super Admin account' });
    }
    if (role !== undefined && role !== 'super_admin') {
      return res.status(400).json({ error: 'You cannot demote your own Super Admin role' });
    }
  }

  const dataToUpdate: any = {};
  if (name !== undefined) dataToUpdate.name = String(name).trim();
  if (email !== undefined) {
    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = dbService.getUserByEmail(normalizedEmail);
    if (existing && existing.id !== id) {
      return res.status(409).json({ error: 'Another user account already uses this email address' });
    }
    dataToUpdate.email = normalizedEmail;
  }
  if (role !== undefined) {
    const validRoles = ['super_admin', 'admin', 'staff'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ error: 'Invalid user role' });
    }
    dataToUpdate.role = role;
  }
  if (is_active !== undefined) {
    dataToUpdate.is_active = is_active ? 1 : 0;
  }
  if (password && String(password).trim().length > 0) {
    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      return res.status(400).json({ error: strength.reason });
    }
    dataToUpdate.password_hash = hashPassword(password);
  }

  const updated = await dbService.updateUser(id, dataToUpdate, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'User not found' });
  }

  // Immediately revoke trusted devices if an admin resets a user's password or deactivates their account
  if (dataToUpdate.password_hash || dataToUpdate.is_active === 0) {
    await dbService.revokeAllTrustedDevicesForUser(id);
  }

  return res.json({
    id: updated.id,
    name: updated.name,
    email: updated.email,
    role: updated.role,
    is_active: updated.is_active,
    last_login_at: updated.last_login_at || null,
    created_at: updated.created_at,
  });
});

apiRouter.delete('/users/:id', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  if (id === currentUser.id) {
    return res.status(400).json({ error: 'You cannot delete your own account while logged in.' });
  }

  try {
    const success = await dbService.deleteUser(id, currentUser.id);
    if (!success) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json({ message: 'User account removed successfully' });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Cannot delete user account' });
  }
});

// --------------------------------------------------------------------------
// Data Cleanup & Historical Purge Endpoints (Super Admin Only)
// Preserves All Client Profile Information
// --------------------------------------------------------------------------
apiRouter.post('/data-cleanup/preview', requireSuperAdmin, (req: Request, res: Response) => {
  const { startDate, endDate, targets } = req.body;

  if (!targets || typeof targets !== 'object') {
    return res.status(400).json({ error: 'Please specify target data categories to clean up' });
  }

  const preview = dbService.previewPurgeData({
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    targets: {
      applications: Boolean(targets.applications),
      hotel_bookings: Boolean(targets.hotel_bookings),
      tasks: Boolean(targets.tasks),
      follow_ups: Boolean(targets.follow_ups),
      status_history: Boolean(targets.status_history),
      activity_logs: Boolean(targets.activity_logs),
    },
  });

  return res.json(preview);
});

apiRouter.post('/data-cleanup/purge', requireSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { startDate, endDate, targets, confirmation } = req.body;

  if (confirmation !== 'DELETE' && confirmation !== 'PURGE' && confirmation !== true) {
    return res.status(400).json({
      error: 'Explicit purge confirmation required. Please confirm the deletion action.',
    });
  }

  if (!targets || typeof targets !== 'object') {
    return res.status(400).json({ error: 'Please specify target data categories to purge' });
  }

  const hasAnyTarget = Boolean(
    targets.applications ||
      targets.hotel_bookings ||
      targets.tasks ||
      targets.follow_ups ||
      targets.status_history ||
      targets.activity_logs
  );

  if (!hasAnyTarget) {
    return res.status(400).json({ error: 'Please select at least one data category to delete.' });
  }

  const result = await dbService.purgeData(
    {
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      targets: {
        applications: Boolean(targets.applications),
        hotel_bookings: Boolean(targets.hotel_bookings),
        tasks: Boolean(targets.tasks),
        follow_ups: Boolean(targets.follow_ups),
        status_history: Boolean(targets.status_history),
        activity_logs: Boolean(targets.activity_logs),
      },
    },
    currentUser.id
  );

  broadcastDataChange('data_changed', { endpoint: req.path, purged: result.purged_counts });

  return res.json(result);
});

// --------------------------------------------------------------------------
// Dashboard & Activity Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/dashboard', (_req: Request, res: Response) => {
  const cacheKey = `dashboard_v${dbService.getDataVersion()}`;
  const cached = getCachedReference<any>(cacheKey);
  if (cached) return res.json(cached);

  const metrics = dbService.getDashboardMetrics();
  setCachedReference(cacheKey, metrics, 15000);
  return res.json(metrics);
});

apiRouter.get('/activity', (req: Request, res: Response) => {
  const limit = req.query.limit ? Number(req.query.limit) : 25;
  const logs = dbService.getActivityLogs(limit);
  return res.json(logs);
});

// --------------------------------------------------------------------------
// Database Status & SQL Backup / Restore Engine
// --------------------------------------------------------------------------
apiRouter.get('/db/status', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const isAdmin = currentUser?.role === 'super_admin' || currentUser?.role === 'admin';
  const force = req.query.force === 'true' && isAdmin;
  if (force) {
    await dbService.syncFromMySQL(true);
  } else {
    dbService.triggerBackgroundSync();
  }
  const status = dbService.getStatus();
  return res.json(status);
});

apiRouter.post('/db/sync', requireAdminOrSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const status = await dbService.syncFromMySQL(true);
    return res.json({
      message: 'Successfully synchronized live database records from MySQL',
      status,
    });
  } catch (err: any) {
    console.error('[API /db/sync] Error:', err);
    return res.status(500).json({ error: err?.expose ? err.message : 'Failed to synchronize records from database.' });
  }
});

apiRouter.get('/db/backup', requireSuperAdmin, (_req: Request, res: Response) => {
  try {
    const sqlDump = dbService.generateFullSqlDump();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `sn_travels_full_backup_${timestamp}.sql`;

    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(sqlDump);
  } catch (err: any) {
    console.error('[API /db/backup] Error:', err);
    return res.status(500).json({ error: 'Failed to generate database backup.' });
  }
});

apiRouter.post('/db/restore', requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const currentUser = (req as any).user;
    const { dumpContent } = req.body;
    if (!dumpContent || typeof dumpContent !== 'string') {
      return res.status(400).json({ error: 'No SQL backup data provided for restoration' });
    }

    const result = await dbService.restoreFromSqlDump(dumpContent, currentUser.id);
    return res.json({
      message: 'Database restored successfully from backup',
      restored: result.restored,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to restore database from backup file' });
  }
});

apiRouter.get('/db/schema-sql', requireSuperAdmin, (_req: Request, res: Response) => {
  try {
    const schemaPath = path.resolve(process.cwd(), 'database/schema.sql');
    if (fs.existsSync(schemaPath)) {
      const sql = fs.readFileSync(schemaPath, 'utf-8');
      return res.type('text/plain').send(sql);
    }
    return res.status(404).send('-- schema.sql not found');
  } catch (err: any) {
    console.error('[API /db/schema-sql] Error:', err);
    return res.status(500).send('Error reading schema SQL.');
  }
});

apiRouter.get('/db/seed-sql', requireSuperAdmin, (_req: Request, res: Response) => {
  try {
    const seedPath = path.resolve(process.cwd(), 'database/seed.sql');
    if (fs.existsSync(seedPath)) {
      const sql = fs.readFileSync(seedPath, 'utf-8');
      return res.type('text/plain').send(sql);
    }
    return res.status(404).send('-- seed.sql not found');
  } catch (err: any) {
    console.error('[API /db/seed-sql] Error:', err);
    return res.status(500).send('Error reading seed SQL.');
  }
});

// --------------------------------------------------------------------------
// Security & Secret Login URL Endpoints (Admin / Super Admin)
// --------------------------------------------------------------------------
apiRouter.get('/settings/secret-login-url', (req: Request, res: Response) => {
  const user = (req as any).user;
  if (user.role !== 'super_admin' && user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrative privileges required.' });
  }

  const settings = dbService.getSecretLoginSettings();
  return res.json(settings);
});

apiRouter.post('/settings/secret-login-url', async (req: Request, res: Response) => {
  const user = (req as any).user;
  if (user.role !== 'super_admin' && user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrative privileges required.' });
  }

  const { enabled, secretKey } = req.body;
  const isEnabled = Boolean(enabled);
  const cleanKey = String(secretKey || '').trim().toLowerCase();

  if (isEnabled && cleanKey.length < 3) {
    return res.status(400).json({
      error: 'Secret URL key must be at least 3 characters long.',
    });
  }

  const updated = await dbService.updateSecretLoginSettings(isEnabled, cleanKey || 'sn-secure-staff-2026', user.id);
  return res.json({
    message: 'Secret Login URL configuration updated successfully',
    ...updated,
  });
});

// --------------------------------------------------------------------------
// Hotel Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/hotels', (req: Request, res: Response) => {
  const activeOnly = req.query.active_only === 'true';
  const cacheKey = `hotels_${activeOnly}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const hotels = dbService.getHotels(activeOnly);
  setCachedReference(cacheKey, hotels, 60000);
  return res.json(hotels);
});

apiRouter.get('/hotels/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid hotel ID' });
  }
  const hotel = dbService.getHotelById(id);
  if (!hotel) {
    return res.status(404).json({ error: 'Hotel not found' });
  }
  return res.json(hotel);
});

apiRouter.post('/hotels', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { name, city, address, star_rating, phone, email, notes } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Hotel name is required' });
  }

  const hotel = await dbService.createHotel(
    { name, city, address, star_rating, phone, email, notes },
    currentUser.id
  );
  invalidateReferenceCache('hotels_');
  return res.status(201).json(hotel);
});

apiRouter.put('/hotels/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid hotel ID' });
  }
  const updated = await dbService.updateHotel(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Hotel not found' });
  }
  invalidateReferenceCache('hotels_');
  return res.json(updated);
});

apiRouter.delete('/hotels/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid hotel ID' });
  }
  const ok = await dbService.deleteHotel(id, currentUser.id);
  if (!ok) {
    return res.status(404).json({ error: 'Hotel not found' });
  }
  invalidateReferenceCache('hotels_');
  return res.json({ success: true, message: 'Hotel deleted successfully' });
});

// --------------------------------------------------------------------------
// Hotel Room Types Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/hotels/:id/rooms', (req: Request, res: Response) => {
  const hotelId = parsePositiveId(req.params.id);
  if (!hotelId) {
    return res.status(400).json({ error: 'Invalid hotel ID' });
  }
  const activeOnly = req.query.active_only === 'true';
  const rooms = dbService.getHotelRooms(hotelId, activeOnly);
  return res.json(rooms);
});

apiRouter.post('/hotels/:id/rooms', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const hotelId = parsePositiveId(req.params.id);
  if (!hotelId) {
    return res.status(400).json({ error: 'Invalid hotel ID' });
  }
  const { name, price_per_night, currency, capacity, description } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Room type name is required' });
  }

  const room = await dbService.createHotelRoom(
    hotelId,
    { name, price_per_night, currency, capacity, description },
    currentUser.id
  );
  invalidateReferenceCache('hotels_');
  return res.status(201).json(room);
});

apiRouter.put('/hotel-rooms/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid room type ID' });
  }
  const updated = await dbService.updateHotelRoom(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Room type not found' });
  }
  invalidateReferenceCache('hotels_');
  return res.json(updated);
});

apiRouter.delete('/hotel-rooms/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid room type ID' });
  }
  const ok = await dbService.deleteHotelRoom(id, currentUser.id);
  if (!ok) {
    return res.status(404).json({ error: 'Room type not found' });
  }
  invalidateReferenceCache('hotels_');
  return res.json({ success: true, message: 'Room type deleted successfully' });
});

// --------------------------------------------------------------------------
// Hotel Bookings / Customer Assignment Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/hotel-bookings', (req: Request, res: Response) => {
  const { client_id, hotel_id, status, search } = req.query;
  const bookings = dbService.getHotelBookings({
    clientId: client_id ? parseInt(client_id as string, 10) : undefined,
    hotelId: hotel_id ? parseInt(hotel_id as string, 10) : undefined,
    status: typeof status === 'string' ? status : undefined,
    search: typeof search === 'string' ? search : undefined,
  });
  return res.json(bookings);
});

apiRouter.get('/hotel-bookings/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid booking ID' });
  }
  const booking = dbService.getHotelBookingById(id);
  if (!booking) {
    return res.status(404).json({ error: 'Booking not found' });
  }
  return res.json(booking);
});

apiRouter.post('/hotel-bookings', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const {
    client_id,
    additional_client_ids,
    hotel_id,
    room_type_id,
    room_type_name,
    check_in_date,
    check_out_date,
    guest_count,
    room_count,
    status,
    comment,
    special_requests,
    total_price,
    price_details,
    stay_segments,
    currency,
  } = req.body;

  if (!client_id) {
    return res.status(400).json({ error: 'Please select a customer to assign the hotel' });
  }
  if (!hotel_id) {
    return res.status(400).json({ error: 'Please select a hotel' });
  }
  if (!check_in_date || !check_out_date) {
    return res.status(400).json({ error: 'Check-in and Check-out dates are required' });
  }

  // Validate check-out date is not before check-in date
  if (check_out_date < check_in_date) {
    return res.status(400).json({ error: 'Check-out date cannot be earlier than check-in date' });
  }

  try {
    const booking = await dbService.createHotelBooking(
      {
        client_id: parseInt(client_id, 10),
        additional_client_ids: Array.isArray(additional_client_ids)
          ? additional_client_ids.map((x: any) => parseInt(String(x), 10)).filter((n: number) => !isNaN(n) && n > 0)
          : undefined,
        hotel_id: parseInt(hotel_id, 10),
        room_type_id: room_type_id ? parseInt(room_type_id, 10) : undefined,
        room_type_name,
        check_in_date,
        check_out_date,
        guest_count: guest_count ? parseInt(guest_count, 10) : 1,
        room_count: room_count ? parseInt(room_count, 10) : 1,
        status,
        comment,
        special_requests,
        total_price,
        price_details,
        stay_segments,
        currency,
      },
      currentUser.id
    );
    return res.status(201).json(booking);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to assign hotel booking' });
  }
});

apiRouter.put('/hotel-bookings/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid booking ID' });
  }
  const { check_in_date, check_out_date } = req.body;

  if (check_in_date && check_out_date && check_out_date < check_in_date) {
    return res.status(400).json({ error: 'Check-out date cannot be earlier than check-in date' });
  }

  const updated = await dbService.updateHotelBooking(id, req.body, currentUser.id);
  if (!updated) {
    return res.status(404).json({ error: 'Booking not found' });
  }
  return res.json(updated);
});

apiRouter.delete('/hotel-bookings/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid booking ID' });
  }
  const ok = await dbService.deleteHotelBooking(id, currentUser.id);
  if (!ok) {
    return res.status(404).json({ error: 'Booking not found' });
  }
  return res.json({ success: true, message: 'Hotel booking deleted successfully' });
});

apiRouter.post('/hotel-bookings/batch-delete', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { bookingIds } = req.body;
  if (!Array.isArray(bookingIds) || bookingIds.length === 0) {
    return res.status(400).json({ error: 'Please select at least one hotel booking to delete' });
  }

  let deletedCount = 0;
  for (const rawId of bookingIds) {
    const id = parsePositiveId(String(rawId));
    if (id) {
      const ok = await dbService.deleteHotelBooking(id, currentUser.id);
      if (ok) deletedCount++;
    }
  }

  return res.json({
    success: true,
    deletedCount,
    message: `Deleted ${deletedCount} hotel booking${deletedCount === 1 ? '' : 's'} successfully`,
  });
});

// --------------------------------------------------------------------------
// Recurring Visa Follow-up System Endpoints
// --------------------------------------------------------------------------
apiRouter.get('/follow-ups', (req: Request, res: Response) => {
  const { client_id, status, cadence, search } = req.query;
  const followUps = dbService.getFollowUps({
    clientId: client_id ? parseInt(client_id as string, 10) : undefined,
    status: typeof status === 'string' ? status : undefined,
    cadence: typeof cadence === 'string' ? cadence : undefined,
    search: typeof search === 'string' ? search : undefined,
  });
  return res.json(followUps);
});

apiRouter.get('/follow-ups/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid follow-up ID' });
  }
  const followUp = dbService.getFollowUpById(id);
  if (!followUp) {
    return res.status(404).json({ error: 'Follow-up not found' });
  }
  return res.json(followUp);
});

apiRouter.post('/follow-ups', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const {
    client_id,
    title,
    reason,
    channel,
    cadence,
    due_date,
    notes,
    message_template,
    priority,
    assigned_user_id,
  } = req.body;

  if (!client_id) {
    return res.status(400).json({ error: 'Client is required' });
  }
  if (!due_date) {
    return res.status(400).json({ error: 'Follow-up due date is required' });
  }

  try {
    const followUp = await dbService.createFollowUp({
      client_id: parseInt(client_id, 10),
      title: title ? String(title).trim() : undefined,
      reason: reason ? String(reason).trim() : 'Recurring Visa Renewal Check',
      channel: channel || 'WhatsApp',
      cadence: cadence || '1 Month',
      due_date: String(due_date).slice(0, 10),
      notes: notes ? String(notes).trim() : null,
      message_template: message_template ? String(message_template).trim() : null,
      priority: priority || 'Normal',
      assigned_user_id: assigned_user_id ? parseInt(assigned_user_id, 10) : undefined,
    }, currentUser.id);

    return res.status(201).json(followUp);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to create follow-up' });
  }
});

apiRouter.put('/follow-ups/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid follow-up ID' });
  }
  const {
    title,
    reason,
    channel,
    cadence,
    due_date,
    notes,
    message_template,
    priority,
    status,
    completed_notes,
    assigned_user_id,
  } = req.body;

  try {
    const updated = await dbService.updateFollowUp(id, {
      title,
      reason,
      channel,
      cadence,
      due_date: due_date ? String(due_date).slice(0, 10) : undefined,
      notes,
      message_template,
      priority,
      status,
      completed_notes,
      assigned_user_id: assigned_user_id !== undefined ? (assigned_user_id ? parseInt(assigned_user_id, 10) : null) : undefined,
    }, currentUser.id);

    if (!updated) {
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update follow-up' });
  }
});

apiRouter.post('/follow-ups/:id/complete', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid follow-up ID' });
  }
  const { completed_notes, schedule_next, next_cadence, next_due_date } = req.body;

  try {
    const result = await dbService.completeFollowUp(id, {
      completed_notes,
      schedule_next: Boolean(schedule_next),
      next_cadence,
      next_due_date,
    }, currentUser.id);

    if (!result) {
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    return res.json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to complete follow-up' });
  }
});

apiRouter.delete('/follow-ups/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid follow-up ID' });
  }
  await dbService.deleteFollowUp(id, currentUser.id);
  return res.json({ success: true, message: 'Follow-up deleted successfully' });
});

// --------------------------------------------------------------------------
// Image Proxy Endpoint for Google Drive & External Images
// --------------------------------------------------------------------------
const imageProxyCache = new Map<
  string,
  { buffer: Buffer; contentType: string; expiresAt: number; isLive?: boolean }
>();

apiRouter.get('/proxy-image', async (req: Request, res: Response) => {
  const clientIp = (req.headers['x-forwarded-for'] as string) || req.ip || req.socket.remoteAddress || 'unknown';
  const rl = checkEndpointRateLimit(`proxy_img:${clientIp}`, 120, 60_000);
  if (!rl.allowed) {
    return res.status(429).send('Too many image proxy requests');
  }

  const imageUrl = req.query.url as string;
  if (!imageUrl || typeof imageUrl !== 'string' || imageUrl.length > 2048) {
    return res.status(400).send('Missing or invalid url parameter');
  }

  // Security: Guard against SSRF (Server-Side Request Forgery)
  if (!isSafeExternalUrl(imageUrl)) {
    return res.status(403).send('Restricted destination');
  }

  // Security headers to prevent script execution in proxied images/SVGs
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"
  );

  // Extract Google Drive File ID or resolve Google Shareable Link if present
  const driveFileMatch = imageUrl.match(/(?:drive|docs)\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  const driveIdMatch = imageUrl.match(
    /(?:drive|docs|drive\.usercontent)\.google\.com\/(?:open|uc|thumbnail|download)\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i
  );
  const lh3Match = imageUrl.match(/lh3\.googleusercontent\.com\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i);

  const fileId =
    (driveFileMatch && driveFileMatch[1]) ||
    (driveIdMatch && driveIdMatch[1]) ||
    (lh3Match && lh3Match[1]);

  const cacheKey = fileId ? `gdrive:${fileId}` : imageUrl;
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const liveMode = forceRefresh || req.query.live === '1' || req.query.live === 'true';
  const hasVersionParam = typeof req.query.v === 'string' && req.query.v.trim().length > 0;
  if (forceRefresh) {
    imageProxyCache.delete(cacheKey);
  }
  const cachedImg = imageProxyCache.get(cacheKey);
  if (!forceRefresh && cachedImg && Date.now() < cachedImg.expiresAt && (!liveMode || cachedImg.isLive)) {
    res.setHeader('Content-Type', cachedImg.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(cachedImg.buffer);
  }

  let primaryDriveUrl: string | null = null;
  let candidateUrls: string[] = [];

  if (fileId) {
    if (liveMode) {
      // On-demand refresh: fetch live file bytes directly from Drive storage first
      primaryDriveUrl = `https://drive.usercontent.google.com/download?id=${fileId}&export=view`;
      candidateUrls = [
        `https://drive.google.com/uc?export=download&id=${fileId}`,
        `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`,
        `https://lh3.googleusercontent.com/d/${fileId}`,
      ];
    } else {
      // Normal fast path: race lightweight thumbnails and CDN endpoints
      candidateUrls = [
        `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`,
        `https://lh3.googleusercontent.com/d/${fileId}`,
        `https://drive.usercontent.google.com/download?id=${fileId}&export=view`,
        `https://drive.google.com/uc?export=download&id=${fileId}`,
      ];
    }
  } else if (/google\.com\/imgres\?/i.test(imageUrl)) {
    try {
      const u = new URL(imageUrl);
      const imgurl = u.searchParams.get('imgurl');
      if (imgurl && isSafeExternalUrl(imgurl)) candidateUrls.push(imgurl);
    } catch {}
    candidateUrls.push(imageUrl);
  } else if (/photos\.app\.goo\.gl|photos\.google\.com\/share|images\.app\.goo\.gl/i.test(imageUrl)) {
    try {
      const pageResp = await fetchSafeExternal(imageUrl, {
        timeoutMs: 4500,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      });
      if (pageResp.ok) {
        const html = await pageResp.text();
        const ogMatch =
          html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
          html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
        if (ogMatch && ogMatch[1]) {
          const rawOg = ogMatch[1].replace(/&amp;/g, '&');
          const hiResOg = rawOg.replace(/=w\d+-h\d+[^"'\s]*/i, '=w1600');
          if (isSafeExternalUrl(hiResOg)) candidateUrls.push(hiResOg);
          if (isSafeExternalUrl(rawOg)) candidateUrls.push(rawOg);
        }
      }
    } catch {}
    candidateUrls.push(imageUrl);
  } else if (imageUrl.includes('dropbox.com')) {
    candidateUrls = [imageUrl.replace('dl=0', 'raw=1')];
  } else {
    candidateUrls = [imageUrl];
  }

  // Race candidate URLs concurrently (for on-demand Drive refresh, try live direct file first)
  const controllers = [
    ...(primaryDriveUrl ? [new AbortController()] : []),
    ...candidateUrls.map(() => new AbortController()),
  ];
  const fetchCandidate = async (
    targetUrl: string,
    controller: AbortController,
    timeoutMs = 5500
  ): Promise<{ buffer: Buffer; contentType: string }> => {
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchSafeExternal(targetUrl, {
        signal: controller.signal,
        timeoutMs,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          ...(liveMode ? { 'Cache-Control': 'no-cache' } : {}),
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > 15 * 1024 * 1024) {
        throw new Error('Oversized image');
      }

      const contentType = response.headers.get('content-type') || 'image/jpeg';
      if (!contentType.includes('image') && !contentType.includes('octet-stream')) {
        throw new Error('Not an image response');
      }

      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 15 * 1024 * 1024) {
        throw new Error('Invalid image buffer size');
      }

      return {
        buffer: Buffer.from(arrayBuf),
        contentType: contentType.includes('image') ? contentType : 'image/jpeg',
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let winner: { buffer: Buffer; contentType: string } | null = null;
    let fetchedLive = false;

    if (primaryDriveUrl) {
      try {
        winner = await fetchCandidate(primaryDriveUrl, controllers[0], 5500);
        fetchedLive = true;
      } catch {
        winner = null;
      }
    }

    if (!winner && candidateUrls.length > 0) {
      const offset = primaryDriveUrl ? 1 : 0;
      winner = await Promise.any(
        candidateUrls.map((url, idx) => fetchCandidate(url, controllers[offset + idx], 4500))
      );
    }

    // Abort any slower in-flight candidate requests
    controllers.forEach((c) => {
      try {
        c.abort();
      } catch {}
    });

    if (winner) {
      if (imageProxyCache.size > 150) {
        const oldestKey = imageProxyCache.keys().next().value;
        if (oldestKey) imageProxyCache.delete(oldestKey);
      }
      imageProxyCache.set(cacheKey, {
        buffer: winner.buffer,
        contentType: winner.contentType,
        expiresAt: Date.now() + 30 * 60 * 1000, // 30-minute memory cache
        isLive: fetchedLive,
      });

      res.setHeader('Content-Type', winner.contentType);
      res.setHeader(
        'Cache-Control',
        forceRefresh && !hasVersionParam ? 'no-store, no-cache, must-revalidate' : 'public, max-age=86400'
      );
      return res.send(winner.buffer);
    }
  } catch {
    // All server-side candidate fetches failed or timed out
  }

  if (req.query.fallback === '404') {
    return res.status(404).send('Image not found');
  }

  // Fallback SVG avatar placeholder if private/failed
  res.setHeader('Content-Type', 'image/svg+xml');
  return res.send(`
    <svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
      <rect width="200" height="200" fill="#0f172a"/>
      <circle cx="100" cy="80" r="40" fill="#38bdf8"/>
      <path d="M 30 180 C 30 130, 170 130, 170 180 Z" fill="#38bdf8"/>
    </svg>
  `);
});

// --------------------------------------------------------------------------
// Invoice System Endpoints
// --------------------------------------------------------------------------

// 1. Invoice Branding & Settings
apiRouter.get('/invoice-settings', (_req: Request, res: Response) => {
  const cached = getCachedReference('invoice_settings');
  if (cached) return res.json(cached);

  const settings = dbService.getInvoiceSettings();
  setCachedReference('invoice_settings', settings);
  return res.json(settings);
});

apiRouter.put('/invoice-settings', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  try {
    const updated = await dbService.updateInvoiceSettings(req.body, currentUser.id);
    invalidateReferenceCache('invoice_settings');
    broadcastDataChange('invoice_settings_updated', { settings: updated });
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update invoice settings' });
  }
});

// 2. Configurable Invoice Fields & Catalog
apiRouter.get('/invoice-catalog', (req: Request, res: Response) => {
  const activeOnly = req.query.active_only === 'true';
  const cacheKey = `invoice_catalog_${activeOnly}`;
  const cached = getCachedReference(cacheKey);
  if (cached) return res.json(cached);

  const items = dbService.getInvoiceCatalogItems(activeOnly);
  setCachedReference(cacheKey, items);
  return res.json(items);
});

apiRouter.post('/invoice-catalog', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { name, default_unit_price, category, description, is_active, display_order } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Field/Service name is required' });
  }

  try {
    const newItem = await dbService.createInvoiceCatalogItem(
      {
        name: name.trim(),
        default_unit_price: Number(default_unit_price) || 0,
        category: category || 'Visa Services',
        description: description || '',
        is_active: is_active !== undefined ? Number(is_active) : 1,
        display_order: display_order !== undefined && Number(display_order) > 0 ? Number(display_order) : 0,
      },
      currentUser.id
    );

    invalidateReferenceCache('invoice_catalog');
    broadcastDataChange('invoice_catalog_updated', { item: newItem });
    return res.status(201).json(newItem);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to create invoice catalog item' });
  }
});

apiRouter.put('/invoice-catalog/reorder', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { orderedIds } = req.body;

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return res.status(400).json({ error: 'orderedIds array is required' });
  }

  try {
    const items = await dbService.reorderInvoiceCatalogItems(
      orderedIds.map((id: any) => Number(id)),
      currentUser.id
    );
    invalidateReferenceCache('invoice_catalog');
    broadcastDataChange('invoice_catalog_updated', { items });
    return res.json(items);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to reorder catalog items' });
  }
});

apiRouter.put('/invoice-catalog/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid catalog item ID' });
  }
  try {
    const updated = await dbService.updateInvoiceCatalogItem(id, req.body, currentUser.id);
    if (!updated) {
      return res.status(404).json({ error: 'Catalog item not found' });
    }
    invalidateReferenceCache('invoice_catalog');
    broadcastDataChange('invoice_catalog_updated', { item: updated });
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update catalog item' });
  }
});

apiRouter.delete('/invoice-catalog/:id', requireAdminOrSuperAdmin, async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid catalog item ID' });
  }
  try {
    const ok = await dbService.deleteInvoiceCatalogItem(id, currentUser.id);
    if (!ok) {
      return res.status(404).json({ error: 'Catalog item not found' });
    }
    invalidateReferenceCache('invoice_catalog');
    broadcastDataChange('invoice_catalog_updated', { deletedId: id });
    return res.json({ success: true, message: 'Catalog field deleted successfully' });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to delete catalog item' });
  }
});

// 3. Customer Invoices Management
apiRouter.get('/invoices', (req: Request, res: Response) => {
  const { client_id, status, search } = req.query;
  const invoices = dbService.getInvoices({
    clientId: client_id ? parseInt(client_id as string, 10) : undefined,
    status: status as string,
    search: search as string,
  });
  return res.json(invoices);
});

apiRouter.get('/invoices/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid invoice ID' });
  }
  const invoice = dbService.getInvoiceById(id);
  if (!invoice) {
    return res.status(404).json({ error: 'Invoice not found' });
  }
  return res.json(invoice);
});

apiRouter.post('/invoices', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const { client_id, items } = req.body;

  if (!client_id) {
    return res.status(400).json({ error: 'Customer is required for the invoice' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one line item is required' });
  }

  try {
    const newInvoice = await dbService.createInvoice(req.body, currentUser.id);
    broadcastDataChange('invoice_created', { invoice: newInvoice });
    return res.status(201).json(newInvoice);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to create invoice' });
  }
});

apiRouter.put('/invoices/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid invoice ID' });
  }
  try {
    const updated = await dbService.updateInvoice(id, req.body, currentUser.id);
    if (!updated) {
      return res.status(404).json({ error: 'Invoice not found' });
    }
    broadcastDataChange('invoice_updated', { invoice: updated });
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update invoice' });
  }
});

apiRouter.delete('/invoices/:id', async (req: Request, res: Response) => {
  const currentUser = (req as any).user;
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid invoice ID' });
  }
  try {
    const ok = await dbService.deleteInvoice(id, currentUser.id);
    if (!ok) {
      return res.status(404).json({ error: 'Invoice not found' });
    }
    broadcastDataChange('invoice_deleted', { deletedId: id });
    return res.json({ success: true, message: 'Invoice deleted successfully' });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to delete invoice' });
  }
});

// --------------------------------------------------------------------------
// 404 Fallback for unmatched API routes
// --------------------------------------------------------------------------
apiRouter.use((_req: Request, res: Response) => {
  return res.status(404).json({ error: 'API endpoint not found', status: 404 });
});
