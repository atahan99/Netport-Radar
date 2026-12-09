import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ShieldAlert, TriangleAlert, X } from 'lucide-react'
import { useFlightsStore } from '@/store/flights'
import { useFiltersStore } from '@/store/filters'
import { useBackendStore } from '@/store/backend'
import { aggregateSessionStats } from '@/lib/session-stats'
import { FLAG_KEYS, FLAG_LABELS, flightFlags, type FlagKey } from '@/lib/flags'
import { locateFlight } from '@/lib/locate'
import { fmtBytes } from '@/lib/format'
import { cn } from '@/lib/utils'

const TITLE = 'mb-1 text-[10px] uppercase tracking-wider text-zinc-500'

const Row = ({ label, count, bytes }: { label: string; count: number; bytes: number }) => (
  <div className="flex items-baseline justify-between gap-2 text-[10px]">
    <span className="truncate text-zinc-300" title={label}>
      {label}
    </span>
    <span className="shrink-0 tabular-nums text-zinc-400">
      {count} · {fmtBytes(bytes)}
    </span>
  </div>
)

const Section = ({ title, items }: { title: string; items: { label: string; count: number; bytes: number }[] }) => {
  if (items.length === 0) return null
  return (
    <div>
      <div className={TITLE}>{title}</div>
      <div className="space-y-0.5">
        {items.map((item) => (
          <Row key={item.label} {...item} />
        ))}
      </div>
    </div>
  )
}

// No packets for this long while flows are tracked reads as a stalled capture.
const STALL_MS = 15_000

// One capture-health line; a warning gets an icon and the word, not only the amber.
const Health = ({ label, value, warn }: { label: string; value: string | number; warn?: boolean }) => (
  <div className={cn('flex items-baseline justify-between gap-2 text-[10px]', warn ? 'text-amber-400' : 'text-zinc-300')}>
    <span className="flex items-center gap-1 truncate">
      {warn && <TriangleAlert aria-hidden className="h-3 w-3 shrink-0" />}
      {warn && <span className="sr-only">Warning: </span>}
      {label}
    </span>
    <span className={cn('shrink-0 tabular-nums', warn ? 'font-semibold' : 'text-zinc-400')}>{value}</span>
  </div>
)

// Select the newest flagged flight still on the map and fly to it.
function showFlagged(key: FlagKey) {
  const { flights, homeAirports, selectFlight } = useFlightsStore.getState()
  const f = flights.filter((x) => flightFlags(x)[key]).sort((a, b) => b.startedAt - a.startedAt)[0]
  if (!f) return
  selectFlight(f.id)
  locateFlight(f, homeAirports.find((a) => a.id === f.homeAirportId))
}

