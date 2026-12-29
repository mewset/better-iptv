import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useHomeRows } from '../../hooks/useHomeRows';
import { NOW_TICK_MS } from '../../hooks/useNow';
import { usePlayerStore } from '../../stores/player-store';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedListen = vi.mocked(listen);

const rows = [{ genre: 'Action', content_type: 'vod', items: [] }];
const pick = {
  item: {
    channel_id: 7,
    tmdb_id: 70,
    title: 'Pick',
    year: 2021,
    rating: 8.1,
    poster_url: null,
    backdrop_url: null,
    genres: ['Drama'],
    overview: null,
  },
  source: 'trending',
};

function card(channel_id: number) {
  return {
    channel_id,
    tmdb_id: channel_id * 10,
    title: `Title ${channel_id}`,
    year: 2024,
    rating: 7,
    poster_url: null,
    backdrop_url: null,
    genres: [],
  };
}

const featured: Record<string, unknown[]> = {
  vod: [
    { channel_id: 11, source: 'trending' },
    { channel_id: 12, source: 'popular' },
    { channel_id: 13, source: 'popular' },
  ],
  series: [{ channel_id: 21, source: 'trending' }],
};

function answer(cmd: string, args?: unknown) {
  const a = args as { contentType?: string; channelIds?: number[] } | undefined;
  if (cmd === 'get_home_pick') return pick;
  if (cmd === 'get_featured_titles') return featured[a!.contentType!];
  // Channel 12 has no card yet
  if (cmd === 'get_tmdb_cards') return a!.channelIds!.filter((id) => id !== 12).map(card);
  return rows;
}

function rowCalls() {
  return mockedInvoke.mock.calls.filter((c) => c[0] === 'get_home_rows').length;
}

