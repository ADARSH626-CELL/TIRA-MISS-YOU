import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  signInAnonymously,
  type User
} from './firebase';
import {
  DEFAULT_SETTINGS,
  type AdminSettings,
  type CouponRecord,
  type CustomerProfile,
  type GameAttemptRecord,
  type GameSessionRecord,
  type RedemptionRecord
} from '../types';

export interface AttemptStatus {
  usedAttempts: number;
  remainingAttempts: number;
  maxAttempts: number;
  resetIntervalHours: number;
  nextResetAtMs: number | null;
  recentAttempts: GameAttemptRecord[];
}

export interface StartedSession {
  sessionId: string;
  attemptId: string;
  sessionToken: string;
  issuedAtMs: number;
  durationSec: number;
  deviceId: string;
}

const DEVICE_ID_KEY = 'tiramisu_device_id';

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'dev_server';
  let existing = window.localStorage.getItem(DEVICE_ID_KEY);
  if (!existing || !/^[a-zA-Z0-9_\-]{4,128}$/.test(existing)) {
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
    existing = `dev_${rand}`;
    window.localStorage.setItem(DEVICE_ID_KEY, existing);
  }
  return existing;
}

let inflightAnonAuth: Promise<User> | null = null;

export async function ensureAnonymousUser(): Promise<{ user: User | null; anonAuthDisabled: boolean }> {
  if (auth.currentUser) {
    return { user: auth.currentUser, anonAuthDisabled: false };
  }
  if (!inflightAnonAuth) {
    inflightAnonAuth = signInAnonymously(auth).then((cred) => cred.user);
  }
  try {
    const user = await inflightAnonAuth;
    return { user, anonAuthDisabled: false };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (
      code.includes('operation-not-allowed') ||
      code.includes('admin-restricted-operation')
    ) {
      return { user: null, anonAuthDisabled: true };
    }
    throw err;
  } finally {
    inflightAnonAuth = null;
  }
}

export async function fetchGlobalSettings(): Promise<AdminSettings> {
  try {
    const snap = await getDoc(doc(db, 'admin_settings', 'global'));
    if (!snap.exists()) {
      return DEFAULT_SETTINGS;
    }
    const data = snap.data() as Partial<AdminSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...data,
      tiers: Array.isArray(data.tiers) && data.tiers.length > 0 ? data.tiers : DEFAULT_SETTINGS.tiers
    };
  } catch (error) {
    console.warn('Using default settings:', error);
    return DEFAULT_SETTINGS;
  }
}

