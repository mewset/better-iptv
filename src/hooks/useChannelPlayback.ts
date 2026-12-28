import { useCallback, useEffect } from 'react';
import { usePlayerStore } from '../stores/player-store';
import {
  playChannel as tauriPlayChannel,
  getPlaybackStatus,
  playEpisodeWithSeason,
  playSeriesEpisodes,
  playerState,
  type PlaybackStatus,
  type PlaylistEpisode,
} from '../lib/tauri';
import { logger } from '../lib/logger';
import { errorText } from '../lib/errorText';
import { beginPlaybackStart, endPlaybackStart } from '../lib/playGuard';
import type { Channel, Playlist } from '../types';
import { useProgressStore } from '../stores/progress-store';
import { useWatchLaterStore } from '../stores/watch-later-store';
import { progressKey, resumeSecs } from '../lib/watchProgress';
import { useNowPlayingStore, type QueuedSeries } from '../stores/now-playing-store';

/**
 * Hook result for channel playback
 */
interface UseChannelPlaybackResult {
  /** Currently playing channel */
  currentChannel: Channel | null;
  /** Whether playback is active */
  isPlaying: boolean;
  /** Play a channel (or open series view for series content) */
  play: (channel: Channel) => Promise<{ type: 'series'; channel: Channel } | void>;
  /** Stop current playback (the store's `stopPlayback`; never rejects) */
  stop: () => Promise<void>;
  /** Play episode(s) from a series */
  playEpisode: (
    episodeId: string,
    extension: string,
    title: string,
    playlist: Playlist,
    remainingEpisodes?: PlaylistEpisode[],
    seriesChannelId?: number,
    startSecs?: number,
    /** The series and its queue as the dock names them */
    queued?: QueuedSeries
  ) => Promise<void>;
  /** Play stored M3U episodes by database id, in the order given */
  playLocalEpisodes: (
    episodeIds: number[],
    title: string,
    startSecs?: number,
    queued?: QueuedSeries
  ) => Promise<void>;
}

/** Why mpv exited by itself, after "Couldn't play X." in the toast. */
const FAILURE_TEXT: Record<NonNullable<PlaybackStatus['failure']>, string> = {
  // mpv's exit code says only that the stream did not open: a dead address,
  // no network and a refusal by the provider all look the same
  stream:
    'The stream could not be opened. Your connection may be down, or the provider refused it, e.g. because your line is already in use.',
  player: 'mpv could not start. Check the video settings in Settings → Playback, or update mpv.',
};

/**
 * What the dock shows while episodes play. Every successful start sets what
 * is playing, and an episode has no row in `channels` (its id belongs to the
 * provider or to series_episodes), so it gets a virtual channel.
 */
function episodeChannel(title: string): Channel {
  return { id: -1, name: title, content_type: 'series', is_favorite: false };
}

/** The dock's record of episodes that started: their series and queue. */
function recordEpisodes(queued: QueuedSeries | undefined) {
  useNowPlayingStore.getState().setInfo(queued ? { kind: 'episode', ...queued } : null);
}

/**
 * Custom hook for channel playback management
 *
 * Consolidates:
 * - Play/stop channel logic
 * - MPV status polling
 * - Episode/series playback
 *
 * What the playing channel shows comes from `useNowNext`, which always asks
 * for it.
 */
