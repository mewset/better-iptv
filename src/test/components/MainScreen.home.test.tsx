import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import { resetPlaybackGuard } from '../../lib/playGuard';
import type { Channel, Playlist } from '../../types';
import { epgStatus } from '../epgFixtures';
import { renderSettled, settle } from '../renderSettled';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));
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

const profile: Playlist = {
  id: 1,
  name: 'Home',
  url: 'http://home.example',
  auto_refresh: false,
  xtream_username: 'user',
  xtream_password: 'pass',
};

function movie(id: number, name: string, extra: Partial<Channel> = {}): Channel {
  return {
    id,
    playlist_id: 1,
    name,
    url: `http://home.example/movie/${id}.mkv`,
    group_name: 'Movies',
    content_type: 'vod',
    is_favorite: false,
    sort_order: id,
    created_at: '2026-01-01T00:00:00Z',
    ...extra,
  } as Channel;
}

const channels = [1, 2, 3, 4, 5].map((id) => movie(id, `Title ${id}`));

const seriesChannels = [6, 7, 8].map((id) => movie(id, `Title ${id}`, { content_type: 'series' }));

function item(channel_id: number) {
  const channel = [...channels, ...seriesChannels].find((c) => c.id === channel_id)!;
  return {
    channel_id,
    channel,
    tmdb_id: channel_id,
    title: `Title ${channel_id}`,
    year: 2020,
    rating: 7,
    poster_url: null,
    backdrop_url: null,
    genres: ['Action'],
    overview: null,
  };
}

/** A card without the channel, as get_tmdb_cards sends it. */
function item_card(channel_id: number) {
  return { ...item(channel_id), channel: undefined };
}

const rows = [{ genre: 'Action', content_type: 'vod', items: [1, 2, 3, 4, 5].map(item) }];

const rowsWithSurvivor = [
  { genre: 'Action', content_type: 'vod', items: [1, 2, 3, 4, 5].map(item) },
  { genre: 'Comedy', content_type: 'series', items: [6, 7, 8].map(item) },
];

const mockedInvoke = vi.mocked(invoke);

function status(open: boolean) {
  return {
    enabled: true,
    has_user_key: open,
    has_shared_key: false,
    user_key_rejected: false,
    shared_key_rejected: false,
    language: 'en-US',
    background_enrich: open,
    background_progress: null,
  };
}

// Mutable so a test can close the gate mid-run (as turning the scan off in
// Settings would) while every other command keeps its answer.
let gateOpen = false;

function setupInvoke(
  open: boolean,
  parental = { enabled: false, blocked: [] as number[] },
  homeRows: unknown = rows,
  /** Answers that replace the defaults below, per command. */
  overrides: Record<string, (args: unknown) => unknown> = {}
) {
  gateOpen = open;
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (overrides[cmd]) return overrides[cmd](args);
    switch (cmd) {
      case 'get_tmdb_status':
        return status(gateOpen);
      case 'get_home_rows':
        return homeRows;
      case 'get_home_pick':
        return { item: item(1), source: 'trending' };
      case 'get_parental_settings':
        return {
          enabled: parental.enabled,
          has_pin: parental.enabled,
          blocked_channels: parental.blocked,
          blocked_categories: [],
          visibility: 'hide',
          auto_detect: false,
        };
      case 'get_channels':
        return [];
      case 'get_channel_groups':
        return { pinned: [], others: [] };
      case 'get_stale_playlist_ids':
      case 'get_tmdb_cards':
        return [];
      case 'get_epg_now_next':
      case 'get_epg_guide':
        return {};
      case 'get_epg_status':
        return epgStatus(false);
      default:
        return null;
    }
  });
}

// Scoped to the rail: the TopBar profile switcher is also named after the
// profile ("Home").
const rail = () => within(screen.getByRole('navigation', { name: 'Sections' }));

function seedStore() {
  usePlayerStore.setState({
    playlists: [profile],
    activeProfileId: 1,
    currentPlaylist: profile,
    contentTypeFilter: 'live',
    tmdbStatus: null,
    categoryFilter: null,
    searchQuery: '',
    isPlaying: false,
    currentChannel: null,
    tmdbCards: new Map(),
    parentalEnabled: false,
    parentalUnlocked: false,
    blockedChannelIds: new Set(),
    blockedCategories: [],
    parentalAutoDetect: false,
    parentalVisibility: 'hide',
  });
  usePlayerStore.getState().setChannels(channels);
}