// Session totals (live + already-landed flights), one line until expanded.
// Clicking a destination dot isolates a country; the panel then opens as that
// country's summary.
export default function SessionStats() {
  // Sampled at 1 Hz: totals don't need the store's 10 Hz pushes, and each recompute walks up to 5000 retired flights.
  const [{ flights, retired }, setSnap] = useState(() => useFlightsStore.getState())
  useEffect(() => {
    const id = setInterval(() => setSnap(useFlightsStore.getState()), 1000)
    return () => clearInterval(id)
  }, [])
  const capture = useBackendStore((s) => s.stats) // null in demo mode: no Capture block
  const country = useFiltersStore((s) => s.isolatedCountry)
  const setCountry = useFiltersStore((s) => s.setIsolatedCountry)
  const [expanded, setExpanded] = useState(false)
  const all = useMemo(() => {
    const merged = [...retired, ...flights]
    return country ? merged.filter((f) => f.country === country) : merged
  }, [retired, flights, country])
  const stats = useMemo(() => aggregateSessionStats(all), [all])
  const flagCounts = useMemo(() => {
    const n: Record<FlagKey, number> = { noDns: 0, pinImpossible: 0, pinUnverified: 0, regularInterval: 0 }
    for (const f of all) {
      const flags = flightFlags(f)
      for (const k of FLAG_KEYS) if (flags[k]) n[k]++
    }
    return n
  }, [all])

  if (all.length === 0 && !country) return null
  const flag = all.find((f) => f.countryFlag)?.countryFlag ?? ''
  const open = expanded || !!country
  const flagged = FLAG_KEYS.filter((k) => flagCounts[k] > 0)
  const flagTotal = flagged.reduce((s, k) => s + flagCounts[k], 0)
  const ago = capture?.lastPacketAgoMs ?? null
  const stalled = !!capture && capture.flows > 0 && ago !== null && ago > STALL_MS
  const captureWarn = stalled || (!!capture && (capture.tableFull > 0 || capture.restarts > 0))

  return (
    <div
      className="hud-panel mt-2 w-[152px] rounded-xl border border-zinc-800 bg-black/85 font-mono backdrop-blur-sm"
      aria-label={country ? `Traffic summary for ${country}` : 'Session statistics'}
    >
      {country ? (
        <div className="flex items-center justify-between gap-1 px-2 pt-2 text-[10px] tracking-wider text-zinc-400">
          <span>
            {flag} {country}
          </span>
          <button
            type="button"
            onClick={() => setCountry(null)}
            className="flex items-center gap-0.5 rounded px-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            aria-label="Clear country summary"
          >
            clear <X className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!expanded)}
          title={open ? 'Hide session details' : 'Show session details'}
          className="flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-[10px] tabular-nums text-zinc-300 outline-none hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--theme-accent)]"
        >
          <span className="sr-only">Session: </span>
          <span>
            ✈ {stats.totalFlights}
            <span className="sr-only"> flights</span>
          </span>
          <span className="truncate text-zinc-400">{fmtBytes(stats.totalBytes)}</span>
          {flagTotal > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 font-semibold text-amber-400">
              <ShieldAlert aria-hidden className="h-3 w-3" />
              {flagTotal}
              <span className="sr-only"> flagged</span>
            </span>
          )}
          {captureWarn && (
            <span className="flex shrink-0 items-center text-amber-400" title="Capture warning: see details">
              <TriangleAlert aria-hidden className="h-3 w-3" />
              <span className="sr-only"> capture warning</span>
            </span>
          )}
          <ChevronDown aria-hidden className={cn('ml-auto h-3 w-3 shrink-0 text-zinc-500', open && 'rotate-180')} />
        </button>
      )}
      {open && (
        <div className="hud-scroll max-h-[max(120px,calc(100vh-548px))] space-y-2 overflow-y-auto px-2 pb-2 pt-1">
          <div>
            <div className={TITLE}>Flags</div>
            {flagged.length === 0 && <div className="text-[10px] text-zinc-500">none</div>}
            {flagged.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => showFlagged(k)}
                title="Show the newest one on the map"
                className="flex w-full items-baseline justify-between gap-2 rounded text-left text-[10px] text-amber-400 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-[var(--theme-accent)]"
              >
                <span className="flex items-center gap-1 truncate">
                  <ShieldAlert aria-hidden className="h-3 w-3 shrink-0" />
                  {FLAG_LABELS[k]}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">{flagCounts[k]}</span>
              </button>
            ))}
          </div>
          {capture && !country && (
            <div>
              <div className={TITLE}>Capture</div>
              <div className="space-y-0.5">
                <Health label="packets/s" value={capture.packetsPerSec} />
                {stalled ? (
                  <Health warn label="stalled" value={`${Math.round((ago ?? 0) / 1000)}s silent`} />
                ) : (
                  <Health label="last packet" value={ago === null ? 'none yet' : `${(ago / 1000).toFixed(1)}s ago`} />
                )}
                <Health label="flows" value={`${capture.flows} / ${capture.maxFlows}`} />
                {capture.tableFull > 0 && <Health warn label="table full" value={capture.tableFull} />}
                {capture.restarts > 0 && <Health warn label="restarts" value={capture.restarts} />}
                {capture.rejectedLines > 0 && <Health label="unparsed lines" value={capture.rejectedLines} />}
                {capture.wsSkipped > 0 && <Health label="skipped sends" value={capture.wsSkipped} />}
              </div>
            </div>
          )}
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <div className="text-base leading-tight tabular-nums text-zinc-100">{stats.totalFlights}</div>
                <div className="text-[10px] text-zinc-500">flights</div>
              </div>
              <div className="text-right">
                <div className="whitespace-nowrap text-base leading-tight tabular-nums" style={{ color: 'var(--theme-accent, #4285f4)' }}>
                  {fmtBytes(stats.totalBytes)}
                </div>
                <div className="text-[10px] text-zinc-500">total</div>
              </div>
            </div>
            <div className="mt-1 text-[10px] tabular-nums text-zinc-400">
              ↑{fmtBytes(stats.bytesTx)} ↓{fmtBytes(stats.bytesRx)}
              <br />
              out {stats.out} · in {stats.in}
            </div>
          </div>
          <Section title="Where it goes" items={stats.orgs} />
          <Section title="Top talkers" items={stats.talkers} />
          {!country && <Section title="Top countries" items={stats.countries} />}
          <Section title="Top protocols" items={stats.protocols} />
        </div>
      )}
    </div>
  )
}