export function useChannelPlayback(): UseChannelPlaybackResult {
  const currentChannel = usePlayerStore((s) => s.currentChannel);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const setCurrentChannel = usePlayerStore((s) => s.setCurrentChannel);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);
  const stopPlayback = usePlayerStore((s) => s.stopPlayback);
  const playbackEnded = usePlayerStore((s) => s.playbackEnded);
  const showToast = usePlayerStore((s) => s.showToast);

  // Poll MPV playback status to detect when player is closed externally
  useEffect(() => {
    if (!isPlaying) return;

    const interval = setInterval(async () => {
      try {
        const status = await getPlaybackStatus();
        if (!status.playing) {
          // MPV exited: closed by the user, or it failed, which used to look
          // like nothing happened at all.
          if (status.failure) {
            const name = usePlayerStore.getState().currentChannel?.name ?? 'this stream';
            showToast(`Couldn't play ${name}. ${FAILURE_TEXT[status.failure]}`);
          }
          playbackEnded();
          useNowPlayingStore.getState().setInfo(null);
        } else {
          // The dock follows the player: paused (also from MPV itself), and
          // which episode of a queue plays. An answer about what a start has
          // replaced meanwhile is dropped.
          const asked = useNowPlayingStore.getState().info;
          const player = await playerState().catch(() => null);
          const dock = useNowPlayingStore.getState();
          if (
            player &&
            dock.info === asked &&
            (player.paused !== dock.paused || player.playlist_pos !== dock.playlistPos)
          ) {
            dock.setPlayer(player.paused, player.playlist_pos);
          }
        }
      } catch (err) {
        logger.error('Failed to check playback status:', err);
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [isPlaying, playbackEnded, showToast]);

  // Watch progress: the backend saves it every few seconds while a film or
  // episode plays; reload it then, when playback starts or stops, and on a
  // profile switch. Watch later follows it, since a watched film leaves that
  // list.
  const playlistId = usePlayerStore((s) => s.currentPlaylist?.id ?? null);
  const loadProgress = useProgressStore((s) => s.load);
  const loadWatchLater = useWatchLaterStore((s) => s.load);
  // The list of the profile that is left goes at once, not when the progress
  // of the next one has loaded
  useEffect(() => () => void loadWatchLater(null), [playlistId, loadWatchLater]);
  useEffect(() => {
    let current = true;
    const reload = async () => {
      await loadProgress(playlistId);
      // A later run of this effect, perhaps for another profile, loads its own
      if (current) await loadWatchLater(playlistId);
    };
    void reload();
    const interval =
      isPlaying && playlistId !== null ? setInterval(() => void reload(), 15_000) : undefined;
    return () => {
      current = false;
      clearInterval(interval);
    };
  }, [isPlaying, playlistId, loadProgress, loadWatchLater]);

  // Play a channel
  const play = useCallback(
    async (channel: Channel): Promise<{ type: 'series'; channel: Channel } | void> => {
      // If it's a series, signal to open series view
      if (channel.content_type === 'series') {
        return { type: 'series', channel };
      }

      // The playing card's button is a stop, and a stop is never gated.
      if (currentChannel?.id === channel.id && isPlaying) {
        await stopPlayback();
        return;
      }

      if (!beginPlaybackStart()) return;
      try {
        // A film picks up where it was left ("Start over" forgets that first)
        const start =
          channel.content_type === 'vod'
            ? resumeSecs(useProgressStore.getState().index.byKey.get(progressKey(channel.id)))
            : undefined;
        const opened = await tauriPlayChannel(channel.id, start);
        if (opened === 'main') {
          setCurrentChannel(channel);
          useNowPlayingStore
            .getState()
            .setInfo({ kind: channel.content_type === 'live' ? 'live' : 'film', channel });
          setIsPlaying(true);
        }
      } catch (err) {
        logger.error('Failed to play channel:', err);
        showToast(`Couldn't start ${channel.name}: ${errorText(err)}`);
        throw err;
      } finally {
        endPlaybackStart();
      }
    },
    [currentChannel, isPlaying, setCurrentChannel, setIsPlaying, stopPlayback, showToast]
  );

  // Play episode(s) from a series
  const playEpisode = useCallback(
    async (
      episodeId: string,
      extension: string,
      title: string,
      playlist: Playlist,
      remainingEpisodes?: PlaylistEpisode[],
      seriesChannelId?: number,
      startSecs?: number,
      queued?: QueuedSeries
    ) => {
      if (!playlist.url || !playlist.xtream_username || !playlist.xtream_password) {
        logger.error('Missing Xtream credentials');
        throw new Error('Missing Xtream credentials');
      }

      if (!beginPlaybackStart()) return;
      try {
        // The rest of the season when known, otherwise just this episode;
        // the backend builds the stream URLs either way.
        const season = remainingEpisodes !== undefined && remainingEpisodes.length > 0;
        const opened = await playEpisodeWithSeason(
          playlist.url,
          playlist.xtream_username,
          playlist.xtream_password,
          season ? remainingEpisodes : [{ id: episodeId, title, extension }],
          seriesChannelId,
          startSecs
        );
        if (opened === 'main') {
          setCurrentChannel(episodeChannel(title));
          recordEpisodes(queued);
          setIsPlaying(true);
        }
      } catch (err) {
        logger.error('Failed to play episode:', err);
        showToast(`Couldn't start ${title}: ${errorText(err)}`);
        throw err;
      } finally {
        endPlaybackStart();
      }
    },
    [setCurrentChannel, setIsPlaying, showToast]
  );

  // Play stored M3U episodes (grouped at import) by database id
  const playLocalEpisodes = useCallback(
    async (episodeIds: number[], title: string, startSecs?: number, queued?: QueuedSeries) => {
      if (!beginPlaybackStart()) return;
      try {
        const opened = await playSeriesEpisodes(episodeIds, startSecs);
        if (opened === 'main') {
          setCurrentChannel(episodeChannel(title));
          recordEpisodes(queued);
          setIsPlaying(true);
        }
      } catch (err) {
        logger.error('Failed to play local episodes:', err);
        showToast(`Couldn't start ${title}: ${errorText(err)}`);
        throw err;
      } finally {
        endPlaybackStart();
      }
    },
    [setCurrentChannel, setIsPlaying, showToast]
  );

  return {
    currentChannel,
    isPlaying,
    play,
    stop: stopPlayback,
    playEpisode,
    playLocalEpisodes,
  };
}
