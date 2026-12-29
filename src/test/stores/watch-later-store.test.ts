import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useWatchLaterStore } from '../../stores/watch-later-store';
import { startWatchLaterEvents } from '../../lib/watchLaterEvents';
import { usePlayerStore } from '../../stores/player-store';
import { useProgressStore } from '../../stores/progress-store';
import { reloadAfterPlaylistRefresh } from '../../lib/afterPlaylistRefresh';
import type { SavedTitle, TitleHit, TmdbCard, WatchLaterItem } from '../../lib/tauri';
import type { Channel } from '../../types';

const unlisten = vi.fn();
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => unlisten),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedListen = vi.mocked(listen);

const FAILED = "Couldn't update Watch later.";

function item(id: number, title: string, extra: Partial<WatchLaterItem> = {}): WatchLaterItem {
  return {
    id,
    playlist_id: 1,
    content_type: 'vod',
    tmdb_id: id * 100,
    lib_key: { title: title.toLowerCase(), year: 2026, content_type: 'vod' },
    title,
    original_title: title,
    year: 2026,
    alt_titles: [],
    poster_path: '/p.jpg',
    four_k: false,
    state: 'seen',
    added_at: '2026-12-28 10:00:00',
    poster_url: 'https://image.tmdb.org/t/p/w342/p.jpg',
    channel_ids: [id * 10],
    ...extra,
  };
}
const waiting = (id: number, title: string) =>
  item(id, title, { state: 'waiting', channel_ids: [] });
const arrived = (id: number, title: string) => item(id, title, { state: 'new' });

const film = (id: number, name = `Film ${id}`): Channel => ({
  id,
  name,
  content_type: 'vod',
  is_favorite: false,
});

/** What the backend stores of an item, and sends when it takes the title off the list. */
function stored(i: WatchLaterItem): SavedTitle {
  const saved: Partial<WatchLaterItem> = { ...i };
  delete saved.poster_url;
  delete saved.channel_ids;
  return saved as SavedTitle;
}

/** What the backend holds; the commands under test read and change it. */
let list: WatchLaterItem[];
/** Answers that replace the defaults below, per command. */
let overrides: Record<string, (args: Record<string, unknown>) => unknown>;

const { load, toggleChannel, readyNow, saveTitle, remove, markSeen } =
  useWatchLaterStore.getInitialState();
const state = () => useWatchLaterStore.getState();
const toast = () => usePlayerStore.getState().toast;
const calls = (cmd: string) =>
  mockedInvoke.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);

/** Puts another profile on screen, the way MainScreen follows a switch. */
function switchTo(id: number) {
  usePlayerStore.getState().setCurrentPlaylist({ id, name: `P${id}`, auto_refresh: false });
  return load(id);
}

/** The handler registered for `event`, called with `payload`. */
function emit(event: string, payload: unknown) {
  const call = mockedListen.mock.calls.find(([name]) => name === event);
  expect(call).toBeDefined();
  (call![1] as (e: { payload: unknown }) => void)({ payload });
}

/** Holds every answer of `cmd` until the test gives it, in call order. */
function hold(cmd: string) {
  const answers: Array<(value?: unknown) => void> = [];
  overrides[cmd] = () => new Promise((resolve) => answers.push(resolve));
  return answers;
}

/** Holds every `get_watch_later` answer until the test gives it, in call order. */
function holdLoads() {
  const answers: Array<(items: WatchLaterItem[]) => void> = [];
  overrides.get_watch_later = () => new Promise((resolve) => answers.push(resolve));
  return answers;
}

beforeEach(async () => {
  list = [];
  overrides = {};
  mockedListen.mockClear();
  unlisten.mockClear();
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (overrides[cmd]) return overrides[cmd](a);
    switch (cmd) {
      case 'get_watch_later':
        return list.map((i) => ({ ...i }));
      case 'get_watch_progress':
        return [];
      case 'remove_from_watch_later':
        list = list.filter((i) => i.id !== a.id);
        return undefined;
      case 'get_playlists':
      case 'get_channels':
        return [];
      default:
        return undefined;
    }
  });
  useWatchLaterStore.setState(useWatchLaterStore.getInitialState(), true);
  useProgressStore.setState(useProgressStore.getInitialState(), true);
  usePlayerStore.setState({
    ...usePlayerStore.getInitialState(),
    currentPlaylist: { id: 1, name: 'P1', auto_refresh: false },
  });
  // The rows of titles 1 to 9, as `item` numbers them
  usePlayerStore.getState().setChannels([1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => film(id * 10)));
  await useProgressStore.getState().load(1);
});

