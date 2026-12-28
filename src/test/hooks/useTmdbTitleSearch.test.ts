import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { useTmdbTitleSearch } from '../../hooks/useTmdbTitleSearch';
import { usePlayerStore } from '../../stores/player-store';
import type { TitleSearch, TmdbStatus } from '../../lib/tauri';
import { titleHit } from '../watchLaterFixtures';

const mockedInvoke = vi.mocked(invoke);
const found = (title: string): TitleSearch => ({
  enabled: true,
  movies: [titleHit(1, title)],
  series: [],
});
const asked = () => mockedInvoke.mock.calls.map(([, args]) => args);
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const search = (query: string, playlistId: number | null = 1) =>
  renderHook(({ q, id }) => useTmdbTitleSearch(q, id, q), {
    initialProps: { q: query, id: playlistId },
  });

describe('useTmdbTitleSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePlayerStore.setState({ tmdbStatus: null });
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (_cmd, args) => found((args as { query: string }).query));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks once, 500 ms after the last of five quick letters', async () => {
    const { result, rerender } = search('s');
    for (const q of ['sh', 'shr', 'shre', 'shrek']) {
      await wait(100);
      rerender({ q, id: 1 });
    }
    await wait(499);
    expect(asked()).toEqual([]);
    expect(result.current.status).toBe('loading');
    await wait(1);
    expect(asked()).toEqual([{ playlistId: 1, query: 'shrek' }]);
    expect(result.current.status).toBe('ok');
    expect(result.current.movies[0].title).toBe('shrek');
  });

  it('asks nothing below two characters or without a profile', async () => {
    const { result, rerender } = search(' s ');
    await wait(1000);
    expect(result.current.status).toBe('idle');
    rerender({ q: 'shrek', id: null });
    await wait(1000);
    expect(result.current.status).toBe('idle');
    expect(asked()).toEqual([]);
  });

  it('ignores a late answer for an old query or another profile', async () => {
    const answers: Array<(value: TitleSearch) => void> = [];
    mockedInvoke.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: 'aliens', id: 1 });
    await act(async () => answers[0](found('alien')));
    expect(result.current).toMatchObject({ status: 'loading', movies: [] });
    await wait(500);
    rerender({ q: 'aliens', id: 2 });
    await act(async () => answers[1](found('of profile 1')));
    expect(result.current).toMatchObject({ status: 'loading', movies: [] });
    await wait(500);
    await act(async () => answers[2](found('of profile 2')));
    expect(result.current.movies[0].title).toBe('of profile 2');
  });

  it('never shows the hits of the previous query under a new one', async () => {
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: 'aliens', id: 1 });
    expect(result.current).toMatchObject({ status: 'loading', movies: [], series: [] });
  });

  it('says that TMDB could not be asked, and asks again on retry', async () => {
    mockedInvoke.mockRejectedValueOnce(new Error('401'));
    const { result } = search('alien');
    await wait(500);
    expect(result.current.status).toBe('error');
    act(() => result.current.retry());
    expect(result.current.status).toBe('loading');
    await wait(500);
    expect(result.current.status).toBe('ok');
    expect(asked()).toHaveLength(2);
  });

  it('is off when the backend says so', async () => {
    mockedInvoke.mockResolvedValue({ enabled: false, movies: [], series: [] });
    const { result } = search('alien');
    await wait(500);
    expect(result.current.status).toBe('off');
  });

  it('is off at once, without asking, while TMDB is known to be off', async () => {
    usePlayerStore.setState({ tmdbStatus: { enabled: false } as TmdbStatus });
    const { result } = search('alien');
    expect(result.current.status).toBe('off');
    await wait(1000);
    expect(asked()).toEqual([]);
  });

  it('asks for the typed query and answers for the one whose results are shown', async () => {
    const { result, rerender } = renderHook(
      ({ typed, shown }) => useTmdbTitleSearch(typed, 1, shown),
      { initialProps: { typed: 'alien', shown: '' } }
    );
    expect(result.current.status).toBe('idle');
    await wait(500);
    expect(result.current.status).toBe('idle');
    rerender({ typed: 'alien', shown: 'alien' });
    expect(result.current.movies[0].title).toBe('alien');
    rerender({ typed: 'aliens', shown: 'alien' });
    expect(result.current.movies[0].title).toBe('alien');
    // Typed back in time: it is answered already
    rerender({ typed: 'alien', shown: 'alien' });
    await wait(1000);
    expect(asked()).toHaveLength(1);
  });
});
