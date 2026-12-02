import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  ArrowLeft,
  Clock,
  Coffee,
  Gift,
  Play,
  QrCode,
  Shield,
  Timer,
  Trophy
} from 'lucide-react';
import {
  auth,
  signOut,
  testFirestoreConnection,
  type User
} from './lib/firebase';
import {
  computeAttemptCycleStatus,
  ensureAnonymousUser,
  ensureCustomerProfile,
  fetchGlobalSettings,
  finishGameRound,
  getCustomerAttemptStatus,
  getCustomerCoupons,
  getOrCreateDeviceId,
  startGameRound,
  type AttemptStatus,
  type StartedSession
} from './lib/store';
import {
  DEFAULT_SETTINGS,
  type AdminSettings,
  type AppScreen,
  type CouponRecord,
  type CustomerProfile,
  type GameAttemptRecord
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GameArena } from './components/GameArena';
import { CustomerResultsScreen } from './components/CustomerResultsScreen';
import { QrCodeBox } from './components/QrCodeBox';
import { AdminLoginScreen } from './components/AdminLoginScreen';
import { AdminDashboard } from './components/AdminDashboard';

function formatCountdown(targetMs: number | null, nowMs: number): string {
  if (!targetMs) return '00:00:00';
  const diff = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const hrs = Math.floor(diff / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;
  return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
}

function MainApp() {
  const [screen, setScreen] = useState<AppScreen>('WELCOME');
  const [settings, setSettings] = useState<AdminSettings>(DEFAULT_SETTINGS);
  const [deviceId] = useState<string>(() => getOrCreateDeviceId());
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [anonAuthDisabled, setAnonAuthDisabled] = useState(false);

  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [attemptStatus, setAttemptStatus] = useState<AttemptStatus | null>(null);
  const [customerCoupons, setCustomerCoupons] = useState<CouponRecord[]>([]);
  const [fallbackAttempts, setFallbackAttempts] = useState<GameAttemptRecord[]>([]);
  const [activeSession, setActiveSession] = useState<StartedSession | null>(null);
  const [latestCoupon, setLatestCoupon] = useState<CouponRecord | null>(null);

  const [adminBearerToken, setAdminBearerToken] = useState<string | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  // Boot connection test & settings load
  useEffect(() => {
    void testFirestoreConnection();
    void fetchGlobalSettings().then(setSettings);
  }, []);

  // Auth listener + automatic anonymous device authentication (zero login prompts)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        setUser(fbUser);
        setAuthReady(true);
        return;
      }
      try {
        const res = await ensureAnonymousUser();
        setUser(res.user);
        setAnonAuthDisabled(res.anonAuthDisabled);
      } catch (err) {
        console.warn('Anonymous auth initialization warning:', err);
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, []);

  // Load device attempt & coupon state from Firestore whenever ready
  const refreshCustomerState = async (
    fbUser: User | null,
    currentSettings: AdminSettings
  ) => {
    if (!fbUser) {
      let cycle = computeAttemptCycleStatus(fallbackAttempts, currentSettings, 0);
      try {
        const res = await fetch(
          `/api/device/status?deviceId=${encodeURIComponent(deviceId)}&maxAttempts=${currentSettings.maxAttempts}&resetIntervalHours=${currentSettings.resetIntervalHours}`
        );
        if (res.ok) {
          const srv = await res.json();
          if (srv.usedAttempts > cycle.usedAttempts) {
            cycle = {
              usedAttempts: srv.usedAttempts,
              remainingAttempts: srv.remainingAttempts,
              maxAttempts: currentSettings.maxAttempts,
              resetIntervalHours: currentSettings.resetIntervalHours,
              nextResetAtMs: srv.nextResetAtMs,
              recentAttempts: cycle.recentAttempts
            };
          }
        }
      } catch {
        // ignore network error
      }
      setAttemptStatus(cycle);
      return { prof: null, att: cycle, coups: customerCoupons };
    }
    const prof = await ensureCustomerProfile(fbUser, deviceId);
    const [att, coups] = await Promise.all([
      getCustomerAttemptStatus(fbUser.uid, currentSettings, prof.manualResetAtMs || 0),
      getCustomerCoupons(fbUser.uid)
    ]);
    setProfile(prof);
    setAttemptStatus(att);
    setCustomerCoupons(coups);
    return { prof, att, coups };
  };

  useEffect(() => {
    if (!authReady) return;
    if (user && !user.isAnonymous && screen === 'ADMIN_DASHBOARD') {
      return;
    }
    void refreshCustomerState(user, settings).catch((err) => {
      console.error('Failed to sync device session:', err);
    });
  }, [authReady, user, settings]);

  // Live 1-second timer for countdown screens and automatic attempt restoration
  useEffect(() => {
    if (screen !== 'ATTEMPTS_EXHAUSTED' && screen !== 'COUNTDOWN' && screen !== 'WELCOME') return;
    const id = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (attemptStatus?.nextResetAtMs && current >= attemptStatus.nextResetAtMs) {
        void refreshCustomerState(user, settings).then(({ att }) => {
          if (att.remainingAttempts > 0 && (screen === 'ATTEMPTS_EXHAUSTED' || screen === 'COUNTDOWN')) {
            setScreen('INSTRUCTIONS');
          }
        });
      }
    }, 1000);
    return () => clearInterval(id);
  }, [attemptStatus?.nextResetAtMs, screen, settings, user]);

  const handlePrimaryStartClick = async () => {
    setErrorBanner(null);
    if (!settings.isGameEnabled) {
      setErrorBanner('Catch The Tiramisu is currently paused by the café. Please check at the counter.');
      return;
    }

    setBusyMessage('Checking device chances...');
    try {
      let activeUser = user;
      if (!activeUser) {
        const res = await ensureAnonymousUser();
        activeUser = res.user;
        setUser(activeUser);
        setAnonAuthDisabled(res.anonAuthDisabled);
      }
      const { att } = await refreshCustomerState(activeUser, settings);
      if (att.remainingAttempts <= 0) {
        setScreen('ATTEMPTS_EXHAUSTED');
      } else {
        setScreen('INSTRUCTIONS');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to check device attempts.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleLaunchGame = async () => {
    setErrorBanner(null);
    const currentAttempts = attemptStatus?.recentAttempts || fallbackAttempts;
    if (attemptStatus && attemptStatus.remainingAttempts <= 0) {
      setScreen('ATTEMPTS_EXHAUSTED');
      return;
    }

    setBusyMessage('Preparing your tiramisu tray...');
    try {
      const started = await startGameRound(
        user,
        deviceId,
        settings,
        profile,
        currentAttempts
      );
      if (!user) {
        setFallbackAttempts((prev) => [
          ...prev,
          {
            attemptId: started.attemptId,
            customerId: deviceId,
            deviceId,
            sessionId: started.sessionId,
            createdAtMs: started.issuedAtMs,
            status: 'started'
          }
        ]);
      }
      setActiveSession(started);
      setScreen('GAMEPLAY');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not start game.';
      if (msg.includes('3 chances')) {
        await refreshCustomerState(user, settings);
        setScreen('ATTEMPTS_EXHAUSTED');
      } else {
        setErrorBanner(msg);
      }
    } finally {
      setBusyMessage(null);
    }
  };

  const handleGameFinished = async (finalScore: number) => {
    if (!activeSession) {
      setScreen('WELCOME');
      return;
    }
    setBusyMessage('Generating your discount coupon...');
    try {
      const coupon = await finishGameRound(
        user,
        activeSession,
        finalScore,
        settings,
        profile
      );
      setLatestCoupon(coupon);
      if (!user) {
        setCustomerCoupons((prev) => [coupon, ...prev]);
        setAttemptStatus(computeAttemptCycleStatus(fallbackAttempts, settings, 0));
      } else {
        await refreshCustomerState(user, settings);
      }
      setScreen('RESULTS');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to save your coupon.');
      setScreen('WELCOME');
    } finally {
      setBusyMessage(null);
      setActiveSession(null);
    }
  };

  // --- Screen Routing ---

  if (screen === 'ADMIN_LOGIN') {
    return (
      <AdminLoginScreen
        firebaseUser={user && !user.isAnonymous ? user : null}
        onBack={() => setScreen('WELCOME')}
        onSuccess={(token) => {
          setAdminBearerToken(token);
          setScreen('ADMIN_DASHBOARD');
        }}
      />
    );
  }

  if (screen === 'ADMIN_DASHBOARD' && user && !user.isAnonymous && adminBearerToken) {
    return (
      <AdminDashboard
        adminUser={user}
        adminBearerToken={adminBearerToken}
        settings={settings}
        onSettingsUpdated={setSettings}
        onExit={async () => {
          setAdminBearerToken(null);
          await signOut(auth);
          setScreen('WELCOME');
        }}
      />
    );
  }

  if (screen === 'GAMEPLAY' && activeSession) {
    return (
      <GameArena
        durationSec={activeSession.durationSec}
        onFinish={(score) => void handleGameFinished(score)}
      />
    );
  }

  if (screen === 'RESULTS' && latestCoupon) {
    return (
      <CustomerResultsScreen
        coupon={latestCoupon}
        remainingAttempts={attemptStatus?.remainingAttempts ?? 0}
        onShowQr={() => setScreen('COUPON_QR')}
        onPlayAgain={() => {
          if ((attemptStatus?.remainingAttempts ?? 0) > 0) {
            setScreen('INSTRUCTIONS');
          } else {
            setScreen('ATTEMPTS_EXHAUSTED');
          }
        }}
        onBackHome={() => setScreen('WELCOME')}
      />
    );
  }

  if (screen === 'COUPON_QR') {
    const activeCoupon = latestCoupon || customerCoupons[0] || null;
    return (
      <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] p-4 sm:p-8">
        <div className="max-w-xl mx-auto">
          <button
            type="button"
            onClick={() => setScreen('WELCOME')}
            className="inline-flex items-center gap-2 min-h-[44px] px-3 -ml-3 text-sm font-medium text-[#6B4A38] hover:text-[#24140D]"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </button>

          {activeCoupon ? (
            <div className="mt-4 bg-white border border-[#E6D6C3] rounded-3xl p-6 sm:p-8 text-center shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#B8772A]">
                Show at Café Counter
              </p>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#24140D] tabular-nums">
                {activeCoupon.discountPercent}% OFF Discount
              </h1>

              <div className="mt-6 flex justify-center">
                <QrCodeBox
                  value={activeCoupon.couponCode}
                  size={210}
                  label={activeCoupon.couponCode}
                />
              </div>

              <div className="mt-5 font-mono text-xl font-bold tracking-wider text-[#24140D]">
                {activeCoupon.couponCode}
              </div>
              <p className="mt-1 text-xs text-[#6B4A38]">
                Status:{' '}
                <span className="font-semibold uppercase">
                  {activeCoupon.status === 'redeemed'
                    ? 'Redeemed'
                    : Date.now() > activeCoupon.expiresAtMs
                    ? 'Expired'
                    : 'Active · Single Use'}
                </span>
                {' · '}
                Expires {new Date(activeCoupon.expiresAtMs).toLocaleString()}
              </p>
            </div>
          ) : (
            <div className="mt-4 bg-white border border-[#E6D6C3] rounded-3xl p-8 text-center">
              <QrCode className="w-10 h-10 text-[#C4A893] mx-auto mb-3" />
              <h2 className="font-display text-xl font-bold">No Coupons Yet</h2>
              <p className="mt-1 text-sm text-[#6B4A38]">Play a 20-second round to win your first discount coupon.</p>
              <button
                type="button"
                onClick={() => void handlePrimaryStartClick()}
                className="mt-5 min-h-[46px] px-6 rounded-xl bg-[#24140D] text-[#FAF5EE] text-sm font-semibold"
              >
                Start Game
              </button>
            </div>
          )}

          {customerCoupons.length > 0 && (
            <div className="mt-6 bg-white border border-[#E6D6C3] rounded-3xl p-6">
              <h2 className="text-sm font-bold text-[#24140D] mb-3">Your Coupon History</h2>
              <div className="divide-y divide-[#F3E9DB]">
                {customerCoupons.map((c) => {
                  const expired = c.status !== 'redeemed' && Date.now() > c.expiresAtMs;
                  return (
                    <button
                      key={c.couponCode}
                      type="button"
                      onClick={() => setLatestCoupon(c)}
                      className="w-full py-3 flex items-center justify-between text-left hover:bg-[#FAF5EE]/60 px-2 rounded-xl transition-colors"
                    >
                      <div>
                        <div className="font-mono text-sm font-bold text-[#24140D]">{c.couponCode}</div>
                        <div className="text-xs text-[#8B6A56]">
                          Score: {c.score} pts · {new Date(c.createdAtMs).toLocaleDateString()}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono font-bold text-[#B8772A]">{c.discountPercent}% OFF</div>
                        <div className="text-[11px] font-semibold uppercase text-[#6B4A38]">
                          {c.status === 'redeemed' ? 'Redeemed' : expired ? 'Expired' : 'Active'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (screen === 'ATTEMPTS_EXHAUSTED' || screen === 'COUNTDOWN') {
    const countdownStr = formatCountdown(attemptStatus?.nextResetAtMs ?? null, nowMs);
    return (
      <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-md w-full bg-white border border-[#E6D6C3] rounded-3xl p-6 sm:p-8 text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-[#FAF5EE] border border-[#E6D6C3] flex items-center justify-center mx-auto mb-5">
            {screen === 'COUNTDOWN' ? (
              <Timer className="w-7 h-7 text-[#B8772A]" />
            ) : (
              <Clock className="w-7 h-7 text-[#B8772A]" />
            )}
          </div>

          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#24140D] text-balance">
            You&apos;ve used all {settings.maxAttempts} chances! Come back in {settings.resetIntervalHours} hours.
          </h1>
          <p className="mt-2 text-sm text-[#6B4A38]">
            3 fresh chances unlock automatically on this device once the timer reaches zero.
          </p>

          <div className="mt-6 p-5 rounded-2xl bg-[#24140D] text-[#FAF5EE]">
            <div className="text-xs uppercase tracking-widest text-[#D49A3A]">Next Reset In</div>
            <div className="mt-1 font-mono text-4xl font-bold tracking-wider tabular-nums">
              {countdownStr}
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-2.5">
            {screen === 'ATTEMPTS_EXHAUSTED' && (
              <button
                type="button"
                onClick={() => setScreen('COUNTDOWN')}
                className="w-full min-h-[46px] rounded-xl bg-[#D49A3A] hover:bg-[#C58A2B] text-[#24140D] font-bold text-sm"
              >
                Keep Live Countdown Open
              </button>
            )}
            {customerCoupons.length > 0 && (
              <button
                type="button"
                onClick={() => setScreen('COUPON_QR')}
                className="w-full min-h-[46px] rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] hover:bg-[#EFE3D3] text-[#24140D] font-semibold text-sm"
              >
                View My Active Coupons ({customerCoupons.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setScreen('WELCOME')}
              className="w-full min-h-[44px] text-sm font-medium text-[#6B4A38] hover:text-[#24140D]"
            >
              Back to Welcome
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (screen === 'INSTRUCTIONS') {
    const remaining = attemptStatus?.remainingAttempts ?? settings.maxAttempts;
    return (
      <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-lg w-full bg-white border border-[#E6D6C3] rounded-3xl p-6 sm:p-8 shadow-sm">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setScreen('WELCOME')}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-2 -ml-2 text-sm font-medium text-[#6B4A38] hover:text-[#24140D]"
            >
              <ArrowLeft className="w-4 h-4" />
              Back
            </button>
            <div className="text-xs font-semibold text-[#B8772A] tabular-nums">
              {remaining} of {settings.maxAttempts} chances remaining
            </div>
          </div>

          <h1 className="mt-2 font-display text-3xl font-bold text-[#24140D]">How to Play</h1>
          <p className="mt-1 text-sm text-[#6B4A38]">
            Catch as many falling tiramisu treats as you can in {settings.gameDurationSec} seconds.
          </p>

          <div className="mt-6 space-y-4">
            <div className="flex items-start gap-4 p-4 rounded-2xl bg-[#FAF5EE]">
              <span className="font-mono text-lg font-bold text-[#B8772A]">01</span>
              <div>
                <div className="font-semibold text-sm text-[#24140D]">Slide Your Basket</div>
                <p className="text-xs text-[#6B4A38] mt-0.5">
                  Drag left and right with your finger on mobile, or move your mouse / arrow keys on desktop.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-2xl bg-[#FAF5EE]">
              <span className="font-mono text-lg font-bold text-[#B8772A]">02</span>
              <div>
                <div className="font-semibold text-sm text-[#24140D]">Score Every Catch (+1 Point)</div>
                <p className="text-xs text-[#6B4A38] mt-0.5">
                  Every tiramisu slice or cup caught gives 1 point. Speed ramps up as time ticks down!
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 p-4 rounded-2xl bg-[#FAF5EE]">
              <span className="font-mono text-lg font-bold text-[#B8772A]">03</span>
              <div>
                <div className="font-semibold text-sm text-[#24140D]">Unlock Instant Café Discounts</div>
                <p className="text-xs text-[#6B4A38] mt-0.5">
                  Score 40+ points for the top {settings.maxDiscountPercent}% OFF coupon, then show your QR at the counter.
                </p>
              </div>
            </div>
          </div>

          {errorBanner && (
            <div className="mt-4 p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
              {errorBanner}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleLaunchGame()}
            disabled={Boolean(busyMessage)}
            className="mt-6 w-full min-h-[54px] rounded-2xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] font-bold text-base inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
          >
            <Play className="w-5 h-5 text-[#D49A3A] fill-[#D49A3A]" />
            {busyMessage || 'PLAY NOW (1 CHANCE)'}
          </button>
        </div>
      </div>
    );
  }

  const remainingChances = attemptStatus?.remainingAttempts ?? settings.maxAttempts;
  const welcomeCountdown =
    attemptStatus && attemptStatus.remainingAttempts <= 0 && attemptStatus.nextResetAtMs
      ? formatCountdown(attemptStatus.nextResetAtMs, nowMs)
      : null;

  // --- Screen 1: Welcome Screen (Zero Login / Immediate Play) ---
  return (
    <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="w-full border-b border-[#E6D6C3] bg-[#FAF5EE]/95 sticky top-0 z-30 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-[#24140D] whitespace-nowrap shrink-0"
          >
            Catch The Tiramisu
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#6B4A38]">
            <a href="#rewards" className="hover:text-[#24140D] transition-colors whitespace-nowrap shrink-0">
              Rewards
            </a>
            <a href="#cafe" className="hover:text-[#24140D] transition-colors whitespace-nowrap shrink-0">
              Our Café
            </a>
            <button
              type="button"
              onClick={() => setScreen('COUPON_QR')}
              className="hover:text-[#24140D] transition-colors whitespace-nowrap shrink-0"
            >
              My Coupons
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => void handlePrimaryStartClick()}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              Start Game
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {errorBanner && (
          <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-4">
            <div className="p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
              {errorBanner}
            </div>
          </div>
        )}

        {/* Hero Split */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-14 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-center">
            <div className="text-xs font-medium text-[#8B6A56]">
              <span>{settings.cafeName}</span>
              <span aria-hidden="true"> · </span>
              <span>{settings.gameDurationSec}s Arcade Round</span>
              <span aria-hidden="true"> · </span>
              <span>No Sign-Up Needed</span>
            </div>

            <h1 className="mt-3 font-display text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#24140D] text-balance">
              CATCH THE TIRAMISU!
            </h1>

            <p className="mt-4 text-lg sm:text-xl text-[#5C3A28] font-medium max-w-xl">
              Play. Score. Win up to {settings.maxDiscountPercent}% OFF!
            </p>

            <div className="mt-4 text-sm text-[#6B4A38]">
              {welcomeCountdown ? (
                <span>
                  0 of {settings.maxAttempts} chances left
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono font-bold text-[#B8772A] tabular-nums">
                    Next reset in {welcomeCountdown}
                  </span>
                </span>
              ) : (
                <span>
                  <span className="font-mono font-bold text-[#B8772A] tabular-nums">
                    {remainingChances} of {settings.maxAttempts}
                  </span>{' '}
                  chances ready on this device
                </span>
              )}
            </div>

            <div className="mt-7 flex flex-col sm:flex-row sm:items-center gap-3">
              <button
                type="button"
                onClick={() => void handlePrimaryStartClick()}
                disabled={Boolean(busyMessage)}
                className="min-h-[56px] px-8 rounded-2xl bg-[#24140D] hover:bg-[#3A2218] active:scale-[0.99] text-[#FAF5EE] font-bold text-base tracking-wide inline-flex items-center justify-center gap-3 shadow-md transition-all disabled:opacity-60"
              >
                <Play className="w-5 h-5 text-[#D49A3A] fill-[#D49A3A]" />
                {busyMessage || 'START GAME'}
              </button>

              {customerCoupons.length > 0 && (
                <button
                  type="button"
                  onClick={() => setScreen('COUPON_QR')}
                  className="min-h-[56px] px-6 rounded-2xl border border-[#DFCBB5] bg-white hover:bg-[#F3E9DB] font-semibold text-sm text-[#24140D] inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <QrCode className="w-4 h-4 text-[#B8772A]" />
                  My Coupons ({customerCoupons.length})
                </button>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 flex items-center justify-center">
            <div className="w-full max-w-md aspect-square rounded-3xl bg-[#24140D] p-5 sm:p-6 flex items-center justify-center shadow-lg border border-[#4A2C1D] relative overflow-hidden">
              <img
                src="/src/assets/images/tiramisu_hero_dessert_1796196405536.jpg"
                alt="Artisanal Italian Tiramisu plated with caramel drizzle"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover rounded-2xl animate-float-slow"
              />
            </div>
          </div>
        </section>

        {/* Reward Tiers */}
        <section id="rewards" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 border-t border-[#E6D6C3]">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-6">
            <div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#24140D]">
                Sweet Score Rewards
              </h2>
              <p className="text-sm text-[#6B4A38] mt-1">
                Every round generates a unique single-use coupon valid for {settings.couponExpiryHours} hours.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
            {settings.tiers.map((tier, idx) => (
              <div
                key={idx}
                className="bg-white border border-[#E6D6C3] rounded-2xl p-5 flex flex-col justify-between"
              >
                <div className="text-xs font-medium text-[#8B6A56] tabular-nums">
                  {tier.maxScore === null ? `${tier.minScore}+ points` : `${tier.minScore}–${tier.maxScore} points`}
                </div>
                <div className="mt-3 font-display text-3xl font-bold text-[#B8772A] tabular-nums">
                  {tier.discountPercent}% OFF
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Cafe Showcase */}
        <section id="cafe" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 border-t border-[#E6D6C3]">
          <div className="bg-white border border-[#E6D6C3] rounded-3xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-6 min-h-[240px]">
              <img
                src="/src/assets/images/tiramisu_cafe_banner_1796196405077.jpg"
                alt="Freshly plated tiramisu trays at our specialty dessert café counter"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="lg:col-span-6 p-6 sm:p-10 flex flex-col justify-center space-y-4">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#24140D]">
                Handcrafted Daily at {settings.cafeName}
              </h2>
              <p className="text-sm text-[#6B4A38] leading-relaxed">
                Espresso-soaked savoiardi, whipped mascarpone cream, and rich cocoa dusted fresh to order. Scan at your table, play right away with zero sign-up, and show your QR coupon at the counter.
              </p>
              <div className="grid grid-cols-3 gap-4 pt-2 border-t border-[#EFE3D3] text-xs text-[#5C3A28]">
                <div>
                  <Coffee className="w-4 h-4 text-[#B8772A] mb-1" />
                  Instant Play
                </div>
                <div>
                  <Trophy className="w-4 h-4 text-[#B8772A] mb-1" />
                  Guaranteed Win
                </div>
                <div>
                  <Gift className="w-4 h-4 text-[#B8772A] mb-1" />
                  {settings.couponExpiryHours}h Validity
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer with small ADMIN LOGIN link */}
      <footer className="border-t border-[#E6D6C3] py-6 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#8B6A56]">
          <span>
            {settings.cafeName} · Catch The Tiramisu
            {anonAuthDisabled ? ' · Enable Anonymous Auth in Firebase Console for cloud persistence' : ''}
          </span>
          <button
            type="button"
            onClick={() => setScreen('ADMIN_LOGIN')}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-2 text-xs font-medium text-[#6B4A38] hover:text-[#24140D] underline underline-offset-4"
          >
            <Shield className="w-3.5 h-3.5" />
            ADMIN LOGIN
          </button>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
