// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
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
    expect(screen.getByLabelText('Session statistics').textContent).toContain('2flights');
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
