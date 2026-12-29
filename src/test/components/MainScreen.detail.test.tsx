import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import type { Channel, Playlist } from '../../types';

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

function movie(id: number, name: string, created_at: string): Channel {
  return {
    id,
    playlist_id: 1,
    name,
    url: `http://home.example/movie/${id}.mkv`,
    group_name: 'Movies',
    content_type: 'vod',
    is_favorite: false,
    sort_order: id,
    created_at,
  } as Channel;
}

const older = movie(1, 'Older Movie', '2026-01-01T00:00:00Z');
const newest = movie(2, 'Newest Movie', '2026-06-01T00:00:00Z');

// TMDB off: the detail view shows provider data only.
const off = {
  available: false,
  matched: false,
  manual: false,
  tmdb_id: null,
  title: null,
  original_title: null,
  year: null,
  rating: null,
  poster_url: null,
  backdrop_url: null,
  overview: null,
  runtime_minutes: null,
  genres: [],
  cast: [],
  trailer_url: null,
};

const mockedInvoke = vi.mocked(invoke);

function calls(cmd: string) {
  return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
}

function setupInvoke(tmdbAvailable = false) {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case 'get_channels':
        return [];
      case 'get_channel_groups':
        return { pinned: [], others: [] };
      case 'get_stale_playlist_ids':
      case 'get_tmdb_cards':
      case 'get_tmdb_season':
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
      case 'play_channel':
        return undefined;
      case 'get_tmdb_status':
        return {
          enabled: true,
          has_user_key: false,
          has_shared_key: false,
          user_key_rejected: false,
          shared_key_rejected: false,
          language: 'en-US',
        };
      case 'get_tmdb_details':
        return tmdbAvailable ? { ...off, available: true } : off;
      case 'search_tmdb':
        return [];
      case 'set_tmdb_match':
        return off;
      default:
        return null;
    }
  });
}

