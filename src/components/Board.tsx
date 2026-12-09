import { useEffect, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useFlightsStore } from '@/store/flights';
import { useFiltersStore, type BoardTab } from '@/store/filters';
import { locateFlight } from '@/lib/locate';
import { PHASE_META } from '@/lib/phase';
import { flagReasons } from '@/lib/flags';
import { reducedMotion } from '@/lib/motion';
import { cn } from '@/lib/utils';
import { geoFlagLabel } from '@/lib/geo-display';
import { fmtBytes, fmtDur } from '@/lib/format';
import type { Flight, FlightPhase } from '@/types';

const LANDED_LINGER_MS = 10_000;
const MAX_ROWS = 40;
const TABS: { id: BoardTab; label: string; empty: string }[] = [
  { id: 'outbound', label: 'Departures', empty: 'No departures' },
  { id: 'inbound', label: 'Arrivals', empty: 'No arrivals' },
  { id: 'log', label: 'Log', empty: 'No flights' },
];
const IN_COLOR = 'var(--in-color, #22c55e)';
const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
// Gate (remote port) only where the board is 400px wide; the destination keeps its room below that.
const COLS =
  'grid grid-cols-[34px_30px_minmax(0,1fr)_100px] gap-x-2 min-[1280px]:grid-cols-[34px_30px_minmax(0,1fr)_36px_100px]';
const HEAD = 'font-display text-[11px] font-medium uppercase tracking-[0.1em] text-zinc-500';

// CHR-4F2A reads as 4F2A: the process is already on the row.
const callsign = (id: string) => id.slice(id.lastIndexOf('-') + 1).slice(0, 4);

// Cruise is the normal state and stays quiet; colour is kept for what needs a look.
const STATUS_COLOR: Record<FlightPhase, string | undefined> = {
  taxi: undefined,
  cruise: 'var(--board-dim)',
  hold: 'var(--board-hold)',
  descent: 'var(--board-descent)',
  landed: 'var(--board-dim)',
};

// Spoken label for a row — the visible content is terse mono, so spell it out.
function rowLabel(f: Flight, vpn: boolean, reasons: string[]): string {
  const dest = f.hostname || f.dstIp;
  const proc = f.process !== '—' ? `${f.process}, ` : '';
  const flags = reasons.length ? `, security check: ${reasons.join(', ')}` : '';
  return `${f.id}, ${proc}${dest}, port ${f.port}, ${f.country}, ${f.phase}${vpn ? ', via VPN' : ''}${flags}`;
}

// Status cell: the phase, or SECURITY CHECK for a flagged flow. Flips once when the text changes.
function Status({ f, reasons }: { f: Flight; reasons: string[] }) {
  const flagged = reasons.length > 0;
  const text = flagged ? 'SECURITY CHECK' : PHASE_META[f.phase].label;
  const [prev, setPrev] = useState(text);
  const [flips, setFlips] = useState(0);
  if (prev !== text) {
    setPrev(text);
    setFlips(flips + 1);
  }
  const why = flagged ? `Security check: ${reasons.join(', ')}` : undefined;
  return (
    <span
      key={flips}
      data-status={flagged ? 'flag' : f.phase}
      aria-label={why}
      title={why}
      className={cn(
        'inline-flex origin-center items-center gap-1 whitespace-nowrap font-display text-[12px] font-semibold uppercase leading-4 tracking-[0.06em]',
        flagged && 'rounded-sm bg-[var(--board-flag)] px-1 tracking-[0.02em] text-[var(--board-flag-ink)]',
        flips > 0 && !reducedMotion() && 'animate-board-flip',
      )}
      style={flagged ? undefined : { color: STATUS_COLOR[f.phase] }}
    >
      {flagged && <ShieldAlert aria-hidden className="h-3 w-3 shrink-0" strokeWidth={2.5} />}
      {text}
    </span>
  );
}

