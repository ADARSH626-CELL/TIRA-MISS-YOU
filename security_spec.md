# Catch The Tiramisu — Security Specification & Dirty Dozen Invariants

## 1. Data Invariants
1. A `customers/{uid}` document can only be read or created by the matching verified user (`uid == request.auth.uid`) or an authorized admin. Customers can never read or list other customers' phone numbers or emails.
2. Customers cannot modify `manualResetAtMs` on their own `customers/{uid}` document or reset their `totalGamesPlayed` counter.
3. A `game_attempts/{attemptId}` record must bind `customerId == request.auth.uid`, enforce `createdAt == request.time`, and cannot be deleted or backdated by a customer.
4. A `game_sessions/{sessionId}` record starts with `status == 'active'`, `score == 0`, and `discountPercent == 0`, and once `status == 'completed'`, customers cannot alter `score` or `discountPercent`.
5. A `coupons/{couponId}` document can only be created with `status == 'active'`, `redeemedAtMs == 0`, `customerId == request.auth.uid`, and `createdAt == request.time`. Customers can NEVER update a coupon (cannot change `status`, `discountPercent`, `score`, or `expiresAtMs`).
6. Terminal State Locking: Once a coupon's `status` is `'redeemed'`, it cannot be reverted to `'active'` or redeemed again.
7. `redemptions/{redemptionId}` and `admins/{adminId}` and `daily_statistics/{dateKey}` writes are strictly restricted to authorized admins (`isAdmin()`).
8. `admin_settings/global` can be read publicly for game rules, but updates are strictly restricted to `isAdmin()`.

## 2. The Dirty Dozen Adversarial Payloads
1. **Unauthenticated Coupon Creation**: Unauthenticated write to `/coupons/TIRA-FAKE-0001` -> `PERMISSION_DENIED`.
2. **Self-Assigned Admin Privilege Escalation**: Customer writes `/admins/{uid}` with `role: 'owner'` -> `PERMISSION_DENIED`.
3. **Spoofed Email Admin Check**: User with `email: 'lt6513444@gmail.com'` and `email_verified: false` reads `/customers` -> `PERMISSION_DENIED`.
4. **Cross-Customer PII Scrape**: Customer A calls `list` or `get` on `/customers` or `/customers/{otherUid}` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection on Coupon**: Customer creates coupon with extra ghost field `isFreeForever: true` -> `PERMISSION_DENIED`.
6. **Client-Side Coupon Redemption Tampering**: Customer updates own coupon `/coupons/TIRA-1234` setting `status: 'active'` or changing `discountPercent: 99` -> `PERMISSION_DENIED`.
7. **Double Redemption Replay**: Admin or staff attempts to update a coupon whose `existing().status == 'redeemed'` back to `'active'` -> `PERMISSION_DENIED`.
8. **Backdated Attempt Timestamp**: Customer creates `/game_attempts/{id}` with `createdAt` in the past instead of `request.time` -> `PERMISSION_DENIED`.
9. **Self-Resetting Attempt Limit**: Customer updates `/customers/{uid}` modifying `manualResetAtMs` -> `PERMISSION_DENIED`.
10. **Path Variable Poisoning**: Request to `/coupons/<1500-char-string>` or invalid characters -> `PERMISSION_DENIED`.
11. **Oversized String DoS**: Customer writes `displayName` of 5,000 characters on `/customers/{uid}` -> `PERMISSION_DENIED`.
12. **Blanket Query Scraping on Coupons**: Customer A calls `list` on `/coupons` without filtering `customerId == request.auth.uid` -> `PERMISSION_DENIED`.
