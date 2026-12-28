import type { WatchLaterItem } from '../lib/tauri';

/** A saved film the library has as channel `id * 10`. */
export function savedItem(
  id: number,
  title: string,
  extra: Partial<WatchLaterItem> = {}
): WatchLaterItem {
  return {
    id,
    playlist_id: 1,
    content_type: 'vod',
    tmdb_id: id * 100,
    lib_key: null,
    title,
    original_title: null,
    year: 2026,
    alt_titles: [],
    poster_path: null,
    four_k: false,
    state: 'seen',
    added_at: '2026-12-28 10:00:00',
    poster_url: null,
    channel_ids: [id * 10],
    ...extra,
  };
}

/** A saved film the library does not have. */
export const waitingItem = (id: number, title: string, extra: Partial<WatchLaterItem> = {}) =>
  savedItem(id, title, { state: 'waiting', channel_ids: [], ...extra });
