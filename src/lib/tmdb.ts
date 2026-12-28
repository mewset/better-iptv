import type { TmdbCard, TmdbDetails, TmdbStatus } from './tauri';

export const TMDB_CARD_EVENT = 'tmdb-card';
export const TMDB_BACKGROUND_PROGRESS_EVENT = 'tmdb-background-progress';

/** Payload of the `tmdb-card` Tauri event. */
export interface TmdbCardEvent {
  channel_ids: number[];
  card: TmdbCard;
}

/** Payload of the `tmdb-background-progress` Tauri event, one per finished title. */
export interface TmdbBackgroundProgress {
  done: number;
  total: number;
  running: boolean;
}

/** The Settings progress line: nothing before the first scan of the session. */
export function backgroundProgressLine(progress: TmdbBackgroundProgress | null): string {
  if (!progress) return '';
  if (progress.running) return `Fetched ${progress.done} of ${progress.total} titles`;
  if (progress.total > 0 && progress.done === progress.total) return 'Library up to date';
  return '';
}

/** "857 votes", "12k votes", "1.2M votes": a TMDB vote count, compact. */
export function votesText(votes: number): string {
  const compact = new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(votes);
  return `${compact.toLowerCase()} ${votes === 1 ? 'vote' : 'votes'}`;
}

function ratingText(rating: number | null): string | null {
  return rating == null ? null : `★ ${rating.toFixed(1)}`;
}

/** "2010 · ★ 8.2", either half alone, or the fallback (the provider group). */
export function metaLine(
  card: Pick<TmdbCard, 'year' | 'rating'> | undefined,
  fallback: string
): string {
  if (!card) return fallback;
  const parts = [card.year ? String(card.year) : null, ratingText(card.rating)].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : fallback;
}

/** Hero variant: year · up to three genres · rating. */
export function heroMetaLine(card: TmdbCard | undefined, fallback: string): string {
  if (!card) return fallback;
  const genres = card.genres.slice(0, 3).join(', ');
  const parts = [
    card.year ? String(card.year) : null,
    genres || null,
    ratingText(card.rating),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : fallback;
}

/** On a title's page: "2010 · Drama, Thriller · 138 min · ★ 8.2" from whatever is known. */
export function detailMetaLine(d: TmdbDetails | null, fallbackYear?: string): string {
  const parts = [
    d?.year ? String(d.year) : (fallbackYear ?? null),
    d && d.genres.length > 0 ? d.genres.slice(0, 3).join(', ') : null,
    d?.runtime_minutes ? `${d.runtime_minutes} min` : null,
    ratingText(d?.rating ?? null),
  ].filter(Boolean);
  return parts.join(' · ');
}

/** The grid card for a title whose details just arrived (manual re-match). */
export function cardFromDetails(channelId: number, d: TmdbDetails): TmdbCard | null {
  if (!d.matched || d.tmdb_id == null) return null;
  return {
    channel_id: channelId,
    tmdb_id: d.tmdb_id,
    title: d.title ?? '',
    year: d.year,
    rating: d.rating,
    // Details carry the w780 poster; the grid uses w342.
    poster_url: d.poster_url ? d.poster_url.replace('/w780/', '/w342/') : null,
    backdrop_url: d.backdrop_url,
    genres: d.genres,
  };
}

/** Home is available when TMDB is on, has the user's own key and scans in the background. */
export function homeGateOpen(status: TmdbStatus | null): boolean {
  return Boolean(status?.enabled && status.has_user_key && status.background_enrich);
}
