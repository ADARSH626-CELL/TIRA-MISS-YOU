import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, KeyRound, Lock } from 'lucide-react';
import { auth, googleProvider, signInWithPopup, signOut, type User } from '../lib/firebase';
import { checkIsAdminUser } from '../lib/store';

interface AdminLoginScreenProps {
  firebaseUser: User | null;
  onBack: () => void;
  onSuccess: (adminToken: string) => void;
}

export function AdminLoginScreen({ firebaseUser, onBack, onSuccess }: AdminLoginScreenProps) {
  const [passcodeConfigured, setPasscodeConfigured] = useState<boolean | null>(null);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState<boolean>(false);
  const [checkingAdmin, setCheckingAdmin] = useState<boolean>(false);
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/admin/status')
      .then((r) => r.json())
      .then((d) => setPasscodeConfigured(Boolean(d.passcodeConfigured)))
      .catch(() => setPasscodeConfigured(true));
  }, []);

  useEffect(() => {
    if (!firebaseUser) {
      setIsAuthorizedAdmin(false);
      return;
    }
    let active = true;
    setCheckingAdmin(true);
    void checkIsAdminUser(firebaseUser)
      .then((ok) => {
        if (active) setIsAuthorizedAdmin(ok);
      })
      .finally(() => {
        if (active) setCheckingAdmin(false);
      });
    return () => {
      active = false;
    };
  }, [firebaseUser]);

  const handleGoogleAdminAuth = async () => {
    setError(null);
    setLoading(true);
    try {
      if (auth.currentUser) {
        await signOut(auth);
      }
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Firebase authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handlePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!firebaseUser || !isAuthorizedAdmin) {
      setError('Please sign in with an authorized café owner Google account first.');
      return;
    }

    if (passcodeConfigured === false) {
      if (passcode.trim().length < 6) {
        setError('Passcode must be at least 6 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
      setLoading(true);
      try {
        const res = await fetch('/api/admin/bootstrap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: passcode.trim() })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Setup failed.');
        onSuccess(data.adminToken);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not set passcode.');
      } finally {
        setLoading(false);
      }
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcode.trim() })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Incorrect passcode.');
      onSuccess(data.adminToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] flex flex-col justify-center p-4 sm:p-8">
      <div className="max-w-md w-full mx-auto">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 min-h-[44px] px-3 -ml-3 text-sm font-medium text-[#6B4A38] hover:text-[#24140D]"
        >
          <ArrowLeft className="w-4 h-4" />
          Return to Café Game
        </button>

        <div className="mt-4 bg-white border border-[#E6D6C3] rounded-3xl p-6 sm:p-8 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-[#24140D] flex items-center justify-center mb-5">
            <Lock className="w-6 h-6 text-[#D49A3A]" />
          </div>

          <h1 className="font-display text-2xl font-bold text-[#24140D]">Café Owner Admin</h1>
          <p className="mt-1.5 text-sm text-[#6B4A38]">
            Two-step owner verification for coupons, counter redemption, and café analytics.
          </p>

          {error && (
            <div className="mt-4 p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
              {error}
            </div>
          )}

          {/* Step 1: Firebase Owner Auth */}
          <div className="mt-6 p-4 rounded-2xl border border-[#EFE3D3] bg-[#FAF5EE]/60">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#5C3A28]">Step 1 · Firebase Owner Auth</div>
                <div className="text-xs text-[#8B6A56] mt-0.5 truncate">
                  {firebaseUser
                    ? firebaseUser.email || firebaseUser.uid
                    : 'Sign in with authorized café Google account'}
                </div>
              </div>
              {firebaseUser && !checkingAdmin && (
                isAuthorizedAdmin ? (
                  <CheckCircle2 className="w-5 h-5 text-[#16A34A] shrink-0" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0" />
                )
              )}
            </div>

            {firebaseUser && !checkingAdmin && !isAuthorizedAdmin && (
              <div className="mt-2.5 p-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[11px] text-[#92400E] leading-relaxed">
                <strong>{firebaseUser.email}</strong> does not have owner permissions. Please switch to the authorized owner account (<strong>lt6513444@gmail.com</strong>) or ask the owner to add UID <span className="font-mono">{firebaseUser.uid}</span> in Admin Settings.
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleAdminAuth}
              disabled={loading}
              className="mt-3 w-full min-h-[44px] rounded-xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] text-xs font-semibold transition-colors"
            >
              {firebaseUser ? 'Switch Google Account' : 'Sign in with Authorized Google Account'}
            </button>
          </div>

          {/* Step 2: Server Passcode Verification */}
          <form onSubmit={handlePasscodeSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="admin-passcode" className="block text-xs font-semibold text-[#5C3A28] mb-1.5">
                {passcodeConfigured === false
                  ? 'Step 2 · Claim First-Run Owner Passcode'
                  : 'Step 2 · Owner Passcode'}
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-[#8B6A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-passcode"
                  type="password"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder={passcodeConfigured === false ? 'Create owner passcode (min 6 chars)' : 'Enter owner passcode'}
                  className="w-full min-h-[48px] pl-10 pr-4 rounded-xl border border-[#DFCBB5] bg-white text-sm text-[#24140D] focus:outline-none focus:ring-2 focus:ring-[#D49A3A]"
                  required
                />
              </div>
            </div>

            {passcodeConfigured === false && (
              <div>
                <label htmlFor="admin-passcode-confirm" className="block text-xs font-semibold text-[#5C3A28] mb-1.5">
                  Confirm Passcode
                </label>
                <input
                  id="admin-passcode-confirm"
                  type="password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Re-enter owner passcode"
                  className="w-full min-h-[48px] px-4 rounded-xl border border-[#DFCBB5] bg-white text-sm text-[#24140D] focus:outline-none focus:ring-2 focus:ring-[#D49A3A]"
                  required
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !isAuthorizedAdmin || passcodeConfigured === null}
              className="w-full min-h-[48px] rounded-xl bg-[#D49A3A] hover:bg-[#C58A2B] disabled:opacity-50 text-[#24140D] font-bold text-sm transition-colors"
            >
              {loading
                ? 'Verifying...'
                : passcodeConfigured === false
                ? 'Claim Passcode & Open Dashboard'
                : 'Unlock Admin Dashboard'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
