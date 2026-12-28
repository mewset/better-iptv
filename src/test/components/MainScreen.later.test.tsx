import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import MainScreen from '../../components/MainScreen';
import { usePlayerStore } from '../../stores/player-store';
import { useEpgStore } from '../../stores/epg-store';
import { useProgressStore } from '../../stores/progress-store';
import { useWatchLaterStore } from '../../stores/watch-later-store';
import { indexProgress } from '../../lib/watchProgress';
import type { TmdbDetails, WatchLaterItem } from '../../lib/tauri';
import { resetPlaybackGuard } from '../../lib/playGuard';
import type { Channel, Playlist } from '../../types';
import { inView, layOutCards, showOnly } from '../layout';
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
/** What was removed from it, for Undo. */
let takenOff: WatchLaterItem[] = [];
let homeOpen = false;
/** Commands that fail. */
let failing = new Set<string>();

const mockedInvoke = vi.mocked(invoke);
const calls = (cmd: string) => mockedInvoke.mock.calls.filter(([c]) => c === cmd);

function setupInvoke() {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (failing.has(cmd)) throw new Error('locked');
    switch (cmd) {
      case 'get_watch_later':
        return list
          .filter((i) => i.playlist_id === (args as { playlistId: number }).playlistId)
          .map((i) => ({ ...i }));
      case 'get_local_series_info':
        return { info: { name: 'Dark' }, seasons: [], episodes: {} };
      case 'remove_from_watch_later':
        takenOff.push(...list.filter((i) => i.id === (args as { id: number }).id));
        list = list.filter((i) => i.id !== (args as { id: number }).id);
        return null;
      case 'restore_to_watch_later': {
        const { id } = (args as { saved: { id: number } }).saved;
        list = [...takenOff.filter((i) => i.id === id), ...list];
        return null;
      }
      case 'save_title_for_later': {
        // As the backend does: a new row, at the top
        const { hit } = args as { hit: { title: string; tmdb_id: number } };
        list = [waitingItem(77, hit.title, { tmdb_id: hit.tmdb_id }), ...list];
        return null;
      }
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
    resetPlaybackGuard();
    homeOpen = false;
    failing = new Set();
    takenOff = [];
    list = [
      savedItem(1, 'Arrival', { channel_ids: [10, 11] }),
      savedItem(2, 'Heat', { state: 'new' }),
      waitingItem(5, 'Shrek 5'),
    ];
    useEpgStore.setState(useEpgStore.getInitialState(), true);
    useWatchLaterStore.setState(useWatchLaterStore.getInitialState(), true);
    useProgressStore.setState(useProgressStore.getInitialState(), true);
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

  it('says that the list could not be read, and reads it again', async () => {
    failing.add('get_watch_later');
    await renderSettled(<MainScreen />);
    expect(screen.queryByTestId('channel-grid-placeholder')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load Watch later.");

    failing.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(titlesIn(await ready())).toEqual(['Heat', 'Arrival']);
    expect(screen.queryByRole('alert')).toBeNull();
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

  it.each([
    ['has no episode to play', false],
    ['could not be fetched', true],
  ])('returns to a series whose Play opened its page because it %s', async (_, fails) => {
    list.push(savedItem(3, 'Dark', { content_type: 'series' }));
    if (fails) failing.add('get_local_series_info');
    await renderSettled(<MainScreen />);
    // Another title was opened before it
    fireEvent.click(within(await ready()).getAllByRole('article')[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Play Dark' }));
    // The page has a Back at once, which is gone when its episodes fail
    fireEvent.click(await screen.findByRole('button', { name: fails ? 'Go back' : 'Back' }));
    expect(await ready()).toHaveFocus();
    expect(await ready()).toHaveAttribute('aria-activedescendant', 'grid-cell-3');
  });

  describe('the page of a missing title', () => {
    /** Without the rail, which has a button called Watch later too. */
    const onPage = () => within(screen.getByRole('main'));
    const missing = () => screen.findByRole('grid', { name: 'Not in library' });
    const open = async (title: string) => {
      fireEvent.click(within(await missing()).getByRole('img', { name: title, hidden: true }));
      await settle();
    };
    const back = async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
      await settle();
    };
    const activeCard = (grid: HTMLElement) => grid.getAttribute('aria-activedescendant');
    beforeEach(() => {
      const poster_url = 'http://img/p.jpg';
      list = [
        savedItem(1, 'Arrival', { channel_ids: [10, 11] }),
        waitingItem(5, 'Shrek 5', { poster_url }),
        waitingItem(6, 'Dune: Part Three', { poster_url }),
        waitingItem(7, 'Gollum', { poster_url }),
      ];
    });

    it('opens with Enter and leads back to its card, scrolled where it was', async () => {
      await renderSettled(<MainScreen />);
      const grid = await missing();
      const region = screen.getByRole('region', { name: 'Watch later' });
      region.scrollTop = 400;
      fireEvent.scroll(region);
      act(() => grid.focus());
      fireEvent.keyDown(grid, { key: 'ArrowRight' });
      fireEvent.keyDown(grid, { key: 'Enter' });
      await settle();
      expect(screen.getByRole('heading', { name: 'Dune: Part Three' })).toBeInTheDocument();
      expect(screen.getByText('MOVIE · NOT IN LIBRARY')).toBeInTheDocument();
      expect(onPage().queryByRole('button', { name: /play|favorites|watched/i })).toBeNull();
      expect(calls('get_tmdb_title')[0][1]).toEqual({ contentType: 'vod', tmdbId: 600 });

      await back();
      expect(await missing()).toHaveFocus();
      expect(activeCard(await missing())).toBe('grid-cell-6');
      expect(screen.getByRole('region', { name: 'Watch later' }).scrollTop).toBe(400);
    });

    it('stays when the title is taken off, and leads back to the card next to it', async () => {
      await renderSettled(<MainScreen />);
      await open('Dune: Part Three');
      fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
      await settle();
      expect(calls('remove_from_watch_later')[0][1]).toEqual({ id: 6 });
      expect(screen.getByRole('heading', { name: 'Dune: Part Three' })).toBeInTheDocument();
      expect(onPage().getByRole('button', { name: 'Watch later' })).toBeInTheDocument();

      await back();
      expect(await missing()).toHaveFocus();
      expect(activeCard(await missing())).toBe('grid-cell-7');
    });

    it('falls back to the card before it when it was the last', async () => {
      await renderSettled(<MainScreen />);
      await open('Gollum');
      fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
      await settle();
      await back();
      expect(activeCard(await missing())).toBe('grid-cell-6');
    });

    it('leads back to the title when it was taken off and saved again', async () => {
      await renderSettled(<MainScreen />);
      await open('Dune: Part Three');
      fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
      await settle();
      fireEvent.click(onPage().getByRole('button', { name: 'Watch later' }));
      await settle();
      expect(screen.getByRole('button', { name: 'Saved' })).toBeInTheDocument();
      await back();
      expect(activeCard(await missing())).toBe('grid-cell-77');
    });

    it('keeps showing a title that arrives, and leads back to where it is now', async () => {
      await renderSettled(<MainScreen />);
      await open('Shrek 5');
      list = list.map((i) => (i.id === 5 ? { ...i, state: 'new', channel_ids: [50] } : i));
      await act(async () => {
        usePlayerStore.getState().setChannels([...library, channel(50, 'Shrek 5')]);
        await useWatchLaterStore.getState().load(1);
      });
      expect(screen.getByRole('heading', { name: 'Shrek 5' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();

      await back();
      expect(titlesIn(await ready())).toEqual(['Shrek 5', 'Arrival']);
      expect(titlesIn(await missing())).toEqual(['Dune: Part Three', 'Gollum']);
      expect(await ready()).toHaveFocus();
      expect(activeCard(await ready())).toBe('grid-cell-5');
    });

    describe('in a list that is scrolled', () => {
      beforeEach(layOutCards);
      afterEach(() => {
        vi.restoreAllMocks();
      });
      const region = () => screen.getByRole('region', { name: 'Watch later' });
      const scrollTo = (top: number) => {
        region().scrollTop = top;
        fireEvent.scroll(region());
      };
      const card = (id: number) => document.getElementById(`grid-cell-${id}`)!;

      it('brings the card into view when the title is at the top now', async () => {
        await renderSettled(<MainScreen />);
        await missing();
        scrollTo(600);
        await open('Gollum');
        list = list.map((i) => (i.id === 7 ? { ...i, state: 'new', channel_ids: [70] } : i));
        await act(async () => {
          usePlayerStore.getState().setChannels([...library, channel(70, 'Gollum')]);
          await useWatchLaterStore.getState().load(1);
        });
        await back();
        expect(activeCard(await ready())).toBe('grid-cell-7');
        expect(inView(card(7))).toBe(true);
      });

      it('brings the card into view when the title was saved again', async () => {
        await renderSettled(<MainScreen />);
        await missing();
        scrollTo(600);
        await open('Gollum');
        fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
        await settle();
        fireEvent.click(onPage().getByRole('button', { name: 'Watch later' }));
        await settle();
        await back();
        expect(activeCard(await missing())).toBe('grid-cell-77');
        expect(inView(card(77))).toBe(true);
      });

      it('leaves the list where it was for a card that has not moved, cut off or not', async () => {
        await renderSettled(<MainScreen />);
        await missing();
        scrollTo(450);
        expect(inView(card(5))).toBe(false);
        await open('Shrek 5');
        await back();
        expect(activeCard(await missing())).toBe('grid-cell-5');
        expect(region().scrollTop).toBe(450);
      });

      it('does not scroll for a card that has moved and is in view', async () => {
        await renderSettled(<MainScreen />);
        await missing();
        scrollTo(300);
        await open('Dune: Part Three');
        // The one before it leaves the list
        list = list.filter((i) => i.id !== 5);
        await act(() => useWatchLaterStore.getState().load(1));
        vi.mocked(globalThis.Element.prototype.scrollIntoView).mockClear();
        await back();
        expect(activeCard(await missing())).toBe('grid-cell-6');
        expect(inView(card(6))).toBe(true);
        expect(region().scrollTop).toBe(300);
        expect(globalThis.Element.prototype.scrollIntoView).not.toHaveBeenCalled();
      });

      it('brings a card into view that a shorter window has left outside', async () => {
        await renderSettled(<MainScreen />);
        await missing();
        scrollTo(300);
        await open('Dune: Part Three');
        showOnly(300);
        await back();
        expect(activeCard(await missing())).toBe('grid-cell-6');
        expect(inView(card(6))).toBe(true);
      });
    });

    it('is not touched by the late details of the page before it', async () => {
      const answers = new Map<number, (d: Partial<TmdbDetails>) => void>();
      const answer = mockedInvoke.getMockImplementation()!;
      mockedInvoke.mockImplementation((cmd, args) =>
        cmd === 'get_tmdb_title'
          ? new Promise((resolve) => answers.set((args as { tmdbId: number }).tmdbId, resolve))
          : answer(cmd, args)
      );
      const details = (title: string) => ({ title, genres: [], overview: `About ${title}` });
      await renderSettled(<MainScreen />);
      await open('Shrek 5');
      await back();
      await open('Gollum');
      await act(async () => answers.get(700)!(details('Gollum')));
      await act(async () => answers.get(500)!(details('Shrek 5')));
      expect(screen.getByRole('heading', { level: 1, name: 'Gollum' })).toBeInTheDocument();
      expect(screen.getByText('About Gollum')).toBeInTheDocument();
      expect(screen.queryByText('About Shrek 5')).toBeNull();
    });

    it('closes when the toast shows the list', async () => {
      await renderSettled(<MainScreen />);
      await open('Shrek 5');
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      act(() => usePlayerStore.getState().requestSection('later'));
      await settle();
      expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
      expect(await missing()).toBeInTheDocument();
    });

    it('closes with a section of the rail', async () => {
      await renderSettled(<MainScreen />);
      await open('Shrek 5');
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      await goTo('Movies');
      expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
      expect(await screen.findByRole('grid', { name: 'Movies' })).toBeInTheDocument();
    });

    it('closes when another profile is chosen', async () => {
      await renderSettled(<MainScreen />);
      await open('Shrek 5');
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      await act(async () => {
        usePlayerStore.getState().setCurrentPlaylist({ ...home, id: 2, name: 'Cabin' });
      });
      expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
      expect(screen.queryByText('Shrek 5')).toBeNull();
    });

    it('searches for a title TMDB does not know instead', async () => {
      list = [waitingItem(8, 'Heat 2', { tmdb_id: null, poster_url: 'http://img/p.jpg' })];
      await renderSettled(<MainScreen />);
      await open('Heat 2');
      expect(screen.getByRole('searchbox')).toHaveValue('Heat 2');
      expect(screen.getByRole('searchbox')).toHaveFocus();
      expect(calls('get_tmdb_title')).toHaveLength(0);
    });
  });

  it('takes a title off on its page and leads back to the card next to it', async () => {
    list = [savedItem(1, 'Arrival'), savedItem(2, 'Heat'), savedItem(4, 'Alien')];
    await renderSettled(<MainScreen />);
    fireEvent.click(within(await ready()).getAllByRole('article')[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove from Watch later' }));
    await settle();
    expect(screen.getByRole('button', { name: 'Add to Watch later' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await ready()).toHaveFocus();
    expect(await ready()).toHaveAttribute('aria-activedescendant', 'grid-cell-4');
  });

  describe('a page that is open while the library is refreshed', () => {
    const bookmark = () =>
      within(screen.getByRole('main')).queryByRole('button', { name: /(to|from) Watch later$/ });
    const openArrival = async () => {
      usePlayerStore.setState({ contentTypeFilter: 'vod' });
      await renderSettled(<MainScreen />);
      const movies = await screen.findByRole('grid', { name: 'Movies' });
      fireEvent.click(within(movies).getAllByRole('article')[0]);
      await settle();
    };
    const refresh = (channels: Channel[]) =>
      act(async () => {
        usePlayerStore.getState().setChannels(channels);
        await useWatchLaterStore.getState().load(1);
      });

    it('has no bookmark for another film that took over the id', async () => {
      await openArrival();
      list = [savedItem(1, 'Moonfall', { channel_ids: [10] })];
      await refresh([channel(10, 'Moonfall'), channel(20, 'Heat')]);
      expect(screen.getByRole('heading', { level: 1, name: 'Arrival' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
      expect(bookmark()).toBeNull();
    });

    it('saves the film itself when its id went to another one', async () => {
      await openArrival();
      list = [savedItem(1, 'Moonfall', { channel_ids: [10] })];
      await refresh([channel(10, 'Moonfall'), channel(60, 'Arrival')]);
      expect(bookmark()).toHaveAccessibleName('Add to Watch later');
      fireEvent.click(bookmark()!);
      await settle();
      expect(calls('save_channel_for_later')[0][1]).toEqual({ channelId: 60, fourK: false });
      expect(calls('remove_from_watch_later')).toHaveLength(0);
    });

    it('takes the film off under its new id', async () => {
      await openArrival();
      expect(bookmark()).toHaveAccessibleName('Remove from Watch later');
      list = [savedItem(1, 'Arrival', { channel_ids: [60] }), savedItem(2, 'Heat')];
      await refresh([channel(20, 'Heat'), channel(60, 'Arrival')]);
      expect(bookmark()).toHaveAccessibleName('Remove from Watch later');
      fireEvent.click(bookmark()!);
      await settle();
      expect(calls('remove_from_watch_later')[0][1]).toEqual({ id: 1 });
    });

    const watchedButton = () =>
      screen.queryByRole('button', { name: /^(Mark as watched|Watched)$/ });

    it('marks the film itself as watched when its id went to another one', async () => {
      await openArrival();
      await refresh([channel(10, 'Moonfall'), channel(60, 'Arrival')]);
      fireEvent.click(watchedButton()!);
      await settle();
      expect(calls('set_watched').map(([, args]) => args)).toEqual([
        { channelId: 60, episodeId: null, watched: true },
      ]);
    });

    it('plays the film itself, and its star is its own', async () => {
      await openArrival();
      await refresh([
        channel(10, 'Moonfall', 'vod', { is_favorite: true }),
        channel(60, 'Arrival'),
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
      await settle();
      expect(calls('toggle_favorite')[0][1]).toEqual({ channelId: 60 });
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      await settle();
      expect(calls('play_channel')[0][1]).toMatchObject({ channelId: 60 });
    });

    it('has no watched button, nor the progress of another film, without a row', async () => {
      await openArrival();
      expect(watchedButton()).not.toBeNull();
      act(() => {
        const entry = {
          channel_id: 10,
          episode_id: '',
          position_secs: 1200,
          duration_secs: 6000,
          watched: false,
          updated_at: 1,
          played_at: 1,
        };
        useProgressStore.setState({ entries: [entry], index: indexProgress([entry]) });
      });
      expect(screen.getByRole('button', { name: /^Resume/ })).toBeInTheDocument();
      await refresh([channel(10, 'Moonfall'), channel(20, 'Heat')]);
      expect(watchedButton()).toBeNull();
      expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
    });

    it('leaves another saved film alone while Watch later is still read', async () => {
      list = [savedItem(1, 'Moonfall', { channel_ids: [60] })];
      usePlayerStore.getState().setChannels([channel(10, 'Arrival'), channel(60, 'Moonfall')]);
      await openArrival();
      expect(bookmark()).toHaveAccessibleName('Add to Watch later');
      failing.add('get_watch_later');
      list = [savedItem(1, 'Moonfall', { channel_ids: [61] })];
      await act(async () => {
        usePlayerStore.getState().setChannels([channel(60, 'Arrival'), channel(61, 'Moonfall')]);
        usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 }));
        await useWatchLaterStore.getState().load(1);
      });
      failing.clear();
      fireEvent.click(bookmark()!);
      await settle();
      expect(calls('remove_from_watch_later')).toHaveLength(0);
      expect(calls('save_channel_for_later')[0][1]).toEqual({ channelId: 60, fourK: false });
    });

    it('leads back to the film under its new id', async () => {
      await openArrival();
      await refresh([channel(10, 'Moonfall'), channel(20, 'Heat'), channel(60, 'Arrival')]);
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(await screen.findByRole('grid', { name: 'Movies' })).toHaveAttribute(
        'aria-activedescendant',
        'grid-cell-60'
      );
    });
  });

  it('leaves the marker behind when a page closes into another section', async () => {
    await renderSettled(<MainScreen />);
    fireEvent.click(within(await ready()).getAllByRole('article')[0]);
    await screen.findByRole('button', { name: 'Back' });
    await goTo('Movies');
    expect(await screen.findByRole('grid', { name: 'Movies' })).not.toHaveAttribute(
      'aria-activedescendant'
    );
  });

  it('lights the bookmark on a page as on the cards, for the saved kind only', async () => {
    usePlayerStore.setState({ contentTypeFilter: 'vod' });
    await renderSettled(<MainScreen />);
    const grid = await screen.findByRole('grid', { name: 'Movies' });
    fireEvent.click(within(grid).getAllByRole('article')[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to Watch later' }));
    await settle();
    expect(calls('save_channel_for_later')[0][1]).toEqual({ channelId: 11, fourK: true });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    fireEvent.click(
      within(await screen.findByRole('grid', { name: 'Movies' })).getAllByRole('article')[0]
    );
    expect(
      await screen.findByRole('button', { name: 'Remove from Watch later' })
    ).toBeInTheDocument();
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

  describe('the card of a saved title whose id went to another saved title', () => {
    const removals = () => calls('remove_from_watch_later').map(([, args]) => args);
    /** Both are saved, and a refresh swaps their ids: the list is not read again yet. */
    const swapIds = async () => {
      failing.add('get_watch_later');
      await act(async () => {
        usePlayerStore.getState().setChannels([channel(10, 'Moonfall'), channel(60, 'Arrival')]);
        usePlayerStore.setState((s) => ({ playlistRefreshes: s.playlistRefreshes + 1 }));
        await useWatchLaterStore.getState().load(1);
      });
      failing.clear();
      list = list.map((i) => ({ ...i, channel_ids: [i.title === 'Arrival' ? 60 : 10] }));
    };
    beforeEach(() => {
      list = [
        savedItem(1, 'Arrival', { channel_ids: [10] }),
        savedItem(6, 'Moonfall', { channel_ids: [60] }),
      ];
      usePlayerStore.getState().setChannels([channel(10, 'Arrival'), channel(60, 'Moonfall')]);
    });

    it.each([
      ['the page', 'later', false],
      ['Home’s row', 'home', true],
    ] as const)('removes the title it names, on %s', async (_, section, onHome) => {
      homeOpen = onHome;
      usePlayerStore.setState({ contentTypeFilter: section });
      await renderSettled(<MainScreen />);
      await screen.findByRole('region', { name: 'Watch later' });
      await swapIds();
      // Home draws its rows anew after a refresh
      const cards = await screen.findByRole('region', { name: 'Watch later' });
      fireEvent.click(
        within(cards).getByRole('button', { name: 'Remove Moonfall from Watch later' })
      );
      await settle();
      expect(removals()).toEqual([{ id: 6 }]);
      expect(list.map((i) => i.title)).toEqual(['Arrival']);
      expect(screen.getByText('Removed Moonfall from Watch later')).toBeInTheDocument();
      const bookmarks = () =>
        within(cards)
          .getAllByRole('button', { name: /^Remove .* from Watch later$/ })
          .map((b) => b.getAttribute('aria-label'));
      expect(bookmarks()).toEqual(['Remove Arrival from Watch later']);

      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await settle();
      expect(bookmarks()).toHaveLength(2);
      expect(bookmarks()).toContain('Remove Moonfall from Watch later');
      expect(calls('save_channel_for_later')).toHaveLength(0);
    });

    const started = () => calls('play_channel').map(([, args]) => args);
    const heading = () => screen.queryByRole('heading', { level: 1, name: /Arrival|Moonfall/ });
    /** What a user can do with the card of Moonfall. */
    const ways: Array<[string, (cards: HTMLElement) => void]> = [
      [
        'Play',
        (cards) => fireEvent.click(within(cards).getByRole('button', { name: 'Play Moonfall' })),
      ],
      ['a click', (cards) => fireEvent.click(within(cards).getAllByRole('article')[1])],
    ];
    const enter = (cards: HTMLElement) => {
      const grid = within(cards).getByRole('grid', { name: 'Ready to watch' });
      act(() => grid.focus());
      fireEvent.keyDown(grid, { key: 'ArrowRight' });
      fireEvent.keyDown(grid, { key: 'Enter' });
    };
    const places: Array<[string, 'later' | 'home', string, (cards: HTMLElement) => void]> = [
      ...ways.flatMap(([way, act]): typeof places => [
        ['the page', 'later', way, act],
        ['Home’s row', 'home', way, act],
      ]),
      ['the page', 'later', 'Enter', enter],
    ];

    it.each(places)(
      'starts the title it names, on %s (%s) with %s',
      async (_, section, way, go) => {
        homeOpen = section === 'home';
        usePlayerStore.setState({ contentTypeFilter: section });
        await renderSettled(<MainScreen />);
        await screen.findByRole('region', { name: 'Watch later' });
        await swapIds();
        // Home draws its rows anew after a refresh
        const cards = await screen.findByRole('region', { name: 'Watch later' });
        go(cards);
        await waitFor(() => {
          if (way === 'Play') expect(started()).toMatchObject([{ channelId: 10 }]);
          else expect(heading()).toHaveTextContent('Moonfall');
        });
      }
    );

    it.each(places)(
      'starts nothing when the list cannot be read, on %s (%s) with %s',
      async (_, section, _way, go) => {
        homeOpen = section === 'home';
        usePlayerStore.setState({ contentTypeFilter: section });
        await renderSettled(<MainScreen />);
        await screen.findByRole('region', { name: 'Watch later' });
        await swapIds();
        // Home draws its rows anew after a refresh
        const cards = await screen.findByRole('region', { name: 'Watch later' });
        failing.add('get_watch_later');
        go(cards);
        expect(await screen.findByText("Couldn't update Watch later.")).toBeInTheDocument();
        await settle();
        expect(started()).toEqual([]);
        expect(heading()).toBeNull();
      }
    );
  });

  describe('the TMDB cards of a long list', () => {
    beforeEach(layOutCards);
    afterEach(() => {
      vi.restoreAllMocks();
    });
    const films = Array.from({ length: 200 }, (_, i) => channel(1000 + i, `Film ${i}`));
    const asked = () =>
      calls('get_tmdb_cards').flatMap(([, args]) => (args as { channelIds: number[] }).channelIds);

    it('are asked for the rows in view and a few past them', async () => {
      list = films.map((c, i) => savedItem(100 + i, c.name, { channel_ids: [c.id] }));
      usePlayerStore.getState().setChannels(films);
      await renderSettled(<MainScreen />);
      await ready();
      // Four to a row: the first is in view, and five more are looked ahead to
      const ids = (from: number, to: number) => films.slice(from, to).map((c) => c.id);
      await waitFor(() => expect(asked()).toContain(1000));
      const beyond = () => asked().filter((id) => id >= 1024 && id < 1190);
      expect(beyond()).toEqual([]);

      const region = screen.getByRole('region', { name: 'Watch later' });
      // Row 21 at the top: each card is on a line of its own in this layout
      region.scrollTop = 20 * 4 * 300;
      fireEvent.scroll(region);
      await waitFor(() => expect(asked()).toEqual(expect.arrayContaining(ids(60, 100))));
      expect(asked().filter((id) => id >= 1024 && id < 1060)).toEqual([]);
      expect(asked().filter((id) => id >= 1108 && id < 1190)).toEqual([]);
    });
  });

  it('keeps "New" through a title, Settings and a search, until the section is left', async () => {
    await renderSettled(<MainScreen />);
    fireEvent.click(within(await ready()).getAllByRole('article')[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'alien' } });
    await screen.findByText(/1 result in your library for/);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await ready();
    fireEvent.click(rail().getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { level: 1, name: 'General' });
    // Its settings must be read before it lets go without a question
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^save changes$/i })).not.toBeDisabled()
    );
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(within(await ready()).getByText('New')).toBeInTheDocument();
    expect(calls('mark_watch_later_seen')).toHaveLength(0);

    await goTo('Movies');
    expect(calls('mark_watch_later_seen')).toHaveLength(1);
    await goTo('Watch later');
    expect(within(await ready()).queryByText('New')).toBeNull();
  });

  it('shows the list of the profile that is switched to', async () => {
    list.push(savedItem(7, 'Alien', { playlist_id: 2, channel_ids: [70] }));
    await renderSettled(<MainScreen />);
    const region = screen.getByRole('region', { name: 'Watch later' });
    region.scrollTop = 400;
    fireEvent.scroll(region);

    await act(async () => {
      usePlayerStore.getState().setCurrentPlaylist({ ...home, id: 2, name: 'Cabin' });
      usePlayerStore.getState().setChannels([channel(70, 'Alien')]);
    });
    expect(titlesIn(await ready())).toEqual(['Alien']);
    expect(screen.queryByRole('grid', { name: 'Not in library' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Watch later' }).scrollTop).toBe(0);
    // The section was not left
    expect(calls('mark_watch_later_seen')).toHaveLength(0);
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

    it('has a lit bookmark for the title even when another version opens', async () => {
      list = [savedItem(1, 'Arrival', { channel_ids: [10, 11], four_k: true })];
      block('hide', [11]);
      await renderSettled(<MainScreen />);
      fireEvent.click(
        within(await ready()).getByRole('button', { name: 'Remove Arrival from Watch later' })
      );
      await settle();
      expect(calls('remove_from_watch_later').map(([, args]) => args)).toEqual([{ id: 1 }]);
      expect(calls('save_channel_for_later')).toHaveLength(0);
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

    it('has a lit bookmark in its row even when another version opens', async () => {
      list = [savedItem(1, 'Arrival', { channel_ids: [10, 11], four_k: true })];
      usePlayerStore
        .getState()
        .setChannels(library.map((c) => (c.id === 10 ? { ...c, is_favorite: true } : c)));
      usePlayerStore.setState({ parentalEnabled: true, blockedChannelIds: new Set([11]) });
      await renderSettled(<MainScreen />);
      // The same card in another row is about its version: 4K was the choice
      const favourites = await screen.findByRole('region', { name: 'Your favourites' });
      expect(
        within(favourites).getByRole('button', { name: 'Add Arrival to Watch later' })
      ).toBeInTheDocument();

      const row = screen.getByRole('region', { name: 'Watch later' });
      fireEvent.click(within(row).getByRole('button', { name: 'Remove Arrival from Watch later' }));
      await settle();
      expect(calls('remove_from_watch_later').map(([, args]) => args)).toEqual([{ id: 1 }]);
      expect(calls('save_channel_for_later')).toHaveLength(0);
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
