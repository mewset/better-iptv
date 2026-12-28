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

export async function reloadAfterPlaylistRefresh(playlistId: number): Promise<void> {
  const store = usePlayerStore.getState;

  try {
    store().setPlaylists(await getPlaylists());
  } catch (err) {
    logger.debug('Failed to reload playlists after refresh:', err);
  }

  if (store().currentPlaylist?.id !== playlistId) return;
  try {
    const freshChannels = await getChannels(playlistId);
    // A switch while the fetch was in flight: these are the old profile's channels
    if (store().currentPlaylist?.id !== playlistId) return;
    store().setChannels(freshChannels);
    usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 }));
  } catch (err) {
    logger.error('Failed to reload channels after refresh:', err);
    // The old rows stay, and so does the list that was read for them
    return;
  }
  // After the channels, which "Now in your library" points to
  if (store().currentPlaylist?.id !== playlistId) return;
  await useWatchLaterStore.getState().load(playlistId);
}
