import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import { useWatchLaterStore } from '../../stores/watch-later-store';
import type { WatchLaterItem } from '../../lib/tauri';
import type { Channel, Playlist } from '../../types';
import { renderSettled, settle } from '../renderSettled';
import { savedItem, waitingItem } from '../watchLaterFixtures';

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
    range: count > 0 ? { startIndex: 0, endIndex: count - 1 } : null,
  }),
}));

// Every card writes one meta line per render, which counts them
const metaLine = vi.hoisted(() => vi.fn());
vi.mock('../../lib/tmdb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/tmdb')>();
  return { ...actual, metaLine: metaLine.mockImplementation(actual.metaLine) };
});

const home: Playlist = { id: 1, name: 'Home', url: 'http://home.example', auto_refresh: false };

const channel = (
  id: number,
  name: string,
  content_type: Channel['content_type'] = 'vod',
  extra: Partial<Channel> = {}
): Channel => ({ id, name, group_name: 'G', content_type, is_favorite: false, ...extra });

const library = [
  channel(1, 'SVT1', 'live', { is_favorite: true }),
  channel(10, 'Arrival'),
  channel(11, 'Arrival 4K'),
  channel(20, 'Heat', 'vod', { is_favorite: true }),
  channel(30, 'Dark', 'series'),
  channel(40, 'Alien'),
];

/** What the backend has saved; the commands below change it. */
let list: WatchLaterItem[] = [];
let homeOpen = false;

const mockedInvoke = vi.mocked(invoke);
const calls = (cmd: string) => mockedInvoke.mock.calls.filter(([c]) => c === cmd);

function setupInvoke() {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    switch (cmd) {
      case 'get_watch_later':
        return list.map((i) => ({ ...i }));
      case 'remove_from_watch_later':
        list = list.filter((i) => i.id !== (args as { id: number }).id);
        return null;
      case 'mark_watch_later_seen':
        list = list.map((i) => (i.state === 'new' ? { ...i, state: 'seen' } : i));
        return null;
      case 'get_tmdb_status':
        return {
          enabled: true,
          has_user_key: homeOpen,
          has_shared_key: true,
          user_key_rejected: false,
          shared_key_rejected: false,
          language: 'en-US',
          background_enrich: homeOpen,
          background_progress: null,
        };
      case 'get_channels':
      case 'get_stale_playlist_ids':
      case 'get_tmdb_cards':
      case 'get_home_rows':
        return [];
      case 'get_channel_groups':
        return { pinned: [], others: [] };
      case 'get_epg_now_next':
        return {};
      case 'get_parental_settings': {
        const s = usePlayerStore.getState();
        return {
          enabled: s.parentalEnabled,
          has_pin: s.parentalEnabled,
          blocked_channels: [...s.blockedChannelIds],
          blocked_categories: [],
          visibility: s.parentalVisibility,
          auto_detect: s.parentalAutoDetect,
        };
      }
      case 'get_blocked_channels':
        return [...usePlayerStore.getState().blockedChannelIds];
      default:
        return null;
    }
  });
}

const rail = () => within(screen.getByRole('navigation', { name: 'Sections' }));
const goTo = async (section: string) => {
  fireEvent.click(rail().getByRole('button', { name: section }));
  await settle();
};
const ready = () => screen.findByRole('grid', { name: 'Ready to watch' });
const titlesIn = (grid: HTMLElement) =>
  within(grid)
    .getAllByRole('gridcell')
    .map((cell) => cell.querySelector('.line-clamp-2')?.textContent);

