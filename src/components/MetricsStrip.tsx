import { useEffect, useRef, useState } from 'react';
import { SlidersHorizontal, Map as MapIcon, Globe, Download, BookOpen, Info, Stethoscope, TriangleAlert, Waypoints } from 'lucide-react';
import { cn, downloadFile } from '@/lib/utils';
import { legendSeen, markLegendSeen } from '@/lib/legend-hint';
import { useFlightsStore } from '@/store/flights';
import { useFiltersStore } from '@/store/filters';
import { filterChips } from '@/lib/filter-chips';
import { THEMES, type Theme, type ThemeName } from '@/lib/themes';
import { useRenderQueue } from '@/hooks/useRenderQueue';
import { useBackendStore } from '@/store/backend';
import RateMeter from '@/components/RateMeter';
import IfaceSwitchDialog from '@/components/IfaceSwitchDialog';
import { liveControl } from '@/lib/live';
import { dpiLabel } from '@/lib/format';
import { exportDiagnostics, useDiagnosticsStore } from '@/store/diagnostics';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

// Toolbar controls: a border that holds 3:1 on dark and light panels, 36px targets
// below 1024px, and a focus ring in the theme accent.
const CONTROL =
  'strip-control outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-zinc-950 max-lg:h-9';

function exportLog() {
  const flights = useFlightsStore.getState().flights;
  const lines = flights
    .map((f) =>
      JSON.stringify({
        t: f.startedAt,
        id: f.id,
        process: f.process,
        proto: f.detectedProtocol,
        dst: f.dstIp,
        country: f.country,
        city: f.city,
        org: f.org,
        asn: f.asn,
        hostname: f.hostname,
        aircraft: f.aircraftType,
        homeAirport: f.homeAirportId,
        bytesTotal: f.bytesTotal,
        durationMs: Math.round(f.durationMs),
        isLan: f.isLan,
      }),
    )
    .join('\n');
  downloadFile(lines, 'application/x-ndjson', 'ndjson');
}

// Three dots (accent, land, water) so themes are recognizable before picking.
function ThemeSwatch({ theme: t }: { theme: Theme }) {
  const colors = [t.accent, t.globeLand ?? t.bg, t.globeWater ?? t.atmosphere];
  return (
    <span className="ml-3 flex shrink-0 gap-0.5" aria-hidden="true">
      {colors.map((c, i) => (
        <span key={i} className="h-2.5 w-2.5 rounded-full border border-white/20" style={{ background: c }} />
      ))}
    </span>
  );
}

function StripButton({
  onClick,
  label,
  shortcut,
  pressed,
  state,
  children,
}: {
  onClick: () => void;
  label: string;
  shortcut?: string;
  pressed?: boolean;
  state?: string; // spoken after the label, e.g. which view is showing
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={state ? `${label}, ${state}` : label}
      aria-pressed={pressed}
      style={pressed ? { borderColor: 'var(--theme-accent, #4285f4)', color: 'var(--theme-accent, #4285f4)' } : undefined}
      aria-keyshortcuts={shortcut}
      title={shortcut ? `${label} (${shortcut})` : label}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-md border text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50 max-lg:w-9 [&_svg]:h-3.5 [&_svg]:w-3.5 max-lg:[&_svg]:h-4 max-lg:[&_svg]:w-4',
        CONTROL,
      )}
    >
      {children}
    </button>
  );
}

