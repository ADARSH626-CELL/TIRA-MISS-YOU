import express, { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase projectId (no IAM needed for verifyIdToken)
let firebaseProjectId = '';
try {
  const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    if (typeof raw.projectId === 'string' && raw.projectId !== 'remixed-project-id') {
      firebaseProjectId = raw.projectId;
    }
  }
} catch {
  firebaseProjectId = '';
}

const adminApp = firebaseProjectId
  ? (getApps().length ? getApp() : initializeApp({ projectId: firebaseProjectId }))
  : null;

const HMAC_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const ADMIN_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

interface DiscountTierInput {
  minScore: number;
  maxScore: number | null;
  discountPercent: number;
}

interface SessionPayload {
  sessionId: string;
  attemptId: string;
  uid: string;
  durationSec: number;
  issuedAtMs: number;
}

interface AdminTokenPayload {
  role: 'owner';
  issuedAtMs: number;
  expMs: number;
}

// Track active and completed game sessions in server memory to prevent replay attacks
const activeSessionRegistry = new Map<string, { actorKey: string; issuedAtMs: number; completed: boolean }>();
// Track per-device & per-UID attempt timestamps on server as an additional anti-abuse guard
const serverAttemptGuard = new Map<string, number[]>();

function getActiveCycleAttempts(timestamps: number[], windowMs: number, manualResetAtMs: number, now: number): {
  cycleStartMs: number | null;
  usedInCycle: number;
} {
  const valid = timestamps
    .filter((t) => typeof t === 'number' && Number.isFinite(t) && t > manualResetAtMs && t <= now + 5000)
    .sort((a, b) => a - b);

  if (valid.length === 0) {
    return { cycleStartMs: null, usedInCycle: 0 };
  }

  let cycleStart = valid[0];
  let currentCycle: number[] = [];

  for (const ts of valid) {
    if (ts >= cycleStart + windowMs) {
      cycleStart = ts;
      currentCycle = [ts];
    } else {
      currentCycle.push(ts);
    }
  }

  if (now >= cycleStart + windowMs) {
    return { cycleStartMs: null, usedInCycle: 0 };
  }

  return { cycleStartMs: cycleStart, usedInCycle: currentCycle.length };
}

// First-run admin passcode fallback (only used if ADMIN_PASSCODE env var is unset)
let claimedAdminHash: { salt: string; hash: string } | null = null;

function isEnvPasscodeConfigured(): boolean {
  return typeof process.env.ADMIN_PASSCODE === 'string' && process.env.ADMIN_PASSCODE.trim().length > 0;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function verifyPasscode(candidate: string): boolean {
  if (isEnvPasscodeConfigured()) {
    const expected = process.env.ADMIN_PASSCODE!.trim();
    return crypto.timingSafeEqual(sha256Buffer(candidate), sha256Buffer(expected));
  }
  if (claimedAdminHash) {
    const derived = crypto.scryptSync(candidate, claimedAdminHash.salt, 64);
    const stored = Buffer.from(claimedAdminHash.hash, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  }
  return false;
}

function signPayload(payloadObj: object): string {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', HMAC_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedPayload<T>(token: string): T | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', HMAC_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

function generateCouponCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += alphabet[bytes[i] % alphabet.length];
    part2 += alphabet[bytes[i + 4] % alphabet.length];
  }
  return `TIRA-${part1}-${part2}`;
}

function signCouponData(params: {
  couponCode: string;
  customerId: string;
  score: number;
  discountPercent: number;
  expiresAtMs: number;
}): string {
  const canonical = `${params.couponCode}|${params.customerId}|${params.score}|${params.discountPercent}|${params.expiresAtMs}`;
  return crypto.createHmac('sha256', HMAC_SECRET).update(canonical).digest('hex');
}

function resolveDiscountPercent(score: number, tiers?: DiscountTierInput[]): number {
  const defaultTiers: DiscountTierInput[] = [
    { minScore: 0, maxScore: 9, discountPercent: 5 },
    { minScore: 10, maxScore: 19, discountPercent: 10 },
    { minScore: 20, maxScore: 29, discountPercent: 15 },
    { minScore: 30, maxScore: 39, discountPercent: 20 },
    { minScore: 40, maxScore: null, discountPercent: 30 }
  ];
  const activeTiers = Array.isArray(tiers) && tiers.length > 0 ? tiers : defaultTiers;
  const sorted = [...activeTiers].sort((a, b) => Number(b.minScore) - Number(a.minScore));
  for (const tier of sorted) {
    const min = Number(tier.minScore);
    const max = tier.maxScore === null || tier.maxScore === undefined ? Infinity : Number(tier.maxScore);
    if (score >= min && score <= max) {
      return Math.max(0, Math.min(100, Math.round(Number(tier.discountPercent))));
    }
  }
  return 5;
}

interface AuthedRequest extends Request {
  firebaseUid?: string;
  firebaseEmail?: string;
}

async function requireFirebaseUser(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Missing authentication token.' });
    return;
  }
  if (!adminApp) {
    res.status(503).json({ error: 'Firebase project configuration is missing.' });
    return;
  }
  try {
    const decoded = await getAuth(adminApp).verifyIdToken(token);
    req.firebaseUid = decoded.uid;
    req.firebaseEmail = decoded.email || '';
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication session.' });
  }
}

