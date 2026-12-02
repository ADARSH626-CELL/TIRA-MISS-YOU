import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { soundEngine } from '../lib/sound';

interface GameArenaProps {
  durationSec: number;
  onFinish: (finalScore: number) => void;
}

interface FallingPiece {
  id: number;
  x: number;
  y: number;
  size: number;
  speed: number;
  rotation: number;
  rotSpeed: number;
  swayAmp: number;
  swayFreq: number;
  swayPhase: number;
  kind: 'slice' | 'cup';
}

interface CatchParticle {
  x: number;
  y: number;
  vy: number;
  alpha: number;
  text: string;
}

export function GameArena({ durationSec, onFinish }: GameArenaProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [score, setScore] = useState(0);
  const [timeLeft, setTimeLeft] = useState(durationSec);
  const [muted, setMuted] = useState(soundEngine.isMuted());

  const scoreRef = useRef(0);
  const finishedRef = useRef(false);
  const basketXRef = useRef(0.5); // normalized 0..1
  const basketBounceRef = useRef(0);
  const keysRef = useRef<{ left: boolean; right: boolean }>({ left: false, right: false });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') keysRef.current.left = true;
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') keysRef.current.right = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') keysRef.current.left = false;
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') keysRef.current.right = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Preload generated dessert sprites
    const sliceImg = new Image();
    sliceImg.src = '/src/assets/images/tiramisu_slice_sprite_1796196405868.jpg';
    const cupImg = new Image();
    cupImg.src = '/src/assets/images/tiramisu_cup_sprite_1796196406320.jpg';

    let width = container.clientWidth;
    let height = container.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      if (!container || !canvas) return;
      width = container.clientWidth;
      height = container.clientHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const pieces: FallingPiece[] = [];
    const particles: CatchParticle[] = [];
    let nextPieceId = 1;
    let spawnAccumulator = 0;
    let lastSpawnX = width * 0.5;
    let lastTime = performance.now();
    const startTime = lastTime;
    let lastWholeSecond = durationSec;
    let rafId = 0;

    const drawTiramisuPiece = (p: FallingPiece) => {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);

      const r = p.size / 2;
      const img = p.kind === 'slice' ? sliceImg : cupImg;

      // Golden caramel medallion outline
      ctx.beginPath();
      ctx.arc(0, 0, r + 3, 0, Math.PI * 2);
      ctx.fillStyle = '#D49A3A';
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.clip();

      if (img.complete && img.naturalWidth > 0) {
        ctx.drawImage(img, -r, -r, p.size, p.size);
      } else {
        // Fallback crisp layered tiramisu vector
        ctx.fillStyle = '#24140D';
        ctx.fillRect(-r, -r, p.size, p.size);
        ctx.fillStyle = '#FAF5EE';
        ctx.fillRect(-r * 0.6, -r * 0.4, p.size * 0.6, p.size * 0.25);
        ctx.fillStyle = '#5C3A28';
        ctx.fillRect(-r * 0.6, -r * 0.15, p.size * 0.6, p.size * 0.22);
      }
      ctx.restore();
      ctx.restore();
    };

    const drawBasket = (bx: number, by: number, bw: number, bh: number) => {
      ctx.save();
      const bounceOffset = Math.sin(basketBounceRef.current * Math.PI) * 7;
      ctx.translate(bx, by + bounceOffset);

      // Soft warm shadow underneath
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.beginPath();
      ctx.ellipse(0, bh * 0.65, bw * 0.45, 7, 0, 0, Math.PI * 2);
      ctx.fill();

      // Woven cafe tray / basket body
      const topHalf = bw / 2;
      const botHalf = bw * 0.38;
      ctx.beginPath();
      ctx.moveTo(-topHalf, -bh / 2);
      ctx.lineTo(topHalf, -bh / 2);
      ctx.lineTo(botHalf, bh / 2);
      ctx.lineTo(-botHalf, bh / 2);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, -bh / 2, 0, bh / 2);
      grad.addColorStop(0, '#E0A84B');
      grad.addColorStop(0.5, '#B8772A');
      grad.addColorStop(1, '#7A4918');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.lineWidth = 3;
      ctx.strokeStyle = '#FFF3DF';
      ctx.stroke();

      // Basket rim highlight
      ctx.beginPath();
      ctx.roundRect(-topHalf - 4, -bh / 2 - 5, bw + 8, 12, 6);
      ctx.fillStyle = '#FAF5EE';
      ctx.fill();
      ctx.strokeStyle = '#D49A3A';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.restore();
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const elapsed = (now - startTime) / 1000;
      const remaining = Math.max(0, durationSec - elapsed);
      const wholeRemaining = Math.ceil(remaining);

      if (wholeRemaining !== lastWholeSecond) {
        lastWholeSecond = wholeRemaining;
        setTimeLeft(wholeRemaining);
        if (wholeRemaining > 0 && wholeRemaining <= 5) {
          soundEngine.playTick();
        }
      }

      if (remaining <= 0 && !finishedRef.current) {
        finishedRef.current = true;
        soundEngine.playWin();
        onFinish(scoreRef.current);
        return;
      }

      // Keyboard movement
      if (keysRef.current.left) basketXRef.current = Math.max(0.07, basketXRef.current - dt * 1.35);
      if (keysRef.current.right) basketXRef.current = Math.min(0.93, basketXRef.current + dt * 1.35);

      if (basketBounceRef.current > 0) {
        basketBounceRef.current = Math.max(0, basketBounceRef.current - dt * 5);
      }

      // Gradually increasing difficulty (progress 0 -> 1)
      const progress = Math.min(1, elapsed / durationSec);
      const spawnInterval = 0.50 - progress * 0.24; // 0.50s down to 0.26s (~54 pieces in 20s)
      const baseFallSpeed = 295 + progress * 355; // 295 -> 650 px/sec

      spawnAccumulator += dt;
      while (spawnAccumulator >= spawnInterval) {
        spawnAccumulator -= spawnInterval;
        const size = Math.min(54, Math.max(40, width * 0.10));
        const margin = size * 0.75;
        const usableWidth = Math.max(20, width - margin * 2);

        // Spread consecutive drops across the playfield to prevent center-camping
        let candidateX = margin + Math.random() * usableWidth;
        const minSpread = usableWidth * 0.32;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (Math.abs(candidateX - lastSpawnX) >= minSpread) break;
          candidateX = margin + Math.random() * usableWidth;
        }
        lastSpawnX = candidateX;

        const swayStrength = progress > 0.2 ? (progress - 0.2) * 95 : 0;
        pieces.push({
          id: nextPieceId++,
          x: candidateX,
          y: -size,
          size,
          speed: baseFallSpeed * (0.90 + Math.random() * 0.34),
          rotation: (Math.random() - 0.5) * 0.35,
          rotSpeed: (Math.random() - 0.5) * 2.1,
          swayAmp: swayStrength * (0.5 + Math.random() * 0.8),
          swayFreq: 2.8 + Math.random() * 2.4,
          swayPhase: Math.random() * Math.PI * 2,
          kind: Math.random() > 0.45 ? 'slice' : 'cup'
        });
      }

      // Clear espresso arcade background
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#1B0F0A');
      bgGrad.addColorStop(1, '#2D1911');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Subtle warm vertical guide lines
      ctx.strokeStyle = 'rgba(212, 154, 58, 0.06)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const lx = (width / 4) * i;
        ctx.beginPath();
        ctx.moveTo(lx, 0);
        ctx.lineTo(lx, height);
        ctx.stroke();
      }

      const basketWidth = Math.min(108, Math.max(78, width * 0.19));
      const basketHeight = 34;
      const basketX = Math.max(
        basketWidth / 2 + 8,
        Math.min(width - basketWidth / 2 - 8, basketXRef.current * width)
      );
      const basketY = height - 46;

      // Update & draw falling pieces
      for (let i = pieces.length - 1; i >= 0; i--) {
        const p = pieces[i];
        p.y += p.speed * dt;
        p.rotation += p.rotSpeed * dt;
        if (p.swayAmp > 0) {
          p.x += Math.sin(elapsed * p.swayFreq + p.swayPhase) * p.swayAmp * dt;
          const clampMargin = p.size * 0.6;
          p.x = Math.max(clampMargin, Math.min(width - clampMargin, p.x));
        }

        // Tighter rim collision hitbox
        const catchTop = basketY - basketHeight / 2 - p.size * 0.18;
        const catchBottom = basketY + basketHeight * 0.35;
        const horizontalReach = basketWidth * 0.45 + p.size * 0.14;

        if (
          p.y >= catchTop &&
          p.y <= catchBottom &&
          Math.abs(p.x - basketX) <= horizontalReach
        ) {
          pieces.splice(i, 1);
          scoreRef.current += 1;
          setScore(scoreRef.current);
          basketBounceRef.current = 1;
          soundEngine.playCatch(scoreRef.current % 12);
          particles.push({
            x: p.x,
            y: basketY - 26,
            vy: -70,
            alpha: 1,
            text: '+1'
          });
          continue;
        }

        if (p.y - p.size > height) {
          pieces.splice(i, 1);
          soundEngine.playMiss();
          continue;
        }

        drawTiramisuPiece(p);
      }

      drawBasket(basketX, basketY, basketWidth, basketHeight);

      // Floating +1 feedback particles
      for (let i = particles.length - 1; i >= 0; i--) {
        const pt = particles[i];
        pt.y += pt.vy * dt;
        pt.alpha -= dt * 1.6;
        if (pt.alpha <= 0) {
          particles.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = pt.alpha;
        ctx.font = '700 22px "Fraunces", serif';
        ctx.fillStyle = '#F7D286';
        ctx.textAlign = 'center';
        ctx.fillText(pt.text, pt.x, pt.y);
        ctx.restore();
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [durationSec, onFinish]);

  const handlePointerMove = (clientX: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const norm = (clientX - rect.left) / Math.max(1, rect.width);
    basketXRef.current = Math.max(0.05, Math.min(0.95, norm));
  };

  const toggleMute = () => {
    const next = !muted;
    soundEngine.setMuted(next);
    setMuted(next);
  };

  return (
    <div className="min-h-screen bg-[#1B0F0A] text-[#FAF5EE] flex flex-col">
      {/* Unobtrusive Top Arcade HUD */}
      <div className="w-full max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-4 border-b border-[#3A2218]">
        <div>
          <span className="text-xs uppercase tracking-wider text-[#D49A3A] block">Score</span>
          <span className="font-mono text-2xl font-bold tabular-nums text-[#FAF5EE]">{score}</span>
        </div>

        <div className="text-center">
          <span className="text-xs uppercase tracking-wider text-[#C4A893] block">Time Left</span>
          <span
            className={`font-mono text-2xl font-bold tabular-nums ${
              timeLeft <= 5 ? 'text-[#F59E0B]' : 'text-[#FAF5EE]'
            }`}
          >
            {timeLeft}s
          </span>
        </div>

        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? 'Unmute sound effects' : 'Mute sound effects'}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-[#4A2C1D] bg-[#291710] hover:bg-[#3A2218] transition-colors"
        >
          {muted ? <VolumeX className="w-5 h-5 text-[#C4A893]" /> : <Volume2 className="w-5 h-5 text-[#D49A3A]" />}
        </button>
      </div>

      {/* Playfield */}
      <div
        ref={containerRef}
        className="relative flex-1 w-full max-w-3xl mx-auto touch-none select-none overflow-hidden cursor-ew-resize"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          handlePointerMove(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.buttons > 0 || e.pointerType === 'mouse' || e.pointerType === 'touch') {
            handlePointerMove(e.clientX);
          }
        }}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />
        <div className="pointer-events-none absolute bottom-2 left-0 right-0 text-center text-xs text-[#C4A893]/70">
          Slide finger or move mouse to catch falling tiramisu
        </div>
      </div>
    </div>
  );
}