describe('MainScreen: Watch later', () => {
  beforeEach(() => {
    globalThis.Element.prototype.scrollIntoView = vi.fn();
    homeOpen = false;
    list = [
      savedItem(1, 'Arrival', { channel_ids: [10, 11] }),
      savedItem(2, 'Heat', { state: 'new' }),
      waitingItem(5, 'Shrek 5'),
    ];
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    useWatchLaterStore.setState(useWatchLaterStore.getInitialState(), true);
    usePlayerStore.setState({
      playlists: [home],
      activeProfileId: 1,
      currentPlaylist: home,
      contentTypeFilter: 'later',
      categoryFilter: null,
      searchQuery: '',
      isPlaying: false,
      currentChannel: null,
      tmdbStatus: null,
      tmdbCards: new Map(),
      toast: null,
      parentalEnabled: false,
      parentalUnlocked: false,
      blockedChannelIds: new Set(),
      blockedCategories: [],
      parentalVisibility: 'hide',
      parentalAutoDetect: false,
    });
    usePlayerStore.getState().setChannels(library);
    setupInvoke();
  });

  it('lists what can be watched, new titles first, and what is waited for', async () => {
    await renderSettled(<MainScreen />);
    expect(titlesIn(await ready())).toEqual(['Heat', 'Arrival']);
    expect(within(await ready()).getAllByText('New')).toHaveLength(1);
    expect(titlesIn(screen.getByRole('grid', { name: 'Not in library' }))).toEqual(['Shrek 5']);
    expect(screen.getByText('3 titles · 2 ready to watch')).toBeInTheDocument();
    // The list has a bookmark to take a title off it, and no star
    expect(screen.queryByRole('button', { name: /favorites/ })).toBeNull();
  });

  it('reads the list again when the section opens', async () => {
    usePlayerStore.setState({ contentTypeFilter: 'vod' });
    await renderSettled(<MainScreen />);
    const before = calls('get_watch_later').length;
    await goTo('Watch later');
    expect(calls('get_watch_later')).toHaveLength(before + 1);
  });

  it('draws no poster again when the list is unchanged', async () => {
    await renderSettled(<MainScreen />);
    await ready();
    metaLine.mockClear();
    await act(() => useWatchLaterStore.getState().load(1));
    act(() => usePlayerStore.getState().showToast('Something else'));
    act(() => usePlayerStore.setState({ playlists: [{ ...home, name: 'Renamed' }] }));
    expect(metaLine).not.toHaveBeenCalled();
  });

  it('sends the empty list to the search box', async () => {
    list = [];
    await renderSettled(<MainScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Search for a title' }));
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('never calls an unread list empty', async () => {
    const answer = mockedInvoke.getMockImplementation()!;
    mockedInvoke.mockImplementation((cmd, args) =>
      cmd === 'get_watch_later' ? new Promise(() => {}) : answer(cmd, args)
    );
    await renderSettled(<MainScreen />);
    expect(screen.queryByText('Nothing saved yet')).toBeNull();
    expect(screen.getByTestId('channel-grid-placeholder')).toBeInTheDocument();
  });

  it('shows the placeholder and the error of Movies until the library is there', async () => {
    usePlayerStore.setState({ channelLoad: { live: 'loaded', library: 'loading' } });
    await renderSettled(<MainScreen />);
    expect(screen.getByTestId('channel-grid-placeholder')).toBeInTheDocument();
    act(() => usePlayerStore.setState({ channelLoad: { live: 'loaded', library: 'error' } }));
    expect(screen.getByTestId('channel-load-error')).toBeInTheDocument();
  });

  it('does not call a title missing whose rows are not loaded yet', async () => {
    list = [savedItem(9, 'Interstellar')];
    await renderSettled(<MainScreen />);
    expect(screen.queryByRole('grid', { name: 'Not in library' })).toBeNull();
    expect(screen.queryByText('Nothing saved yet')).toBeNull();
    expect(screen.getByTestId('channel-grid-placeholder')).toBeInTheDocument();

    act(() => usePlayerStore.getState().setChannels([...library, channel(90, 'Interstellar')]));
    expect(titlesIn(await ready())).toEqual(['Interstellar']);
  });

  it('opens the version that was saved', async () => {
    list = [savedItem(1, 'Arrival', { channel_ids: [10, 11], four_k: true })];
    await renderSettled(<MainScreen />);
    fireEvent.click(within(await ready()).getByRole('article'));
    // The top bar names the row that opened
    expect((await screen.findAllByText('Arrival 4K')).length).toBeGreaterThan(0);
  });

  it('returns to the title that was opened, scrolled where it was', async () => {
    await renderSettled(<MainScreen />);
    await ready();
    const region = screen.getByRole('region', { name: 'Watch later' });
    region.scrollTop = 400;
    fireEvent.scroll(region);

    const grid = await ready();
    act(() => grid.focus());
    fireEvent.keyDown(grid, { key: 'ArrowRight' });
    fireEvent.keyDown(grid, { key: 'Enter' });
    await screen.findByRole('button', { name: 'Back' });
    fireEvent.keyDown(document.body, { key: 'Escape' });

    const again = await ready();
    expect(again).not.toBe(grid);
    expect(again).toHaveFocus();
    expect(again).toHaveAttribute('aria-activedescendant', 'grid-cell-1');
    expect(screen.getByRole('region', { name: 'Watch later' }).scrollTop).toBe(400);
  });

  it('takes a title off the list from its card and keeps the focus there', async () => {
    await renderSettled(<MainScreen />);
    await ready();
    const remove = screen.getByRole('button', { name: 'Remove Heat from Watch later' });
    act(() => remove.focus());
    fireEvent.click(remove);
    await waitFor(async () => expect(titlesIn(await ready())).toEqual(['Arrival']));
    expect(await ready()).toHaveFocus();
    expect(screen.getByText('Removed Heat from Watch later')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('keeps "New" through a title, Settings and a search, until the section is left', async () => {
    await renderSettled(<MainScreen />);
    fireEvent.click(within(await ready()).getAllByRole('article')[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'alien' } });
    await screen.findByText(/1 result for/);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await ready();
    expect(calls('mark_watch_later_seen')).toHaveLength(0);

    await goTo('Movies');
    expect(calls('mark_watch_later_seen')).toHaveLength(1);
    await goTo('Watch later');
    expect(within(await ready()).queryByText('New')).toBeNull();
  });

  describe('with parental controls', () => {
    const block = (visibility: 'hide' | 'lock', ids: number[]) =>
      usePlayerStore.setState({
        parentalEnabled: true,
        parentalVisibility: visibility,
        blockedChannelIds: new Set(ids),
      });

    it('hides a title when every version is blocked', async () => {
      block('hide', [10, 11]);
      await renderSettled(<MainScreen />);
      expect(titlesIn(await ready())).toEqual(['Heat']);
      expect(screen.getByText('2 titles · 1 ready to watch')).toBeInTheDocument();
    });

    it('opens the version that is not blocked', async () => {
      block('hide', [10]);
      await renderSettled(<MainScreen />);
      const grid = await ready();
      expect(titlesIn(grid)).toEqual(['Heat', 'Arrival']);
      expect(within(grid).getByText('4K')).toBeInTheDocument();
    });

    it('locks it like Movies does otherwise', async () => {
      block('lock', [10, 11]);
      await renderSettled(<MainScreen />);
      const grid = await ready();
      expect(within(grid).getAllByRole('gridcell')).toHaveLength(2);
      expect(
        within(grid).getByRole('button', { name: 'Unlock Arrival with PIN' })
      ).toBeInTheDocument();
    });

    it('leaves out a missing title with an adult name', async () => {
      list = [waitingItem(5, 'Shrek 5'), waitingItem(6, 'XXX Night')];
      usePlayerStore.setState({ parentalEnabled: true, parentalAutoDetect: true });
      await renderSettled(<MainScreen />);
      expect(titlesIn(await screen.findByRole('grid', { name: 'Not in library' }))).toEqual([
        'Shrek 5',
      ]);
    });
  });

  it('has a bookmark on movies, lit on the versions of the kind that opens', async () => {
    usePlayerStore.setState({ contentTypeFilter: 'vod' });
    await renderSettled(<MainScreen />);
    const grid = await screen.findByRole('grid', { name: 'Movies' });
    const bookmarks = within(grid)
      .getAllByRole('button', { name: /Watch later/ })
      .map((b) => b.getAttribute('aria-label'));
    expect(bookmarks).toEqual([
      'Remove Arrival from Watch later',
      'Add Arrival 4K to Watch later',
      'Remove Heat from Watch later',
      'Add Alien to Watch later',
    ]);
  });

  it('has it on movies in the search and in Favorites, never on a channel', async () => {
    usePlayerStore.setState({ contentTypeFilter: 'favorites' });
    await renderSettled(<MainScreen />);
    const favorites = await screen.findByRole('grid', { name: 'Favorites' });
    expect(within(favorites).getAllByRole('gridcell')).toHaveLength(2);
    expect(
      within(favorites)
        .getAllByRole('button', { name: /Watch later/ })
        .map((b) => b.getAttribute('aria-label'))
    ).toEqual(['Remove Heat from Watch later']);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'alien' } });
    expect(
      await screen.findByRole('button', { name: 'Add Alien to Watch later' })
    ).toBeInTheDocument();
  });

  describe('on Home', () => {
    beforeEach(() => {
      homeOpen = true;
      usePlayerStore.setState({ contentTypeFilter: 'home' });
    });
    const regions = () =>
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

    it('has a row of what can be played, after On now', async () => {
      await renderSettled(<MainScreen />);
      const row = await screen.findByRole('region', { name: 'Watch later' });
      expect(within(row).getAllByRole('article')).toHaveLength(2);
      expect(within(row).queryByText('Shrek 5')).toBeNull();
      expect(regions()).toEqual(['On now', 'Watch later', 'Your favourites']);
    });

    it('has no row when nothing on the list can be played', async () => {
      list = [waitingItem(5, 'Shrek 5')];
      await renderSettled(<MainScreen />);
      await screen.findByRole('region', { name: 'Your favourites' });
      expect(screen.queryByRole('region', { name: 'Watch later' })).toBeNull();
    });

    it('never shows a blocked title there, and at most 24', async () => {
      const many = Array.from({ length: 30 }, (_, i) => channel(1000 + i * 10, `Film ${i}`));
      list = many.map((c, i) => savedItem(100 + i, c.name));
      usePlayerStore.getState().setChannels([...library, ...many]);
      usePlayerStore.setState({
        parentalEnabled: true,
        parentalVisibility: 'lock',
        blockedChannelIds: new Set([1000]),
      });
      await renderSettled(<MainScreen />);
      const row = await screen.findByRole('region', { name: 'Watch later' });
      expect(within(row).getAllByRole('article')).toHaveLength(24);
      expect(within(row).queryByText('Film 0')).toBeNull();
    });
  });
});
