// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { Board } from '../src/components/Board';
import { useFlightsStore } from '../src/store/flights';
import { useFiltersStore } from '../src/store/filters';
import { makeFlight } from './helpers';

afterEach(() => {
  cleanup();
  useFlightsStore.setState({ flights: [], selectedFlightId: null });
  useFiltersStore.setState({ boardTab: 'outbound' });
});

describe('<Board> tabs', () => {
  it('counts both directions and switches lists by tab', () => {
    useFlightsStore.setState({
      flights: [
        makeFlight({ id: 'OUT-1', direction: 'outbound', hostname: 'out.example' }),
        makeFlight({ id: 'IN-1', direction: 'inbound', hostname: 'in.example' }),
        makeFlight({ id: 'IN-2', direction: 'inbound', hostname: 'in2.example' }),
      ],
    });
    render(<Board />);
    const dep = screen.getByRole('tab', { name: /departures/i });
    const arr = screen.getByRole('tab', { name: /arrivals/i });
    expect(dep.textContent).toContain('1');
    expect(arr.textContent).toContain('2');
    expect(dep.getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('title'))).toEqual(['out.example']);

    fireEvent.click(arr);
    expect(useFiltersStore.getState().boardTab).toBe('inbound');
    expect(arr.getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('log tab lists both directions with full detail', () => {
    useFlightsStore.setState({
      flights: [
        makeFlight({ id: 'OUT-1', direction: 'outbound', dstIp: '9.9.9.9', org: 'Quad9', process: 'curl' }),
        makeFlight({ id: 'IN-1', direction: 'inbound', dstIp: '8.8.4.4' }),
      ],
    });
    useFiltersStore.setState({ boardTab: 'log' });
    render(<Board />);
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(2);
    const text = rows.map((r) => r.textContent).join(' ');
    expect(text).toContain('9.9.9.9:443');
    expect(text).toContain('Quad9');
    expect(text).toContain('curl');
    expect(text).toContain('8.8.4.4');
  });

  it('shows time, short callsign, destination, process and status per row', () => {
    const startedAt = new Date(2026, 0, 5, 14, 32, 9).getTime();
    useFlightsStore.setState({
      flights: [makeFlight({ id: 'CHR-4F2A', hostname: 'api.example.com', process: 'chrome', port: 8443, phase: 'hold', startedAt })],
    });
    render(<Board />);
    const row = screen.getByRole('option');
    const cells = [...row.children].map((c) => c.textContent);
    expect(cells.slice(0, 5)).toEqual(['14:32', '4F2A', 'api.example.com', '8443', 'HOLD']);
    expect(cells[5]).toContain('chrome');
    expect(row.getAttribute('aria-label')).toContain('port 8443');
    expect(row.querySelector('[data-status]')!.getAttribute('aria-label')).toBeNull();
  });

  it('a flagged flow reads SECURITY CHECK with an icon and says why', () => {
    useFlightsStore.setState({
      flights: [
        makeFlight({ id: 'CRL-0001', noDns: true, geoCheck: 'impossible', rttMs: 4, startedAt: 2 }),
        makeFlight({ id: 'CHR-0002', geoCheck: 'ok', rttMs: 20, startedAt: 1 }),
        makeFlight({ id: 'NOD-0003', beaconMs: 60_000, startedAt: 0 }),
      ],
    });
    render(<Board />);
    const [flagged, clean, timer] = screen.getAllByRole('option');
    const status = flagged.querySelector('[data-status=flag]')!;
    expect(status.textContent).toBe('SECURITY CHECK');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.getAttribute('aria-label')).toBe('Security check: no DNS seen, impossible pin');
    expect(flagged.getAttribute('aria-label')).toContain('security check: no DNS seen, impossible pin');
    // The phase gives up its cell to the flag and moves to the second line.
    expect(flagged.textContent).toContain('CRUISE');
    expect(clean.querySelector('[data-status]')!.textContent).toBe('CRUISE');
    expect(clean.textContent).not.toContain('SECURITY');
    expect(timer.querySelector('[data-status=flag]')!.getAttribute('aria-label')).toBe('Security check: regular interval (every 60 s)');

    cleanup();
    useFiltersStore.setState({ boardTab: 'log' });
    render(<Board />);
    expect(screen.getByLabelText('Security check: no DNS seen, impossible pin')).toBeTruthy();
  });

  it('the status cell flips once when it changes, not on first paint', () => {
    const f = makeFlight({ id: 'A-1', phase: 'cruise' });
    useFlightsStore.setState({ flights: [f] });
    render(<Board />);
    const status = () => screen.getByRole('option').querySelector('[data-status]')!;
    expect(status().className).not.toContain('animate-board-flip');
    act(() => useFlightsStore.setState({ flights: [{ ...f, phase: 'hold' }] }));
    expect(status().textContent).toBe('HOLD');
    expect(status().className).toContain('animate-board-flip');
  });

  it('switches tabs with the arrow keys', () => {
    render(<Board />);
    fireEvent.keyDown(screen.getByRole('tab', { name: /departures/i }), { key: 'ArrowRight' });
    expect(useFiltersStore.getState().boardTab).toBe('inbound');
  });

  it('freezes row order while hovered, keeping row data live', () => {
    const old = makeFlight({ id: 'OLD', hostname: 'old.example', startedAt: 1000 });
    useFlightsStore.setState({ flights: [old] });
    render(<Board />);
    const list = screen.getByRole('listbox');
    const titles = () => screen.getAllByRole('option').map((o) => o.getAttribute('title'));

    fireEvent.pointerEnter(list);
    act(() =>
      useFlightsStore.setState({
        flights: [
          { ...old, hostname: 'old-renamed.example' },
          makeFlight({ id: 'NEW', hostname: 'new.example', startedAt: 2000 }),
        ],
      }),
    );
    // Newer flight is held back; the existing row updates in place.
    expect(titles()).toEqual(['old-renamed.example']);

    fireEvent.pointerLeave(list);
    expect(titles()).toEqual(['new.example', 'old-renamed.example']);
  });

  it('a mouse click (focus without focus-visible) does not keep the board frozen', () => {
    useFlightsStore.setState({ flights: [makeFlight({ id: 'OLD', hostname: 'old.example', startedAt: 1000 })] });
    render(<Board />);
    const list = screen.getByRole('listbox');
    fireEvent.pointerEnter(list);
    fireEvent.focus(screen.getByRole('option'));
    fireEvent.pointerLeave(list);
    act(() =>
      useFlightsStore.setState({
        flights: [...useFlightsStore.getState().flights, makeFlight({ id: 'NEW', hostname: 'new.example', startedAt: 2000 })],
      }),
    );
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('title'))).toEqual(['new.example', 'old.example']);
  });
});