describe('loading the list', () => {
  it('indexes the titles by the channels they have', async () => {
    list = [item(1, 'Dune', { channel_ids: [10, 11] }), waiting(2, 'Shrek 5')];
    await load(1);
    expect(state().items.map((i) => i.title)).toEqual(['Dune', 'Shrek 5']);
    expect(state().byChannel.get(11)?.id).toBe(1);
    expect(state().byChannel.size).toBe(2);
    expect(state().loaded).toBe(true);
  });

  it('keeps the same items while nothing changed', async () => {
    list = [item(1, 'Dune')];
    await load(1);
    const before = state();
    await load(1);
    expect(state().items).toBe(before.items);
    expect(state().byChannel).toBe(before.byChannel);
  });

  it('drops an answer for the profile that was left', async () => {
    const answers = holdLoads();
    const first = load(1);
    const second = load(2);
    answers[1]([item(2, 'Alien', { playlist_id: 2 })]);
    answers[0]([item(1, 'Dune')]);
    await Promise.all([first, second]);
    expect(state().playlistId).toBe(2);
    expect(state().items.map((i) => i.title)).toEqual(['Alien']);
  });

  it('shows nothing of the old profile while the new one loads', async () => {
    list = [item(1, 'Dune')];
    await load(1);
    holdLoads();
    void load(2);
    expect(state()).toMatchObject({ playlistId: 2, items: [], loaded: false });
    expect(state().byChannel.size).toBe(0);
  });

  it('keeps the list when a reload fails', async () => {
    list = [item(1, 'Dune')];
    await load(1);
    overrides.get_watch_later = () => Promise.reject(new Error('locked'));
    await load(1);
    expect(state()).toMatchObject({ loaded: true, failed: false });
    expect(state().items).toHaveLength(1);
    expect(toast()).toBeNull();
  });

  it('says that the first read failed, until a new one is asked for', async () => {
    overrides.get_watch_later = () => Promise.reject(new Error('locked'));
    await load(1);
    expect(state()).toMatchObject({ loaded: false, failed: true });

    const answers = holdLoads();
    const again = load(1);
    expect(state()).toMatchObject({ loaded: false, failed: false });
    answers[0]([item(1, 'Dune')]);
    await again;
    expect(state()).toMatchObject({ loaded: true, failed: false });
  });

  it('keeps a failed read to the profile it was for', async () => {
    overrides.get_watch_later = () => Promise.reject(new Error('locked'));
    await load(1);
    holdLoads();
    void load(2);
    expect(state()).toMatchObject({ playlistId: 2, loaded: false, failed: false });
  });

  it('ignores the failure of a read that is no longer the latest', async () => {
    let fail: (err: Error) => void = () => {};
    overrides.get_watch_later = () => new Promise((_, reject) => (fail = reject));
    const first = load(1);
    holdLoads();
    void load(2);
    fail(new Error('locked'));
    await first;
    expect(state()).toMatchObject({ playlistId: 2, failed: false });
  });
});

