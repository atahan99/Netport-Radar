import { useEffect, useRef, useState } from 'react';
import { useFlightsStore } from '@/store/flights';
import { fmtRate } from '@/lib/format';

function pushSample(arr: number[], v: number) {
  arr.push(v);
  if (arr.length > 60) arr.shift();
}

// The line takes the canvas's own text colour, so it follows the theme (and the light-panel remap).
function drawSpark(canvas: HTMLCanvasElement | null, data: number[]) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(1, ...data);
  ctx.strokeStyle = getComputedStyle(canvas).color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  data.forEach((v, i) => {
    const x = (i / 59) * w;
    const y = h - (v / max) * (h - 2) - 1;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

// Total download and upload rate with a one-minute sparkline each, sampled twice a second.
export default function RateMeter() {
  const inRef = useRef<number[]>([]);
  const outRef = useRef<number[]>([]);
  const inCanvas = useRef<HTMLCanvasElement>(null);
  const outCanvas = useRef<HTMLCanvasElement>(null);
  const prevBytes = useRef<Map<string, { tx: number; rx: number }>>(new Map());
  const [rates, setRates] = useState({ down: 0, up: 0 });

  useEffect(() => {
    const id = setInterval(() => {
      // Real ↓/↑: sum the per-flow growth in received (rx) and sent (tx) bytes
      // since the last tick. ×2 turns a 500ms delta into a per-second rate.
      const flights = useFlightsStore.getState().flights;
      const prev = prevBytes.current;
      const next = new Map<string, { tx: number; rx: number }>();
      let upDelta = 0;
      let downDelta = 0;
      const now = Date.now();
      for (const f of flights) {
        next.set(f.id, { tx: f.bytesTx, rx: f.bytesRx });
        // A flow first seen this tick counts from zero if it just started (a short burst
        // can open and finish within one tick); older ones (e.g. a reconnect snapshot) don't.
        const p = prev.get(f.id) ?? (f.startedAt > now - 1000 ? { tx: 0, rx: 0 } : undefined);
        if (p) {
          upDelta += Math.max(0, f.bytesTx - p.tx);
          downDelta += Math.max(0, f.bytesRx - p.rx);
        }
      }
      prevBytes.current = next;
      const down = downDelta * 2;
      const up = upDelta * 2;
      pushSample(inRef.current, down);
      pushSample(outRef.current, up);
      drawSpark(inCanvas.current, inRef.current);
      drawSpark(outCanvas.current, outRef.current);
      setRates({ down, up });
    }, 500);
    return () => clearInterval(id);
  }, []);

  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 text-emerald-400 max-[640px]:hidden">
        <span>↓</span>
        <canvas ref={inCanvas} width={40} height={16} className="block h-4 w-10 shrink-0 opacity-90" />
        <span className="w-[12ch] shrink-0 whitespace-nowrap text-zinc-400">{fmtRate(rates.down)}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 text-blue-400 max-[640px]:hidden">
        <span>↑</span>
        <canvas ref={outCanvas} width={40} height={16} className="block h-4 w-10 shrink-0 opacity-90" />
        <span className="w-[12ch] shrink-0 whitespace-nowrap text-zinc-400">{fmtRate(rates.up)}</span>
      </div>
    </>
  );
}
