import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useChannelPlayback } from '../../hooks/useChannelPlayback';
import { usePlayerStore } from '../../stores/player-store';
import {
  playSeriesEpisodes,
  playChannel,
  playEpisodeWithSeason,
  getPlaybackStatus,
  playerState,
  stopPlayback,
  getWatchLater,
  getWatchProgress,
  type WatchLaterItem,
  type WatchProgress,
} from '../../lib/tauri';
import { useNowPlayingStore } from '../../stores/now-playing-store';
import { resetPlaybackGuard } from '../../lib/playGuard';
import { useProgressStore } from '../../stores/progress-store';
import { useWatchLaterStore } from '../../stores/watch-later-store';
import { indexProgress } from '../../lib/watchProgress';
import type { Channel, Playlist } from '../../types';

vi.mock('../../lib/tauri', () => ({
  playChannel: vi.fn(),
  stopPlayback: vi.fn(),
  getPlaybackStatus: vi.fn().mockResolvedValue({ playing: false, failure: null }),
  playEpisodeWithSeason: vi.fn(),
  playSeriesEpisodes: vi.fn().mockResolvedValue('main'),
  playerState: vi.fn().mockResolvedValue(null),
  getWatchProgress: vi.fn().mockResolvedValue([]),
  getWatchLater: vi.fn().mockResolvedValue([]),
}));

describe('useChannelPlayback.playLocalEpisodes', () => {
  beforeEach(() => {
    vi.mocked(playSeriesEpisodes).mockClear();
    vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: false, failure: null });
    resetPlaybackGuard();
    usePlayerStore.setState({
      currentChannel: null,
      isPlaying: false,
    });
  });

  it('queues the ids in order and marks playback active', async () => {
    const { result } = renderHook(() => useChannelPlayback());

    await act(async () => {
      await result.current.playLocalEpisodes([31, 32, 33], 'Pilot');
    });

    expect(playSeriesEpisodes).toHaveBeenCalledWith([31, 32, 33], undefined);
    const state = usePlayerStore.getState();
    expect(state.isPlaying).toBe(true);
    expect(state.currentChannel?.name).toBe('Pilot');
    expect(state.currentChannel?.content_type).toBe('series');
  });

  it('rethrows and leaves playback state alone when the backend fails', async () => {
    vi.mocked(playSeriesEpisodes).mockRejectedValueOnce(new Error('mpv missing'));
    const { result } = renderHook(() => useChannelPlayback());

    await expect(
      act(async () => {
        await result.current.playLocalEpisodes([31], 'Pilot');
      })
    ).rejects.toThrow('mpv missing');

    expect(usePlayerStore.getState().isPlaying).toBe(false);
    expect(usePlayerStore.getState().toast?.message).toBe("Couldn't start Pilot: mpv missing");
  });
});

const svt1: Channel = {
  id: 1,
  name: 'SVT1',
  content_type: 'live',
  is_favorite: false,
};
const tv4: Channel = { id: 2, name: 'TV4', content_type: 'live', is_favorite: false };

