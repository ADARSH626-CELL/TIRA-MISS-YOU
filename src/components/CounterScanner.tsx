import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import jsQR from 'jsqr';
import { Camera, CheckCircle2, ImagePlus, ScanLine, Search, XCircle, AlertTriangle } from 'lucide-react';
import type { User } from '../lib/firebase';
import {
  redeemCouponAtomic,
  verifyCouponCodeForCounter,
  type CouponVerdict
} from '../lib/store';
import type { CouponRecord } from '../types';

interface CounterScannerProps {
  adminUser: User;
  adminBearerToken: string;
  onRedeemed: () => void;
}

export function CounterScanner({ adminUser, adminBearerToken, onRedeemed }: CounterScannerProps) {
  const [manualCode, setManualCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [verdict, setVerdict] = useState<CouponVerdict | null>(null);
  const [coupon, setCoupon] = useState<CouponRecord | null>(null);
  const [lastMethod, setLastMethod] = useState<'qr_scan' | 'manual_code'>('manual_code');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  const runVerification = async (code: string, method: 'qr_scan' | 'manual_code') => {
    setVerifying(true);
    setActionMsg(null);
    setLastMethod(method);
    try {
      const result = await verifyCouponCodeForCounter(code, adminUser, adminBearerToken);
      setVerdict(result.verdict);
      setCoupon(result.coupon);
    } catch (err) {
      setVerdict('INVALID COUPON');
      setCoupon(null);
      setActionMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    if (!scanning) return;
    let cancelled = false;
    let rafId = 0;

    const openCameraStream = async (): Promise<MediaStream> => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('UNSUPPORTED_CAMERA');
      }
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        });
      } catch (err) {
        const name = (err as { name?: string })?.name || '';
        if (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'ConstraintNotSatisfiedError') {
          return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        throw err;
      }
    };

    const startCam = async () => {
      setCameraError(null);
      try {
        const stream = await openCameraStream();
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const tick = () => {
          if (cancelled) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const qr = jsQR(imgData.data, imgData.width, imgData.height);
              if (qr && qr.data) {
                const scanned = qr.data.trim().toUpperCase();
                setManualCode(scanned);
                stopCamera();
                void runVerification(scanned, 'qr_scan');
                return;
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        const name = (err as { name?: string })?.name || '';
        if (msg === 'UNSUPPORTED_CAMERA') {
          setCameraError('Live camera API is unavailable in this browser view. Use Photo Capture or enter the code manually.');
        } else if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError('Camera permission was blocked. Allow camera access in your browser settings, or use Photo Capture below.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError('No camera was detected on this device. Enter the coupon code manually below.');
        } else {
          setCameraError('Could not start live camera stream. Try Photo Capture or enter the coupon code manually.');
        }
        setScanning(false);
      }
    };

    void startCam();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [scanning]);

  const handlePhotoQrUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCameraError(null);
    const imgUrl = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not read image.'));
        img.src = imgUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable.');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qr = jsQR(imgData.data, imgData.width, imgData.height);
      if (!qr || !qr.data) {
        setCameraError('No QR code detected in that photo. Please hold the QR centered or type the code below.');
        return;
      }
      const scanned = qr.data.trim().toUpperCase();
      setManualCode(scanned);
      await runVerification(scanned, 'qr_scan');
    } catch {
      setCameraError('Could not decode QR from image. Enter the coupon code manually below.');
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runVerification(manualCode, 'manual_code');
  };

  const handleRedeem = async () => {
    if (!coupon) return;
    setRedeeming(true);
    setActionMsg(null);
    try {
      const updated = await redeemCouponAtomic(coupon.couponCode, adminUser, lastMethod);
      setCoupon(updated);
      setVerdict('COUPON ALREADY REDEEMED');
      setActionMsg(`Coupon ${updated.couponCode} (${updated.discountPercent}% OFF) redeemed successfully!`);
      onRedeemed();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Redemption failed.';
      if (msg === 'COUPON ALREADY REDEEMED' || msg === 'COUPON EXPIRED' || msg === 'INVALID COUPON') {
        setVerdict(msg);
      } else {
        setActionMsg(msg);
      }
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Left: Scanner + Manual Lookup */}
      <div className="bg-white border border-[#E6D6C3] rounded-2xl p-6">
        <h2 className="text-lg font-bold text-[#24140D]">Counter Verification</h2>
        <p className="mt-1 text-xs text-[#6B4A38]">
          Scan a customer’s coupon QR code with the camera or type the coupon code below.
        </p>

        <div className="mt-5">
          {!scanning ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setScanning(true)}
                className="w-full min-h-[52px] px-4 rounded-xl bg-[#24140D] hover:bg-[#3A2218] text-[#FAF5EE] font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Camera className="w-5 h-5 text-[#D49A3A]" />
                Open Live Camera
              </button>
              <label className="w-full min-h-[52px] px-4 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] hover:bg-[#EFE3D3] text-[#24140D] font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer transition-colors">
                <ImagePlus className="w-5 h-5 text-[#B8772A]" />
                Scan via Camera Photo
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handlePhotoQrUpload(e)}
                  className="hidden"
                />
              </label>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden bg-[#1B0F0A] aspect-video flex items-center justify-center">
                <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                <canvas ref={canvasRef} className="hidden" />
                <div className="pointer-events-none absolute inset-0 border-2 border-[#D49A3A]/60 m-8 rounded-xl flex items-center justify-center">
                  <ScanLine className="w-8 h-8 text-[#D49A3A] animate-pulse" />
                </div>
              </div>
              <button
                type="button"
                onClick={stopCamera}
                className="w-full min-h-[44px] rounded-xl border border-[#DFCBB5] text-sm font-semibold text-[#6B4A38] hover:bg-[#FAF5EE]"
              >
                Close Camera
              </button>
            </div>
          )}

          {cameraError && (
            <p className="mt-2 text-xs text-[#B91C1C]">{cameraError}</p>
          )}
        </div>

        <form onSubmit={handleManualSubmit} className="mt-6 pt-5 border-t border-[#EFE3D3] space-y-3">
          <label htmlFor="counter-code-input" className="block text-xs font-semibold text-[#5C3A28]">
            Manual Coupon Code Entry
          </label>
          <div className="flex gap-2">
            <input
              id="counter-code-input"
              type="text"
              placeholder="TIRA-XXXX-XXXX"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value.toUpperCase())}
              className="flex-1 min-h-[48px] px-4 rounded-xl border border-[#DFCBB5] bg-[#FAF5EE] font-mono text-sm font-bold uppercase text-[#24140D] placeholder:text-[#B09582] focus:outline-none focus:ring-2 focus:ring-[#D49A3A]"
            />
            <button
              type="submit"
              disabled={verifying || !manualCode.trim()}
              className="min-h-[48px] px-5 rounded-xl bg-[#D49A3A] hover:bg-[#C58A2B] text-[#24140D] font-bold text-sm inline-flex items-center gap-2 disabled:opacity-50 transition-colors"
            >
              <Search className="w-4 h-4" />
              Verify
            </button>
          </div>
        </form>
      </div>

      {/* Right: Verdict Result */}
      <div className="bg-white border border-[#E6D6C3] rounded-2xl p-6 flex flex-col justify-center">
        {!verdict ? (
          <div className="text-center py-10">
            <ScanLine className="w-10 h-10 text-[#C4A893] mx-auto mb-3" />
            <h3 className="text-base font-semibold text-[#24140D]">Ready to Verify Coupon</h3>
            <p className="mt-1 text-xs text-[#8B6A56]">
              Scan a QR code or enter a code to check discount percentage and redemption eligibility.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            <div
              className={`p-5 rounded-2xl border flex items-start gap-3 ${
                verdict === 'COUPON VALID'
                  ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                  : verdict === 'COUPON ALREADY REDEEMED'
                  ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
              }`}
            >
              {verdict === 'COUPON VALID' ? (
                <CheckCircle2 className="w-6 h-6 shrink-0 mt-0.5" />
              ) : verdict === 'COUPON ALREADY REDEEMED' ? (
                <AlertTriangle className="w-6 h-6 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-6 h-6 shrink-0 mt-0.5" />
              )}
              <div>
                <div className="text-lg font-bold tracking-tight">{verdict}</div>
                {actionMsg && <p className="mt-1 text-xs font-medium">{actionMsg}</p>}
              </div>
            </div>

            {coupon && (
              <div className="border border-[#EFE3D3] rounded-2xl p-5 space-y-3 bg-[#FAF5EE]/60">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#6B4A38]">Coupon Code</span>
                  <span className="font-mono font-bold text-base text-[#24140D]">{coupon.couponCode}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#6B4A38]">Discount</span>
                  <span className="font-display font-bold text-2xl text-[#B8772A] tabular-nums">
                    {coupon.discountPercent}% OFF
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#6B4A38]">Game Score</span>
                  <span className="font-mono text-sm font-semibold tabular-nums">{coupon.score} pts</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#6B4A38]">Device / Guest ID</span>
                  <span className="font-mono text-xs text-[#24140D]">{coupon.deviceId || coupon.customerId}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#6B4A38]">Expires</span>
                  <span className="font-mono text-xs text-[#24140D]">
                    {new Date(coupon.expiresAtMs).toLocaleString()}
                  </span>
                </div>
              </div>
            )}

            {verdict === 'COUPON VALID' && coupon && (
              <button
                type="button"
                onClick={handleRedeem}
                disabled={redeeming}
                className="w-full min-h-[52px] rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white font-bold text-base transition-colors disabled:opacity-60"
              >
                {redeeming ? 'Redeeming...' : `REDEEM ${coupon.discountPercent}% OFF COUPON`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