export async function saveGlobalSettings(settings: AdminSettings): Promise<void> {
  const path = 'admin_settings/global';
  try {
    await setDoc(doc(db, 'admin_settings', 'global'), {
      cafeName: settings.cafeName.slice(0, 80),
      gameDurationSec: Math.max(5, Math.min(120, Math.round(settings.gameDurationSec))),
      maxAttempts: Math.max(1, Math.min(50, Math.round(settings.maxAttempts))),
      resetIntervalHours: Math.max(0.1, Math.min(168, Number(settings.resetIntervalHours))),
      couponExpiryHours: Math.max(1, Math.min(720, Number(settings.couponExpiryHours))),
      maxDiscountPercent: Math.max(1, Math.min(100, Math.round(settings.maxDiscountPercent))),
      isGameEnabled: Boolean(settings.isGameEnabled),
      dailyDiscountBudget: Math.max(0, Number(settings.dailyDiscountBudget)),
      maxDailyCoupons: Math.max(1, Math.round(settings.maxDailyCoupons)),
      tiers: settings.tiers.slice(0, 10).map((t) => ({
        minScore: Math.max(0, Math.round(Number(t.minScore))),
        maxScore: t.maxScore === null ? null : Math.max(0, Math.round(Number(t.maxScore))),
        discountPercent: Math.max(0, Math.min(100, Math.round(Number(t.discountPercent))))
      })),
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

const inflightProfiles = new Map<string, Promise<CustomerProfile>>();

export async function ensureCustomerProfile(user: User, deviceId: string): Promise<CustomerProfile> {
  const existingPromise = inflightProfiles.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async () => {
    const path = `customers/${user.uid}`;
    const ref = doc(db, 'customers', user.uid);
    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (snap.exists()) {
      return snap.data() as CustomerProfile;
    }

    const profile: CustomerProfile = {
      uid: user.uid,
      deviceId: deviceId.slice(0, 128),
      totalGamesPlayed: 0,
      manualResetAtMs: 0
    };

    try {
      await setDoc(ref, {
        ...profile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      return profile;
    } catch (error) {
      try {
        const retrySnap = await getDoc(ref);
        if (retrySnap.exists()) {
          return retrySnap.data() as CustomerProfile;
        }
      } catch {
        // fall through
      }
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  })();

  inflightProfiles.set(user.uid, task);
  try {
    return await task;
  } finally {
    inflightProfiles.delete(user.uid);
  }
}

export function computeAttemptCycleStatus(
  allAttempts: GameAttemptRecord[],
  settings: AdminSettings,
  manualResetAtMs = 0
): AttemptStatus {
  const now = Date.now();
  const windowMs = settings.resetIntervalHours * 3600 * 1000;
  const valid = allAttempts
    .filter((a) => typeof a.createdAtMs === 'number' && a.createdAtMs > manualResetAtMs)
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  if (valid.length === 0) {
    return {
      usedAttempts: 0,
      remainingAttempts: settings.maxAttempts,
      maxAttempts: settings.maxAttempts,
      resetIntervalHours: settings.resetIntervalHours,
      nextResetAtMs: null,
      recentAttempts: []
    };
  }

  let cycleStart = valid[0].createdAtMs;
  let currentCycle: GameAttemptRecord[] = [];
  for (const att of valid) {
    if (att.createdAtMs >= cycleStart + windowMs) {
      cycleStart = att.createdAtMs;
      currentCycle = [att];
    } else {
      currentCycle.push(att);
    }
  }

  if (now >= cycleStart + windowMs) {
    return {
      usedAttempts: 0,
      remainingAttempts: settings.maxAttempts,
      maxAttempts: settings.maxAttempts,
      resetIntervalHours: settings.resetIntervalHours,
      nextResetAtMs: null,
      recentAttempts: []
    };
  }

  const usedAttempts = currentCycle.length;
  const remainingAttempts = Math.max(0, settings.maxAttempts - usedAttempts);
  const nextResetAtMs = usedAttempts >= settings.maxAttempts ? cycleStart + windowMs : null;

  return {
    usedAttempts,
    remainingAttempts,
    maxAttempts: settings.maxAttempts,
    resetIntervalHours: settings.resetIntervalHours,
    nextResetAtMs,
    recentAttempts: currentCycle
  };
}

export async function getCustomerAttemptStatus(
  uid: string,
  settings: AdminSettings,
  manualResetAtMs = 0
): Promise<AttemptStatus> {
  const path = 'game_attempts';
  try {
    const q = query(collection(db, 'game_attempts'), where('customerId', '==', uid));
    const snap = await getDocs(q);
    const list: GameAttemptRecord[] = [];
    snap.forEach((docSnap) => list.push(docSnap.data() as GameAttemptRecord));
    return computeAttemptCycleStatus(list, settings, manualResetAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function getCustomerCoupons(uid: string): Promise<CouponRecord[]> {
  const path = 'coupons';
  try {
    const q = query(collection(db, 'coupons'), where('customerId', '==', uid));
    const snap = await getDocs(q);
    const list: CouponRecord[] = [];
    snap.forEach((d) => list.push(d.data() as CouponRecord));
    list.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function startGameRound(
  user: User | null,
  deviceId: string,
  settings: AdminSettings,
  profile: CustomerProfile | null,
  recentAttempts: GameAttemptRecord[]
): Promise<StartedSession> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (user) {
    const idToken = await user.getIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  }

  const res = await fetch('/api/game/start', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      deviceId,
      durationSec: settings.gameDurationSec,
      maxAttempts: settings.maxAttempts,
      resetIntervalHours: settings.resetIntervalHours,
      isGameEnabled: settings.isGameEnabled,
      manualResetAtMs: profile?.manualResetAtMs || 0,
      recentAttemptMs: recentAttempts.map((a) => a.createdAtMs)
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not start game session.');
  }

  if (user) {
    const batch = writeBatch(db);
    const attemptRef = doc(db, 'game_attempts', data.attemptId);
    const sessionRef = doc(db, 'game_sessions', data.sessionId);

    batch.set(attemptRef, {
      attemptId: data.attemptId,
      customerId: user.uid,
      deviceId: deviceId.slice(0, 128),
      sessionId: data.sessionId,
      createdAtMs: data.issuedAtMs,
      status: 'started',
      createdAt: serverTimestamp()
    });

    batch.set(sessionRef, {
      sessionId: data.sessionId,
      customerId: user.uid,
      attemptId: data.attemptId,
      durationSec: settings.gameDurationSec,
      score: 0,
      discountPercent: 0,
      status: 'active',
      serverToken: String(data.sessionToken).slice(0, 512),
      createdAt: serverTimestamp(),
      completedAt: serverTimestamp()
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `game_sessions/${data.sessionId}`);
    }
  }

  return {
    sessionId: data.sessionId,
    attemptId: data.attemptId,
    sessionToken: data.sessionToken,
    issuedAtMs: data.issuedAtMs,
    durationSec: settings.gameDurationSec,
    deviceId
  };
}

export async function finishGameRound(
  user: User | null,
  started: StartedSession,
  finalScore: number,
  settings: AdminSettings,
  profile: CustomerProfile | null
): Promise<CouponRecord> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (user) {
    const idToken = await user.getIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  }

  const res = await fetch('/api/game/finish', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      deviceId: started.deviceId,
      sessionToken: started.sessionToken,
      score: finalScore,
      tiers: settings.tiers,
      maxDiscountPercent: settings.maxDiscountPercent,
      couponExpiryHours: settings.couponExpiryHours
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not finalize game score.');
  }

  const customerId = user ? user.uid : started.deviceId;
  const coupon: CouponRecord = {
    couponId: data.couponCode,
    couponCode: data.couponCode,
    customerId,
    deviceId: started.deviceId.slice(0, 128),
    sessionId: started.sessionId,
    score: data.score,
    discountPercent: data.discountPercent,
    status: 'active',
    serverSignature: data.serverSignature,
    createdAtMs: data.createdAtMs,
    expiresAtMs: data.expiresAtMs,
    redeemedAtMs: 0,
    redeemedBy: ''
  };

  if (user && profile) {
    const batch = writeBatch(db);
    batch.update(doc(db, 'game_sessions', started.sessionId), {
      score: data.score,
      discountPercent: data.discountPercent,
      status: 'completed',
      completedAt: serverTimestamp()
    });
    batch.update(doc(db, 'game_attempts', started.attemptId), {
      status: 'completed'
    });
    batch.update(doc(db, 'customers', user.uid), {
      totalGamesPlayed: (profile.totalGamesPlayed || 0) + 1,
      deviceId: started.deviceId.slice(0, 128),
      updatedAt: serverTimestamp()
    });
    batch.set(doc(db, 'coupons', coupon.couponCode), {
      ...coupon,
      createdAt: serverTimestamp()
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `coupons/${coupon.couponCode}`);
    }
  }

  return coupon;
}

// --- Admin Queries & Atomic Coupon Redemption ---

export async function fetchAllCustomers(): Promise<CustomerProfile[]> {
  try {
    const snap = await getDocs(collection(db, 'customers'));
    return snap.docs.map((d) => d.data() as CustomerProfile);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'customers');
  }
}

export async function fetchAllCoupons(): Promise<CouponRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'coupons'));
    const list = snap.docs.map((d) => d.data() as CouponRecord);
    list.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'coupons');
  }
}

export async function fetchAllSessions(): Promise<GameSessionRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'game_sessions'));
    return snap.docs.map((d) => d.data() as GameSessionRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'game_sessions');
  }
}

