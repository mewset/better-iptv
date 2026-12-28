import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { startWatchLaterEvents, useWatchLaterStore } from '../../stores/watch-later-store';
import { usePlayerStore } from '../../stores/player-store';
import { useProgressStore } from '../../stores/progress-store';
import { reloadAfterPlaylistRefresh } from '../../lib/afterPlaylistRefresh';
import type { TitleHit, WatchLaterItem, WatchProgress } from '../../lib/tauri';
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

const watchedFilm = (channel_id: number): WatchProgress => ({
  channel_id,
  episode_id: '',
  position_secs: 5000,
  duration_secs: 5400,
  watched: true,
  updated_at: 1,
  played_at: 1,
});

/** What the backend holds; the commands under test read and change it. */
let list: WatchLaterItem[];
let progress: WatchProgress[];
/** Answers that replace the defaults below, per command. */
let overrides: Record<string, (args: Record<string, unknown>) => unknown>;

const { load, toggleChannel, saveTitle, remove, markSeen } = useWatchLaterStore.getInitialState();
const state = () => useWatchLaterStore.getState();
const toast = () => usePlayerStore.getState().toast;
const calls = (cmd: string) =>
  mockedInvoke.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);

/** Holds every `get_watch_later` answer until the test gives it, in call order. */
function holdLoads() {
  const answers: Array<(items: WatchLaterItem[]) => void> = [];
  overrides.get_watch_later = () => new Promise((resolve) => answers.push(resolve));
  return answers;
}

beforeEach(async () => {
  list = [];
  progress = [];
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
        return progress;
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
    expect(state().items).toHaveLength(1);
    expect(toast()).toBeNull();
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

  it('says nothing on the first load, nor after a profile switch', async () => {
    list = [arrived(1, 'Shrek 5')];
    await load(1);
    expect(toast()).toBeNull();
    list = [arrived(2, 'Dune')];
    await load(2);
    expect(toast()).toBeNull();
    list = [];
    await load(1);
    expect(toast()).toBeNull();
  });
});

describe('a watched film that left the list', () => {
  const dune = item(1, 'Dune');

  /** The film is watched in the backend, which drops it from the list. */
  async function watchDune() {
    list = [dune];
    await load(1);
    list = [];
    progress = [watchedFilm(10)];
    await load(1);
  }

  it('is announced, also when the progress held was read before it was watched', async () => {
    await watchDune();
    expect(state().items).toEqual([]);
    expect(toast()?.message).toBe('Watched. Removed Dune from Watch later');
    expect(toast()?.action?.label).toBe('Undo');
  });

  it('comes back with Undo, which leaves a mark that playback set', async () => {
    await watchDune();
    list = [dune];
    toast()!.action!.run();
    await vi.waitFor(() => expect(state().items).toHaveLength(1));
    const saved: Partial<WatchLaterItem> = { ...dune };
    delete saved.poster_url;
    delete saved.channel_ids;
    expect(calls('restore_to_watch_later')).toEqual([{ saved }]);
    expect(calls('set_watched')).toEqual([]);
  });

  it('is announced when it was marked by hand, and Undo takes the mark back', async () => {
    list = [dune];
    await load(1);
    overrides.set_watched = ({ watched }) => {
      list = [];
      progress = watched ? [watchedFilm(10)] : [];
    };
    await useProgressStore.getState().setWatched(10, null, true);
    expect(toast()?.message).toBe('Watched. Removed Dune from Watch later');

    overrides.restore_to_watch_later = () => {
      list = [dune];
    };
    overrides.set_watched = () => {
      progress = [];
    };
    toast()!.action!.run();
    await vi.waitFor(() => expect(state().items).toHaveLength(1));
    expect(calls('set_watched')).toEqual([
      { channelId: 10, episodeId: null, watched: true },
      { channelId: 10, episodeId: null, watched: false },
    ]);
  });

  it('is not taken for marked by hand once the mark was removed', async () => {
    await useProgressStore.getState().setWatched(10, null, true);
    await useProgressStore.getState().setWatched(10, null, false);
    await watchDune();
    toast()!.action!.run();
    await vi.waitFor(() => expect(calls('restore_to_watch_later')).toHaveLength(1));
    expect(calls('set_watched')).toHaveLength(2);
  });

  it('says so when Undo fails', async () => {
    await watchDune();
    overrides.restore_to_watch_later = () => Promise.reject(new Error('locked'));
    toast()!.action!.run();
    await vi.waitFor(() => expect(toast()?.message).toBe(FAILED));
  });

  it('is not announced when it went away unwatched', async () => {
    list = [dune];
    await load(1);
    list = [];
    await load(1);
    expect(state().items).toEqual([]);
    expect(toast()).toBeNull();
  });

  it('is not announced for the profile that was left meanwhile', async () => {
    list = [dune];
    await load(1);
    list = [];
    let answer: (entries: WatchProgress[]) => void = () => {};
    overrides.get_watch_progress = () => new Promise((resolve) => (answer = resolve));
    const reload = load(1);
    await vi.waitFor(() => expect(calls('get_watch_progress')).toHaveLength(2));
    await load(2);
    answer([watchedFilm(10)]);
    await reload;
    expect(toast()).toBeNull();
  });
});

it('a merge of two titles announces nothing', async () => {
  progress = [watchedFilm(10)];
  await useProgressStore.getState().load(1);
  list = [item(2, 'Dune', { channel_ids: [10] }), waiting(1, 'Dune: Part One')];
  await load(1);
  list = [item(1, 'Dune: Part One', { state: 'new', channel_ids: [10, 11] })];
  await load(1);
  expect(state().items).toHaveLength(1);
  expect(toast()).toBeNull();
});

describe('removing a title', () => {
  it('says so once and Undo restores it', async () => {
    progress = [watchedFilm(10)];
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

  it('is never called watched by a load that answers during it', async () => {
    progress = [watchedFilm(10)];
    list = [item(1, 'Dune')];
    await load(1);
    let done: () => void = () => {};
    overrides.remove_from_watch_later = () => {
      list = [];
      return new Promise<void>((resolve) => (done = resolve));
    };
    const removal = remove(state().items[0]);
    await load(1);
    expect(state().items).toEqual([]);
    expect(toast()).toBeNull();
    done();
    await removal;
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
  /** The handler registered for `event`, called with `payload`. */
  function emit(event: string, payload: unknown) {
    const call = mockedListen.mock.calls.find(([name]) => name === event);
    expect(call).toBeDefined();
    (call![1] as (e: { payload: unknown }) => void)({ payload });
  }
  const loads = () => calls('get_watch_later').length;

  it('the backend saying it changed, for the profile on screen only', async () => {
    await load(1);
    const stop = startWatchLaterEvents();
    emit('watch-later-changed', { playlist_id: 2 });
    expect(loads()).toBe(1);
    emit('watch-later-changed', { playlist_id: 1 });
    expect(loads()).toBe(2);
    stop();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(2));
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
