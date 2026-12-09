import { lazy, Suspense, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { useFiltersStore } from '@/store/filters';
import { applyTheme } from '@/lib/themes';
import { onShortcutKey } from '@/lib/shortcuts';
import { useDemoFlights } from '@/lib/demo';
import { useLiveFlights } from '@/lib/live';
import FlightCard from '@/components/FlightCard';
import FilterPanel from '@/components/FilterPanel';
import { Board } from '@/components/Board';
import RadarHUD from '@/components/RadarHUD';
import MetricsStrip from '@/components/MetricsStrip';
import ReconnectingOverlay from '@/components/ReconnectingOverlay';
import NoticeStack from '@/components/NoticeStack';
import StartupOverlay from '@/components/StartupOverlay';
import ErrorBoundary from '@/components/ErrorBoundary';
import FilterChips from '@/components/FilterChips';
import Legend from '@/components/Legend';
import About from '@/components/About';
import SceneAnnouncer from '@/components/SceneAnnouncer';
import FpsOverlay from '@/components/FpsOverlay';
import SessionStats from '@/components/SessionStats';
import { useDiagnosticsStore } from '@/store/diagnostics';
import { useFlightsStore } from '@/store/flights';
import { cn } from '@/lib/utils';

// Code-split both heavy views: MapView pulls in the ~2 MB maplibre-gl chunk and
// GlobeView the ~3 MB three.js chunk, which the entry bundle + first paint
// shouldn't have to carry. Each is loaded on first render of its view mode.
const MapView = lazy(() =>
  import('@/components/MapView').catch((err) => {
    useDiagnosticsStore.getState().recordChunkError('MapView', err);
    throw err;
  }),
);
const GlobeView = lazy(() =>
  import('@/components/GlobeView').catch((err) => {
    useDiagnosticsStore.getState().recordChunkError('GlobeView', err);
    throw err;
  }),
);

export default function App() {
  const viewMode = useFiltersStore((s) => s.viewMode);
  const hasSelection = useFlightsStore((s) => s.selectedFlightId !== null);
  // Live capture by default; demo generator behind VITE_DEMO=1 for offline UI work.
  const demo = import.meta.env.VITE_DEMO === '1';
  useDemoFlights(demo);
  useLiveFlights(!demo);

  // Apply the selected color theme (map filter, globe atmosphere, HUD accent, bg).
  const theme = useFiltersStore((s) => s.theme);
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    window.addEventListener('keydown', onShortcutKey);
    return () => window.removeEventListener('keydown', onShortcutKey);
  }, []);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black">
      {/* Screen-reader scene description + selected-flight live region (the map
          itself is a canvas and invisible to assistive tech). */}
      <ErrorBoundary>
        <SceneAnnouncer />
      </ErrorBoundary>

      {/* Map / globe fills the screen; ErrorBoundary keeps a view crash (e.g. the
          lazy globe chunk) from white-screening the whole app. */}
      <ErrorBoundary>
        <Suspense
          fallback={
            <div className="absolute inset-0 flex items-center justify-center bg-black">
              <Loader2 className="h-8 w-8 animate-spin text-zinc-600" />
            </div>
          }
        >
          {viewMode === '2d' ? <MapView /> : <GlobeView />}
        </Suspense>
      </ErrorBoundary>

      {/* HUD overlays — radar hides on very narrow viewports */}
      <div className="absolute left-4 top-4 z-10 hidden min-[700px]:block">
        <RadarHUD />
        <SessionStats />
      </div>
      <div className="absolute right-4 top-4 z-20 flex max-w-[calc(100vw-2rem)] min-[700px]:max-w-[calc(100vw-2rem-160px)] flex-col items-end gap-2">
        <MetricsStrip />
        <FilterChips />
      </div>
      <Legend />
      <About />
      {/* Bottom row: tabbed board · docked flight card. Phones show one at a
          time: the card takes the board's place while a flight is selected. */}
      {/* Safety net: a bad flight must not blank the whole app via the HUD. */}
      <ErrorBoundary>
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex items-end gap-2 px-4 max-[640px]:flex-col max-[640px]:items-stretch">
          <div className={cn('pointer-events-auto shrink-0', hasSelection && 'max-[640px]:hidden')}>
            <Board />
          </div>
          <FlightCard />
        </div>
      </ErrorBoundary>

      {/* Filter drawer (shadcn Sheet) */}
      <FilterPanel />

      {/* Capture banner (sudo) + transient toasts, stacked top-center */}
      <NoticeStack />

      {/* Reconnecting overlay — shown when the WS to the server drops */}
      <ReconnectingOverlay />

      {/* Blocking recovery screen for fatal startup problems */}
      <StartupOverlay />

      <FpsOverlay />
    </div>
  );
}