export async function fetchAllAttempts(): Promise<GameAttemptRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'game_attempts'));
    return snap.docs.map((d) => d.data() as GameAttemptRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'game_attempts');
  }
}

export async function fetchAllRedemptions(): Promise<RedemptionRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'redemptions'));
    return snap.docs.map((d) => d.data() as RedemptionRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'redemptions');
  }
}

export async function resetCustomerAttempts(customerId: string): Promise<void> {
  const path = `customers/${customerId}`;
  try {
    await updateDoc(doc(db, 'customers', customerId), {
      manualResetAtMs: Date.now(),
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface AdminUserRecord {
  uid: string;
  email: string;
  role: 'owner' | 'staff';
}

export async function checkIsAdminUser(user: User | null): Promise<boolean> {
  if (!user || user.isAnonymous) return false;
  if (user.email?.toLowerCase() === 'lt6513444@gmail.com' && user.emailVerified) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function fetchAllAdmins(): Promise<AdminUserRecord[]> {
  try {
    const snap = await getDocs(collection(db, 'admins'));
    return snap.docs.map((d) => d.data() as AdminUserRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'admins');
  }
}

export async function addAdminUser(uid: string, email: string, role: 'owner' | 'staff'): Promise<void> {
  const cleanUid = uid.trim();
  const path = `admins/${cleanUid}`;
  try {
    await setDoc(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: email.trim().slice(0, 200),
      role,
      createdAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export type CouponVerdict =
  | 'COUPON VALID'
  | 'COUPON ALREADY REDEEMED'
  | 'COUPON EXPIRED'
  | 'INVALID COUPON';

export async function verifyCouponCodeForCounter(
  rawCode: string,
  adminUser: User,
  adminBearerToken: string
): Promise<{ verdict: CouponVerdict; coupon: CouponRecord | null }> {
  const cleanCode = rawCode.trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '');
  if (!cleanCode || cleanCode.length < 4) {
    return { verdict: 'INVALID COUPON', coupon: null };
  }

  let coupon: CouponRecord | null = null;
  try {
    const snap = await getDoc(doc(db, 'coupons', cleanCode));
    if (!snap.exists()) {
      return { verdict: 'INVALID COUPON', coupon: null };
    }
    coupon = snap.data() as CouponRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `coupons/${cleanCode}`);
  }

  const idToken = await adminUser.getIdToken();
  const res = await fetch('/api/coupons/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
      'x-admin-session': adminBearerToken
    },
    body: JSON.stringify({ coupon })
  });

  if (!res.ok) {
    if (coupon.status === 'redeemed') return { verdict: 'COUPON ALREADY REDEEMED', coupon };
    if (coupon.status === 'expired' || Date.now() > coupon.expiresAtMs) {
      return { verdict: 'COUPON EXPIRED', coupon };
    }
    return { verdict: 'COUPON VALID', coupon };
  }

  const data = await res.json();
  return { verdict: data.verdict as CouponVerdict, coupon };
}

export async function redeemCouponAtomic(
  couponCode: string,
  adminUser: User,
  method: 'qr_scan' | 'manual_code' | 'admin_panel'
): Promise<CouponRecord> {
  const cleanCode = couponCode.trim().toUpperCase();
  const couponRef = doc(db, 'coupons', cleanCode);
  const redemptionId = `red_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const redemptionRef = doc(db, 'redemptions', redemptionId);

  try {
    const updatedCoupon = await runTransaction(db, async (tx) => {
      const snap = await tx.get(couponRef);
      if (!snap.exists()) {
        throw new Error('INVALID COUPON');
      }
      const data = snap.data() as CouponRecord;
      if (data.status === 'redeemed') {
        throw new Error('COUPON ALREADY REDEEMED');
      }
      if (data.status === 'expired' || Date.now() > data.expiresAtMs) {
        throw new Error('COUPON EXPIRED');
      }

      const nowMs = Date.now();
      const redeemedByLabel = (adminUser.email || adminUser.uid).slice(0, 200);

      tx.update(couponRef, {
        status: 'redeemed',
        redeemedAtMs: nowMs,
        redeemedBy: redeemedByLabel
      });

      tx.set(redemptionRef, {
        redemptionId,
        couponId: data.couponId,
        couponCode: data.couponCode,
        customerId: data.customerId,
        deviceId: (data.deviceId || '').slice(0, 128),
        discountPercent: data.discountPercent,
        redeemedByUid: adminUser.uid,
        redeemedByEmail: redeemedByLabel,
        method,
        createdAt: serverTimestamp()
      });

      return {
        ...data,
        status: 'redeemed' as const,
        redeemedAtMs: nowMs,
        redeemedBy: redeemedByLabel
      };
    });

    return updatedCoupon;
  } catch (error) {
    if (
      error instanceof Error &&
      ['INVALID COUPON', 'COUPON ALREADY REDEEMED', 'COUPON EXPIRED'].includes(error.message)
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `coupons/${cleanCode}`);
  }
}
