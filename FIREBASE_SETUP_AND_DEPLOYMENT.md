# Catch The Tiramisu — Setup, Architecture & Deployment Guide

## 1. Firebase Setup Instructions
Your project is provisioned with Firebase Project ID (`firebase-applet-config.json`):
- **Enable Anonymous Authentication (Customer Device Sessions)**:
  1. Open Firebase Console -> **Authentication** -> **Sign-in method**.
  2. Click **Anonymous** -> **Enable** -> **Save**.
  3. Under **Settings -> Authorized domains**, verify your deployed URL and preview host are listed.
- **Customer Access**: Customers do **not** sign up, enter a phone number, or provide an email. A unique anonymous device ID and Firebase Anonymous Auth UID are created automatically on the first visit.
- **Note on Device-Based Limits**: Attempt limits (3 chances every 3 hours from the first attempt) are enforced per device/anonymous session in Firestore and server validation. This is a device-based restriction, not guaranteed person-based security across separate devices or cleared browser storage.

## 2. Firestore Database Structure
All collections are defined in `firebase-blueprint.json`:
- `admins/{uid}`: Authorized admin accounts (`uid`, `email`, `role`, `createdAt`).
- `admin_settings/global`: Game duration (`20s`), max attempts (`3`), reset interval (`3h`), coupon expiry (`24h`), daily limits, and score tiers.
- `customers/{uid}`: Anonymous device profile (`uid`, `deviceId`, `totalGamesPlayed`, `manualResetAtMs`). Zero personal information.
- `game_attempts/{attemptId}`: Timestamped attempt records enforcing 3 attempts per 3-hour cycle from first attempt.
- `game_sessions/{sessionId}`: Server-signed gameplay session records (`score`, `discountPercent`, `serverToken`).
- `coupons/{couponCode}`: Single-use coupons (`discountPercent`, `expiresAtMs`, `status: 'active' | 'redeemed' | 'expired'`, `serverSignature`).
- `redemptions/{redemptionId}`: Immutable audit trail written atomically during counter redemption.
- `daily_statistics/{dateKey}`: Daily café summary snapshots.

## 3. Security Rules & Admin Setup
- **Rules File**: `firestore.rules` (validated with `@firebase/eslint-plugin-security-rules` and deployed).
- **Admin Passcode**: Set `ADMIN_PASSCODE` in AI Studio **Settings -> Secrets** (or `.env`) before sharing or deploying. If `ADMIN_PASSCODE` is not set yet during preview, the **Admin Login** page presents a one-time **First-Run Owner Passcode Setup** form that hashes your chosen passcode with `scrypt`.
- **Owner Google Auth**: Sign in with your verified Google email (`lt6513444@gmail.com`) on the Admin Login page; `firestore.rules` grants admin permissions only to verified owner/admin accounts.

## 4. Cloud Functions
Standalone Cloud Functions are included in `functions/src/index.ts` (`startGameSession`, `redeemCouponAtomic`, `expireOldCoupons`) for Blaze-plan Firebase deployments via `firebase deploy --only functions`.

## 5. QR Code Instructions
- **Table Stand QR**: Open **Admin Dashboard -> Overview** to view and print the permanent QR code pointing to your live café game URL.
- **Customer Coupon QR**: Every completed game automatically generates a unique `TIRA-XXXX-XXXX` QR code. Staff scan it from **Admin Dashboard -> Counter Redemption**.

## 6. Build & Deployment
```bash
npm install
npm run build
npm start
```
