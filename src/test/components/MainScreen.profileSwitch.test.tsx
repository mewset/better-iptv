import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import type { Channel, Playlist } from '../../types';
import { resetPlaybackGuard } from '../../lib/playGuard';
import { renderSettled } from '../renderSettled';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

// jsdom has no layout, so the real virtualiser would render no rows. This
// stand-in renders every row, which is all a behaviour test needs.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 300 })),
    getTotalSize: () => count * 300,
    measureElement: () => {},
    measure: () => {},
    // Every row is in view; null for an empty list, like the real one
    range: count > 0 ? { startIndex: 0, endIndex: count - 1 } : null,
  }),
}));

const home: Playlist = {
  id: 1,
  name: 'Home',
  url: 'http://home.example',
  auto_refresh: false,
  xtream_username: 'user',
  xtream_password: 'pass',
};
const cabin: Playlist = {
  id: 2,
  name: 'Cabin',
  url: 'http://cabin.example/list.m3u',
  auto_refresh: false,
};

const theBear: Channel = {
  id: 42,
  name: 'The Bear',
  content_type: 'series',
  is_favorite: false,
};

const seriesInfo = {
  info: { name: 'The Bear', plot: 'A chef.', genre: 'Drama' },
  seasons: [{ id: '1', name: 'Season 1', season_number: '1', episode_count: 0 }],
  episodes: {},
};

const mockedInvoke = vi.mocked(invoke);

function calls(cmd: string) {
  return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
}

describe('MainScreen: switching profile with a series open', () => {
  beforeEach(() => {
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'get_xtream_series_id':
          return 777;
        case 'get_series_info':
        case 'get_local_series_info':
          return seriesInfo;
        case 'get_channels':
          return [];
        case 'get_channel_groups':
          return { pinned: [], others: [] };
        case 'get_stale_playlist_ids':
        case 'get_tmdb_cards':
          return [];
        case 'get_epg_now_next':
          return {};
        case 'get_parental_settings':
          return {
            enabled: false,
            has_pin: false,
            blocked_categories: [],
            visibility: 'hide',
            auto_detect: false,
          };
        case 'get_tmdb_status':
          return {
            enabled: true,
            has_user_key: false,
            has_shared_key: false,
            user_key_rejected: false,
            shared_key_rejected: false,
            language: 'en-US',
          };
        default:
          return null;
      }
    });
    usePlayerStore.setState({
      playlists: [home, cabin],
      activeProfileId: 1,
      currentPlaylist: home,
      contentTypeFilter: 'series',
      categoryFilter: null,
      searchQuery: '',
      isPlaying: false,
      currentChannel: null,
      currentSeries: null,
      selectedSeason: null,
    });
    // setChannels also fills the per-type lists the filter reads.
    usePlayerStore.getState().setChannels([theBear]);
  });

  it('returns to browse and never loads the old series against the new profile', async () => {
    await renderSettled(<MainScreen />);

    // Clicking the poster opens the series' page (its button plays it).
    const play = await screen.findByRole('button', { name: 'Play The Bear' });
    fireEvent.click(play.closest('article')!);
    expect(await screen.findByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(calls('get_series_info')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cabin' }));

    await waitFor(() => expect(usePlayerStore.getState().activeProfileId).toBe(2));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    );
    // Browse view is back: the Series section title and the empty grid.
    expect(screen.getByRole('region', { name: 'Channel list' })).toBeInTheDocument();

    // Let any effect-driven reload settle before counting requests.
    await new Promise((r) => setTimeout(r, 20));
    expect(calls('get_series_info')).toHaveLength(1);
    expect(calls('get_local_series_info')).toHaveLength(0);
  });

  describe('a series whose Play still waits for its episodes', () => {
    const pilot = {
      id: '901',
      episode_num: 1,
      title: 'Pilot',
      container_extension: 'mkv',
      season: 1,
      info: {},
    };

    /** Presses Play and hands back the provider's answer, which is not given yet. */
    async function playUnanswered() {
      const base = mockedInvoke.getMockImplementation()!;
      let answer: (info: unknown) => void = () => {};
      let fail: (err: Error) => void = () => {};
      mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd === 'play_episode_with_season') return 'main';
        if (cmd !== 'get_series_info') return base(cmd, args as never);
        return new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        });
      });
      await renderSettled(<MainScreen />);
      fireEvent.click(await screen.findByRole('button', { name: 'Play The Bear' }));
      await waitFor(() => expect(calls('get_series_info')).toHaveLength(1));
      return { answer: (info: unknown) => answer(info), fail: (err: Error) => fail(err) };
    }

    beforeEach(resetPlaybackGuard);

    async function switchToCabin() {
      fireEvent.click(screen.getByRole('button', { name: 'Home' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cabin' }));
      await waitFor(() => expect(usePlayerStore.getState().activeProfileId).toBe(2));
    }

    const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

    it('plays once they are there', async () => {
      const { answer } = await playUnanswered();
      answer({ ...seriesInfo, episodes: { '1': [pilot] } });
      await waitFor(() => expect(calls('play_episode_with_season')).toHaveLength(1));
    });

    it('neither plays nor opens under another profile', async () => {
      const { answer } = await playUnanswered();
      await switchToCabin();
      answer({ ...seriesInfo, episodes: { '1': [pilot] } });
      await settle();
      expect(calls('play_episode_with_season')).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    });

    it('does not open its page under another profile when the provider fails', async () => {
      const { fail } = await playUnanswered();
      await switchToCabin();
      fail(new Error('gone'));
      await settle();
      expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    });

    it('does nothing after a refresh, which can have given its id to another title', async () => {
      const { answer } = await playUnanswered();
      act(() => usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 })));
      answer({ ...seriesInfo, episodes: { '1': [pilot] } });
      await settle();
      expect(calls('play_episode_with_season')).toHaveLength(0);
    });
  });

  it("the new profile opens on All, not on the old profile's category", async () => {
    usePlayerStore.setState({ categoryFilter: 'Drama' });
    await renderSettled(<MainScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cabin' }));

    await waitFor(() => expect(usePlayerStore.getState().activeProfileId).toBe(2));
    expect(usePlayerStore.getState().categoryFilter).toBeNull();
  });

  it("a late answer about the old profile's playlist age asks nothing under the new profile", async () => {
    const base = mockedInvoke.getMockImplementation()!;
    let answerHome: (ids: number[]) => void = () => {};
    let asked = 0;
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'get_stale_playlist_ids') return base(cmd, args as never);
      asked += 1;
      // The first question is Home's and stays open across the switch.
      if (asked === 1) return new Promise<number[]>((resolve) => (answerHome = resolve));
      return [];
    });
    await renderSettled(<MainScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cabin' }));
    await waitFor(() => expect(usePlayerStore.getState().activeProfileId).toBe(2));

    answerHome([1]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Playlist update available')).not.toBeInTheDocument();
  });

  it('returns focus to the rail avatar when the menu it opened closes with Escape', async () => {
    await renderSettled(<MainScreen />);
    const avatar = screen.getByRole('button', { name: 'Switch profile' });

    fireEvent.click(avatar);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Home' }), { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(avatar).toHaveFocus();
  });
});