describe('titles that arrived', () => {
  it('names the title, and Show opens the section', async () => {
    list = [waiting(1, 'Shrek 5')];
    await load(1);
    list = [arrived(1, 'Shrek 5')];
    await load(1);
    expect(toast()?.message).toBe('Now in your library: Shrek 5');
    expect(toast()?.action?.label).toBe('Show');
    toast()!.action!.run();
    expect(usePlayerStore.getState().requestedSection).toBe('later');
  });

  it('counts the others', async () => {
    list = [waiting(1, 'Shrek 5'), waiting(2, 'Dune'), waiting(3, 'Alien')];
    await load(1);
    list = [arrived(1, 'Shrek 5'), arrived(2, 'Dune'), arrived(3, 'Alien')];
    await load(1);
    expect(toast()?.message).toBe('Now in your library: Shrek 5 and 2 more');
  });

  it('says it once', async () => {
    list = [waiting(1, 'Shrek 5')];
    await load(1);
    list = [arrived(1, 'Shrek 5')];
    await load(1);
    usePlayerStore.getState().dismissToast();
    list = [arrived(1, 'Shrek 5'), item(2, 'Dune')];
    await load(1);
    expect(toast()).toBeNull();
  });

  it('says so for a waiting title that takes over the channel of another saved title', async () => {
    list = [item(1, 'Dune', { channel_ids: [10] }), waiting(2, 'Dune: Part Two')];
    await load(1);
    list = [
      item(1, 'Dune', { channel_ids: [] }),
      item(2, 'Dune: Part Two', { state: 'new', channel_ids: [10] }),
    ];
    await load(1);
    expect(toast()?.message).toBe('Now in your library: Dune: Part Two');
  });

  it('says nothing when the answer comes after the profile was left', async () => {
    list = [waiting(1, 'Shrek 5')];
    await load(1);
    const answers = holdLoads();
    const late = load(1);
    // The profile is switched, and the list has not followed yet
    usePlayerStore.getState().setCurrentPlaylist({ id: 2, name: 'P2', auto_refresh: false });
    answers[0]([arrived(1, 'Shrek 5')]);
    await late;
    expect(toast()).toBeNull();
  });

  describe('that the parental settings hide from the list', () => {
    const block = (ids: number[], visibility: 'hide' | 'lock' = 'hide') =>
      usePlayerStore.setState({
        parentalEnabled: true,
        parentalVisibility: visibility,
        blockedChannelIds: new Set(ids),
      });
    const waited = [waiting(1, 'Shrek 5'), waiting(2, 'Dune'), waiting(3, 'Alien')];
    const all = [arrived(1, 'Shrek 5'), arrived(2, 'Dune'), arrived(3, 'Alien')];

    it('are neither named nor counted', async () => {
      block([10]);
      list = waited;
      await load(1);
      list = all;
      await load(1);
      expect(toast()?.message).toBe('Now in your library: Dune and 1 more');
    });

    it('say nothing when there is no other', async () => {
      block([10]);
      list = waited;
      await load(1);
      list = [all[0], waited[1], waited[2]];
      await load(1);
      expect(toast()).toBeNull();
    });

    it('are not named where the list shows them locked, until they are unlocked', async () => {
      block([10], 'lock');
      list = [waited[0]];
      await load(1);
      list = [all[0]];
      await load(1);
      expect(toast()).toBeNull();

      usePlayerStore.setState({ parentalUnlocked: true });
      await load(1);
      expect(toast()?.message).toBe('Now in your library: Shrek 5');
    });

    it('are told of in a version that is allowed', async () => {
      block([20]);
      list = [waited[1]];
      await load(1);
      list = [arrived(2, 'Dune')].map((i) => ({ ...i, channel_ids: [20, 30] }));
      await load(1);
      expect(toast()?.message).toBe('Now in your library: Dune');
    });
  });

  it('waits for the rows: the backend can know of them before the library on screen', async () => {
    usePlayerStore.getState().setChannels([]);
    list = [waiting(1, 'Shrek 5')];
    await load(1);
    list = [arrived(1, 'Shrek 5')];
    await load(1);
    expect(toast()).toBeNull();
    usePlayerStore.getState().setChannels([film(10, 'Shrek 5')]);
    await load(1);
    expect(toast()?.message).toBe('Now in your library: Shrek 5');
  });

  it('says nothing on the first load, nor after a profile switch', async () => {
    list = [arrived(1, 'Shrek 5')];
    await load(1);
    expect(toast()).toBeNull();
    list = [arrived(2, 'Dune')];
    await switchTo(2);
    expect(toast()).toBeNull();
  });
});

