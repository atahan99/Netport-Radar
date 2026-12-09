// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import MetricsStrip from '../src/components/MetricsStrip';
import About from '../src/components/About';
import { useBackendStore } from '../src/store/backend';
import SessionStats from '../src/components/SessionStats';
import ReconnectingOverlay from '../src/components/ReconnectingOverlay';
import { useFlightsStore } from '../src/store/flights';
import { useConnectionStore } from '../src/store/connection';
import { makeFlight } from './helpers';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useFlightsStore.setState({ flights: [], retired: [] });
  useConnectionStore.setState({ reconnecting: false, attempt: 0 });
});

describe('SessionStats', () => {
  it('recomputes once a second, not on every store push', () => {
    render(<SessionStats />);
    act(() => useFlightsStore.getState().setFlights([makeFlight(), makeFlight()]));
    expect(screen.queryByLabelText('Session statistics')).toBeNull();
    act(() => void vi.advanceTimersByTime(1000));
    const panel = screen.getByLabelText('Session statistics');
    // Collapsed by default: one summary line, no breakdown.
    expect(panel.textContent).toContain('✈ 2');
    expect(panel.textContent).not.toContain('Top talkers');
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(panel.textContent).toContain('2flights');
    expect(panel.textContent).toContain('Top talkers');
  });

  it('expanded, leads with a count per flag type; a flag row selects the newest live match', () => {
    const flights = [
      makeFlight({ id: 'OLD', noDns: true, startedAt: 1 }),
      makeFlight({ id: 'NEW', noDns: true, geoCheck: 'impossible', startedAt: 2 }),
      makeFlight({ id: 'GUESS', geoCheck: 'impossible', geoConfidence: 'country' }),
      makeFlight({ id: 'TIMER', beaconMs: 60_000 }),
      makeFlight({ id: 'CLEAN', geoCheck: 'ok' }),
    ];
    useFlightsStore.setState({ flights });
    render(<SessionStats />);
    const panel = screen.getByLabelText('Session statistics');
    expect(panel.textContent).toContain('5 flagged');
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const text = panel.textContent ?? '';
    expect(text.indexOf('Flags')).toBeLessThan(text.indexOf('Top talkers'));
    expect(text).toContain('no DNS seen2');
    expect(text).toContain('impossible pin1');
    expect(text).toContain('pin unverified1');
    expect(text).toContain('regular interval1');
    fireEvent.click(screen.getByText('regular interval'));
    expect(useFlightsStore.getState().selectedFlightId).toBe('TIMER');
    fireEvent.click(screen.getByText('no DNS seen'));
    expect(useFlightsStore.getState().selectedFlightId).toBe('NEW');
    useFlightsStore.setState({ selectedFlightId: null });
  });

  it('shows a Capture block from the server stats, and marks a stall, a full table and restarts in words', () => {
    const stats = { packetsPerSec: 42, lastPacketAgoMs: 300, rejectedLines: 0, flows: 7, maxFlows: 4000, tableFull: 0, restarts: 0, wsSkipped: 0 };
    useFlightsStore.setState({ flights: [makeFlight()] });
    render(<SessionStats />);
    const panel = screen.getByLabelText('Session statistics');
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(panel.textContent).not.toContain('Capture'); // no stats (demo mode): no block
    act(() => useBackendStore.getState().setStats(stats));
    expect(panel.textContent).toContain('Capture');
    expect(panel.textContent).toContain('packets/s42');
    expect(panel.textContent).toContain('last packet0.3s ago');
    expect(panel.textContent).toContain('flows7 / 4000');
    expect(panel.textContent).not.toContain('Warning');
    act(() => useBackendStore.getState().setStats({ ...stats, lastPacketAgoMs: 20_000, tableFull: 3, restarts: 1 }));
    expect(panel.textContent).toContain('capture warning'); // summary line
    expect(panel.textContent).toContain('Warning: stalled20s silent');
    expect(panel.textContent).toContain('Warning: table full3');
    expect(panel.textContent).toContain('Warning: restarts1');
    // A quiet machine with no flows is idle, not stalled.
    act(() => useBackendStore.getState().setStats({ ...stats, lastPacketAgoMs: 20_000, flows: 0 }));
    expect(panel.textContent).not.toContain('Warning');
    useBackendStore.setState({ stats: null });
  });
});

describe('standing server notice', () => {
  it('is a toolbar icon that opens the info card on its Warnings tab', () => {
    render(
      <>
        <MetricsStrip />
        <About />
      </>,
    );
    expect(screen.queryByLabelText('Warnings')).toBeNull();
    act(() => useBackendStore.getState().setNotice('untrusted_binary', 'tshark is replaceable'));
    expect(screen.queryByText('tshark is replaceable')).toBeNull();
    fireEvent.click(screen.getByLabelText('Warnings'));
    expect(screen.getByText('tshark is replaceable')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'About' }));
    expect(screen.queryByText('tshark is replaceable')).toBeNull();
    expect(screen.getByText('Natural Earth')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Warnings')); // back to the warning
    expect(screen.getByText('tshark is replaceable')).toBeTruthy();
    // A second warning joins the first and the tab counts both.
    act(() => useBackendStore.getState().setNotice('protocol_mismatch', 'different builds'));
    expect(screen.getByRole('tab', { name: 'Warnings (2)' })).toBeTruthy();
    expect(screen.getByText('different builds')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Warnings')); // and closed
    expect(screen.queryByText('tshark is replaceable')).toBeNull();
    useBackendStore.setState({ notices: [], showNotice: false });
  });
});

describe('ReconnectingOverlay', () => {
  it('Dismiss sticks through failed retries and resets on the next connect', () => {
    const conn = useConnectionStore.getState();
    render(<ReconnectingOverlay />);
    act(() => conn.setReconnecting(true));
    act(() => screen.getByText('Dismiss').click());
    act(() => conn.setReconnecting(true)); // the next retry fails
    expect(screen.queryByRole('alertdialog')).toBeNull();
    act(() => conn.connected());
    act(() => conn.setReconnecting(true)); // a new outage
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});
