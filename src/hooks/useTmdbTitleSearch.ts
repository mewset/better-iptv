import { useCallback, useEffect, useState } from 'react';
import { usePlayerStore } from '../stores/player-store';
import { searchTmdbTitles, type TitleHit } from '../lib/tauri';
import { logger } from '../lib/logger';

/** How long the query must rest: everyone without a key of their own shares one. */
const TMDB_PAUSE_MS = 500;
const MIN_QUERY_LENGTH = 2;

export type TmdbSearchStatus = 'idle' | 'loading' | 'ok' | 'off' | 'error';

interface TitleAnswer {
  /** The question it answers. */
  key: string;
  status: 'ok' | 'off' | 'error';
  movies: TitleHit[];
  series: TitleHit[];
}

const NO_HITS: TitleHit[] = [];

/**
 * Movies and series on TMDB for a search. TMDB is asked about `typed`, what
 * the search box holds, once it has rested. What comes back is the answer for
 * `shown`, the query whose library results are on screen, which can be a
 * little behind: until there is one the status is `loading`.
 */
export function useTmdbTitleSearch(
  typed: string,
  playlistId: number | null,
  shown: string
): { status: TmdbSearchStatus; movies: TitleHit[]; series: TitleHit[]; retry: () => void } {
  // Known from boot: without it every key would flash "Searching TMDB…"
  const off = usePlayerStore((s) => s.tmdbStatus?.enabled === false);
  // Which rows are a title is part of the answer, so a refresh outdates it
  const refreshes = usePlayerStore((s) => s.playlistRefreshes);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<TitleAnswer | null>(null);

  /** Names the question a query stands for now; null when there is none to ask. */
  const keyOf = (query: string) =>
    off || playlistId === null || query.trim().length < MIN_QUERY_LENGTH
      ? null
      : `${playlistId}\n${refreshes}\n${attempt}\n${query.trim()}`;

  const text = typed.trim();
  const key = keyOf(typed);
  const answeredKey = answer?.key ?? null;
  useEffect(() => {
    if (key === null || playlistId === null || key === answeredKey) return;
    let current = true;
    const settle = (result: Omit<TitleAnswer, 'key'>) => {
      if (current) setAnswer({ key, ...result });
    };
    const timer = setTimeout(() => {
      searchTmdbTitles(playlistId, text)
        .then(({ enabled, movies, series }) =>
          settle({ status: enabled ? 'ok' : 'off', movies, series })
        )
        .catch((err) => {
          logger.warn('TMDB title search failed:', err);
          settle({ status: 'error', movies: NO_HITS, series: NO_HITS });
        });
    }, TMDB_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, answeredKey, playlistId, text]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const shownKey = keyOf(shown);
  const current = shownKey !== null && shownKey === answeredKey ? answer : null;
  return {
    status:
      off && shown.trim() !== ''
        ? 'off'
        : shownKey === null
          ? 'idle'
          : (current?.status ?? 'loading'),
    movies: current?.movies ?? NO_HITS,
    series: current?.series ?? NO_HITS,
    retry,
  };
}