describe('a film that left the list because it was watched', () => {
  const dune = item(1, 'Dune', { channel_ids: [10, 11] });
  const WATCHED = 'Watched. Removed Dune from Watch later';
  const setWatched = useProgressStore.getInitialState().setWatched;
  /** The backend takes the film off the list, as playback or a mark by hand makes it do. */
  const takeOff = () => {
    list = [];
    return stored(dune);
  };

  beforeEach(async () => {
    list = [dune];
    await load(1);
    startWatchLaterEvents();
    overrides.restore_to_watch_later = () => {
      list = [dune];
    };
  });

  it('playback: goes at once, is announced, and the progress is read again', async () => {
    const reads = calls('get_watch_progress').length;
    emit('watch-later-watched', takeOff());
    expect(state().items).toEqual([]);
    expect(toast()?.message).toBe(WATCHED);
    expect(toast()?.action?.label).toBe('Undo');
    await vi.waitFor(() => expect(calls('get_watch_later')).toHaveLength(2));
    expect(calls('get_watch_progress')).toHaveLength(reads + 1);
  });

  it('playback: Undo restores it and never touches the progress, whatever was marked before', async () => {
    overrides.set_watched = () => null;
    await setWatched(10, null, true);
    emit('watch-later-watched', takeOff());
    toast()!.action!.run();
    await vi.waitFor(() => expect(state().items).toHaveLength(1));
    expect(calls('restore_to_watch_later')).toEqual([{ saved: stored(dune), marked: null }]);
    expect(calls('set_watched')).toHaveLength(1);
  });

  it('playback in another profile than the one on screen says and changes nothing', async () => {
    const reads = calls('get_watch_progress').length;
    emit('watch-later-watched', { ...stored(dune), id: 9, playlist_id: 2 });
    await Promise.resolve();
    expect(toast()).toBeNull();
    expect(state().items).toHaveLength(1);
    expect(calls('get_watch_later')).toHaveLength(1);
    expect(calls('get_watch_progress')).toHaveLength(reads);
  });

  it('by hand: is announced, and Undo takes back the mark in the same go', async () => {
    overrides.set_watched = takeOff;
    await setWatched(11, null, true);
    expect(state().items).toEqual([]);
    expect(toast()?.message).toBe(WATCHED);
    toast()!.action!.run();
    const reads = calls('get_watch_progress').length;
    await vi.waitFor(() => expect(state().items).toHaveLength(1));
    expect(calls('restore_to_watch_later')).toEqual([{ saved: stored(dune), marked: 11 }]);
    expect(calls('set_watched')).toEqual([{ channelId: 11, episodeId: null, watched: true }]);
    // The mark is gone from the cards too
    expect(calls('get_watch_progress')).toHaveLength(reads + 1);
  });

  it('by hand: a mark that took nothing off the list says nothing', async () => {
    overrides.set_watched = () => null;
    await setWatched(10, null, true);
    expect(toast()).toBeNull();
    expect(state().items).toHaveLength(1);
  });

  it('by hand: an answer after a profile switch says nothing', async () => {
    const answers = hold('set_watched');
    const marking = setWatched(10, null, true);
    await switchTo(2);
    answers[0](stored(dune));
    await marking;
    expect(toast()).toBeNull();
    expect(state().playlistId).toBe(2);
  });

  it('is announced when the progress cannot be read', async () => {
    overrides.get_watch_progress = () => Promise.reject(new Error('locked'));
    emit('watch-later-watched', takeOff());
    await vi.waitFor(() => expect(calls('get_watch_later')).toHaveLength(2));
    expect(toast()?.message).toBe(WATCHED);
  });

  it('stays after Undo, whatever a load that started before answers', async () => {
    emit('watch-later-watched', takeOff());
    await vi.waitFor(() => expect(calls('get_watch_later')).toHaveLength(2));
    const answers = holdLoads();
    const early = load(1);
    toast()!.action!.run();
    usePlayerStore.getState().dismissToast();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]([dune]);
    await vi.waitFor(() => expect(state().items).toHaveLength(1));
    answers[0]([]);
    await early;
    expect(state().items).toHaveLength(1);
    expect(toast()).toBeNull();
  });

  it('says so when Undo fails, and leaves the mark', async () => {
    overrides.set_watched = takeOff;
    await setWatched(10, null, true);
    overrides.restore_to_watch_later = () => Promise.reject(new Error('locked'));
    toast()!.action!.run();
    await vi.waitFor(() => expect(toast()?.message).toBe(FAILED));
    expect(calls('set_watched')).toHaveLength(1);
  });
});

it('a title that disappears without a word from the backend, as in a merge, says nothing', async () => {
  list = [item(2, 'Dune', { channel_ids: [10] }), item(1, 'Dune: Part One', { channel_ids: [] })];
  await load(1);
  list = [item(1, 'Dune: Part One', { channel_ids: [10] })];
  await load(1);
  expect(state().items).toHaveLength(1);
  list = [];
  await load(1);
  expect(state().items).toEqual([]);
  expect(toast()).toBeNull();
});

