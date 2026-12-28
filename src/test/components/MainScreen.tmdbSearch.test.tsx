import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import { useWatchLaterStore } from '../../stores/watch-later-store';
import type { TitleHit, WatchLaterItem } from '../../lib/tauri';
import type { Channel, Playlist } from '../../types';
import { reloadAfterPlaylistRefresh } from '../../lib/afterPlaylistRefresh';
import { inView, layOutCards, showOnly } from '../layout';
import { renderSettled } from '../renderSettled';
import { savedItem, titleHit, waitingItem } from '../watchLaterFixtures';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));
const scrollToIndex = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 300 })),
    getTotalSize: () => count * 300,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex,
    range: count > 0 ? { startIndex: 0, endIndex: count - 1 } : null,
  }),
}));

const home: Playlist = { id: 1, name: 'Home', url: 'http://home.example', auto_refresh: false };

const channel = (
  id: number,
  name: string,
  content_type: Channel['content_type'] = 'vod',
  group_name = 'G'
): Channel => ({ id, name, group_name, content_type, is_favorite: false });

const library = [
  channel(1, 'SVT1', 'live'),
  channel(10, 'Shrek'),
  channel(11, 'Shrek 2'),
  channel(20, 'Sagan om ringen'),
  channel(21, 'Sagan om ringen 4K'),
  channel(30, 'Shrek stories', 'series'),
];

/** What TMDB finds, for any query. */
let movies: TitleHit[] = [];
let series: TitleHit[] = [];
let enabled = true;
let fails = false;
let saved: WatchLaterItem[] = [];
/** What a refresh of the playlist brings. */
let refreshed: Channel[] = [];

const mockedInvoke = vi.mocked(invoke);
const calls = (cmd: string) => mockedInvoke.mock.calls.filter(([c]) => c === cmd);