describe('MainScreen: Home', () => {
  beforeEach(() => {
    resetPlaybackGuard();
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    seedStore();
  });

  it('starts on Home with the gate open and shows the genre rows', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    expect(await rail().findByRole('button', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(await screen.findByRole('region', { name: 'Action movies' })).toBeInTheDocument();
    // The greeting is the top bar's h1.
    expect(
      screen.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })
    ).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
  });

  it('stays on Live TV and hides Home with the gate closed', async () => {
    setupInvoke(false);
    await renderSettled(<MainScreen />);
    await waitFor(() =>
      expect(mockedInvoke.mock.calls.some((c) => c[0] === 'get_tmdb_status')).toBe(true)
    );
    // The status call resolving is not the same as `setTmdbStatus` having
    // run; flush the promise queue before asserting on its effects.
    await act(async () => {
      await Promise.resolve();
    });
    expect(rail().queryByRole('button', { name: 'Home' })).toBeNull();
    expect(rail().getByRole('button', { name: 'Live TV' })).toHaveAttribute('aria-current', 'page');
    expect(mockedInvoke.mock.calls.some((c) => c[0] === 'get_home_rows')).toBe(false);
  });

  it('stays where it is when a search was started before the status came', async () => {
    let answer!: (s: unknown) => void;
    setupInvoke(true, undefined, rows, {
      get_tmdb_status: () => new Promise((resolve) => (answer = resolve)),
    });
    await renderSettled(<MainScreen />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'title' } });
    await act(async () => answer(status(true)));
    expect(rail().getByRole('button', { name: 'Live TV' })).toHaveAttribute('aria-current', 'page');
    // Nor when the search is over: the start is decided once
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await settle();
    expect(rail().getByRole('button', { name: 'Live TV' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows and plays the titles of the library as it is after a refresh', async () => {
    let answer = rows;
    setupInvoke(true, undefined, rows, { get_home_rows: () => answer });
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    // Ids 1 to 3 are other films now
    const renewed = [11, 12, 13].map((id) => ({
      ...item(1),
      channel_id: id,
      channel: movie(id, `Title ${id}`),
    }));
    answer = [{ ...rows[0], items: renewed }];
    await act(async () => {
      usePlayerStore.getState().setChannels(renewed.map((r) => r.channel));
      usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 }));
    });
    const row = await screen.findByRole('region', { name: 'Action movies' });
    fireEvent.click(within(row).getByRole('button', { name: 'Play Title 11' }));
    await settle();
    const played = mockedInvoke.mock.calls.filter(([c]) => c === 'play_channel');
    expect(played.map(([, args]) => args)).toMatchObject([{ channelId: 11 }]);
    expect(within(row).queryByRole('button', { name: 'Play Title 2' })).toBeNull();
  });

  it('opens the detail view from a poster', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    fireEvent.click(
      (
        await within(await screen.findByRole('region', { name: 'Action movies' })).findAllByText(
          'Title 1'
        )
      )[0]
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Action movies' })).toBeNull());
    // The detail view and the top-bar subtitle both carry the name.
    expect(screen.getAllByText('Title 1').length).toBeGreaterThan(0);
  });

  it('comes back from a title to the place Home was scrolled to', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    const home = screen.getByRole('region', { name: 'Home' });
    home.scrollTop = 900;
    fireEvent.scroll(home);

    fireEvent.click(
      within(screen.getByRole('region', { name: 'Action movies' })).getAllByText('Title 1')[0]
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));

    const again = await screen.findByRole('region', { name: 'Home' });
    expect(again).not.toBe(home);
    expect(again.scrollTop).toBe(900);
  });

  it('Home starts at the top again after another section', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    const home = screen.getByRole('region', { name: 'Home' });
    home.scrollTop = 900;
    fireEvent.scroll(home);

    fireEvent.click(rail().getByRole('button', { name: 'Live TV' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Home' })).toBeNull());
    fireEvent.click(rail().getByRole('button', { name: 'Home' }));

    expect((await screen.findByRole('region', { name: 'Home' })).scrollTop).toBe(0);
  });

  it('drops blocked titles and hides a row that falls under three', async () => {
    setupInvoke(true, { enabled: true, blocked: [1, 2, 3] }, rowsWithSurvivor);
    usePlayerStore.setState({ parentalEnabled: true, blockedChannelIds: new Set([1, 2, 3]) });
    usePlayerStore.getState().setChannels([...channels, ...seriesChannels]);
    await renderSettled(<MainScreen />);
    await rail().findByRole('button', { name: 'Home' });
    await waitFor(() =>
      expect(mockedInvoke.mock.calls.some((c) => c[0] === 'get_home_rows')).toBe(true)
    );
    expect(screen.queryByRole('region', { name: 'Action movies' })).toBeNull();
    expect(await screen.findByRole('region', { name: 'Comedy series' })).toBeInTheDocument();
  });

  it('shows the rows and the pick before the channel list has loaded', async () => {
    setupInvoke(true);
    usePlayerStore.getState().setChannels([]);
    await renderSettled(<MainScreen />);
    expect(await screen.findByRole('region', { name: 'Action movies' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Our pick of the day' })).toHaveTextContent(
      'Title 1'
    );
  });

  it('drops blocked titles before the channel list has loaded', async () => {
    setupInvoke(true, { enabled: true, blocked: [1, 2, 3] }, rowsWithSurvivor);
    usePlayerStore.setState({
      parentalEnabled: true,
      parentalVisibility: 'lock',
      blockedChannelIds: new Set([1, 2, 3]),
    });
    usePlayerStore.getState().setChannels([]);
    await renderSettled(<MainScreen />);
    await rail().findByRole('button', { name: 'Home' });
    expect(await screen.findByRole('region', { name: 'Comedy series' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Action movies' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Our pick of the day' })).toBeNull();
  });

  it('opens the detail view from a poster before the channel list has loaded', async () => {
    setupInvoke(true);
    usePlayerStore.getState().setChannels([]);
    await renderSettled(<MainScreen />);
    fireEvent.click(
      (
        await within(await screen.findByRole('region', { name: 'Action movies' })).findAllByText(
          'Title 1'
        )
      )[0]
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Action movies' })).toBeNull());
    expect(screen.getAllByText('Title 1').length).toBeGreaterThan(0);
  });

  it('leaves Home for Live TV when the gate closes', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    gateOpen = false;
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    await screen.findByRole('heading', { level: 1, name: 'General' });
    // Let the load effect settle so the clean snapshot is taken.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^save changes$/i })).not.toBeDisabled()
    );
    act(() => {
      document.body.dispatchEvent(
        new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    });
    await waitFor(() =>
      expect(rail().getByRole('button', { name: 'Live TV' })).toHaveAttribute(
        'aria-current',
        'page'
      )
    );
    expect(rail().queryByRole('button', { name: 'Home' })).toBeNull();
  });

  it('leaving Settings through the rail refreshes the gate', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    await screen.findByRole('heading', { level: 1, name: 'General' });
    // Let the load effect settle so the clean snapshot is taken.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^save changes$/i })).not.toBeDisabled()
    );
    gateOpen = false;
    fireEvent.click(rail().getByRole('button', { name: 'Live TV' }));
    await waitFor(() => expect(rail().queryByRole('button', { name: 'Home' })).toBeNull());
  });

  it('"/" on Home focuses its search, the results take its place, and emptying it brings Home back', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    fireEvent.keyDown(document, { key: '/' });
    const box = screen.getByRole('searchbox');
    expect(box).toHaveFocus();
    // Still Home: the search does not switch section
    expect(rail().getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');

    fireEvent.change(box, { target: { value: 'Title 3' } });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Action movies' })).toBeNull());
    expect(await screen.findByText('1 result in your library')).toBeInTheDocument();

    // Escape empties the search: Home is back
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(await screen.findByRole('region', { name: 'Action movies' })).toBeInTheDocument();
    expect(rail().getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it('"/" inside Settings opened from Home leaves Settings alone', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    await screen.findByRole('heading', { level: 1, name: 'General' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^save changes$/i })).not.toBeDisabled()
    );
    fireEvent.keyDown(document, { key: '/' });
    // Give a wrongful section switch the chance to render.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeInTheDocument();
    expect(rail().getByRole('button', { name: 'Live TV' })).not.toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('groups the genre rows under one heading', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    expect(screen.getAllByRole('heading', { level: 2, name: "Today's genres" })).toHaveLength(1);
  });

  it('shows the pick of the day hero with its source', async () => {
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    const hero = await screen.findByRole('region', { name: 'Our pick of the day' });
    expect(hero).toHaveTextContent('Title 1');
    expect(hero).toHaveTextContent('Trending on TMDB today');
  });

  it('the banner moves on from the pick to the featured titles, adult ones left out', async () => {
    const adult = movie(9, 'XXX Night', { group_name: 'Adult XXX' });
    usePlayerStore.getState().setChannels([...channels, adult]);
    setupInvoke(true, undefined, rows, {
      get_featured_titles: (args) =>
        (args as { contentType: string }).contentType === 'vod'
          ? [
              { channel_id: 9, source: 'trending' },
              { channel_id: 2, source: 'popular' },
            ]
          : [],
      get_tmdb_cards: (args) => (args as { channelIds: number[] }).channelIds.map(item_card),
    });
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Our pick of the day' });
    const dots = await screen.findByRole('group', { name: 'Featured titles' });
    // The pick and Title 2; the adult title never gets a slot
    expect(within(dots).getAllByRole('button')).toHaveLength(2);
    fireEvent.click(within(dots).getByRole('button', { name: 'Show featured title 2 of 2' }));
    expect(screen.getByRole('region', { name: 'Popular' })).toHaveTextContent('Title 2');
  });

  it('On now shows the favourite live channels, never adult ones', async () => {
    const live = (id: number, name: string, extra: Partial<Channel> = {}) =>
      movie(id, name, { content_type: 'live', is_favorite: true, group_name: 'News', ...extra });
    usePlayerStore
      .getState()
      .setChannels([
        ...channels,
        live(30, 'BBC One'),
        live(31, 'XXX Night', { group_name: 'Adult XXX' }),
      ]);
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    const onNow = await screen.findByRole('region', { name: 'On now' });
    expect(onNow).toHaveTextContent('BBC One');
    expect(onNow).not.toHaveTextContent('XXX Night');
  });

  it('Your favourites shows at most 24 titles', async () => {
    const favourites = Array.from({ length: 30 }, (_, i) =>
      movie(100 + i, `Fav ${i}`, { is_favorite: true })
    );
    usePlayerStore.getState().setChannels([...channels, ...favourites]);
    setupInvoke(true);
    await renderSettled(<MainScreen />);
    const row = await screen.findByRole('region', { name: 'Your favourites' });
    const names = new Set(
      within(row)
        .getAllByText(/^Fav \d+$/)
        .map((e) => e.textContent)
    );
    expect(names.size).toBe(24);
  });

  it('hides a blocked pick', async () => {
    setupInvoke(true, { enabled: true, blocked: [1] });
    usePlayerStore.setState({ parentalEnabled: true, blockedChannelIds: new Set([1]) });
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    expect(screen.queryByRole('region', { name: 'Our pick of the day' })).toBeNull();
  });

  it('a profile switch after boot does not return to Home', async () => {
    setupInvoke(true);
    // What App leaves behind after boot: status in the store, Home chosen.
    usePlayerStore.setState({
      playlists: [profile, { ...profile, id: 2, name: 'Cabin' }],
      tmdbStatus: status(true),
      contentTypeFilter: 'home',
    });
    await renderSettled(<MainScreen />);
    await screen.findByRole('region', { name: 'Action movies' });
    fireEvent.click(rail().getByRole('button', { name: 'Movies' }));
    await waitFor(() => expect(usePlayerStore.getState().contentTypeFilter).toBe('vod'));

    fireEvent.click(screen.getByRole('button', { name: 'Switch profile' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Cabin' }));
    await waitFor(() => expect(usePlayerStore.getState().activeProfileId).toBe(2));
    // The status is re-read for the new profile; give a wrongful jump time.
    await waitFor(() =>
      expect(mockedInvoke.mock.calls.filter((c) => c[0] === 'get_tmdb_status').length).toBe(1)
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(usePlayerStore.getState().contentTypeFilter).toBe('vod');
  });
});