// One departures display with Departures | Arrivals | Log tabs (bottom-left).
// All counts stay visible; the selected tab persists for the session.
export function Board() {
  const flights = useFlightsStore((s) => s.flights);
  const homeAirports = useFlightsStore((s) => s.homeAirports);
  const selectedId = useFlightsStore((s) => s.selectedFlightId);
  const select = useFlightsStore((s) => s.selectFlight);
  const tab = useFiltersStore((s) => s.boardTab);
  const setTab = useFiltersStore((s) => s.setBoardTab);

  // 1s tick drives the landed-row linger window (cheap; not per-frame).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const visible = flights
    .filter((f) => f.phase !== 'landed' || (f.landedAt !== undefined && now - f.landedAt < LANDED_LINGER_MS))
    .sort((a, b) => b.startedAt - a.startedAt);
  const lists: Record<BoardTab, Flight[]> = {
    outbound: visible.filter((f) => f.direction === 'outbound').slice(0, MAX_ROWS),
    inbound: visible.filter((f) => f.direction === 'inbound').slice(0, MAX_ROWS),
    log: visible.slice(0, MAX_ROWS),
  };
  // Freeze the row order while the pointer is over the list or a row has keyboard
  // focus (a mouse click also focuses the row, and must not leave it frozen),
  // so a newer flight can't slide a different row under a click. Frozen rows
  // keep live data; new flights are held until the freeze ends.
  const [frozen, setFrozen] = useState<Record<BoardTab, Flight[]> | null>(null);
  const hold = useRef({ hover: false, focus: false });
  const setHold = (k: 'hover' | 'focus', on: boolean) => {
    hold.current[k] = on;
    if (on) setFrozen((cur) => cur ?? lists);
    else if (!hold.current.hover && !hold.current.focus) setFrozen(null);
  };
  const byId = new Map(flights.map((f) => [f.id, f]));
  const isLog = tab === 'log';
  // A flight that left the store mid-freeze keeps its last snapshot in place.
  const rows = frozen ? frozen[tab].map((s) => byId.get(s.id) ?? s) : lists[tab];
  const active = TABS.find((t) => t.id === tab)!;
  // Roving tabindex: one tab stop for the list (the selected row, else the first).
  const tabStop = rows.some((f) => f.id === selectedId) ? selectedId : rows[0]?.id;
  const homeOf = (f: Flight) => homeAirports.find((a) => a.id === f.homeAirportId);

  return (
    <div className="hud-panel fids w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-md border max-[900px]:w-[300px] max-[640px]:w-full min-[1280px]:w-[400px]">
      <div role="tablist" aria-label="Flight boards" className="flex border-b border-zinc-800 px-1.5">
        {TABS.map((t, i) => {
          const selected = t.id === tab;
          return (
            <button
              key={t.id}
              role="tab"
              id={`board-tab-${t.id}`}
              aria-selected={selected}
              aria-controls="board-panel"
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
                setTab(next.id);
                document.getElementById(`board-tab-${next.id}`)?.focus();
              }}
              className={cn(
                '-mb-px flex items-baseline gap-1.5 border-b-2 px-2 pb-1 pt-1.5 font-display text-[15px] font-semibold uppercase leading-5 tracking-[0.08em] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-[640px]:py-2.5',
                selected ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300',
              )}
              style={{ borderBottomColor: selected ? 'var(--board-ink)' : 'transparent' }}
            >
              {t.label}
              <span className="font-mono text-[10px] font-normal tracking-normal text-zinc-400">{lists[t.id].length}</span>
            </button>
          );
        })}
      </div>
      {/* One fixed height for all three tabs, whatever the row count or the column heads. */}
      <div
        role="tabpanel"
        id="board-panel"
        aria-labelledby={`board-tab-${tab}`}
        className="flex h-[min(278px,36vh)] flex-col"
      >
        {/* Column heads are visual only: each row carries a full spoken label. */}
        {!isLog && (
          <div aria-hidden className={cn(COLS, HEAD, 'border-b border-zinc-800 px-3 py-1')}>
            <span>Time</span>
            <span>Flt</span>
            <span>Destination</span>
            <span className="hidden text-right min-[1280px]:block">Gate</span>
            <span className="text-right">Status</span>
          </div>
        )}
        <div
          className="hud-scroll min-h-0 flex-1 overflow-y-auto"
          role="listbox"
          aria-label={active.label}
          onPointerEnter={() => setHold('hover', true)}
          onPointerLeave={() => setHold('hover', false)}
          onFocus={(e) => {
            if (e.target.matches(':focus-visible')) setHold('focus', true);
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setHold('focus', false);
          }}
        >
          {rows.length === 0 && (
            <div className="px-3 py-3 text-center font-display text-[13px] uppercase tracking-[0.1em] text-zinc-500">
              {active.empty}
            </div>
          )}
          {rows.map((f) => {
            const home = homeOf(f);
            const landed = f.phase === 'landed';
            const geo = geoFlagLabel(f);
            const reasons = flagReasons(f);
            return (
              <button
                key={f.id}
                role="option"
                aria-selected={selectedId === f.id}
                tabIndex={f.id === tabStop ? 0 : -1}
                aria-label={rowLabel(f, !!home?.isVpn, reasons)}
                title={f.hostname || f.dstIp}
                onClick={() => {
                  select(f.id);
                  locateFlight(f, home);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                  }
                }}
                className={cn(
                  'w-full items-baseline border-b border-zinc-800 px-3 py-1.5 text-left font-mono text-[11px] outline-none last:border-b-0 hover:bg-zinc-900/70 focus-visible:bg-zinc-900 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  selectedId === f.id && 'bg-zinc-900',
                  isLog ? 'flex gap-2 border-l-2 leading-snug' : COLS,
                  isLog && landed && 'opacity-60',
                )}
                style={
                  isLog
                    ? {
                        borderLeftColor: f.direction === 'inbound' ? IN_COLOR : 'var(--theme-accent, #4285f4)',
                      }
                    : undefined
                }
              >
                {isLog ? (
                  // Full detail, wrapped rather than truncated.
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-1.5">
                      <span className="text-zinc-500">{clock(f.startedAt)}</span>
                      <span
                        style={{
                          color: f.direction === 'inbound' ? IN_COLOR : 'var(--theme-accent, #4285f4)',
                        }}
                      >
                        {f.direction === 'inbound' ? 'in' : 'out'}
                      </span>
                      <span className="text-zinc-200">
                        {geo} {f.city ? `${f.city}, ` : ''}
                        {f.country}
                      </span>
                      <span className="ml-auto">
                        <Status f={f} reasons={reasons} />
                      </span>
                    </span>
                    <span className="block break-words text-zinc-400">
                      {f.hostname && f.hostname !== f.dstIp ? `${f.hostname} · ` : ''}
                      <span className="[overflow-wrap:anywhere]">
                        {f.dstIp}:{f.port}
                      </span>{' '}
                      · {f.detectedProtocol}
                      {f.org && f.org !== 'Unknown' ? ` · ${f.org}` : ''}
                      {f.process !== '—' ? ` · ${f.process}` : ''}
                    </span>
                    <span className="block text-zinc-500">
                      ↑ {fmtBytes(f.bytesTx)} · ↓ {fmtBytes(f.bytesRx)} · {fmtDur(f.durationMs)}
                      {home?.isVpn ? ' · VPN' : ''}
                    </span>
                  </span>
                ) : (
                  <>
                    <span className="tabular-nums text-zinc-500">{clock(f.startedAt).slice(0, 5)}</span>
                    <span className="text-zinc-300">{callsign(f.id)}</span>
                    <span className={cn('truncate font-semibold text-zinc-100', landed && 'font-normal text-zinc-500 line-through')}>
                      {f.hostname || f.dstIp}
                    </span>
                    <span className="hidden text-right tabular-nums text-zinc-500 min-[1280px]:block">{f.port || '—'}</span>
                    <span className="flex justify-end">
                      <Status f={f} reasons={reasons} />
                    </span>
                    {/* Second line: who is flying (livery dot + process), where to, and the VPN slot. */}
                    <span className="col-start-3 col-end-[-1] flex min-w-0 items-center gap-1.5 text-[10px] text-zinc-500">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: f.liveryColor }} />
                      {f.process !== '—' && <span className="truncate text-zinc-300">{f.process}</span>}
                      <span className="shrink-0 whitespace-nowrap">
                        {geo}
                        {/* A flag emoji alone is hard to read; ~CC / ?? already show the code. */}
                        {geo === f.countryFlag && ` ${f.country}`}
                      </span>
                      {/* A flagged row gives its status cell to the flag, so the phase moves here. */}
                      {reasons.length > 0 && <span className="shrink-0">{PHASE_META[f.phase].label}</span>}
                      {home?.isVpn && (
                        <span className="ml-auto shrink-0 rounded bg-violet-900/60 px-1 text-violet-300">VPN</span>
                      )}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
