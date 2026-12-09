// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { liveControl } from '../src/lib/live';
import { useBackendStore } from '../src/store/backend';
import { useTracerouteStore, TRACEROUTE_CLIENT_TIMEOUT_MS } from '../src/store/traceroute';
import FlightCard from '../src/components/FlightCard';
import { useFlightsStore } from '../src/store/flights';
import { makeFlight } from './helpers';
import type { Flight } from '../src/types';

afterEach(() => {
  cleanup();
  useFlightsStore.setState({ flights: [], selectedFlightId: null });
  useBackendStore.setState({ online: false, backend: null });
  useTracerouteStore.setState({ byId: {} });
  vi.useRealTimers();
});

function show(over: Partial<Flight>) {
  const f = makeFlight({ id: 'CARD-1', ...over });
  useFlightsStore.setState({ flights: [f], selectedFlightId: f.id });
  render(<FlightCard />);
  return screen.getByRole('dialog').textContent ?? '';
}

const TSHARK = { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } as const;

describe('<FlightCard> location check row', () => {
  beforeEach(() => useBackendStore.setState({ backend: { ...TSHARK, interfaces: [] } }));
  it('moved: names the airport city and what GeoIP said', () => {
    const t = show({ geoCheck: 'moved', rttMs: 19, city: 'Frankfurt', geoCity: 'Unknown', geoCountry: 'US' });
    expect(t).toContain('19 ms');
    expect(t).toContain('points to Frankfurt');
    expect(t).toContain('GeoIP said US');
  });
  it('ok: shows RTT and consistent', () => {
    const t = show({ geoCheck: 'ok', rttMs: 38 });
    expect(t).toContain('38 ms');
    expect(t).toContain('consistent');
  });
  it('impossible: says GeoIP place and location unverified', () => {
    const t = show({ geoCheck: 'impossible', rttMs: 4, city: 'Tokyo' });
    expect(t).toContain('~400 km');
    expect(t).toContain('GeoIP said Tokyo');
    expect(t).toContain('unverified');
  });
  it('unchecked UDP flight says not checked', () => {
    expect(show({ protocol: 'UDP' })).toContain('not checked');
  });
  it('unchecked TCP flight says not checked yet', () => {
    const t = show({ protocol: 'TCP' });
    expect(t).toContain('not checked yet');
    expect(t).not.toContain('UDP');
  });
  it('hides the row for LAN flows and non-tshark capture', () => {
    expect(show({ isLan: true })).not.toContain('Location');
    cleanup();
    useBackendStore.setState({ backend: { ...TSHARK, capture: 'tcpdump', interfaces: [] } });
    expect(show({})).not.toContain('Location');
  });
  it('noDns shows no DNS seen', () => {
    expect(show({ noDns: true })).toContain('no DNS seen');
  });
  it('beaconMs shows the regular interval and its period', () => {
    expect(show({ beaconMs: 60_000 })).toContain('Security check: regular interval (every 60 s)');
  });
});

describe('<FlightCard> traceroute', () => {
  const live = (over: Partial<Flight> = {}) => {
    useBackendStore.setState({ online: true });
    return show({ id: 'TR-1', ...over });
  };
  const btn = () => screen.queryByRole('button', { name: /traceroute/i });

  it('click sends the request and shows running', () => {
    const send = vi.spyOn(liveControl, 'send').mockImplementation(() => {});
    live();
    fireEvent.click(btn()!);
    expect(send).toHaveBeenCalledWith({ type: 'traceroute', id: 'TR-1' });
    expect(screen.getByRole('dialog').textContent).toContain('Tracing');
    send.mockRestore();
  });
  it('lists hops after finish', () => {
    vi.spyOn(liveControl, 'send').mockImplementation(() => {});
    live();
    fireEvent.click(btn()!);
    act(() =>
      useTracerouteStore.getState().finish({
        id: 'TR-1',
        hops: [{ n: 1, ip: '192.168.1.1', ms: 2.3 }, { n: 2 }, { n: 3, ip: '8.8.8.8', ms: 10 }],
      }),
    );
    const t = screen.getByRole('dialog').textContent!;
    expect(t).toContain('1 192.168.1.1 2.3 ms');
    expect(t).toContain('2 *');
    expect(t).toContain('3 8.8.8.8 10 ms');
  });
  it('busy error is readable', () => {
    vi.spyOn(liveControl, 'send').mockImplementation(() => {});
    live();
    fireEvent.click(btn()!);
    act(() => useTracerouteStore.getState().finish({ id: 'TR-1', hops: [], error: 'busy' }));
    expect(screen.getByRole('dialog').textContent).toContain('Another traceroute is running');
  });
  it('not found means the connection closed', () => {
    vi.spyOn(liveControl, 'send').mockImplementation(() => {});
    live();
    fireEvent.click(btn()!);
    act(() => useTracerouteStore.getState().finish({ id: 'TR-1', hops: [], error: 'not found' }));
    expect(screen.getByRole('dialog').textContent).toContain('This connection has closed');
  });
  it('a dropped request times out client-side and can be retried', () => {
    vi.useFakeTimers();
    vi.spyOn(liveControl, 'send').mockImplementation(() => {});
    live();
    fireEvent.click(btn()!);
    act(() => void vi.advanceTimersByTime(TRACEROUTE_CLIENT_TIMEOUT_MS + 1));
    expect(screen.getByRole('dialog').textContent).toContain('timed out');
    expect(btn()).not.toBeNull();
  });
  it('is hidden for LAN, IPv6, offline and Windows', () => {
    live({ isLan: true });
    expect(btn()).toBeNull();
    cleanup();
    live({ isIPv6: true });
    expect(btn()).toBeNull();
    cleanup();
    useBackendStore.setState({ online: false });
    show({});
    expect(btn()).toBeNull();
    cleanup();
    vi.stubGlobal('navigator', { platform: 'Win32', userAgent: 'Windows' });
    live();
    expect(btn()).toBeNull();
    vi.unstubAllGlobals();
  });
});
