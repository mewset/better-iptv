/**
 * What a host of RefreshModal does once a playlist was refreshed: reload the
 * profile list, which carries each profile's refresh date, and the channels
 * and Watch later if the refreshed profile is the one on screen. Shared by
 * Settings > General, Settings > Profiles and the "Playlist update
 * available" prompt, so a refresh from any of them shows the same result.
 */
import { usePlayerStore } from '../stores/player-store';
import { useWatchLaterStore } from '../stores/watch-later-store';
import { getChannels, getPlaylists } from './tauri';
import { logger } from './logger';
import type { Channel } from '../types';

export async function reloadAfterPlaylistRefresh(playlistId: number): Promise<void> {
  const store = usePlayerStore.getState;

  try {
    store().setPlaylists(await getPlaylists());
  } catch (err) {
    logger.debug('Failed to reload playlists after refresh:', err);
  }

  if (store().currentPlaylist?.id !== playlistId) return;
  let freshChannels: Channel[] | null = null;
  try {
    freshChannels = await getChannels(playlistId);
  } catch (err) {
    logger.error('Failed to reload channels after refresh:', err);
  }
  // A switch while the fetch was in flight: these are the old profile's channels
  if (store().currentPlaylist?.id !== playlistId) return;
  // Whatever is held by channel id is of the old library, whose ids can be
  // other titles' now
  usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 }));
  store().clearTmdbCards();
  if (freshChannels) store().setChannels(freshChannels);
  // So are the rows on screen: this takes them down, and shows an error with
  // a Retry if the new ones still cannot be read
  else await store().loadChannels(playlistId);
  // After the channels, which "Now in your library" points to
  if (store().currentPlaylist?.id !== playlistId) return;
  await useWatchLaterStore.getState().load(playlistId);
}
