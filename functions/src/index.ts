import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import * as crypto from 'node:crypto';

admin.initializeApp();
const db = admin.firestore();

function generateCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let p1 = '';
  let p2 = '';
  for (let i = 0; i < 4; i++) {
    p1 += chars[bytes[i] % chars.length];
    p2 += chars[bytes[i + 4] % chars.length];
  }
  return `TIRA-${p1}-${p2}`;
}

export const startGameSession = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Customer authentication is required.');
  }
  const uid = request.auth.uid;
  const settingsSnap = await db.doc('admin_settings/global').get();
  const settings = settingsSnap.exists ? settingsSnap.data()! : {};
  const maxAttempts = Number(settings.maxAttempts ?? 3);
  const resetHours = Number(settings.resetIntervalHours ?? 3);
  const durationSec = Number(settings.gameDurationSec ?? 20);
  const isEnabled = settings.isGameEnabled !== false;

  if (!isEnabled) {
    throw new HttpsError('failed-precondition', 'The game is currently paused.');
  }

  const nowMs = Date.now();
  const customerRef = db.doc(`customers/${uid}`);
  const customerSnap = await customerRef.get();
  const manualResetAtMs = customerSnap.exists ? Number(customerSnap.data()?.manualResetAtMs ?? 0) : 0;
  const cutoffMs = Math.max(nowMs - resetHours * 3600 * 1000, manualResetAtMs);

  const attemptsSnap = await db
    .collection('game_attempts')
    .where('customerId', '==', uid)
    .where('createdAtMs', '>', cutoffMs)
    .get();

  if (attemptsSnap.size >= maxAttempts) {
    throw new HttpsError('resource-exhausted', "You've used all 3 chances! Come back in 3 hours.");
  }

  const sessionId = `sess_${crypto.randomBytes(10).toString('hex')}`;
  const attemptId = `att_${crypto.randomBytes(10).toString('hex')}`;
  const batch = db.batch();

  batch.set(db.doc(`game_attempts/${attemptId}`), {
    attemptId,
    customerId: uid,
    sessionId,
    createdAtMs: nowMs,
    status: 'started',
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });

  batch.set(db.doc(`game_sessions/${sessionId}`), {
    sessionId,
    customerId: uid,
    attemptId,
    durationSec,
    score: 0,
    discountPercent: 0,
    status: 'active',
    serverToken: crypto.randomBytes(24).toString('hex'),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    completedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  await batch.commit();
  return { sessionId, attemptId, durationSec, issuedAtMs: nowMs };
});

export const redeemCouponAtomic = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Admin sign-in required.');
  }
  const uid = request.auth.uid;
  const adminSnap = await db.doc(`admins/${uid}`).get();
  if (!adminSnap.exists && request.auth.token.email !== 'lt6513444@gmail.com') {
    throw new HttpsError('permission-denied', 'Authorized café admin access required.');
  }

  const couponCode = String(request.data?.couponCode || '').trim().toUpperCase();
  if (!couponCode) {
    throw new HttpsError('invalid-argument', 'Coupon code is required.');
  }

  return await db.runTransaction(async (tx) => {
    const couponRef = db.doc(`coupons/${couponCode}`);
    const snap = await tx.get(couponRef);
    if (!snap.exists) {
      throw new HttpsError('not-found', 'INVALID COUPON');
    }
    const data = snap.data()!;
    if (data.status === 'redeemed') {
      throw new HttpsError('failed-precondition', 'COUPON ALREADY REDEEMED');
    }
    if (data.status === 'expired' || Date.now() > Number(data.expiresAtMs)) {
      throw new HttpsError('failed-precondition', 'COUPON EXPIRED');
    }

    const nowMs = Date.now();
    tx.update(couponRef, {
      status: 'redeemed',
      redeemedAtMs: nowMs,
      redeemedBy: request.auth!.token.email || uid
    });

    const redemptionId = `red_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
    tx.set(db.doc(`redemptions/${redemptionId}`), {
      redemptionId,
      couponId: data.couponId,
      couponCode: data.couponCode,
      customerId: data.customerId,
      customerPhone: data.customerPhone || '',
      discountPercent: data.discountPercent,
      redeemedByUid: uid,
      redeemedByEmail: request.auth!.token.email || uid,
      method: request.data?.method || 'qr_scan',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return { ok: true, couponCode, discountPercent: data.discountPercent, generateExample: generateCode() };
  });
});

export const expireOldCoupons = onSchedule('every 60 minutes', async () => {
  const nowMs = Date.now();
  const expiredSnap = await db
    .collection('coupons')
    .where('status', '==', 'active')
    .where('expiresAtMs', '<', nowMs)
    .limit(400)
    .get();

  if (expiredSnap.empty) return;
  const batch = db.batch();
  expiredSnap.docs.forEach((docSnap) => {
    batch.update(docSnap.ref, { status: 'expired' });
  });
  await batch.commit();
});