describe('useHomeRows', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    mockedListen.mockClear();
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => answer(cmd, args));
  });

  it('does nothing while disabled', () => {
    const { result } = renderHook(() => useHomeRows(1, false));
    expect(result.current.rows).toEqual([]);
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it('loads the rows for the profile when enabled', async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    expect(result.current.loading).toBe(false);
    expect(mockedInvoke).toHaveBeenCalledWith('get_home_rows', { playlistId: 1 });
  });

  it("loads the day's pick alongside the rows", async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.pick).toEqual(pick));
    expect(mockedInvoke).toHaveBeenCalledWith('get_home_pick', { playlistId: 1 });
  });

  it("loads the banner's titles with their cards, movies and series taking turns", async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.featured).not.toEqual([]));
    expect(result.current.featured.map((f) => [f.card.channel_id, f.source])).toEqual([
      [11, 'trending'],
      [21, 'trending'],
      // 12 has no card and is left out
      [13, 'popular'],
    ]);
    expect(mockedInvoke).toHaveBeenCalledWith('get_tmdb_cards', { channelIds: [11, 21, 12, 13] });
  });

  it('the pick and the featured titles arrive in one update', async () => {
    const seen: [boolean, number][] = [];
    const { result } = renderHook(() => {
      const state = useHomeRows(1, true);
      seen.push([state.pick !== null, state.featured.length]);
      return state;
    });
    await waitFor(() => expect(result.current.featured).toHaveLength(3));
    // Never a pick without its company, nor the other way round
    expect(seen.every(([p, n]) => (p ? n === 3 : n === 0))).toBe(true);
  });

  it('a failed featured list leaves the pick', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'get_featured_titles') throw new Error('tmdb off');
      return answer(cmd, args);
    });
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.pick).toEqual(pick));
    expect(result.current.featured).toEqual([]);
  });

  it('a rejected pick leaves the rows alone', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'get_home_pick') throw new Error('no pick');
      return answer(cmd, args);
    });
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    expect(result.current.pick).toBeNull();
  });

  it('reloads on a profile switch', async () => {
    const { result, rerender } = renderHook(({ id }) => useHomeRows(id, true), {
      initialProps: { id: 1 },
    });
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    rerender({ id: 2 });
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('get_home_rows', { playlistId: 2 })
    );
  });

  it('reloads when the background scan finishes and exposes the progress', async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    const handler = mockedListen.mock.calls[0][1] as (e: { payload: unknown }) => void;
    act(() => handler({ payload: { done: 3, total: 10, running: true } }));
    expect(result.current.progress).toEqual({ done: 3, total: 10, running: true });
    expect(rowCalls()).toBe(1);
    act(() => handler({ payload: { done: 10, total: 10, running: false } }));
    await waitFor(() => expect(rowCalls()).toBe(2));
  });

  it('logs and shows nothing when the command rejects', async () => {
    mockedInvoke.mockRejectedValue(new Error('db gone'));
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rows).toEqual([]);
  });

  it('clears the progress when disabled', async () => {
    const { result, rerender } = renderHook(({ enabled }) => useHomeRows(1, enabled), {
      initialProps: { enabled: true },
    });
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    const handler = mockedListen.mock.calls[0][1] as (e: { payload: unknown }) => void;
    act(() => handler({ payload: { done: 3, total: 10, running: true } }));
    expect(result.current.progress).toEqual({ done: 3, total: 10, running: true });
    rerender({ enabled: false });
    expect(result.current.progress).toBeNull();
    expect(result.current.rows).toEqual([]);
  });

  it('a scan-finish reload keeps the rows on screen without a skeleton', async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    const handler = mockedListen.mock.calls[0][1] as (e: { payload: unknown }) => void;
    act(() => handler({ payload: { done: 10, total: 10, running: false } }));
    expect(result.current.loading).toBe(false);
    expect(result.current.rows).toEqual(rows);
    await waitFor(() => expect(rowCalls()).toBe(2));
  });

  it('a profile switch shows the skeleton', async () => {
    const { result, rerender } = renderHook(({ id }) => useHomeRows(id, true), {
      initialProps: { id: 1 },
    });
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    rerender({ id: 2 });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it('a playlist refresh drops what is held at once and reads it again', async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.featured).toHaveLength(3));
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    const renewed = [{ ...rows[0], genre: 'Comedy' }];
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === 'get_home_rows' ? renewed : answer(cmd, args)
    );
    act(() => usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 })));
    expect(result.current).toMatchObject({ rows: [], pick: null, featured: [], loading: true });
    await waitFor(() => expect(result.current.rows).toEqual(renewed));
    await waitFor(() => expect(result.current.pick).toEqual(pick));
    expect(result.current.loading).toBe(false);
  });

  it('a corrected TMDB match reads them again without a skeleton', async () => {
    const { result } = renderHook(() => useHomeRows(1, true));
    await waitFor(() => expect(result.current.rows).toEqual(rows));
    const renewed = [{ ...rows[0], genre: 'Comedy' }];
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === 'get_home_rows' ? renewed : answer(cmd, args)
    );
    act(() => usePlayerStore.getState().matchChanged());
    expect(result.current).toMatchObject({ rows, loading: false });
    await waitFor(() => expect(result.current.rows).toEqual(renewed));
  });

  it('an answer from before a refresh is dropped', async () => {
    const answers: Array<(r: unknown) => void> = [];
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === 'get_home_rows' ? new Promise((resolve) => answers.push(resolve)) : answer(cmd, args)
    );
    const { result } = renderHook(() => useHomeRows(1, true));
    act(() => usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 })));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[0](rows));
    expect(result.current).toMatchObject({ rows: [], loading: true });
    await act(async () => answers[1](rows));
    expect(result.current).toMatchObject({ rows, loading: false });
  });

  describe('midnight rollover', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('refetches when the local date changes while Home stays open', async () => {
      // shouldAdvanceTime: waitFor's own polling still needs real elapsed
      // time to fire; only the shared clock's tick is driven explicitly below.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-09-26T23:59:30'));
      const { result } = renderHook(() => useHomeRows(1, true));
      await waitFor(() => expect(rowCalls()).toBe(1));
      vi.setSystemTime(new Date('2026-09-27T00:00:30'));
      act(() => vi.advanceTimersByTime(NOW_TICK_MS));
      await waitFor(() => expect(rowCalls()).toBe(2));
      void result;
    });
  });
});