function setupInvoke() {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    switch (cmd) {
      case 'search_tmdb_titles':
        if (fails) throw new Error('no answer');
        return enabled ? { enabled, movies, series } : { enabled, movies: [], series: [] };
      case 'get_watch_later':
        return saved.map((i) => ({ ...i }));
      case 'save_title_for_later': {
        const { hit } = args as { hit: TitleHit };
        saved = [waitingItem(9, hit.title, { tmdb_id: hit.tmdb_id })];
        return null;
      }
      case 'remove_from_watch_later':
        saved = [];
        return null;
      case 'get_channel_groups':
        return { pinned: [], others: [] };
      case 'get_playlists':
        return [home];
      case 'get_channels':
        return refreshed;
      case 'get_stale_playlist_ids':
      case 'get_tmdb_cards':
        return [];
      case 'get_epg_now_next':
      case 'get_epg_guide':
        return {};
      case 'get_epg_guide_keys':
        return [];
      case 'get_parental_settings': {
        const s = usePlayerStore.getState();
        return {
          enabled: s.parentalEnabled,
          has_pin: s.parentalEnabled,
          blocked_channels: [...s.blockedChannelIds],
          blocked_categories: s.blockedCategories,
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

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Types a query and stops before TMDB is asked. */
const type = async (value: string) => {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  await wait(50);
};
const answer = () => wait(500);
const search = async (value: string) => {
  await renderSettled(<MainScreen />);
  await type(value);
  await answer();
};

const box = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
const asked = () =>
  calls('search_tmdb_titles').map(([, args]) => (args as { query: string }).query);
const titlesIn = (root: HTMLElement) =>
  within(root)
    .queryAllByRole('gridcell')
    .map((cell) => cell.querySelector('.line-clamp-2.text-sm.font-medium')?.textContent);
const libraryGrid = () =>
  screen.queryAllByRole('grid').find((g) => !section()?.contains(g)) ?? null;
/** The library's results. */
const cards = () => (libraryGrid() ? titlesIn(libraryGrid()!) : []);
/** The card the keyboard is on, when it shows. */
const marked = () =>
  document.querySelector('[role="gridcell"].ring-2 .line-clamp-2.text-sm.font-medium')
    ?.textContent ?? null;
const key = (name: string) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
/** Enough channels for the search to wait for a pause in the typing. */
const longLibrary = () => [
  ...library,
  ...Array.from({ length: 50_001 }, (_, i) => channel(1000 + i, `X${i}`, 'live')),
];
const section = () => screen.queryByRole('region', { name: 'Not in library' });
const missing = () => titlesIn(section()!);
const tabs = () =>
  within(screen.getByRole('group', { name: 'Result types' }))
    .getAllByRole('button')
    .filter((b) => b.hasAttribute('aria-pressed'));
const tabNames = () => tabs().map((b) => b.textContent);
const activeTab = () => tabs().find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent;
const chooseTab = (name: RegExp) =>
  fireEvent.click(tabs().find((b) => name.test(b.textContent ?? ''))!);

describe('MainScreen: TMDB titles in the search', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    globalThis.Element.prototype.scrollIntoView = vi.fn();
    movies = [titleHit(500, 'Shrek 5')];
    series = [];
    enabled = true;
    fails = false;
    saved = [];
    refreshed = library;
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    useWatchLaterStore.setState(useWatchLaterStore.getInitialState(), true);
    usePlayerStore.setState({
      playlists: [home],
      activeProfileId: 1,
      currentPlaylist: home,
      contentTypeFilter: 'vod',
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
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the library’s results at once and TMDB’s below them later', async () => {
    await renderSettled(<MainScreen />);
    await type('shrek');
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(screen.getByText('Searching TMDB…')).toBeInTheDocument();
    expect(calls('search_tmdb_titles')).toHaveLength(0);

    await answer();
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(missing()).toEqual(['Shrek 5']);
    expect(screen.getByText('3 results in your library for “shrek”')).toBeInTheDocument();
  });

  it('counts what is further down and goes there', async () => {
    movies = [titleHit(500, 'Shrek 5'), titleHit(501, 'Shrek the Halls')];
    series = [titleHit(502, 'Shrek show', { content_type: 'series' })];
    await search('shrek');
    fireEvent.click(screen.getByRole('button', { name: '2 more not in library' }));
    expect(globalThis.Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(within(section()!).getByRole('grid')).toHaveFocus();
    expect(marked()).toBe('Shrek 5');

    chooseTab(/Series/);
    expect(missing()).toEqual(['Shrek show']);
    expect(screen.getByRole('button', { name: '1 more not in library' })).toBeInTheDocument();
  });

  it('keeps the library’s results when TMDB does not answer, and asks again', async () => {
    fails = true;
    await search('shrek');
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(screen.getByText(/Couldn’t reach TMDB/)).toBeInTheDocument();

    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await answer();
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(missing()).toEqual(['Shrek 5']);
  });

  it('says No matches only once TMDB has answered', async () => {
    movies = [];
    await renderSettled(<MainScreen />);
    await type('zzqx');
    expect(screen.queryByText(/No matches/)).toBeNull();
    await answer();
    expect(screen.getByText(/No matches for/)).toBeInTheDocument();
    expect(screen.queryByText(/Turn on TMDB/)).toBeNull();
  });

  it('does not call it No matches when TMDB could not be asked', async () => {
    fails = true;
    await search('zzqx');
    expect(screen.queryByText(/No matches/)).toBeNull();
    expect(screen.getByText(/Couldn’t reach TMDB/)).toBeInTheDocument();
  });

  it('shows nothing of TMDB while it is off, but the hint when nothing matches', async () => {
    enabled = false;
    await search('shrek');
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(section()).toBeNull();
    expect(screen.queryByText(/TMDB/)).toBeNull();

    await type('zzqx');
    await answer();
    expect(screen.getByText(/No matches for/)).toBeInTheDocument();
    expect(
      screen.getByText('Turn on TMDB in Settings to save titles your provider doesn’t have.')
    ).toBeInTheDocument();
  });

  it('does not show a title the library has as missing', async () => {
    movies = [titleHit(400, 'Shrek', { channel_ids: [10] }), titleHit(500, 'Shrek 5')];
    await search('shrek');
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(missing()).toEqual(['Shrek 5']);
  });

  it('adds a film the library has under another name, once, with the usual version', async () => {
    movies = [titleHit(120, 'The Lord of the Rings', { channel_ids: [21, 20] })];
    await search('lord of the rings');
    expect(cards()).toEqual(['Sagan om ringen']);
    expect(section()).toBeNull();
    expect(tabNames()).toEqual(['Movies1']);
    expect(
      screen.getByText('1 result in your library for “lord of the rings”')
    ).toBeInTheDocument();
  });

  it('leaves a blocked film out altogether when blocked channels are hidden', async () => {
    movies = [titleHit(120, 'The Lord of the Rings', { channel_ids: [20] })];
    usePlayerStore.setState({ parentalEnabled: true, blockedChannelIds: new Set([20]) });
    await search('lord of the rings');
    expect(cards()).toEqual([]);
    expect(section()).toBeNull();
    expect(screen.getByText(/No matches for/)).toBeInTheDocument();
  });

  it('adds a blocked film locked when blocked channels show a lock', async () => {
    movies = [titleHit(120, 'The Lord of the Rings', { channel_ids: [20] })];
    usePlayerStore.setState({
      parentalEnabled: true,
      parentalVisibility: 'lock',
      blockedChannelIds: new Set([20]),
    });
    await search('lord of the rings');
    expect(screen.getByRole('button', { name: /Unlock Sagan om ringen/ })).toBeInTheDocument();
  });

  it('adds no film from outside the category the search runs in', async () => {
    movies = [titleHit(120, 'The Lord of the Rings', { channel_ids: [20] })];
    usePlayerStore.setState({ categoryFilter: 'Other' });
    await search('lord of the rings');
    expect(cards()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Search everything' })).toBeInTheDocument();
    expect(section()).toBeNull();
  });

  it('still offers to search everything when TMDB does not answer', async () => {
    fails = true;
    usePlayerStore.setState({ categoryFilter: 'Other' });
    await search('shrek');
    expect(screen.getByRole('button', { name: 'Search everything' })).toBeInTheDocument();
    expect(screen.getByText(/Couldn’t reach TMDB/)).toBeInTheDocument();
    expect(screen.queryByText(/No matches/)).toBeNull();
  });

  it('says that TMDB did not answer under a Movies search’s Live TV tab too, and nothing else of it', async () => {
    fails = true;
    await renderSettled(<MainScreen />);
    await type('svt1');
    expect(tabNames()).toEqual(['Live TV1']);
    expect(screen.queryByText(/TMDB/)).toBeNull();
    await answer();
    expect(screen.getByText(/Couldn’t reach TMDB/)).toBeInTheDocument();
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await answer();
    expect(activeTab()).toBe('Live TV1');
    expect(screen.queryByText(/TMDB/)).toBeNull();
  });

  it('keeps the focus in the section while TMDB is asked again', async () => {
    fails = true;
    await search('shrek');
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    fireEvent.click(again);
    expect(again).not.toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toContainElement(section());

    // Its titles take the focus over, or the arrows would do nothing
    fails = false;
    await answer();
    const titles = within(section()!).getByRole('grid');
    expect(titles).toHaveFocus();
    // Without the ring: the mouse pressed the button
    expect(titles).toHaveAttribute('aria-activedescendant', 'tmdb-cell-500');
  });

  it('gives the library’s results the focus when TMDB fails again', async () => {
    fails = true;
    await search('shrek');
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    key('Enter');
    fireEvent.click(again);
    expect(document.activeElement).toContainElement(section());
    await answer();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(libraryGrid()).toHaveFocus();
    expect(marked()).toBe('Shrek');
    key('ArrowRight');
    expect(marked()).toBe('Shrek 2');
  });

  it('gives them the focus too when TMDB fails after a page was closed', async () => {
    await search('shrek');
    fireEvent.click(within(section()!).getAllByRole('article')[0]);
    await wait(0);
    fails = true;
    await act(() => reloadAfterPlaylistRefresh(1));
    key('Escape');
    expect(section()).toHaveAttribute('aria-busy', 'true');
    await answer();
    expect(libraryGrid()).toHaveFocus();
    expect(marked()).toBe('Shrek');
  });

  it('waits for the typing itself to rest, also where the library is searched later', async () => {
    usePlayerStore.getState().setChannels(longLibrary());
    await renderSettled(<MainScreen />);
    box('du');
    await wait(400);
    box('dun');
    await wait(250);
    box('dune');
    await wait(499);
    expect(asked()).toEqual([]);
    await wait(1);
    expect(asked()).toEqual(['dune']);
  });

  it('does not send half a title while a space is typed', async () => {
    await renderSettled(<MainScreen />);
    box('star');
    await wait(490);
    box('star ');
    await wait(100);
    box('star wars');
    await wait(500);
    expect(asked()).toEqual(['star wars']);
  });

  it('asks again after another profile was used, for what a refresh brought meanwhile', async () => {
    const goTo = (playlist: Playlist & { id: number }, channels: Channel[]) =>
      act(() => {
        usePlayerStore.getState().setCurrentPlaylist(playlist);
        usePlayerStore.getState().setActiveProfileId(playlist.id);
        usePlayerStore.getState().setChannels(channels);
      });
    await search('shrek');
    expect(missing()).toEqual(['Shrek 5']);
    box('');
    await wait(50);
    goTo({ ...home, id: 2, name: 'Cabin' }, [channel(90, 'Heat')]);
    await act(() => reloadAfterPlaylistRefresh(1));
    movies = [titleHit(500, 'Shrek 5', { channel_ids: [50] })];
    goTo({ ...home, id: 1 }, [...library, channel(50, 'Shrek 5')]);
    await type('shrek');
    expect(within(section()!).queryByText('Shrek 5')).toBeNull();
    await answer();
    expect(cards()).toEqual(['Shrek', 'Shrek 2', 'Shrek 5']);
    expect(section()).toBeNull();
    expect(asked()).toEqual(['shrek', 'shrek']);
  });

  it('forgets a failure with the search it belongs to', async () => {
    fails = true;
    await search('shrek');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    fails = false;
    box('');
    await wait(50);
    await type('shrek');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await answer();
    expect(missing()).toEqual(['Shrek 5']);
  });

  it('asks nothing when the search is emptied or left just before', async () => {
    usePlayerStore.getState().setChannels(longLibrary());
    await renderSettled(<MainScreen />);
    box('zzqx');
    await wait(490);
    box('');
    // The library's results are still those of the old query
    expect(screen.queryByText(/No matches/)).toBeNull();
    await wait(2000);
    box('zzqx');
    await wait(490);
    fireEvent.click(screen.getByRole('button', { name: 'Series' }));
    await wait(2000);
    expect(asked()).toEqual([]);
  });

  it('changes TMDB’s titles together with the library’s results', async () => {
    usePlayerStore.getState().setChannels(longLibrary());
    await renderSettled(<MainScreen />);
    box('shrek');
    await wait(500);
    expect(missing()).toEqual(['Shrek 5']);
    box('shrek 2');
    await wait(290);
    expect(cards()).toEqual(['Shrek', 'Shrek 2']);
    expect(missing()).toEqual(['Shrek 5']);
    await wait(20);
    expect(cards()).toEqual(['Shrek 2']);
    expect(screen.getByText('Searching TMDB…')).toBeInTheDocument();
  });

  it('asks once more after a refresh, and shows a title that arrived only as playable', async () => {
    await search('shrek');
    expect(missing()).toEqual(['Shrek 5']);
    refreshed = [...library, channel(50, 'Shrek 5')];
    movies = [titleHit(500, 'Shrek 5', { channel_ids: [50] })];
    await act(() => reloadAfterPlaylistRefresh(1));
    expect(cards()).toEqual(['Shrek', 'Shrek 2', 'Shrek 5']);
    // Not from the old answer either, while TMDB is asked
    expect(within(section()!).queryByText('Shrek 5')).toBeNull();
    await answer();
    expect(section()).toBeNull();
    await wait(2000);
    expect(asked()).toEqual(['shrek', 'shrek']);
  });

  it('shows a title that left the library as missing after a refresh', async () => {
    movies = [titleHit(120, 'The Lord of the Rings', { channel_ids: [20] })];
    await search('lord of the rings');
    expect(cards()).toEqual(['Sagan om ringen']);
    refreshed = library.filter((c) => c.id !== 20);
    movies = [titleHit(120, 'The Lord of the Rings')];
    await act(() => reloadAfterPlaylistRefresh(1));
    await answer();
    expect(cards()).toEqual([]);
    expect(missing()).toEqual(['The Lord of the Rings']);
  });

  it('does not ask again when a favourite changes the channel list', async () => {
    await search('shrek');
    act(() => usePlayerStore.setState((s) => ({ channels: s.channels.map((c) => ({ ...c })) })));
    await wait(2000);
    expect(asked()).toEqual(['shrek']);
  });

  it('walks the missing titles with the arrows when they are the only results', async () => {
    movies = [titleHit(500, 'Dune: Part Three'), titleHit(501, 'Dune Drifter')];
    await search('dune');
    screen.getByRole('searchbox').focus();
    key('ArrowDown');
    expect(marked()).toBe('Dune: Part Three');
    key('ArrowRight');
    expect(marked()).toBe('Dune Drifter');
    key('Enter');
    await wait(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Dune Drifter' })).toBeInTheDocument();
  });

  it('gives the arrows to the library’s results first, as the list page does', async () => {
    // The same number as a channel's id: the cards must still be told apart
    movies = [titleHit(10, 'Shrek 5')];
    await search('shrek');
    screen.getByRole('searchbox').focus();
    key('ArrowDown');
    expect(marked()).toBe('Shrek');
    expect(document.querySelectorAll('#grid-cell-10')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '1 more not in library' }));
    expect(marked()).toBe('Shrek 5');
  });

  it('drops adult titles', async () => {
    movies = [titleHit(1, 'Shrek XXX'), titleHit(500, 'Shrek 5')];
    await search('shrek');
    expect(missing()).toEqual(['Shrek 5']);
  });

  it('opens Live TV for a search only channels match, and stays there', async () => {
    movies = [titleHit(1, 'SVT1 the movie'), titleHit(120, 'Ringen', { channel_ids: [20] })];
    await renderSettled(<MainScreen />);
    await type('svt1');
    expect(activeTab()).toBe('Live TV1');
    await answer();
    expect(activeTab()).toBe('Live TV1');
    expect(section()).toBeNull();
    chooseTab(/Movies/);
    expect(missing()).toEqual(['SVT1 the movie']);
  });

  it('lets TMDB choose the tab when the library has nothing, Movies first', async () => {
    series = [titleHit(7, 'Dune: Prophecy', { content_type: 'series' })];
    movies = [];
    await search('dune');
    expect(activeTab()).toBe('Series');
    movies = [titleHit(8, 'Dune: Part Three')];
    await type('dune ');
    await type('dune p');
    await answer();
    expect(tabNames()).toEqual(['Movies', 'Series']);
    expect(activeTab()).toBe('Movies');
    // Nothing above the section to jump from
    expect(screen.queryByRole('button', { name: /more not in library/ })).toBeNull();
  });

  it('keeps a chosen tab only TMDB fills while the next query is asked', async () => {
    usePlayerStore.getState().setChannels(library.filter((c) => c.content_type !== 'series'));
    series = [titleHit(7, 'Shrek show', { content_type: 'series' })];
    await search('shre');
    chooseTab(/Series/);
    await type('shrek');
    expect(activeTab()).toBe('Series');
    await answer();
    expect(activeTab()).toBe('Series');
  });

  it('saves a title and takes it off again', async () => {
    await search('shrek');
    fireEvent.click(screen.getByRole('button', { name: 'Add Shrek 5 to Watch later' }));
    await wait(0);
    expect(calls('save_title_for_later')[0][1]).toMatchObject({
      playlistId: 1,
      hit: { tmdb_id: 500, content_type: 'vod' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Shrek 5 from Watch later' }));
    await wait(0);
    expect(calls('remove_from_watch_later')[0][1]).toEqual({ id: 9 });
    expect(screen.getByRole('button', { name: 'Add Shrek 5 to Watch later' })).toBeInTheDocument();
  });

  describe('a search made under Live TV', () => {
    const nothingOfTmdb = () => {
      expect(section()).toBeNull();
      expect(screen.queryByText(/TMDB/)).toBeNull();
      expect(screen.queryByText(/not in library/i)).toBeNull();
    };
    const goTo = (contentTypeFilter: 'live' | 'vod') =>
      act(() => usePlayerStore.setState({ contentTypeFilter }));
    beforeEach(() => {
      usePlayerStore.setState({ contentTypeFilter: 'live' });
    });

    it('stays in the app, whichever tab is chosen', async () => {
      await renderSettled(<MainScreen />);
      await type('s');
      await type('sv');
      nothingOfTmdb();
      await type('shrek');
      nothingOfTmdb();
      await answer();
      chooseTab(/Series/);
      await wait(2000);
      chooseTab(/Movies/);
      await wait(2000);
      expect(cards()).toEqual(['Shrek', 'Shrek 2']);
      nothingOfTmdb();
      expect(asked()).toEqual([]);
    });

    it('says No matches at once, and nothing about a TMDB that is off or out of reach', async () => {
      fails = true;
      await renderSettled(<MainScreen />);
      await type('zzqx');
      expect(screen.getByText(/No matches for/)).toBeInTheDocument();
      await wait(2000);
      nothingOfTmdb();
      act(() =>
        usePlayerStore.setState({
          tmdbStatus: {
            enabled: false,
            has_user_key: false,
            has_shared_key: true,
            user_key_rejected: false,
            shared_key_rejected: false,
            language: 'en-US',
            background_enrich: false,
            background_progress: null,
          },
        })
      );
      await wait(2000);
      expect(screen.getByText(/No matches for/)).toBeInTheDocument();
      nothingOfTmdb();
      expect(asked()).toEqual([]);
    });

    it('is asked about once when it goes on under Movies', async () => {
      await search('shrek');
      expect(asked()).toEqual([]);
      goTo('vod');
      expect(screen.getByText('Searching TMDB…')).toBeInTheDocument();
      await answer();
      await wait(2000);
      expect(missing()).toEqual(['Shrek 5']);
      expect(asked()).toEqual(['shrek']);
    });

    it('shows nothing of an answer that was on screen under Movies', async () => {
      // Also not the film that TMDB found under another name
      movies = [titleHit(500, 'Shrek 5'), titleHit(120, 'Ringen', { channel_ids: [20] })];
      goTo('vod');
      await search('shrek');
      expect(missing()).toEqual(['Shrek 5']);
      expect(cards()).toEqual(['Shrek', 'Shrek 2', 'Sagan om ringen']);
      goTo('live');
      nothingOfTmdb();
      chooseTab(/Movies/);
      await wait(2000);
      expect(cards()).toEqual(['Shrek', 'Shrek 2']);
      nothingOfTmdb();
      expect(asked()).toEqual(['shrek']);
    });
  });

  describe('the page of a missing title', () => {
    /** Without the rail, which has a button called Watch later too. */
    const onPage = () => within(screen.getByRole('main'));
    const grid = () => within(section()!).getByRole('grid');
    /** By keyboard, as the marker shows only then. */
    const openWithKeys = async () => {
      fireEvent.click(screen.getByRole('button', { name: /more not in library/ }));
      key('ArrowRight');
      expect(marked()).toBe('Shrek the Halls');
      key('Enter');
      await wait(0);
    };
    beforeEach(() => {
      movies = [titleHit(500, 'Shrek 5'), titleHit(501, 'Shrek the Halls')];
    });

    it('leads back to the search and the card it was opened from', async () => {
      await search('shrek');
      await openWithKeys();
      expect(
        screen.getByRole('heading', { level: 1, name: 'Shrek the Halls' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(calls('get_tmdb_title')[0][1]).toEqual({ contentType: 'vod', tmdbId: 501 });

      key('Escape');
      expect(screen.getByRole('searchbox')).toHaveValue('shrek');
      expect(cards()).toEqual(['Shrek', 'Shrek 2']);
      expect(grid()).toHaveFocus();
      expect(marked()).toBe('Shrek the Halls');
    });

    it('opens with a click, and saves and takes off there', async () => {
      await search('shrek');
      fireEvent.click(within(section()!).getAllByRole('article')[0]);
      await wait(0);
      fireEvent.click(onPage().getByRole('button', { name: 'Watch later' }));
      await wait(0);
      expect(calls('save_title_for_later')[0][1]).toMatchObject({ hit: { tmdb_id: 500 } });
      fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
      await wait(0);
      expect(calls('remove_from_watch_later')[0][1]).toEqual({ id: 9 });
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(grid()).toHaveAttribute('aria-activedescendant', 'tmdb-cell-500');
    });

    it('leads to the library’s card of a title that arrived meanwhile', async () => {
      await search('shrek');
      await openWithKeys();
      refreshed = [...library, channel(51, 'Shrek the Halls')];
      movies = [titleHit(500, 'Shrek 5'), titleHit(501, 'Shrek the Halls', { channel_ids: [51] })];
      await act(() => reloadAfterPlaylistRefresh(1));
      await wait(600);
      expect(
        screen.getByRole('heading', { level: 1, name: 'Shrek the Halls' })
      ).toBeInTheDocument();

      key('Escape');
      await wait(0);
      expect(missing()).toEqual(['Shrek 5']);
      expect(cards()).toContain('Shrek the Halls');
      expect(libraryGrid()).toHaveFocus();
      expect(marked()).toBe('Shrek the Halls');
    });

    it('keeps the keyboard in the search when TMDB is still asked again', async () => {
      movies = [titleHit(500, 'Dune: Part Three'), titleHit(501, 'Dune Drifter')];
      await search('dune');
      fireEvent.click(within(section()!).getAllByRole('article')[1]);
      await wait(0);
      await act(() => reloadAfterPlaylistRefresh(1));
      key('Escape');
      expect(section()).toHaveAttribute('aria-busy', 'true');
      expect(document.activeElement).not.toBe(document.body);

      await answer();
      expect(grid()).toHaveFocus();
      expect(marked()).toBe('Dune Drifter');
      key('ArrowLeft');
      expect(marked()).toBe('Dune: Part Three');
    });
  });

  describe('in results that are scrolled', () => {
    beforeEach(() => {
      layOutCards();
      scrollToIndex.mockClear();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('brings the card of a title that arrived into view', async () => {
      await search('shrek');
      fireEvent.click(within(section()!).getAllByRole('article')[0]);
      await wait(0);
      // Far down, where it was the third card before
      refreshed = [
        ...library,
        ...Array.from({ length: 40 }, (_, i) => channel(60 + i, `Shrek special ${i}`)),
        channel(9, 'Shrek 5'),
        ...Array.from({ length: 20 }, (_, i) => channel(160 + i, `Shrek extra ${i}`)),
      ];
      movies = [titleHit(500, 'Shrek 5', { channel_ids: [9] })];
      await act(() => reloadAfterPlaylistRefresh(1));
      await wait(600);
      key('Escape');
      expect(marked()).toBe('Shrek 5');
      expect(scrollToIndex).toHaveBeenCalledOnce();
      expect(scrollToIndex).toHaveBeenCalledWith(expect.any(Number), { align: 'auto' });
      expect(scrollToIndex.mock.calls[0][0]).toBeGreaterThan(0);
    });

    it('brings a missing title into view that more results pushed down', async () => {
      await search('shrek');
      fireEvent.click(within(section()!).getAllByRole('article')[0]);
      await wait(0);
      refreshed = [
        ...library,
        ...Array.from({ length: 5 }, (_, i) => channel(60 + i, `Shrek special ${i}`)),
      ];
      await act(() => reloadAfterPlaylistRefresh(1));
      await wait(600);
      key('Escape');
      expect(marked()).toBe('Shrek 5');
      expect(inView(document.getElementById('tmdb-cell-500')!)).toBe(true);
    });

    it('stops at the last row of the library, not at the end of the page', async () => {
      await search('shrek');
      vi.mocked(globalThis.Element.prototype.scrollIntoView).mockClear();
      const rows = screen.getAllByRole('grid')[0];
      act(() => rows.focus());
      key('End');
      expect(scrollToIndex).not.toHaveBeenCalled();
      expect(vi.mocked(globalThis.Element.prototype.scrollIntoView).mock.contexts).toEqual([
        document.getElementById(rows.getAttribute('aria-activedescendant')!),
      ]);
    });

    it('scrolls nowhere for a card that has not moved, cut off or not', async () => {
      await search('shrek');
      // Its lower half is below the edge
      showOnly(750);
      vi.mocked(globalThis.Element.prototype.scrollIntoView).mockClear();
      fireEvent.click(within(section()!).getAllByRole('article')[0]);
      await wait(0);
      key('Escape');
      expect(marked()).toBe('Shrek 5');
      expect(inView(document.getElementById('tmdb-cell-500')!)).toBe(false);
      expect(scrollToIndex).not.toHaveBeenCalled();
      expect(globalThis.Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    });
  });

  it('leads back from a page to the library’s card it was opened from', async () => {
    await search('shrek');
    // On the card's own button: the grid never had the focus
    fireEvent.click(within(libraryGrid()!).getAllByRole('article')[1]);
    await wait(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(libraryGrid()).toHaveFocus();
    expect(libraryGrid()).toHaveAttribute('aria-activedescendant', 'grid-cell-11');
  });

  it('tells a saved film from a series with the same TMDB id', async () => {
    saved = [waitingItem(9, 'Other', { tmdb_id: 500, content_type: 'series' })];
    await search('shrek');
    expect(screen.getByRole('button', { name: 'Add Shrek 5 to Watch later' })).toBeInTheDocument();
  });

  it('marks the saved titles of the library', async () => {
    saved = [savedItem(1, 'Shrek', { channel_ids: [10] })];
    await search('shrek');
    expect(screen.getAllByTitle('In Watch later')).toHaveLength(1);
  });

  it('does not ask TMDB from the guide', async () => {
    usePlayerStore.setState({ contentTypeFilter: 'guide' });
    await renderSettled(<MainScreen />);
    await type('svt');
    await wait(2000);
    expect(calls('search_tmdb_titles')).toHaveLength(0);
  });
});
