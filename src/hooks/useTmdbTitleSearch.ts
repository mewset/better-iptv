import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePlayerStore } from '../stores/player-store';
import { searchTmdbTitles, type TitleHit } from '../lib/tauri';
import { logger } from '../lib/logger';

/** How long the query must rest: everyone without a key of their own shares one. */
const TMDB_PAUSE_MS = 500;
const MIN_QUERY_LENGTH = 2;

export type TmdbSearchStatus = 'idle' | 'loading' | 'ok' | 'off' | 'error';

interface TitleAnswer {
  status: 'ok' | 'off' | 'error';
  movies: TitleHit[];
  series: TitleHit[];
}

const NO_HITS: TitleHit[] = [];

/**
 * Movies and series on TMDB for a search. The answer belongs to the request
 * it came for: from the first render of another query or profile the status
 * is `loading`, never the previous hits.
 */
export function useTmdbTitleSearch(
  query: string,
  playlistId: number | null
): { status: TmdbSearchStatus; movies: TitleHit[]; series: TitleHit[]; retry: () => void } {
  const text = query.trim();
  // Known from boot: without it every key would flash "Searching TMDB…"
  const off = usePlayerStore((s) => s.tmdbStatus?.enabled === false);
  const [attempt, setAttempt] = useState(0);
  const [answered, setAnswered] = useState<{ request: object; answer: TitleAnswer } | null>(null);

  // A new object per query, profile and attempt
  const request = useMemo(
    () =>
      off || playlistId === null || text.length < MIN_QUERY_LENGTH
        ? null
        : { playlistId, text, attempt },
    [off, playlistId, text, attempt]
  );

  useEffect(() => {
    if (!request) return;
    let current = true;
    const settle = (answer: TitleAnswer) => {
      if (current) setAnswered({ request, answer });
    };
    const timer = setTimeout(() => {
      searchTmdbTitles(request.playlistId, request.text)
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
  }, [request]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const answer = request && answered?.request === request ? answered.answer : null;
  return {
    status: off && text !== '' ? 'off' : !request ? 'idle' : (answer?.status ?? 'loading'),
    movies: answer?.movies ?? NO_HITS,
    series: answer?.series ?? NO_HITS,
    retry,
  };
}