describe('a title that arrives while an Undo is showing', () => {
  const dune = item(1, 'Dune');
  /** The backend takes Dune off the list, and the reload after it finds Shrek 5 in the library. */
  const takeOff = () => {
    list = [arrived(2, 'Shrek 5')];
    return stored(dune);
  };
  const removals: Array<[string, string, () => unknown]> = [
    [
      'playback',
      'Watched. Removed Dune from Watch later',
      () => emit('watch-later-watched', takeOff()),
    ],
    [
      'a mark by hand',
      'Watched. Removed Dune from Watch later',
      () => {
        overrides.set_watched = takeOff;
        return useProgressStore.getState().setWatched(10, null, true);
      },
    ],
    [
      'Remove',
      'Removed Dune from Watch later',
      () => {
        overrides.remove_from_watch_later = () => void takeOff();
        return remove(state().items[0]);
      },
    ],
  ];

  it.each(removals)('%s: leaves the notice and its Undo in place', async (_, message, act) => {
    list = [dune, waiting(2, 'Shrek 5'), waiting(3, 'Alien')];
    await load(1);
    startWatchLaterEvents();
    await act();
    await vi.waitFor(() => expect(state().items.map((i) => i.state)).toEqual(['new']));
    expect(toast()?.message).toBe(message);

    overrides.restore_to_watch_later = () => {
      list = [dune, arrived(2, 'Shrek 5'), waiting(3, 'Alien')];
    };
    toast()!.action!.run();
    await vi.waitFor(() => expect(state().items).toHaveLength(3));
    expect(calls('restore_to_watch_later')).toMatchObject([{ saved: stored(dune) }]);

    // The notice is gone: the next arrival is told, the one before it is not
    usePlayerStore.getState().dismissToast();
    list = [dune, arrived(2, 'Shrek 5'), arrived(3, 'Alien')];
    await load(1);
    expect(toast()?.message).toBe('Now in your library: Alien');
  });
});

describe('a notice and its profile', () => {
  beforeEach(async () => {
    list = [item(1, 'Dune')];
    await load(1);
  });

  it('a switch takes down a Watch later notice', async () => {
    await remove(state().items[0]);
    expect(toast()).not.toBeNull();
    await switchTo(2);
    expect(toast()).toBeNull();
  });

  it('a switch leaves the notices of others', async () => {
    await remove(state().items[0]);
    usePlayerStore.getState().showToast("Couldn't play SVT1.");
    await switchTo(2);
    expect(toast()?.message).toBe("Couldn't play SVT1.");
  });

  it('a removal that finishes after a switch says nothing, and is told once back', async () => {
    const answers = hold('remove_from_watch_later');
    const late = remove(state().items[0]);
    await switchTo(2);
    answers[0]();
    await late;
    expect(toast()).toBeNull();
    expect(state().playlistId).toBe(2);

    // Away and back: the notice is about the list on screen again
    await switchTo(1);
    const later = remove(state().items[0]);
    await switchTo(2);
    await switchTo(1);
    list = [];
    answers[1]();
    await later;
    expect(state().items).toEqual([]);
    expect(toast()?.message).toBe('Removed Dune from Watch later');
  });

  it('a failure that comes after a switch says nothing', async () => {
    let fail: (err: Error) => void = () => {};
    overrides.remove_from_watch_later = () => new Promise((_, reject) => (fail = reject));
    const late = remove(state().items[0]);
    await switchTo(2);
    fail(new Error('locked'));
    await late;
    expect(toast()).toBeNull();
  });
});

describe('removing a title', () => {
  it('says so once and Undo restores it', async () => {
    const dune = item(1, 'Dune');
    list = [dune];
    await load(1);
    await remove(state().items[0]);
    expect(calls('remove_from_watch_later')).toEqual([{ id: 1 }]);
    expect(state().items).toEqual([]);
    expect(toast()?.message).toBe('Removed Dune from Watch later');
    expect(toast()?.action?.label).toBe('Undo');

    list = [dune];
    toast()!.action!.run();
    await vi.waitFor(() => expect(state().items).toHaveLength(1));
    expect(calls('set_watched')).toEqual([]);
  });

  it('is not undone by a load that started before it', async () => {
    list = [item(1, 'Dune')];
    await load(1);
    const answers = holdLoads();
    const early = load(1);
    const removal = remove(state().items[0]);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]([item(1, 'Dune')]);
    await early;
    expect(state().items).toEqual([]);
    answers[1]([]);
    await removal;
    expect(state().items).toEqual([]);
  });

  it('changes nothing more, and shows no error, for a title that is already gone', async () => {
    list = [item(1, 'Dune'), item(2, 'Heat')];
    await load(1);
    const [dune] = state().items;
    await remove(dune);
    await remove(dune);
    expect(state().items.map((i) => i.title)).toEqual(['Heat']);
    expect(toast()?.message).toBe('Removed Dune from Watch later');
  });

  it('keeps the title and says so when it fails', async () => {
    list = [item(1, 'Dune')];
    await load(1);
    overrides.remove_from_watch_later = () => Promise.reject(new Error('locked'));
    await remove(state().items[0]);
    expect(state().items).toHaveLength(1);
    expect(toast()?.message).toBe(FAILED);
    expect(toast()?.action).toBeUndefined();
  });
});