describe('useChannelPlayback start guard and failure toast', () => {
  beforeEach(() => {
    vi.mocked(playChannel).mockReset().mockResolvedValue('main');
    vi.mocked(stopPlayback).mockReset().mockResolvedValue(undefined);
    vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: true, failure: null });
    resetPlaybackGuard();
    usePlayerStore.setState({ currentChannel: null, isPlaying: false, toast: null });
  });

  it('starts once when Play is pressed four times in the same second', async () => {
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await Promise.all([
        result.current.play(svt1),
        result.current.play(svt1),
        result.current.play(svt1),
        result.current.play(svt1),
      ]);
    });
    expect(playChannel).toHaveBeenCalledTimes(1);
  });

  it('a refused start shows the reason the backend gave', async () => {
    vi.mocked(playChannel).mockRejectedValue({
      code: 'MpvNotFound',
      details: 'mpv is not installed.',
    });
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.play(svt1).catch(() => {});
    });
    expect(usePlayerStore.getState().toast?.message).toBe(
      "Couldn't start SVT1: mpv is not installed."
    );
    expect(usePlayerStore.getState().currentChannel).toBeNull();
  });

  it('Stop leaves nothing current', async () => {
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.play(svt1);
    });
    await act(async () => {
      await result.current.stop();
    });
    expect(stopPlayback).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().isPlaying).toBe(false);
    expect(usePlayerStore.getState().currentChannel).toBeNull();
  });

  it('a start in an extra window leaves the dock on the window it follows', async () => {
    usePlayerStore.setState({ currentChannel: svt1, isPlaying: true });
    vi.mocked(playChannel).mockResolvedValueOnce('extra');
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.play(tv4);
    });
    expect(playChannel).toHaveBeenCalledWith(2, undefined);
    expect(usePlayerStore.getState().currentChannel).toEqual(svt1);
    expect(usePlayerStore.getState().isPlaying).toBe(true);
  });

  it('a click on the playing card stops it, also right after the start', async () => {
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.play(svt1);
    });
    // Well inside the start cooldown: a stop is never held back by it.
    await act(async () => {
      await result.current.play(svt1);
    });
    expect(stopPlayback).toHaveBeenCalledTimes(1);
    expect(playChannel).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().isPlaying).toBe(false);
    expect(usePlayerStore.getState().currentChannel).toBeNull();
  });

  it('a stop does not hold up the next start', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useChannelPlayback());
      await act(async () => {
        await result.current.play(svt1);
      });
      // Past the cooldown of that start; the stop must not begin a new one.
      vi.setSystemTime(Date.now() + 2500);
      await act(async () => {
        await result.current.play(svt1);
      });
      await act(async () => {
        await result.current.play(tv4);
      });
      expect(playChannel).toHaveBeenLastCalledWith(2, undefined);
      expect(usePlayerStore.getState().currentChannel?.name).toBe('TV4');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a toast when MPV exits because the stream failed', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useChannelPlayback());
      await act(async () => {
        await result.current.play(svt1);
      });
      vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: false, failure: 'stream' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      const toast = usePlayerStore.getState().toast;
      expect(toast?.message).toBe(
        "Couldn't play SVT1. The stream could not be opened. Your connection may be down, or the provider refused it, e.g. because your line is already in use."
      );
      expect(usePlayerStore.getState().isPlaying).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when it was mpv itself that could not start', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useChannelPlayback());
      await act(async () => {
        await result.current.play(svt1);
      });
      vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: false, failure: 'player' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(usePlayerStore.getState().toast?.message).toBe(
        "Couldn't play SVT1. mpv could not start. Check the video settings in Settings → Playback, or update mpv."
      );
      expect(usePlayerStore.getState().currentChannel).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the dock follows the player: paused, and which entry plays', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useChannelPlayback());
      await act(async () => {
        await result.current.play(svt1);
      });
      expect(useNowPlayingStore.getState().info).toEqual({ kind: 'live', channel: svt1 });
      vi.mocked(playerState).mockResolvedValue({ paused: true, playlist_pos: 2 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(useNowPlayingStore.getState()).toMatchObject({ paused: true, playlistPos: 2 });

      // Ended: the dock forgets what played
      vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: false, failure: null });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(useNowPlayingStore.getState().info).toBeNull();
    } finally {
      vi.mocked(playerState).mockResolvedValue(null);
      vi.useRealTimers();
    }
  });

  it("drops the player's answer about what a start replaced meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useChannelPlayback());
      await act(async () => {
        await result.current.play(svt1);
      });
      // The old player answers only after the next start
      let answer!: (state: { paused: boolean; playlist_pos: number }) => void;
      vi.mocked(playerState).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      const tv4: Channel = { ...svt1, id: 2, name: 'TV4' };
      await act(async () => {
        await result.current.play(tv4);
      });
      await act(async () => answer({ paused: true, playlist_pos: 3 }));
      expect(useNowPlayingStore.getState()).toMatchObject({
        info: { kind: 'live', channel: tv4 },
        paused: false,
        playlistPos: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no toast when MPV was simply closed', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useChannelPlayback());
      await act(async () => {
        await result.current.play(svt1);
      });
      vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: false, failure: null });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(usePlayerStore.getState().toast).toBeNull();
      expect(usePlayerStore.getState().isPlaying).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useChannelPlayback sends ids and episodes, never stream URLs', () => {
  const xtream: Playlist = {
    id: 3,
    name: 'IPTV',
    url: 'http://p.example:8080/',
    auto_refresh: false,
    xtream_username: 'alice',
    xtream_password: 's3cret',
  };

  beforeEach(() => {
    vi.mocked(playChannel).mockReset().mockResolvedValue('main');
    vi.mocked(playEpisodeWithSeason).mockReset().mockResolvedValue('main');
    vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: true, failure: null });
    resetPlaybackGuard();
    usePlayerStore.setState({ currentChannel: null, isPlaying: false, toast: null });
  });

  it('plays a channel by its id', async () => {
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.play(svt1);
    });
    expect(playChannel).toHaveBeenCalledWith(1, undefined);
  });

  it('starts a film where it was left', async () => {
    const film: Channel = { id: 4, name: 'Heat', content_type: 'vod', is_favorite: false };
    const entries = [
      {
        channel_id: 4,
        episode_id: '',
        position_secs: 1234,
        duration_secs: 6000,
        watched: false,
        updated_at: 1,
        played_at: 1,
      },
    ];
    const { result } = renderHook(() => useChannelPlayback());
    // After mounting: with no profile, the hook clears progress on mount
    useProgressStore.setState({ playlistId: null, entries, index: indexProgress(entries) });
    await act(async () => {
      await result.current.play(film);
    });
    expect(playChannel).toHaveBeenLastCalledWith(4, 1234);
    useProgressStore.setState({ playlistId: null, entries: [], index: indexProgress([]) });
  });

  it('plays a single episode through the episode path, not a URL built here', async () => {
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.playEpisode('901', 'mkv', 'Pilot', xtream);
    });
    expect(playChannel).not.toHaveBeenCalled();
    expect(playEpisodeWithSeason).toHaveBeenCalledWith(
      'http://p.example:8080/',
      'alice',
      's3cret',
      [{ id: '901', title: 'Pilot', extension: 'mkv' }],
      undefined,
      undefined
    );
    expect(usePlayerStore.getState().currentChannel).toEqual({
      id: -1,
      name: 'Pilot',
      content_type: 'series',
      is_favorite: false,
    });
    expect(usePlayerStore.getState().isPlaying).toBe(true);
  });

  it('plays the rest of the season when it is known', async () => {
    const rest = [
      { id: '901', title: 'Pilot', extension: 'mkv' },
      { id: '902', title: 'Two', extension: 'mkv' },
    ];
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.playEpisode('901', 'mkv', 'Pilot', xtream, rest);
    });
    expect(playEpisodeWithSeason).toHaveBeenCalledWith(
      'http://p.example:8080/',
      'alice',
      's3cret',
      rest,
      undefined,
      undefined
    );
  });

  it('a refused episode start shows the reason the backend gave', async () => {
    vi.mocked(playEpisodeWithSeason).mockRejectedValue({
      code: 'Network',
      details: 'The provider did not answer.',
    });
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.playEpisode('901', 'mkv', 'Pilot', xtream).catch(() => {});
    });
    expect(usePlayerStore.getState().toast?.message).toBe(
      "Couldn't start Pilot: The provider did not answer."
    );
  });

  it('an episode start in an extra window leaves the dock alone', async () => {
    vi.mocked(playEpisodeWithSeason).mockResolvedValueOnce('extra');
    usePlayerStore.setState({ currentChannel: svt1, isPlaying: true });
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.playEpisode('901', 'mkv', 'Pilot', xtream);
    });
    expect(usePlayerStore.getState().currentChannel).toEqual(svt1);
  });

  it('an episode start gives the dock its series and queue', async () => {
    const series: Channel = { id: 10, name: 'Show', content_type: 'series', is_favorite: false };
    const queued = { series, queue: [{ id: '901', code: 'S1 E1', name: 'Pilot' }] };
    useNowPlayingStore.getState().setPlayer(true, 4);
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.playEpisode(
        '901',
        'mkv',
        'Pilot',
        xtream,
        undefined,
        10,
        undefined,
        queued
      );
    });
    expect(useNowPlayingStore.getState()).toMatchObject({
      info: { kind: 'episode', ...queued },
      paused: false,
      playlistPos: 0,
    });
  });

  it('a season start replaces what was playing in the dock', async () => {
    const rest = [
      { id: '901', title: 'Pilot', extension: 'mkv' },
      { id: '902', title: 'Two', extension: 'mkv' },
    ];
    usePlayerStore.setState({ currentChannel: svt1, isPlaying: true });
    const { result } = renderHook(() => useChannelPlayback());
    await act(async () => {
      await result.current.playEpisode('901', 'mkv', 'Pilot', xtream, rest);
    });
    expect(usePlayerStore.getState().currentChannel).toEqual({
      id: -1,
      name: 'Pilot',
      content_type: 'series',
      is_favorite: false,
    });
    expect(usePlayerStore.getState().isPlaying).toBe(true);
  });
});

