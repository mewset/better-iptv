import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import type { Channel, Playlist } from '../../types';
import { epgStatus } from '../epgFixtures';
import { renderSettled } from '../renderSettled';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

// No layout in jsdom. Two rows are enough here, however long the list is.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    const rows = Math.min(count, 2);
    return {
      getVirtualItems: () =>
        Array.from({ length: rows }, (_, index) => ({ index, key: index, start: index * 300 })),
      getTotalSize: () => count * 300,
      measureElement: () => {},
      measure: () => {},
      range: rows > 0 ? { startIndex: 0, endIndex: rows - 1 } : null,
    };
  },
}));

const home: Playlist = { id: 1, name: 'Home', url: 'http://home.example', auto_refresh: false };

function live(id: number, name: string): Channel {
  return {
    id,
    name,
    group_name: 'G',
    epg_id: `${name}.se`,
    content_type: 'live',
    is_favorite: false,
  };
}

const mockedInvoke = vi.mocked(invoke);
const guideRequests = () =>
  mockedInvoke.mock.calls
    .filter((c) => c[0] === 'get_epg_guide')
    .map((c) => (c[1] as { keys: string[] }).keys);

function setupInvoke() {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case 'get_channel_groups':
        return { pinned: [], others: [] };
      case 'get_stale_playlist_ids':
      case 'get_tmdb_cards':
        return [];
      case 'get_epg_now_next':
      case 'get_epg_guide':
        return {};
      case 'get_epg_status':
        return epgStatus(true);
      case 'get_epg_guide_keys':
        return ['SVT1.se', 'SVT2.se', 'STV.se', 'TV4.se'];
      case 'get_parental_settings':
        return {
          enabled: false,
          has_pin: false,
          blocked_categories: [],
          visibility: 'hide',
          auto_detect: false,
        };
      default:
        return null;
    }
  });
}

const type = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const resultsFor = (query: string) => screen.queryByText(new RegExp(`for “${query}”$`));

describe('MainScreen: how soon a search follows typing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    setupInvoke();
    usePlayerStore.setState({
      playlists: [home],
      activeProfileId: 1,
      currentPlaylist: home,
      contentTypeFilter: 'live',
      categoryFilter: null,
      searchQuery: '',
      isPlaying: false,
      currentChannel: null,
      channelLoad: { live: 'loaded', library: 'loaded' },
      parentalEnabled: false,
      parentalUnlocked: false,
      blockedChannelIds: new Set(),
      blockedCategories: [],
      parentalVisibility: 'hide',
      parentalAutoDetect: false,
    });
    usePlayerStore
      .getState()
      .setChannels([live(1, 'SVT1'), live(2, 'SVT2'), live(3, 'STV'), live(4, 'TV4')]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the results of every key, and the whole list once the box is emptied', async () => {
    await renderSettled(<MainScreen />);

    type('s');
    await wait(50);
    expect(resultsFor('s')).toHaveTextContent('3 results');
    type('sv');
    await wait(50);
    expect(resultsFor('sv')).toHaveTextContent('2 results');

    type('');
    await wait(50);
    expect(screen.getByRole('heading', { name: 'Live TV' })).toBeInTheDocument();
    expect(screen.getByText('4 channels')).toBeInTheDocument();
  });

  it('waits for a pause in the typing on a very long list', async () => {
    usePlayerStore
      .getState()
      .setChannels(Array.from({ length: 50_001 }, (_, i) => live(i + 1, `SVT${i}`)));
    await renderSettled(<MainScreen />);

    type('s');
    await wait(120);
    type('sv');
    await wait(290);
    expect(screen.queryByRole('heading', { name: 'Search' })).not.toBeInTheDocument();
    await wait(20);
    expect(resultsFor('sv')).toBeInTheDocument();
  });

  it('asks for the guide once per search, not once per key', async () => {
    usePlayerStore.setState({ contentTypeFilter: 'guide' });
    await renderSettled(<MainScreen />);
    await wait(0);
    const before = guideRequests().length;

    for (const query of ['s', 'sv', 'svt']) {
      type(query);
      await wait(120);
    }
    expect(guideRequests()).toHaveLength(before);
    await wait(300);
    expect(guideRequests().slice(before)).toEqual([['SVT1.se', 'SVT2.se']]);
  });
});
