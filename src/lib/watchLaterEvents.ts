import { listen } from '@tauri-apps/api/event';
import { usePlayerStore } from '../stores/player-store';
import { useProgressStore } from '../stores/progress-store';
import { reloadWatchLater, useWatchLaterStore } from '../stores/watch-later-store';
import {
  WATCH_LATER_CHANGED_EVENT,
  WATCH_LATER_WATCHED_EVENT,
  type SavedTitle,
  type WatchLaterChanged,
} from './tauri';
import { TMDB_CARD_EVENT, type TmdbCardEvent } from './tmdb';

/**
 * What the backend tells about Watch later on its own: the list changed,
 * playback finished a saved film, or a TMDB match may have found a title
 * that is waited for. Returns its stop.
 */
export function startWatchLaterEvents(): () => void {
  const onScreen = (playlistId: number) =>
    playlistId === usePlayerStore.getState().currentPlaylist?.id;
  const listeners = [
    listen<WatchLaterChanged>(WATCH_LATER_CHANGED_EVENT, ({ payload }) => {
      if (onScreen(payload.playlist_id)) void reloadWatchLater();
    }),
    listen<SavedTitle>(WATCH_LATER_WATCHED_EVENT, ({ payload }) => {
      if (!onScreen(payload.playlist_id)) return;
      void useWatchLaterStore.getState().leftWatched(payload);
      void useProgressStore.getState().load(payload.playlist_id);
    }),
    listen<TmdbCardEvent>(TMDB_CARD_EVENT, ({ payload }) => {
      const { items } = useWatchLaterStore.getState();
      if (items.some((i) => i.state === 'waiting' && i.tmdb_id === payload.card.tmdb_id)) {
        void reloadWatchLater();
      }
    }),
  ];
  return () => {
    for (const listener of listeners) void listener.then((unlisten) => unlisten());
  };
}
