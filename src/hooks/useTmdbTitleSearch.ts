import { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../stores/player-store';
import { searchTmdbTitles, type TitleHit } from '../lib/tauri';
import { logger } from '../lib/logger';

/** How long the search box must rest: everyone without a key of their own shares one. */
const TMDB_PAUSE_MS = 500;
const MIN_QUERY_LENGTH = 2;

export type TmdbSearchStatus = 'idle' | 'loading' | 'ok' | 'off' | 'error';

interface TitleAnswer {
  status: 'ok' | 'off' | 'error';
  movies: TitleHit[];
  series: TitleHit[];
}

const NO_HITS: TitleHit[] = [];
/** The answers of one search, by the question they answer. */
type Answers = ReadonlyMap<string, TitleAnswer>;
const NO_ANSWERS: Answers = new Map();

/**
 * Movies and series on TMDB for a search. TMDB is asked about `typed`, what
 * the search box holds, once it has rested. What comes back is the answer for
 * `shown`, the query whose library results are on screen, which can be a
 * little behind: until there is one the status is `loading`.
 *
 * An answer lives as long as the search it was asked in, so an edit taken
 * back finds it again. An emptied box (the caller empties `typed` where there
 * is nothing to search) or another profile ends the search: the library may
 * have changed before the next one, and a failure is worth another try.
 */
export function useTmdbTitleSearch(
  typed: string,
  playlistId: number | null,
  shown: string
): { status: TmdbSearchStatus; movies: TitleHit[]; series: TitleHit[]; retry: () => void } {
  // Known from boot: without it every key would flash "Searching TMDB…"
  const off = usePlayerStore((s) => s.tmdbStatus?.enabled === false);
  // Which rows are a title is part of the answer, so a refresh outdates it,
  // and so does a match corrected by hand
  const refreshes = usePlayerStore((s) => s.playlistRefreshes);
  const matchChanges = usePlayerStore((s) => s.matchChanges);
  const [answers, setAnswers] = useState(NO_ANSWERS);

  const text = typed.trim();
  const open = text !== '';
  // The old answers go where a search begins, not where one ends: the results
  // of an emptied box stay on screen for a moment, and TMDB's go with them
  const [search, setSearch] = useState({ number: 0, open: false, playlistId });
  if (search.open !== open || search.playlistId !== playlistId) {
    const begins = open || search.playlistId !== playlistId;
    setSearch({ number: search.number + (begins ? 1 : 0), open, playlistId });
    if (begins) setAnswers(NO_ANSWERS);
  }

  /** Names the question a query stands for now; null when there is none to ask. */
  const keyOf = (query: string) =>
    off || playlistId === null || query.trim().length < MIN_QUERY_LENGTH
      ? null
      : `${search.number}\n${refreshes}\n${matchChanges}\n${query.trim()}`;

  const key = keyOf(typed);
  const answered = key !== null && answers.has(key);
  // The questions TMDB has not answered yet. None is asked twice, and each
  // answer is kept under its own question, whatever was typed since
  const pending = useRef(new Set<string>());
  useEffect(() => {
    const asking = pending.current;
    if (key === null || playlistId === null || answered || asking.has(key)) return;
    const settle = (answer: TitleAnswer) => {
      asking.delete(key);
      setAnswers((all) => new Map(all).set(key, answer));
    };
    const timer = setTimeout(() => {
      asking.add(key);
      searchTmdbTitles(playlistId, text)
        .then(({ enabled, movies, series }) =>
          settle({ status: enabled ? 'ok' : 'off', movies, series })
        )
        .catch((err) => {
          logger.warn('TMDB title search failed:', err);
          settle({ status: 'error', movies: NO_HITS, series: NO_HITS });
        });
    }, TMDB_PAUSE_MS);
    return () => clearTimeout(timer);
    // `typed`, not only its trimmed text: every edit starts the wait anew
  }, [key, answered, playlistId, typed, text]);

  const shownKey = keyOf(shown);
  const current = shownKey === null ? undefined : answers.get(shownKey);
  /** Forgets the answer on screen, which asks for a new one. */
  const retry = useCallback(
    () => setAnswers((all) => new Map([...all].filter(([k]) => k !== shownKey))),
    [shownKey]
  );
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
