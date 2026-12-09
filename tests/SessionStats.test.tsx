// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import CaptureBanner from '../src/components/CaptureBanner';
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
      makeFlight({ id: 'CLEAN', geoCheck: 'ok' }),
    ];
    useFlightsStore.setState({ flights });
    render(<SessionStats />);
    const panel = screen.getByLabelText('Session statistics');
    expect(panel.textContent).toContain('4 flagged');
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const text = panel.textContent ?? '';
    expect(text.indexOf('Flags')).toBeLessThan(text.indexOf('Top talkers'));
    expect(text).toContain('no DNS seen2');
    expect(text).toContain('impossible pin1');
    expect(text).toContain('pin unverified1');
    fireEvent.click(screen.getByText('no DNS seen'));
    expect(useFlightsStore.getState().selectedFlightId).toBe('NEW');
    useFlightsStore.setState({ selectedFlightId: null });
  });
});

describe('standing server notice', () => {
  it('stays until dismissed, then stays away when the server repeats it', () => {
    render(<CaptureBanner />);
    act(() => useBackendStore.getState().setNotice('tshark is replaceable'));
    expect(screen.getByText('tshark is replaceable')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(60_000)); // not a self-dismissing toast
    expect(screen.getByText('tshark is replaceable')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss warning'));
    expect(screen.queryByText('tshark is replaceable')).toBeNull();
    act(() => useBackendStore.getState().setNotice('tshark is replaceable')); // reconnect
    expect(screen.queryByText('tshark is replaceable')).toBeNull();
    useBackendStore.setState({ notice: null, noticeDismissed: false });
    sessionStorage.clear();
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