describe('useChannelPlayback and Watch later', () => {
  const profile = (id: number): Playlist => ({ id, name: `P${id}`, auto_refresh: false });
  const items = () => useWatchLaterStore.getState().items;

  beforeEach(() => {
    vi.mocked(getWatchLater).mockReset().mockResolvedValue([]);
    vi.mocked(getWatchProgress).mockReset().mockResolvedValue([]);
    vi.mocked(getPlaybackStatus).mockResolvedValue({ playing: true, failure: null });
    useWatchLaterStore.setState(useWatchLaterStore.getInitialState(), true);
    useProgressStore.setState(useProgressStore.getInitialState(), true);
    usePlayerStore.setState({
      currentPlaylist: profile(1),
      currentChannel: null,
      isPlaying: false,
    });
  });
  afterEach(() => {
    // Before the store is reset, or the hook would follow it
    cleanup();
    vi.useRealTimers();
    usePlayerStore.setState({ currentPlaylist: null, isPlaying: false });
  });

  it('loads the list once the progress has loaded', async () => {
    let answer: (entries: WatchProgress[]) => void = () => {};
    vi.mocked(getWatchProgress).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderHook(() => useChannelPlayback());
    await act(async () => {});
    expect(getWatchLater).not.toHaveBeenCalled();
    await act(async () => answer([]));
    expect(vi.mocked(getWatchLater).mock.calls).toEqual([[1]]);
  });

  it('reloads it while something plays, and when that stops', async () => {
    vi.useFakeTimers();
    usePlayerStore.setState({ isPlaying: true });
    renderHook(() => useChannelPlayback());
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(getWatchLater).toHaveBeenCalledTimes(2);
    await act(async () => usePlayerStore.setState({ isPlaying: false }));
    expect(getWatchLater).toHaveBeenCalledTimes(3);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(getWatchLater).toHaveBeenCalledTimes(3);
  });

  it('drops the old list at a profile switch and never loads it again', async () => {
    vi.mocked(getWatchLater).mockResolvedValue([
      { id: 1, title: 'Dune', channel_ids: [10] } as WatchLaterItem,
    ]);
    renderHook(() => useChannelPlayback());
    await act(async () => {});
    expect(items()).toHaveLength(1);

    const answers: Array<(entries: WatchProgress[]) => void> = [];
    vi.mocked(getWatchProgress).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    );
    vi.mocked(getWatchLater).mockClear();
    await act(async () => usePlayerStore.setState({ currentPlaylist: profile(2) }));
    expect(items()).toEqual([]);
    await act(async () => usePlayerStore.setState({ currentPlaylist: profile(3) }));
    // Profile 3 answers first; the late answer for 2 must not bring its list
    await act(async () => answers[1]([]));
    await act(async () => answers[0]([]));
    expect(vi.mocked(getWatchLater).mock.calls).toEqual([[3]]);
    expect(useWatchLaterStore.getState().playlistId).toBe(3);
  });
});