describe('toggleChannel', () => {
  const hd = film(10, 'Dune');
  const uhd = film(11, 'Dune 4K');

  beforeEach(() => usePlayerStore.getState().setChannels([hd, uhd]));

  it('saves a title that is not saved, with the kind of the row', async () => {
    overrides.save_channel_for_later = () => {
      list = [item(1, 'Dune', { four_k: true, channel_ids: [10, 11] })];
    };
    await toggleChannel(uhd);
    expect(calls('save_channel_for_later')).toEqual([{ channelId: 11, fourK: true }]);
    await vi.waitFor(() => expect(state().byChannel.get(11)?.four_k).toBe(true));
    expect(toast()).toBeNull();
  });

  it('switches a title saved in the other kind', async () => {
    list = [item(1, 'Dune', { four_k: true, channel_ids: [10, 11] })];
    await load(1);
    await toggleChannel(hd);
    expect(calls('save_channel_for_later')).toEqual([{ channelId: 10, fourK: false }]);
    expect(calls('remove_from_watch_later')).toEqual([]);
  });

  it('removes a title saved in this kind', async () => {
    list = [item(1, 'Dune', { four_k: true, channel_ids: [10, 11] })];
    await load(1);
    await toggleChannel(uhd);
    expect(calls('remove_from_watch_later')).toEqual([{ id: 1 }]);
    expect(calls('save_channel_for_later')).toEqual([]);
  });

  it('never saves a live channel', async () => {
    await toggleChannel({ ...hd, content_type: 'live' });
    expect(calls('save_channel_for_later')).toEqual([]);
  });

  it('says so when it fails', async () => {
    overrides.save_channel_for_later = () => Promise.reject(new Error('locked'));
    await toggleChannel(hd);
    expect(toast()?.message).toBe(FAILED);
  });

  // Home holds rows of its own, which can be older than the library
  it('acts on the title it is given, not on the one that has its id now', async () => {
    usePlayerStore.getState().setChannels([film(10, 'Moonfall'), film(60, 'Dune')]);
    list = [item(1, 'Moonfall', { channel_ids: [10] })];
    await load(1);
    await toggleChannel(hd);
    expect(calls('save_channel_for_later')).toEqual([{ channelId: 60, fourK: false }]);
    expect(calls('remove_from_watch_later')).toEqual([]);
  });

  it('changes nothing, and says so, for a title that has left the library', async () => {
    usePlayerStore.getState().setChannels([film(10, 'Moonfall')]);
    list = [item(1, 'Moonfall', { channel_ids: [10] })];
    await load(1);
    await toggleChannel(hd);
    expect(calls('save_channel_for_later')).toEqual([]);
    expect(calls('remove_from_watch_later')).toEqual([]);
    expect(toast()?.message).toBe(FAILED);
  });
});

describe('readyNow', () => {
  const none = () => false;
  const loads = () => calls('get_watch_later').length;
  const moonfall = item(1, 'Moonfall', { channel_ids: [60] });
  /** A refresh swaps the ids of two films, and the list is not read again for it. */
  const refreshUnread = async () => {
    usePlayerStore.getState().setChannels([film(60, 'Moonfall'), film(61, 'Arrival')]);
    list = [moonfall];
    await load(1);
    overrides.get_channels = () => [film(60, 'Arrival'), film(61, 'Moonfall')];
    overrides.get_watch_later = () => Promise.reject(new Error('locked'));
    await reloadAfterPlaylistRefresh(1);
    list = [{ ...moonfall, channel_ids: [61] }];
  };

  it('answers from the list while it is of the library on screen', async () => {
    list = [item(1, 'Dune', { channel_ids: [10, 20] })];
    await load(1);
    const before = loads();
    expect((await readyNow(state().items[0], none))?.channel.id).toBe(10);
    expect((await readyNow(state().items[0], (c) => c.id === 10))?.channel.id).toBe(20);
    expect(loads()).toBe(before);
  });

  it('reads the list again when it is of an older library, on screen too', async () => {
    await refreshUnread();
    delete overrides.get_watch_later;
    const title = await readyNow(state().items[0], none);
    expect(title?.channel).toMatchObject({ id: 61, name: 'Moonfall' });
    await vi.waitFor(() => expect(state().byChannel.get(61)?.title).toBe('Moonfall'));
    expect(toast()).toBeNull();
  });

  it('answers nothing, and says so, when that read fails', async () => {
    await refreshUnread();
    expect(await readyNow(state().items[0], none)).toBeNull();
    expect(toast()?.message).toBe(FAILED);
  });

  it('answers nothing, and says so, for a title the library no longer has', async () => {
    await refreshUnread();
    delete overrides.get_watch_later;
    list = [{ ...moonfall, channel_ids: [] }];
    expect(await readyNow(state().items[0], none)).toBeNull();
    expect(toast()?.message).toBe(FAILED);
  });

  it('answers nothing when the profile was left meanwhile', async () => {
    await refreshUnread();
    const answers = holdLoads();
    const opening = readyNow(state().items[0], none);
    delete overrides.get_watch_later;
    await switchTo(2);
    answers[0](list);
    expect(await opening).toBeNull();
    expect(toast()).toBeNull();
  });
});

