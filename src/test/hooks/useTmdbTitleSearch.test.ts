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

  it('waits again after a space, which leaves the query the same', async () => {
    const { result, rerender } = search('star');
    await wait(490);
    rerender({ q: 'star ', id: 1 });
    await wait(100);
    rerender({ q: 'star wars', id: 1 });
    await wait(499);
    expect(asked()).toEqual([]);
    await wait(1);
    expect(asked()).toEqual([{ playlistId: 1, query: 'star wars' }]);
    // A space after the answer changes nothing
    rerender({ q: 'star wars ', id: 1 });
    expect(result.current.movies[0].title).toBe('star wars');
    await wait(1000);
    expect(asked()).toHaveLength(1);
  });

  it('keeps waiting for the answer it asked for when only a space is typed', async () => {
    let settle: (value: TitleSearch) => void = () => {};
    mockedInvoke.mockImplementation(() => new Promise((resolve) => (settle = resolve)));
    const { result, rerender } = search('star');
    await wait(500);
    rerender({ q: 'star ', id: 1 });
    await wait(1000);
    await act(async () => settle(found('star')));
    expect(result.current.movies[0].title).toBe('star');
    expect(asked()).toHaveLength(1);
  });

  it('uses the answer again when an edit is taken back, late answer or not', async () => {
    const { result, rerender } = search('alien');
    await wait(500);
    let settle: (value: TitleSearch) => void = () => {};
    mockedInvoke.mockImplementation(() => new Promise((resolve) => (settle = resolve)));
    rerender({ q: 'aliens', id: 1 });
    await wait(500);
    rerender({ q: 'alien', id: 1 });
    expect(result.current.movies[0].title).toBe('alien');
    await act(async () => settle(found('aliens')));
    await wait(1000);
    expect(result.current.movies[0].title).toBe('alien');
    expect(asked()).toHaveLength(2);
  });

  it('keeps every answer of the search, not only the last', async () => {
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: 'aliens', id: 1 });
    await wait(500);
    rerender({ q: 'alien', id: 1 });
    expect(result.current.movies[0].title).toBe('alien');
    await wait(1000);
    expect(asked()).toHaveLength(2);
  });

  it('asks again for the same query once the box was emptied', async () => {
    mockedInvoke.mockRejectedValueOnce(new Error('no answer'));
    const { result, rerender } = search('alien');
    await wait(500);
    expect(result.current.status).toBe('error');
    for (const answered of [2, 3]) {
      rerender({ q: '', id: 1 });
      rerender({ q: 'alien', id: 1 });
      expect(result.current).toMatchObject({ status: 'loading', movies: [] });
      await wait(500);
      expect(result.current.status).toBe('ok');
      expect(asked()).toHaveLength(answered);
    }
  });

  it('asks again after a visit to another profile', async () => {
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: 'alien', id: 2 });
    rerender({ q: 'alien', id: 1 });
    expect(result.current).toMatchObject({ status: 'loading', movies: [] });
    await wait(500);
    expect(asked()).toHaveLength(2);
  });

  /** TMDB answers when told to; `requests` in the order they were sent. */
  const answerByHand = () => {
    const requests: Array<{
      query: string;
      resolve: (value: TitleSearch) => void;
      reject: (reason: Error) => void;
    }> = [];
    mockedInvoke.mockImplementation(
      (_cmd, args) =>
        new Promise((resolve, reject) =>
          requests.push({ query: (args as { query: string }).query, resolve, reject })
        )
    );
    return requests;
  };

  it.each([
    ['before', [0, 1]],
    ['after', [1, 0]],
  ])('asks once for a query left and typed again, answered %s the other', async (_, order) => {
    const requests = answerByHand();
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: 'aliens', id: 1 });
    await wait(500);
    rerender({ q: 'alien', id: 1 });
    await wait(1000);
    expect(requests.map((r) => r.query)).toEqual(['alien', 'aliens']);
    expect(result.current.status).toBe('loading');
    for (const i of order) {
      await act(async () => requests[i].resolve(found(requests[i].query)));
    }
    expect(result.current.movies[0].title).toBe('alien');
    rerender({ q: 'aliens', id: 1 });
    expect(result.current.movies[0].title).toBe('aliens');
    await wait(1000);
    expect(requests).toHaveLength(2);
  });

  it('asks again on retry for a query that was left and failed meanwhile', async () => {
    const requests = answerByHand();
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: 'aliens', id: 1 });
    await act(async () => requests[0].reject(new Error('no answer')));
    expect(result.current.status).toBe('loading');
    rerender({ q: 'alien', id: 1 });
    expect(result.current.status).toBe('error');
    act(() => result.current.retry());
    await wait(500);
    expect(requests.map((r) => r.query)).toEqual(['alien', 'alien']);
    await act(async () => requests[1].resolve(found('alien')));
    expect(result.current.movies[0].title).toBe('alien');
  });

  it('never shows the answer of a search that is over', async () => {
    const requests = answerByHand();
    const { result, rerender } = search('alien');
    await wait(500);
    rerender({ q: '', id: 1 });
    rerender({ q: 'alien', id: 1 });
    await act(async () => requests[0].resolve(found('of the first search')));
    expect(result.current).toMatchObject({ status: 'loading', movies: [] });
    await wait(500);
    expect(requests).toHaveLength(2);
    await act(async () => requests[1].resolve(found('of the second')));
    expect(result.current.movies[0].title).toBe('of the second');
  });

  it('asks again when a match was changed by hand, as after a refresh', async () => {
    const { result } = search('alien');
    await wait(500);
    expect(result.current.status).toBe('ok');
    act(() => usePlayerStore.getState().matchChanged());
    expect(result.current).toMatchObject({ status: 'loading', movies: [] });
    await wait(500);
    expect(result.current.status).toBe('ok');
    expect(asked()).toHaveLength(2);
  });
});