describe('MainScreen opens the detail view', () => {
  beforeEach(() => {
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    setupInvoke();
    usePlayerStore.setState({
      playlists: [home],
      currentPlaylist: home,
      activeProfileId: 1,
      contentTypeFilter: 'vod',
      searchQuery: '',
      categoryFilter: null,
      isPlaying: false,
      currentChannel: null,
      currentSeries: null,
      selectedSeason: null,
      parentalEnabled: false,
      parentalUnlocked: false,
      blockedChannelIds: new Set(),
      blockedCategories: [],
      parentalVisibility: 'hide',
      parentalAutoDetect: false,
    });
    usePlayerStore.getState().setChannels([older, newest]);
  });

  it('a click on a movie poster opens the detail view instead of playing', async () => {
    render(<MainScreen />);
    const card = (await screen.findAllByRole('article'))[0];
    fireEvent.click(card);
    const back = await screen.findByRole('button', { name: 'Back' });
    expect(calls('play_channel')).toHaveLength(0);
    // The grid that held the focus is gone; the view has it now.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toContainElement(back);
  });

  it('the overlay Play button plays the movie without opening the view', async () => {
    render(<MainScreen />);
    fireEvent.click(
      (await screen.findAllByRole('button', { name: /^Play (Older|Newest) Movie$/ }))[0]
    );
    await waitFor(() => expect(calls('play_channel')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
  });

  it('Escape closes the detail view', async () => {
    render(<MainScreen />);
    fireEvent.click((await screen.findAllByRole('article'))[0]);
    await screen.findByRole('button', { name: 'Back' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    );
  });

  it('the right PIN on a locked series in Favorites opens its detail view', async () => {
    const locked = {
      ...movie(50, 'Locked Show', '2026-02-01T00:00:00Z'),
      content_type: 'series',
      is_favorite: true,
    } as Channel;
    const base = mockedInvoke.getMockImplementation()!;
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'verify_parental_pin') return true;
      if (cmd === 'get_xtream_series_id') return 7;
      if (cmd === 'get_series_info')
        return { info: { name: 'Locked Show' }, seasons: [], episodes: {} };
      if (cmd === 'get_parental_settings') {
        return {
          enabled: true,
          has_pin: true,
          blocked_channels: [50],
          blocked_categories: [],
          visibility: 'lock',
          auto_detect: false,
        };
      }
      return base(cmd, args);
    });
    usePlayerStore.setState({ contentTypeFilter: 'favorites' });
    usePlayerStore.getState().setChannels([older, locked]);
    render(<MainScreen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Unlock Locked Show with PIN' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByPlaceholderText('Enter PIN'), {
      target: { value: '1234' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlock' }));

    expect(await screen.findByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Locked Show' })).toBeInTheDocument();
    expect(calls('play_channel')).toHaveLength(0);
  });

  it('"Find on TMDB" in the detail view opens the re-match dialog', async () => {
    setupInvoke(true);
    render(<MainScreen />);
    fireEvent.click((await screen.findAllByRole('article'))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Find on TMDB' }));
    expect(await screen.findByRole('dialog', { name: 'Find the right title' })).toBeInTheDocument();
    await waitFor(() => expect(calls('search_tmdb')).toHaveLength(1));
  });

  it('a corrected match reloads Watch later', async () => {
    setupInvoke(true);
    const { matchChanges } = usePlayerStore.getState();
    render(<MainScreen />);
    fireEvent.click((await screen.findAllByRole('article'))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Find on TMDB' }));
    const dialog = await screen.findByRole('dialog', { name: 'Find the right title' });
    await waitFor(() => expect(calls('get_watch_later')).toHaveLength(1));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Not on TMDB' }));
    await waitFor(() => expect(calls('get_watch_later')).toHaveLength(2));
    // And a search open behind the page asks TMDB again
    expect(usePlayerStore.getState().matchChanges).toBe(matchChanges + 1);
  });

  it('a title set to "Not on TMDB" loses the poster and year of the one it was taken for', async () => {
    setupInvoke(true);
    const wrong = {
      channel_id: usePlayerStore.getState().channels[0].id,
      tmdb_id: 11,
      title: 'Another Film',
      year: 1995,
      rating: 8,
      poster_url: 'https://image.tmdb.org/t/p/w342/wrong.jpg',
      backdrop_url: null,
      genres: [],
    };
    const base = mockedInvoke.getMockImplementation()!;
    mockedInvoke.mockImplementation((cmd, args) =>
      cmd === 'get_tmdb_cards'
        ? Promise.resolve(calls('set_tmdb_match').length ? [] : [wrong])
        : base(cmd, args)
    );
    render(<MainScreen />);
    await waitFor(() => expect(screen.getAllByText(/1995/).length).toBeGreaterThan(0));
    fireEvent.click((await screen.findAllByRole('article'))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Find on TMDB' }));
    const dialog = await screen.findByRole('dialog', { name: 'Find the right title' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Not on TMDB' }));
    await waitFor(() => expect(usePlayerStore.getState().tmdbCards.size).toBe(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    await screen.findAllByRole('article');
    expect(screen.queryByText(/1995/)).toBeNull();
  });

  it('a match that is stored after a profile switch reloads the list of the new profile', async () => {
    setupInvoke(true);
    let store: (details: typeof off) => void = () => {};
    const base = mockedInvoke.getMockImplementation()!;
    mockedInvoke.mockImplementation((cmd, args) =>
      cmd === 'set_tmdb_match' ? new Promise((resolve) => (store = resolve)) : base(cmd, args)
    );
    render(<MainScreen />);
    fireEvent.click((await screen.findAllByRole('article'))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Find on TMDB' }));
    const dialog = await screen.findByRole('dialog', { name: 'Find the right title' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Not on TMDB' }));
    await act(async () =>
      usePlayerStore.getState().setCurrentPlaylist({ ...home, id: 2, name: 'Away' })
    );
    await act(async () => store(off));
    expect(calls('get_watch_later').map(([, args]) => args)).toEqual([
      { playlistId: 1 },
      { playlistId: 2 },
      { playlistId: 2 },
    ]);
  });

  it('a section asked for by a toast opens over the detail view and clears the search', async () => {
    render(<MainScreen />);
    fireEvent.click((await screen.findAllByRole('article'))[0]);
    await screen.findByRole('button', { name: 'Back' });
    act(() => {
      usePlayerStore.getState().setSearchQuery('older');
      usePlayerStore.getState().showToast('Now in your library: Older Movie', {
        label: 'Show',
        run: () => usePlayerStore.getState().requestSection('later'),
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByRole('heading', { name: 'Watch later' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    expect(usePlayerStore.getState()).toMatchObject({
      contentTypeFilter: 'later',
      searchQuery: '',
      requestedSection: null,
      toast: null,
    });
  });
});