export default function MetricsStrip() {
  const { mainQueue, dnsQueue, offScreenCount } = useRenderQueue();
  const active = mainQueue.length + dnsQueue.length;

  const viewMode = useFiltersStore((s) => s.viewMode);
  const setViewMode = useFiltersStore((s) => s.setViewMode);
  const aggregate = useFiltersStore((s) => s.aggregate);
  const toggleAggregate = useFiltersStore((s) => s.toggleAggregate);
  const toggleFilterDrawer = useFiltersStore((s) => s.toggleFilterDrawer);
  const toggleLegend = useFiltersStore((s) => s.toggleLegend);
  const toggleAbout = useFiltersStore((s) => s.toggleAbout);
  const setAbout = useFiltersStore((s) => s.setAbout);
  const aboutOpen = useFiltersStore((s) => s.aboutOpen);
  // First-visit hint on the legend button. It ends the first time the legend
  // opens, by button or by the L key (recorded below, read back here).
  const legendOpen = useFiltersStore((s) => s.legendOpen);
  const legendHint = !legendOpen && !legendSeen();
  useEffect(() => {
    if (legendOpen) markLegendSeen();
  }, [legendOpen]);
  // Narrow screens: the strip scrolls. Start scrolled to the end so the
  // controls are visible; the metrics are a swipe away.
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stripRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, []);
  const theme = useFiltersStore((s) => s.theme);
  const setTheme = useFiltersStore((s) => s.setTheme);
  const hasActiveFilters = useFiltersStore((s) => filterChips(s).length > 0);
  const backend = useBackendStore((s) => s.backend);
  const demo = import.meta.env.VITE_DEMO === '1';
  const dpi = dpiLabel(backend, demo, '…');
  const iface = demo ? 'demo' : backend?.iface ?? '…';
  const online = useBackendStore((s) => s.online);
  const notice = useBackendStore((s) => s.notice);
  const showNotice = useBackendStore((s) => s.showNotice);
  const setShowNotice = useBackendStore((s) => s.setShowNotice);
  const warningOpen = aboutOpen && showNotice;
  const diagEntries = useDiagnosticsStore((s) => s.entries.length);
  const wsState = useDiagnosticsStore((s) => s.wsState);
  const lastWsClose = useDiagnosticsStore((s) => s.lastWsClose);
  const chunkErrors = useDiagnosticsStore((s) => s.chunkErrors.length);
  const ifaceOptions = demo ? ['demo'] : backend?.interfaces?.length ? backend.interfaces : [iface];
  const [pendingIface, setPendingIface] = useState<string | null>(null);
  const ifaceTrigger = useRef<HTMLButtonElement>(null);

  const doExport = () => (online ? liveControl.send({ type: 'export' }) : exportLog());

  const diagHint =
    chunkErrors > 0
      ? `${chunkErrors} chunk load error(s)`
      : lastWsClose && lastWsClose.code !== 1000
        ? `WS closed (${lastWsClose.code})`
        : wsState === 'disconnected'
          ? 'WS disconnected'
          : null;

  return (
    <>
    <div className="flex max-w-full flex-col items-end gap-1">
    <div ref={stripRef} className="hud-panel flex h-10 max-w-full flex-nowrap items-center justify-start gap-x-3 overflow-x-auto max-lg:h-auto max-lg:flex-wrap max-lg:justify-end max-lg:gap-y-1 max-lg:py-1.5 rounded-xl border border-zinc-800 bg-black/85 px-3 font-mono text-[11px] text-zinc-300 backdrop-blur-sm [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <RateMeter />

      <div className="shrink-0 whitespace-nowrap text-zinc-200">
        ✈ {active}
        {offScreenCount > 0 && <span className="text-zinc-500"> (+{offScreenCount} off-screen)</span>}
      </div>

      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300 max-[640px]:hidden">DPI: {dpi}</span>

      {/* Demo mode has no capture interface to pick. */}
      {!demo && (
        <Select
          value={iface}
          onValueChange={(v) => {
            if (v !== iface) setPendingIface(v);
          }}
        >
          <SelectTrigger ref={ifaceTrigger} className={cn('h-7 w-[74px] shrink-0', CONTROL)} aria-label="Capture interface">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ifaceOptions.map((opt) => (
              <SelectItem key={opt} value={opt}>
                {opt}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      <Select value={theme} onValueChange={(v) => setTheme(v as ThemeName)}>
        <SelectTrigger className={cn('h-7 w-[108px] shrink-0', CONTROL)} aria-label="Color theme">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {THEMES.map((t) => (
            <SelectItem key={t.id} value={t.id} trailing={<ThemeSwatch theme={t} />}>
              {t.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* Toolbar groups: view · panels · data · about */}
      <div className="flex shrink-0 items-center gap-1.5">
        <StripButton onClick={() => setViewMode(viewMode === '2d' ? '3d' : '2d')} label="2D / 3D" state={viewMode === '2d' ? 'showing map' : 'showing globe'} shortcut="G">
          {viewMode === '2d' ? <MapIcon /> : <Globe />}
        </StripButton>
        <StripButton onClick={toggleAggregate} label="Group by country" shortcut="A" pressed={aggregate}>
          <Waypoints />
        </StripButton>
        <span className="mx-0.5 h-5 w-px bg-zinc-700" aria-hidden="true" />
        <div className="relative">
          <StripButton onClick={toggleFilterDrawer} label="Filters" shortcut="F">
            <SlidersHorizontal />
          </StripButton>
          {hasActiveFilters && (
            <span className="pointer-events-none absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-400" />
          )}
        </div>
        <div className="relative">
          <StripButton onClick={toggleLegend} label="Legend" shortcut="L">
            <BookOpen />
          </StripButton>
          {legendHint && (
            <span className="pointer-events-none absolute inset-0 rounded-md ring-2 ring-sky-400/70 motion-safe:animate-pulse" />
          )}
        </div>
        <span className="mx-0.5 h-5 w-px bg-zinc-700" aria-hidden="true" />
        <StripButton onClick={doExport} label="Export log">
          <Download />
        </StripButton>
        <StripButton onClick={exportDiagnostics} label="Export diagnostics">
          <Stethoscope />
        </StripButton>
        <span className="mx-0.5 h-5 w-px bg-zinc-700" aria-hidden="true" />
        <StripButton
          onClick={() => {
            setShowNotice(false);
            if (warningOpen) return; // already open on the warning: switch tabs, stay open
            toggleAbout();
          }}
          label="About and sources"
        >
          <Info />
        </StripButton>
        {/* Standing server warning: opens the info card on its Warnings tab. */}
        {notice && (
          <button
            onClick={() => {
              if (warningOpen) return setAbout(false);
              setShowNotice(true);
              if (!aboutOpen) toggleAbout(); // toggle also closes the legend
            }}
            aria-label="Security warning"
            aria-expanded={warningOpen}
            title="Security warning"
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md border border-amber-500/70 text-amber-400 shadow-[0_0_8px_1px_rgba(245,158,11,0.55)] outline-none hover:bg-amber-950 focus-visible:ring-2 focus-visible:ring-amber-300 max-lg:h-9 max-lg:w-9 [&_svg]:h-3.5 [&_svg]:w-3.5 max-lg:[&_svg]:h-4 max-lg:[&_svg]:w-4',
            )}
          >
            <TriangleAlert />
          </button>
        )}
      </div>
    </div>
    {diagHint && (
      <div
        className="rounded-md border border-amber-900/60 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-300"
        title={diagEntries ? `${diagEntries} diagnostic event(s) recorded` : undefined}
      >
        {diagHint}
      </div>
    )}
    </div>
      <IfaceSwitchDialog pending={pendingIface} onClose={() => setPendingIface(null)} returnFocus={ifaceTrigger} />
    </>
  );
}
