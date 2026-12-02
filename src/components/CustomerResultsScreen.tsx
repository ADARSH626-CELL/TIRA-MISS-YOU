import { useState } from 'react';
import { Check, Copy, QrCode, RotateCcw, Store } from 'lucide-react';
import type { CouponRecord } from '../types';

interface CustomerResultsScreenProps {
  coupon: CouponRecord;
  remainingAttempts: number;
  onShowQr: () => void;
  onPlayAgain: () => void;
  onBackHome: () => void;
}

const CONFETTI_COLORS = ['#D49A3A', '#5C3A28', '#F59E0B', '#FAF5EE', '#8C5230'];

export function CustomerResultsScreen({
  coupon,
  remainingAttempts,
  onShowQr,
  onPlayAgain,
  onBackHome
}: CustomerResultsScreenProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(coupon.couponCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  };

  const expiryFormatted = new Date(coupon.expiresAtMs).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  return (
    <div className="relative min-h-screen bg-[#24140D] text-[#FAF5EE] overflow-hidden flex items-center justify-center p-4 sm:p-8">
      {/* Celebratory Falling Confetti */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        {Array.from({ length: 24 }).map((_, idx) => (
          <span
            key={idx}
            className="animate-confetti absolute top-0 rounded-sm"
            style={{
              left: `${(idx * 4.2) % 98}%`,
              width: idx % 2 === 0 ? '10px' : '7px',
              height: idx % 2 === 0 ? '14px' : '10px',
              backgroundColor: CONFETTI_COLORS[idx % CONFETTI_COLORS.length],
              animationDelay: `${(idx % 6) * 0.12}s`
            }}
          />
        ))}
      </div>

      <div className="relative z-10 max-w-lg w-full bg-[#FAF5EE] text-[#24140D] rounded-3xl p-6 sm:p-8 shadow-2xl border border-[#DFCBB5]">
        <div className="text-center">
          <p className="text-xs font-semibold uppercase tracking-widest text-[#B8772A]">
            Sweet Victory
          </p>
          <h1 className="mt-1 font-display text-4xl sm:text-5xl font-bold text-[#24140D] tabular-nums">
            {coupon.discountPercent}% OFF
          </h1>
          <p className="mt-2 text-sm text-[#6B4A38]">
            You caught <span className="font-mono font-bold text-[#24140D] tabular-nums">{coupon.score}</span> tiramisu pieces in 20 seconds
          </p>
        </div>

        {/* Coupon Ticket Box */}
        <div className="mt-6 bg-white border border-dashed border-[#C89B62] rounded-2xl p-5 text-center">
          <span className="text-xs font-medium text-[#8B6A56]">Unique Coupon Code</span>
          <div className="mt-1.5 font-mono text-2xl sm:text-3xl font-bold tracking-wider text-[#24140D] tabular-nums select-all">
            {coupon.couponCode}
          </div>
          <p className="mt-2 text-xs text-[#6B4A38]">
            Valid until <span className="font-semibold text-[#24140D]">{expiryFormatted}</span>
          </p>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[46px] px-4 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] hover:bg-[#EFE3D3] font-semibold text-sm text-[#24140D] inline-flex items-center justify-center gap-2 transition-colors"
            >
              {copied ? <Check className="w-4 h-4 text-[#16A34A]" /> : <Copy className="w-4 h-4" />}
              {copied ? 'COPIED!' : 'COPY COUPON'}
            </button>

            <button
              type="button"
              onClick={onShowQr}
              className="min-h-[46px] px-4 rounded-xl bg-[#24140D] hover:bg-[#3A2218] font-semibold text-sm text-[#FAF5EE] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <QrCode className="w-4 h-4 text-[#D49A3A]" />
              SHOW QR CODE
            </button>
          </div>
        </div>

        {/* Show at counter instruction */}
        <div className="mt-4 p-4 rounded-2xl bg-[#F3E9DB] flex items-center gap-3">
          <Store className="w-5 h-5 text-[#B8772A] shrink-0" />
          <div className="text-xs text-[#4A2C1D] leading-relaxed">
            <strong className="block font-bold text-[#24140D]">SHOW AT COUNTER</strong>
            Present your QR code or coupon code to our barista when ordering. Single-use only.
          </div>
        </div>

        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={onPlayAgain}
            className="flex-1 min-h-[48px] px-5 rounded-xl bg-[#D49A3A] hover:bg-[#C58A2B] font-bold text-sm text-[#24140D] inline-flex items-center justify-center gap-2 transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
            {remainingAttempts > 0 ? `Play Again (${remainingAttempts} left)` : 'Check Chances'}
          </button>

          <button
            type="button"
            onClick={onBackHome}
            className="min-h-[48px] px-5 rounded-xl border border-[#DFCBB5] bg-white hover:bg-[#FAF5EE] font-semibold text-sm text-[#6B4A38] transition-colors"
          >
            Home
          </button>
        </div>
      </div>
    </div>
  );
}