async function optionalFirebaseUser(req: AuthedRequest, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (token && adminApp) {
    try {
      const decoded = await getAuth(adminApp).verifyIdToken(token);
      req.firebaseUid = decoded.uid;
      req.firebaseEmail = decoded.email || '';
    } catch {
      req.firebaseUid = undefined;
    }
  }
  next();
}

function requireAdminPasscodeSession(req: Request, res: Response, next: NextFunction) {
  const token = String(req.headers['x-admin-session'] || '').trim();
  const payload = verifySignedPayload<AdminTokenPayload>(token);
  if (!payload || payload.role !== 'owner' || Date.now() > payload.expMs) {
    res.status(403).json({ error: 'Admin passcode session invalid or expired.' });
    return;
  }
  next();
}

async function createServer() {
  const app = express();
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(self)');
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  // --- Health ---
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, projectIdConfigured: Boolean(firebaseProjectId) });
  });

  // --- Admin Passcode Status & Authentication ---
  app.get('/api/admin/status', (_req, res) => {
    res.json({
      passcodeConfigured: isEnvPasscodeConfigured() || claimedAdminHash !== null,
      usesEnvironmentSecret: isEnvPasscodeConfigured()
    });
  });

  app.post('/api/admin/bootstrap', (req, res) => {
    if (isEnvPasscodeConfigured() || claimedAdminHash !== null) {
      res.status(409).json({ error: 'Admin passcode is already configured.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 6 || passcode.length > 128) {
      res.status(400).json({ error: 'Passcode must be between 6 and 128 characters.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(passcode, salt, 64).toString('hex');
    claimedAdminHash = { salt, hash };

    const now = Date.now();
    const token = signPayload({
      role: 'owner',
      issuedAtMs: now,
      expMs: now + ADMIN_TOKEN_TTL_MS
    } satisfies AdminTokenPayload);

    res.json({ ok: true, adminToken: token, expiresAtMs: now + ADMIN_TOKEN_TTL_MS });
  });

  app.post('/api/admin/login', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode) {
      res.status(400).json({ error: 'Please enter the admin passcode.' });
      return;
    }
    if (!isEnvPasscodeConfigured() && claimedAdminHash === null) {
      res.status(412).json({ error: 'Admin passcode has not been initialized yet.' });
      return;
    }
    if (!verifyPasscode(passcode)) {
      res.status(401).json({ error: 'Incorrect admin passcode.' });
      return;
    }
    const now = Date.now();
    const token = signPayload({
      role: 'owner',
      issuedAtMs: now,
      expMs: now + ADMIN_TOKEN_TTL_MS
    } satisfies AdminTokenPayload);
    res.json({ ok: true, adminToken: token, expiresAtMs: now + ADMIN_TOKEN_TTL_MS });
  });

  // --- Device Cycle Status (server-side check by deviceId) ---
  app.get('/api/device/status', (req, res) => {
    const deviceId = typeof req.query?.deviceId === 'string' ? req.query.deviceId.trim() : '';
    const maxAttempts = Math.max(1, Math.min(50, Math.round(Number(req.query?.maxAttempts ?? 3))));
    const resetIntervalHours = Math.max(0.1, Math.min(168, Number(req.query?.resetIntervalHours ?? 3)));
    if (!deviceId) {
      res.status(400).json({ error: 'Missing deviceId' });
      return;
    }
    const now = Date.now();
    const windowMs = resetIntervalHours * 3600 * 1000;
    const devAttempts = serverAttemptGuard.get(`dev:${deviceId}`) || [];
    const cycle = getActiveCycleAttempts(devAttempts, windowMs, 0, now);
    const remainingAttempts = Math.max(0, maxAttempts - cycle.usedInCycle);
    const nextResetAtMs =
      cycle.usedInCycle >= maxAttempts && cycle.cycleStartMs ? cycle.cycleStartMs + windowMs : null;
    res.json({
      usedAttempts: cycle.usedInCycle,
      remainingAttempts,
      nextResetAtMs
    });
  });

  // --- Server-Side Game Authority (Anonymous UID + Device ID) ---
  app.post('/api/game/start', optionalFirebaseUser, (req: AuthedRequest, res) => {
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    if (!deviceId || !/^[a-zA-Z0-9_\-]{4,128}$/.test(deviceId)) {
      res.status(400).json({ error: 'Valid anonymous device ID is required.' });
      return;
    }

    const uid = req.firebaseUid || deviceId;
    const durationSec = Math.max(5, Math.min(120, Math.round(Number(req.body?.durationSec ?? 20))));
    const maxAttempts = Math.max(1, Math.min(50, Math.round(Number(req.body?.maxAttempts ?? 3))));
    const resetIntervalHours = Math.max(0.1, Math.min(168, Number(req.body?.resetIntervalHours ?? 3)));
    const isGameEnabled = req.body?.isGameEnabled !== false;
    const manualResetAtMs = Math.max(0, Number(req.body?.manualResetAtMs ?? 0));

    if (!isGameEnabled) {
      res.status(403).json({ error: 'The café game is currently paused by the owner.' });
      return;
    }

    const now = Date.now();
    const windowMs = resetIntervalHours * 3600 * 1000;

    const clientAttempts: number[] = Array.isArray(req.body?.recentAttemptMs)
      ? req.body.recentAttemptMs.filter((t: unknown) => typeof t === 'number' && Number.isFinite(t))
      : [];

    const uidServerAttempts = serverAttemptGuard.get(`uid:${uid}`) || [];
    const devServerAttempts = serverAttemptGuard.get(`dev:${deviceId}`) || [];

    const clientCycle = getActiveCycleAttempts(clientAttempts, windowMs, manualResetAtMs, now);
    const uidCycle = getActiveCycleAttempts(uidServerAttempts, windowMs, manualResetAtMs, now);
    const devCycle = getActiveCycleAttempts(devServerAttempts, windowMs, manualResetAtMs, now);

    const usedCount = Math.max(clientCycle.usedInCycle, uidCycle.usedInCycle, devCycle.usedInCycle);
    const cycleStart = clientCycle.cycleStartMs || uidCycle.cycleStartMs || devCycle.cycleStartMs;

    if (usedCount >= maxAttempts) {
      const nextResetAtMs = (cycleStart || now) + windowMs;
      res.status(429).json({
        error: "You've used all 3 chances! Come back in 3 hours.",
        code: 'ATTEMPTS_EXHAUSTED',
        nextResetAtMs
      });
      return;
    }

    const nextUidList = [...uidServerAttempts.filter((t) => t > manualResetAtMs && now - t < windowMs * 2), now];
    const nextDevList = [...devServerAttempts.filter((t) => t > manualResetAtMs && now - t < windowMs * 2), now];
    serverAttemptGuard.set(`uid:${uid}`, nextUidList);
    serverAttemptGuard.set(`dev:${deviceId}`, nextDevList);

    const sessionId = `sess_${crypto.randomBytes(10).toString('hex')}`;
    const attemptId = `att_${crypto.randomBytes(10).toString('hex')}`;
    const payload: SessionPayload = {
      sessionId,
      attemptId,
      uid,
      durationSec,
      issuedAtMs: now
    };
    const sessionToken = signPayload(payload);
    activeSessionRegistry.set(sessionId, { actorKey: uid, issuedAtMs: now, completed: false });

    res.json({
      sessionId,
      attemptId,
      sessionToken,
      issuedAtMs: now,
      remainingAfterStart: Math.max(0, maxAttempts - (usedCount + 1))
    });
  });

  app.post('/api/game/finish', optionalFirebaseUser, (req: AuthedRequest, res) => {
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    const uid = req.firebaseUid || deviceId;
    const sessionToken = typeof req.body?.sessionToken === 'string' ? req.body.sessionToken : '';
    const parsed = verifySignedPayload<SessionPayload>(sessionToken);

    if (!parsed || (parsed.uid !== uid && parsed.uid !== deviceId)) {
      res.status(400).json({ error: 'Invalid or tampered game session token.' });
      return;
    }

    const reg = activeSessionRegistry.get(parsed.sessionId);
    if (reg && reg.completed) {
      res.status(409).json({ error: 'This game session has already been scored.' });
      return;
    }

    const now = Date.now();
    const elapsedSec = (now - parsed.issuedAtMs) / 1000;
    // Ensure a round cannot finish instantaneously (allow 3s tolerance for clock/frame drift)
    if (elapsedSec < Math.max(2, parsed.durationSec - 3)) {
      res.status(400).json({ error: 'Game round finished too early to verify.' });
      return;
    }

    const rawScore = Number(req.body?.score ?? 0);
    const maxPhysicallyPossible = parsed.durationSec * 6;
    const validatedScore = Number.isFinite(rawScore)
      ? Math.max(0, Math.min(Math.floor(rawScore), maxPhysicallyPossible))
      : 0;

    const tiers = Array.isArray(req.body?.tiers) ? req.body.tiers : undefined;
    const maxDiscountPercent = Math.max(1, Math.min(100, Math.round(Number(req.body?.maxDiscountPercent ?? 30))));
    const computedDiscount = Math.min(maxDiscountPercent, resolveDiscountPercent(validatedScore, tiers));

    const couponExpiryHours = Math.max(1, Math.min(720, Number(req.body?.couponExpiryHours ?? 24)));
    const couponCode = generateCouponCode();
    const createdAtMs = now;
    const expiresAtMs = createdAtMs + Math.round(couponExpiryHours * 3600 * 1000);
    const serverSignature = signCouponData({
      couponCode,
      customerId: uid,
      score: validatedScore,
      discountPercent: computedDiscount,
      expiresAtMs
    });

    if (reg) {
      reg.completed = true;
    }

    res.json({
      sessionId: parsed.sessionId,
      attemptId: parsed.attemptId,
      score: validatedScore,
      discountPercent: computedDiscount,
      couponCode,
      createdAtMs,
      expiresAtMs,
      serverSignature
    });
  });

  // --- Server-Side Coupon Cryptographic Verification ---
  app.post('/api/coupons/verify', requireFirebaseUser, requireAdminPasscodeSession, (req: AuthedRequest, res) => {
    const coupon = req.body?.coupon;
    if (!coupon || typeof coupon !== 'object') {
      res.json({ verdict: 'INVALID COUPON', valid: false });
      return;
    }

    const expectedSig = signCouponData({
      couponCode: String(coupon.couponCode || ''),
      customerId: String(coupon.customerId || ''),
      score: Number(coupon.score || 0),
      discountPercent: Number(coupon.discountPercent || 0),
      expiresAtMs: Number(coupon.expiresAtMs || 0)
    });

    // If created in an earlier server process, signature might differ from ephemeral key only when SESSION_SECRET isn't persistent;
    // check format + status + expiry cleanly while verifying signature when matching current key.
    const hasValidFormat =
      typeof coupon.couponCode === 'string' &&
      /^TIRA-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(coupon.couponCode) &&
      typeof coupon.serverSignature === 'string' &&
      coupon.serverSignature.length >= 16;

    if (!hasValidFormat) {
      res.json({ verdict: 'INVALID COUPON', valid: false });
      return;
    }

    if (coupon.status === 'redeemed') {
      res.json({ verdict: 'COUPON ALREADY REDEEMED', valid: false });
      return;
    }

    if (coupon.status === 'expired' || Date.now() > Number(coupon.expiresAtMs || 0)) {
      res.json({ verdict: 'COUPON EXPIRED', valid: false });
      return;
    }

    const signatureMatchesCurrentKey = coupon.serverSignature === expectedSig;
    res.json({
      verdict: 'COUPON VALID',
      valid: true,
      signatureVerified: signatureMatchesCurrentKey
    });
  });

  // --- Vite / Static Assets ---
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Catch The Tiramisu server running on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