describe('a bookmark while the list lags behind the library', () => {
  const saves = () => calls('save_channel_for_later');
  const removals = () => calls('remove_from_watch_later');
  // A refresh gave Moonfall's id to Arrival, and Moonfall a new one
  const arrival = film(60, 'Arrival');
  const moonfall = item(1, 'Moonfall', { channel_ids: [60] });
  const moved = [arrival, film(61, 'Moonfall')];
  beforeEach(async () => {
    usePlayerStore.getState().setChannels([film(10, 'Arrival'), film(60, 'Moonfall')]);
    list = [moonfall];
    await load(1);
    overrides.get_channels = () => moved;
    list = [{ ...moonfall, channel_ids: [61] }];
  });

  it('decides from the list as it is for the new library', async () => {
    const answers = holdLoads();
    const refresh = reloadAfterPlaylistRefresh(1);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const shown = state().items;
    const click = toggleChannel(arrival);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    // Nothing is decided, nor changed on screen, before the answer
    expect(saves()).toEqual([]);
    expect(state().items).toBe(shown);
    answers[1](list);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    expect(saves()).toEqual([{ channelId: 60, fourK: false }]);
    expect(removals()).toEqual([]);
    list = [item(2, 'Arrival', { channel_ids: [60] }), ...list];
    for (const answer of answers) answer(list);
    await Promise.all([refresh, click]);
    expect(state().byChannel.get(60)?.title).toBe('Arrival');
    expect(state().byChannel.get(61)?.title).toBe('Moonfall');
  });

  it('reads the list again when the refresh could not', async () => {
    overrides.get_watch_later = () => Promise.reject(new Error('locked'));
    await reloadAfterPlaylistRefresh(1);
    expect(state().byChannel.get(60)?.title).toBe('Moonfall');

    await toggleChannel(arrival);
    expect(toast()?.message).toBe(FAILED);
    expect([...saves(), ...removals()]).toEqual([]);
    expect(state().items.map((i) => i.title)).toEqual(['Moonfall']);
    expect(state().failed).toBe(false);

    delete overrides.get_watch_later;
    await toggleChannel(arrival);
    expect(saves()).toEqual([{ channelId: 60, fourK: false }]);
    expect(removals()).toEqual([]);
    expect(state().byChannel.get(61)?.title).toBe('Moonfall');
  });

  it('takes off the title itself, under its new id', async () => {
    overrides.get_watch_later = () => Promise.reject(new Error('locked'));
    await reloadAfterPlaylistRefresh(1);
    delete overrides.get_watch_later;
    // The row the click was on is the old one
    await toggleChannel(film(60, 'Moonfall'));
    expect(removals()).toEqual([{ id: 1 }]);
    expect(saves()).toEqual([]);
  });

  it('decides again when the library changes during that read', async () => {
    const answers = holdLoads();
    void reloadAfterPlaylistRefresh(1);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const click = toggleChannel(arrival);
    overrides.get_channels = () => [film(70, 'Arrival'), film(60, 'Moonfall')];
    void reloadAfterPlaylistRefresh(1);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[1](list);
    await vi.waitFor(() => expect(answers).toHaveLength(4));
    expect(saves()).toEqual([]);
    delete overrides.get_watch_later;
    answers[3]([moonfall]);
    await click;
    expect(saves()).toEqual([{ channelId: 70, fourK: false }]);
    expect(removals()).toEqual([]);
  });

  it('does nothing when the profile was left during that read', async () => {
    const answers = holdLoads();
    void reloadAfterPlaylistRefresh(1);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const click = toggleChannel(arrival);
    delete overrides.get_watch_later;
    await switchTo(2);
    answers[1](list);
    await click;
    expect([...saves(), ...removals()]).toEqual([]);
  });

  it('asks nothing extra once the list is read for the library', async () => {
    await reloadAfterPlaylistRefresh(1);
    const before = calls('get_watch_later').length;
    await toggleChannel(moved[1]);
    expect(removals()).toEqual([{ id: 1 }]);
    // Only the read after the removal
    expect(calls('get_watch_later')).toHaveLength(before + 1);
  });

  it('shows no row of the old library when the new one cannot be read', async () => {
    const read = overrides.get_channels;
    overrides.get_channels = () => Promise.reject(new Error('locked'));
    await reloadAfterPlaylistRefresh(1);
    const { channels, channelLoad, retryChannels } = usePlayerStore.getState();
    expect(channels).toEqual([]);
    expect(channelLoad.live).toBe('error');
    // The list is of the new library, whose rows Retry brings
    expect(state().byChannel.get(61)?.title).toBe('Moonfall');
    overrides.get_channels = read;
    await retryChannels();
    await toggleChannel(arrival);
    expect(saves()).toEqual([{ channelId: 60, fourK: false }]);
  });

  it('forgets the TMDB cards, which are by channel id', async () => {
    usePlayerStore.setState({ tmdbCards: new Map([[60, {} as TmdbCard]]) });
    await reloadAfterPlaylistRefresh(1);
    expect(usePlayerStore.getState().tmdbCards.size).toBe(0);
  });
});

