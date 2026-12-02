import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  LayoutDashboard,
  LogOut,
  Menu,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  Settings,
  Ticket,
  Users,
  X
} from 'lucide-react';
import type { User } from '../lib/firebase';
import {
  addAdminUser,
  computeAttemptCycleStatus,
  fetchAllAdmins,
  fetchAllAttempts,
  fetchAllCoupons,
  fetchAllCustomers,
  fetchAllRedemptions,
  fetchAllSessions,
  redeemCouponAtomic,
  resetCustomerAttempts,
  saveGlobalSettings,
  type AdminUserRecord
} from '../lib/store';
import type {
  AdminSettings,
  CouponRecord,
  CustomerProfile,
  GameAttemptRecord,
  GameSessionRecord,
  RedemptionRecord
} from '../types';
import { CounterScanner } from './CounterScanner';
import { QrCodeBox } from './QrCodeBox';

type AdminTab = 'OVERVIEW' | 'CUSTOMERS' | 'COUPONS' | 'COUNTER' | 'SETTINGS' | 'REPORTS';

interface AdminDashboardProps {
  adminUser: User;
  adminBearerToken: string;
  settings: AdminSettings;
  onSettingsUpdated: (next: AdminSettings) => void;
  onExit: () => void;
}

export function AdminDashboard({
  adminUser,
  adminBearerToken,
  settings,
  onSettingsUpdated,
  onExit
}: AdminDashboardProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('OVERVIEW');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [sessions, setSessions] = useState<GameSessionRecord[]>([]);
  const [attempts, setAttempts] = useState<GameAttemptRecord[]>([]);
  const [redemptions, setRedemptions] = useState<RedemptionRecord[]>([]);
  const [admins, setAdmins] = useState<AdminUserRecord[]>([]);
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [customerSearch, setCustomerSearch] = useState('');
  const [couponSearch, setCouponSearch] = useState('');
  const [couponFilter, setCouponFilter] = useState<'ALL' | 'ACTIVE' | 'REDEEMED' | 'EXPIRED'>('ALL');

  // Editable settings draft
  const [draftSettings, setDraftSettings] = useState<AdminSettings>(settings);
  const [savingSettings, setSavingSettings] = useState(false);

  const gamePublicUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  const loadAll = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [cust, coup, sess, att, red, adm] = await Promise.all([
        fetchAllCustomers(),
        fetchAllCoupons(),
        fetchAllSessions(),
        fetchAllAttempts(),
        fetchAllRedemptions(),
        fetchAllAdmins()
      ]);
      setCustomers(cust);
      setCoupons(coup);
      setSessions(sess);
      setAttempts(att);
      setRedemptions(red);
      setAdmins(adm);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Missing permissions or unable to load admin records.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    setDraftSettings(settings);
  }, [settings]);

  const nowMs = Date.now();

  const resolvedCoupons = useMemo(() => {
    return coupons.map((c) => {
      const effectiveStatus =
        c.status === 'redeemed'
          ? 'redeemed'
          : nowMs > c.expiresAtMs || c.status === 'expired'
          ? 'expired'
          : 'active';
      return { ...c, effectiveStatus };
    });
  }, [coupons, nowMs]);

  const metrics = useMemo(() => {
    const activeCount = resolvedCoupons.filter((c) => c.effectiveStatus === 'active').length;
    const redeemedList = resolvedCoupons.filter((c) => c.effectiveStatus === 'redeemed');
    const expiredCount = resolvedCoupons.filter((c) => c.effectiveStatus === 'expired').length;
    const totalAwardedPct = resolvedCoupons.reduce((acc, c) => acc + c.discountPercent, 0);
    const totalRedeemedPct = redeemedList.reduce((acc, c) => acc + c.discountPercent, 0);

    return {
      totalGames: sessions.length,
      uniqueCustomers: customers.length,
      totalCoupons: resolvedCoupons.length,
      activeCount,
      redeemedCount: redeemedList.length,
      expiredCount,
      totalAwardedPct,
      totalRedeemedPct
    };
  }, [customers.length, resolvedCoupons, sessions.length]);

  const customerRows = useMemo(() => {
    const term = customerSearch.trim().toLowerCase();

    return customers
      .map((c) => {
        const custAttempts = attempts.filter((a) => a.customerId === c.uid);
        const cycle = computeAttemptCycleStatus(custAttempts, settings, c.manualResetAtMs || 0);
        return {
          ...c,
          remaining: cycle.remainingAttempts,
          nextReset: cycle.nextResetAtMs
        };
      })
      .filter((c) => {
        if (!term) return true;
        return (
          c.uid.toLowerCase().includes(term) ||
          (c.deviceId || '').toLowerCase().includes(term)
        );
      });
  }, [attempts, customerSearch, customers, settings]);

  const filteredCoupons = useMemo(() => {
    const term = couponSearch.trim().toUpperCase();
    return resolvedCoupons.filter((c) => {
      if (couponFilter !== 'ALL' && c.effectiveStatus !== couponFilter.toLowerCase()) {
        return false;
      }
      if (!term) return true;
      return (
        c.couponCode.includes(term) ||
        (c.deviceId || '').toUpperCase().includes(term) ||
        c.customerId.toUpperCase().includes(term)
      );
    });
  }, [couponFilter, couponSearch, resolvedCoupons]);

  const reportStats = useMemo(() => {
    const dayAgo = nowMs - 24 * 3600 * 1000;
    const weekAgo = nowMs - 7 * 24 * 3600 * 1000;
    const monthAgo = nowMs - 30 * 24 * 3600 * 1000;

    const dailyCoupons = resolvedCoupons.filter((c) => c.createdAtMs >= dayAgo);
    const weeklyCoupons = resolvedCoupons.filter((c) => c.createdAtMs >= weekAgo);
    const monthlyCoupons = resolvedCoupons.filter((c) => c.createdAtMs >= monthAgo);

    const tierMap = new Map<number, number>();
    resolvedCoupons.forEach((c) => {
      tierMap.set(c.discountPercent, (tierMap.get(c.discountPercent) || 0) + 1);
    });
    let popularTier = 0;
    let popularCount = 0;
    tierMap.forEach((count, tier) => {
      if (count > popularCount) {
        popularCount = count;
        popularTier = tier;
      }
    });

    return {
      dailyGames: dailyCoupons.length,
      weeklyGames: weeklyCoupons.length,
      monthlyGames: monthlyCoupons.length,
      popularTier,
      popularCount,
      redemptionRate:
        resolvedCoupons.length > 0
          ? Math.round((metrics.redeemedCount / resolvedCoupons.length) * 100)
          : 0
    };
  }, [metrics.redeemedCount, nowMs, resolvedCoupons]);

  const handleResetCustomer = async (uid: string) => {
    await resetCustomerAttempts(uid);
    showToast('Customer attempts reset to full.');
    await loadAll();
  };

  const handleManualRedeem = async (code: string) => {
    try {
      await redeemCouponAtomic(code, adminUser, 'admin_panel');
      showToast(`Coupon ${code} marked as redeemed.`);
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Redemption failed.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      await saveGlobalSettings(draftSettings);
      onSettingsUpdated(draftSettings);
      showToast('Café game settings saved to Firestore.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddStaffAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAdminUid.trim() || !newAdminEmail.trim()) return;
    setErrorMsg(null);
    try {
      await addAdminUser(newAdminUid, newAdminEmail, 'staff');
      setNewAdminUid('');
      setNewAdminEmail('');
      showToast('Authorized admin account added.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not add admin user.');
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Coupon Code',
      'Anonymous Guest ID',
      'Device ID',
      'Score',
      'Discount %',
      'Status',
      'Created At',
      'Expires At',
      'Redeemed By'
    ];
    const rows = resolvedCoupons.map((c) => [
      c.couponCode,
      c.customerId,
      c.deviceId || '',
      String(c.score),
      String(c.discountPercent),
      c.effectiveStatus,
      new Date(c.createdAtMs).toISOString(),
      new Date(c.expiresAtMs).toISOString(),
      c.redeemedBy || ''
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `catch-the-tiramisu-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const navItems: { id: AdminTab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: 'OVERVIEW', label: 'Overview', icon: LayoutDashboard },
    { id: 'COUNTER', label: 'Counter Redemption', icon: ScanLine },
    { id: 'COUPONS', label: 'Coupons', icon: Ticket },
    { id: 'CUSTOMERS', label: 'Customers', icon: Users },
    { id: 'SETTINGS', label: 'Game Settings', icon: Settings },
    { id: 'REPORTS', label: 'Reports', icon: BarChart3 }
  ];

  return (
    <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] flex">
      {/* Sidebar Desktop */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-[#E6D6C3] bg-white shrink-0">
        <div className="px-6 py-5 border-b border-[#EFE3D3]">
          <span className="font-display text-lg font-bold text-[#24140D] block">Catch The Tiramisu</span>
          <span className="text-xs text-[#8B6A56]">Owner Console</span>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full min-h-[44px] px-3.5 rounded-xl text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#24140D] text-[#FAF5EE]'
                    : 'text-[#5C3A28] hover:bg-[#FAF5EE]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#D49A3A]' : 'text-[#8B6A56]'}`} />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="p-4 border-t border-[#EFE3D3]">
          <button
            type="button"
            onClick={onExit}
            className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#DFCBB5] text-xs font-semibold text-[#5C3A28] hover:bg-[#FAF5EE] flex items-center justify-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            Exit Admin
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-72 bg-white h-full border-r border-[#E6D6C3] flex flex-col">
            <div className="px-5 py-4 border-b border-[#EFE3D3] flex items-center justify-between">
              <span className="font-display text-lg font-bold">Owner Console</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full min-h-[44px] px-3.5 rounded-xl text-sm font-medium flex items-center gap-3 ${
                      active ? 'bg-[#24140D] text-[#FAF5EE]' : 'text-[#5C3A28]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#EFE3D3]">
              <button
                type="button"
                onClick={onExit}
                className="w-full min-h-[44px] rounded-xl border border-[#DFCBB5] text-xs font-semibold"
              >
                Exit Admin
              </button>
            </div>
          </div>
          <div className="flex-1 bg-black/40" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-[#E6D6C3] px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-[#E6D6C3]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-[#6B4A38] truncate">
              {settings.cafeName} <span aria-hidden="true">/</span>{' '}
              <span className="font-semibold text-[#24140D]">
                {navItems.find((n) => n.id === activeTab)?.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadAll()}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] hover:bg-[#EFE3D3] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </header>

        {toast && (
          <div className="mx-4 sm:mx-8 mt-4 px-4 py-3 rounded-xl bg-[#24140D] text-[#FAF5EE] text-xs font-medium">
            {toast}
          </div>
        )}

        {errorMsg && (
          <div className="mx-4 sm:mx-8 mt-4 px-4 py-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#991B1B] text-xs font-medium">
            {errorMsg}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto space-y-6">
          {activeTab === 'OVERVIEW' && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { label: 'Total Games Played', value: metrics.totalGames },
                  { label: 'Unique Customers', value: metrics.uniqueCustomers },
                  { label: 'Coupons Generated', value: metrics.totalCoupons },
                  { label: 'Active Coupons', value: metrics.activeCount },
                  { label: 'Redeemed Coupons', value: metrics.redeemedCount },
                  { label: 'Expired Coupons', value: metrics.expiredCount },
                  { label: 'Total % Awarded', value: `${metrics.totalAwardedPct}%` },
                  { label: 'Total % Redeemed', value: `${metrics.totalRedeemedPct}%` }
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="bg-white border border-[#E6D6C3] rounded-2xl p-5"
                  >
                    <div className="text-xs font-medium text-[#8B6A56]">{stat.label}</div>
                    <div className="mt-2 font-mono text-2xl sm:text-3xl font-bold text-[#24140D] tabular-nums">
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>

              {/* Permanent Cafe Table Stand QR Code */}
              <div className="bg-white border border-[#E6D6C3] rounded-2xl p-6 sm:p-8 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                <div className="md:col-span-7 space-y-3">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#B8772A]">
                    <QrCode className="w-4 h-4" />
                    Permanent Café Table-Stand QR Code
                  </div>
                  <h2 className="font-display text-2xl font-bold text-[#24140D]">
                    Print &amp; Place on Café Tables
                  </h2>
                  <p className="text-sm text-[#6B4A38] leading-relaxed">
                    Customers scan this permanent QR code with any phone camera to launch Catch The Tiramisu immediately—no app install required.
                  </p>
                  <div className="p-3 rounded-xl bg-[#FAF5EE] border border-[#EFE3D3] font-mono text-xs text-[#5C3A28] break-all">
                    {gamePublicUrl}
                  </div>
                  <div className="pt-2 flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="min-h-[44px] px-5 rounded-xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] text-xs font-semibold inline-flex items-center gap-2"
                    >
                      <Printer className="w-4 h-4 text-[#D49A3A]" />
                      Print Table Stand
                    </button>
                  </div>
                </div>
                <div className="md:col-span-5 flex justify-center">
                  <QrCodeBox
                    value={gamePublicUrl}
                    size={190}
                    label="Scan to Play · Win up to 30% OFF"
                  />
                </div>
              </div>
            </>
          )}

          {activeTab === 'COUNTER' && (
            <CounterScanner
              adminUser={adminUser}
              adminBearerToken={adminBearerToken}
              onRedeemed={() => void loadAll()}
            />
          )}

          {activeTab === 'COUPONS' && (
            <div className="bg-white border border-[#E6D6C3] rounded-2xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-[#8B6A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search coupon code or device ID..."
                    value={couponSearch}
                    onChange={(e) => setCouponSearch(e.target.value)}
                    className="w-full min-h-[42px] pl-10 pr-4 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] text-sm"
                  />
                </div>
                <div className="flex items-center gap-1 p-1 bg-[#FAF5EE] rounded-xl border border-[#EFE3D3] overflow-x-auto">
                  {(['ALL', 'ACTIVE', 'REDEEMED', 'EXPIRED'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setCouponFilter(status)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                        couponFilter === status
                          ? 'bg-[#24140D] text-[#FAF5EE]'
                          : 'text-[#6B4A38] hover:text-[#24140D]'
                      }`}
                    >
                      {status}
                    </button>
                  ))}
                </div>
              </div>

              {filteredCoupons.length === 0 ? (
                <div className="py-12 text-center text-sm text-[#8B6A56]">
                  No coupons match the current filter.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#EFE3D3] text-xs text-[#8B6A56]">
                        <th className="py-3 pr-4 font-semibold">Code</th>
                        <th className="py-3 px-4 font-semibold">Device ID</th>
                        <th className="py-3 px-4 font-semibold text-right">Score</th>
                        <th className="py-3 px-4 font-semibold text-right">Discount</th>
                        <th className="py-3 px-4 font-semibold">Created</th>
                        <th className="py-3 px-4 font-semibold">Expires</th>
                        <th className="py-3 px-4 font-semibold">Status</th>
                        <th className="py-3 pl-4 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3E9DB]">
                      {filteredCoupons.map((c) => (
                        <tr key={c.couponCode} className="hover:bg-[#FAF5EE]/50">
                          <td className="py-3 pr-4 font-mono font-bold text-[#24140D]">{c.couponCode}</td>
                          <td className="py-3 px-4 font-mono text-xs text-[#6B4A38]">
                            {(c.deviceId || c.customerId).slice(0, 14)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{c.score}</td>
                          <td className="py-3 px-4 text-right font-mono font-bold text-[#B8772A] tabular-nums">
                            {c.discountPercent}%
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#6B4A38]">
                            {new Date(c.createdAtMs).toLocaleString()}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#6B4A38]">
                            {new Date(c.expiresAtMs).toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-xs font-semibold uppercase">
                            <span
                              className={
                                c.effectiveStatus === 'active'
                                  ? 'text-[#16A34A]'
                                  : c.effectiveStatus === 'redeemed'
                                  ? 'text-[#B8772A]'
                                  : 'text-[#DC2626]'
                              }
                            >
                              {c.effectiveStatus}
                            </span>
                          </td>
                          <td className="py-3 pl-4 text-right">
                            {c.effectiveStatus === 'active' ? (
                              <button
                                type="button"
                                onClick={() => void handleManualRedeem(c.couponCode)}
                                className="px-3 py-1.5 rounded-lg bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] text-xs font-semibold whitespace-nowrap"
                              >
                                Mark Redeemed
                              </button>
                            ) : (
                              <span className="text-xs text-[#8B6A56]">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'CUSTOMERS' && (
            <div className="bg-white border border-[#E6D6C3] rounded-2xl p-6 space-y-5">
              <div className="relative max-w-sm">
                <Search className="w-4 h-4 text-[#8B6A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search device ID or anonymous UID..."
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  className="w-full min-h-[42px] pl-10 pr-4 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] text-sm"
                />
              </div>

              {customerRows.length === 0 ? (
                <div className="py-12 text-center text-sm text-[#8B6A56]">
                  No anonymous guest devices recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#EFE3D3] text-xs text-[#8B6A56]">
                        <th className="py-3 pr-4 font-semibold">Device ID</th>
                        <th className="py-3 px-4 font-semibold">Anonymous UID</th>
                        <th className="py-3 px-4 font-semibold text-right">Games Played</th>
                        <th className="py-3 px-4 font-semibold text-right">Remaining</th>
                        <th className="py-3 px-4 font-semibold">Next Reset</th>
                        <th className="py-3 pl-4 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3E9DB]">
                      {customerRows.map((c) => (
                        <tr key={c.uid} className="hover:bg-[#FAF5EE]/50">
                          <td className="py-3 pr-4 font-mono text-xs font-semibold text-[#24140D]">
                            {c.deviceId || '—'}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#6B4A38]">{c.uid}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">
                            {c.totalGamesPlayed}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold tabular-nums">
                            {c.remaining} / {settings.maxAttempts}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#6B4A38]">
                            {c.nextReset ? new Date(c.nextReset).toLocaleTimeString() : 'Ready now'}
                          </td>
                          <td className="py-3 pl-4 text-right">
                            <button
                              type="button"
                              onClick={() => void handleResetCustomer(c.uid)}
                              className="px-3 py-1.5 rounded-lg border border-[#DFCBB5] hover:bg-[#FAF5EE] text-xs font-semibold text-[#24140D] inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reset Attempts
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'SETTINGS' && (
            <>
            <form onSubmit={handleSaveSettings} className="bg-white border border-[#E6D6C3] rounded-2xl p-6 space-y-6">
              <div className="flex items-center justify-between border-b border-[#EFE3D3] pb-4">
                <div>
                  <h2 className="text-lg font-bold text-[#24140D]">Café Game Configuration</h2>
                  <p className="text-xs text-[#6B4A38]">Changes apply immediately to all new game rounds.</p>
                </div>
                <label className="inline-flex items-center gap-2 text-sm font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftSettings.isGameEnabled}
                    onChange={(e) =>
                      setDraftSettings({ ...draftSettings, isGameEnabled: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#24140D]"
                  />
                  Game Active
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">Café Name</label>
                  <input
                    type="text"
                    value={draftSettings.cafeName}
                    onChange={(e) => setDraftSettings({ ...draftSettings, cafeName: e.target.value })}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">
                    Game Duration (sec)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    value={draftSettings.gameDurationSec}
                    onChange={(e) =>
                      setDraftSettings({ ...draftSettings, gameDurationSec: Number(e.target.value) })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">Max Attempts</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={draftSettings.maxAttempts}
                    onChange={(e) =>
                      setDraftSettings({ ...draftSettings, maxAttempts: Number(e.target.value) })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">
                    Reset Interval (hours)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min={0.5}
                    max={168}
                    value={draftSettings.resetIntervalHours}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        resetIntervalHours: Number(e.target.value)
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">
                    Coupon Expiry (hours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={draftSettings.couponExpiryHours}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        couponExpiryHours: Number(e.target.value)
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">
                    Max Discount (%)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={draftSettings.maxDiscountPercent}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        maxDiscountPercent: Number(e.target.value)
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">
                    Daily Discount Budget (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={draftSettings.dailyDiscountBudget}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        dailyDiscountBudget: Number(e.target.value)
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#5C3A28] mb-1">
                    Max Daily Coupons
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={draftSettings.maxDailyCoupons}
                    onChange={(e) =>
                      setDraftSettings({
                        ...draftSettings,
                        maxDailyCoupons: Number(e.target.value)
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-[#EFE3D3]">
                <h3 className="text-sm font-bold text-[#24140D] mb-3">Score-to-Discount Tiers</h3>
                <div className="space-y-2.5">
                  {draftSettings.tiers.map((tier, idx) => (
                    <div key={idx} className="grid grid-cols-3 gap-3 max-w-xl">
                      <div>
                        <label className="text-[11px] text-[#8B6A56] block">Min Score</label>
                        <input
                          type="number"
                          value={tier.minScore}
                          onChange={(e) => {
                            const next = [...draftSettings.tiers];
                            next[idx] = { ...tier, minScore: Number(e.target.value) };
                            setDraftSettings({ ...draftSettings, tiers: next });
                          }}
                          className="w-full min-h-[38px] px-3 rounded-lg border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#8B6A56] block">Max Score (empty = ∞)</label>
                        <input
                          type="number"
                          value={tier.maxScore === null ? '' : tier.maxScore}
                          onChange={(e) => {
                            const next = [...draftSettings.tiers];
                            next[idx] = {
                              ...tier,
                              maxScore: e.target.value === '' ? null : Number(e.target.value)
                            };
                            setDraftSettings({ ...draftSettings, tiers: next });
                          }}
                          className="w-full min-h-[38px] px-3 rounded-lg border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#8B6A56] block">Discount %</label>
                        <input
                          type="number"
                          value={tier.discountPercent}
                          onChange={(e) => {
                            const next = [...draftSettings.tiers];
                            next[idx] = { ...tier, discountPercent: Number(e.target.value) };
                            setDraftSettings({ ...draftSettings, tiers: next });
                          }}
                          className="w-full min-h-[38px] px-3 rounded-lg border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="min-h-[48px] px-6 rounded-xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] font-semibold text-sm disabled:opacity-60"
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>

            <form
              onSubmit={handleAddStaffAdmin}
              className="bg-white border border-[#E6D6C3] rounded-2xl p-6 space-y-4 mt-6"
            >
              <div>
                <h3 className="text-base font-bold text-[#24140D]">Authorized Staff &amp; Co-Owner Accounts</h3>
                <p className="text-xs text-[#6B4A38]">
                  Grant Firestore admin permissions to another staff Firebase UID so they can redeem coupons at the counter.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  placeholder="Staff Firebase UID"
                  value={newAdminUid}
                  onChange={(e) => setNewAdminUid(e.target.value)}
                  className="min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-xs"
                  required
                />
                <input
                  type="email"
                  placeholder="Staff Google Email"
                  value={newAdminEmail}
                  onChange={(e) => setNewAdminEmail(e.target.value)}
                  className="min-h-[42px] px-3 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] text-xs"
                  required
                />
                <button
                  type="submit"
                  className="min-h-[42px] px-4 rounded-xl bg-[#D49A3A] hover:bg-[#C58A2B] text-[#24140D] font-bold text-xs"
                >
                  Authorize Staff Admin
                </button>
              </div>
              {admins.length > 0 && (
                <div className="pt-2 divide-y divide-[#F3E9DB] text-xs">
                  {admins.map((a) => (
                    <div key={a.uid} className="py-2 flex items-center justify-between">
                      <span className="font-medium text-[#24140D]">{a.email}</span>
                      <span className="font-mono text-[#8B6A56]">{a.uid}</span>
                    </div>
                  ))}
                </div>
              )}
            </form>
            </>
          )}

          {activeTab === 'REPORTS' && (
            <div className="space-y-6">
              <div className="bg-white border border-[#E6D6C3] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-[#24140D]">Café Performance Reports</h2>
                  <p className="text-xs text-[#6B4A38]">
                    Live daily, weekly, and monthly redemption analytics.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="min-h-[44px] px-5 rounded-xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4 text-[#D49A3A]" />
                  Export CSV Report
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white border border-[#E6D6C3] rounded-2xl p-5">
                  <div className="text-xs text-[#8B6A56]">Last 24 Hours</div>
                  <div className="mt-2 font-mono text-3xl font-bold tabular-nums">
                    {reportStats.dailyGames}
                  </div>
                  <div className="mt-1 text-xs text-[#6B4A38]">games &amp; coupons issued</div>
                </div>
                <div className="bg-white border border-[#E6D6C3] rounded-2xl p-5">
                  <div className="text-xs text-[#8B6A56]">Last 7 Days</div>
                  <div className="mt-2 font-mono text-3xl font-bold tabular-nums">
                    {reportStats.weeklyGames}
                  </div>
                  <div className="mt-1 text-xs text-[#6B4A38]">games &amp; coupons issued</div>
                </div>
                <div className="bg-white border border-[#E6D6C3] rounded-2xl p-5">
                  <div className="text-xs text-[#8B6A56]">Last 30 Days</div>
                  <div className="mt-2 font-mono text-3xl font-bold tabular-nums">
                    {reportStats.monthlyGames}
                  </div>
                  <div className="mt-1 text-xs text-[#6B4A38]">games &amp; coupons issued</div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white border border-[#E6D6C3] rounded-2xl p-5">
                  <div className="text-xs text-[#8B6A56]">Most Popular Tier</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-[#B8772A] tabular-nums">
                    {reportStats.popularTier ? `${reportStats.popularTier}% OFF` : '—'}
                  </div>
                  <div className="mt-1 text-xs text-[#6B4A38]">
                    {reportStats.popularCount} coupons won
                  </div>
                </div>
                <div className="bg-white border border-[#E6D6C3] rounded-2xl p-5">
                  <div className="text-xs text-[#8B6A56]">Redemption Rate</div>
                  <div className="mt-2 font-mono text-2xl font-bold tabular-nums">
                    {reportStats.redemptionRate}%
                  </div>
                  <div className="mt-1 text-xs text-[#6B4A38]">
                    {redemptions.length} total counter redemptions
                  </div>
                </div>
                <div className="bg-white border border-[#E6D6C3] rounded-2xl p-5">
                  <div className="text-xs text-[#8B6A56]">Unique Café Guests</div>
                  <div className="mt-2 font-mono text-2xl font-bold tabular-nums">
                    {metrics.uniqueCustomers}
                  </div>
                  <div className="mt-1 text-xs text-[#6B4A38]">verified customer accounts</div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