describe('saveTitle', () => {
  const hit: TitleHit = {
    tmdb_id: 77,
    content_type: 'vod',
    title: 'Shrek 5',
    original_title: 'Shrek 5',
    year: 2027,
    rating: 0,
    poster_path: '/s.jpg',
    poster_url: 'https://image.tmdb.org/t/p/w342/s.jpg',
    channel_ids: [],
  };

  it('sends what the backend stores and loads the list', async () => {
    await load(1);
    overrides.save_title_for_later = () => {
      list = [waiting(1, 'Shrek 5')];
    };
    await saveTitle(hit);
    expect(calls('save_title_for_later')).toEqual([
      {
        playlistId: 1,
        hit: {
          tmdb_id: 77,
          content_type: 'vod',
          title: 'Shrek 5',
          original_title: 'Shrek 5',
          year: 2027,
          poster_path: '/s.jpg',
        },
      },
    ]);
    expect(state().items).toHaveLength(1);
  });

  it('says so when it fails', async () => {
    await load(1);
    overrides.save_title_for_later = () => Promise.reject(new Error('locked'));
    await saveTitle(hit);
    expect(toast()?.message).toBe(FAILED);
  });
});

describe('markSeen', () => {
  it('marks the new titles seen, and an older answer does not make them new again', async () => {
    list = [arrived(1, 'Shrek 5'), waiting(2, 'Dune')];
    await load(1);
    const answers = holdLoads();
    const early = load(1);
    const marked = markSeen();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(calls('mark_watch_later_seen')).toEqual([{ playlistId: 1 }]);
    answers[0]([arrived(1, 'Shrek 5'), waiting(2, 'Dune')]);
    await early;
    expect(state().items.map((i) => i.state)).toEqual(['seen', 'waiting']);
    answers[1]([item(1, 'Shrek 5'), waiting(2, 'Dune')]);
    await marked;
    expect(toast()).toBeNull();
  });

  it('asks nothing of the backend without new titles', async () => {
    list = [item(1, 'Dune')];
    await load(1);
    await markSeen();
    expect(calls('mark_watch_later_seen')).toEqual([]);
  });
});

describe('what reloads the list', () => {
  const loads = () => calls('get_watch_later').length;

  it('the backend saying it changed, for the profile on screen only', async () => {
    await load(1);
    const stop = startWatchLaterEvents();
    emit('watch-later-changed', { playlist_id: 2 });
    expect(loads()).toBe(1);
    emit('watch-later-changed', { playlist_id: 1 });
    expect(loads()).toBe(2);
    stop();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(3));
  });

  it('a TMDB match for a waiting title only', async () => {
    list = [waiting(1, 'Shrek 5'), item(2, 'Dune')];
    await load(1);
    startWatchLaterEvents();
    emit('tmdb-card', { channel_ids: [5], card: { tmdb_id: 200 } });
    emit('tmdb-card', { channel_ids: [5], card: { tmdb_id: 999 } });
    expect(loads()).toBe(1);
    emit('tmdb-card', { channel_ids: [5], card: { tmdb_id: 100 } });
    expect(loads()).toBe(2);
  });

  it('a refresh of the profile on screen', async () => {
    await reloadAfterPlaylistRefresh(1);
    expect(loads()).toBe(1);
    await reloadAfterPlaylistRefresh(2);
    expect(loads()).toBe(1);
  });
});
