import { create } from 'zustand';
import {
  getWatchLater,
  markWatchLaterSeen,
  removeFromWatchLater,
  restoreToWatchLater,
  saveChannelForLater,
  saveTitleForLater,
  type SavedTitle,
  type SaveTitle,
  type WatchLaterItem,
} from '../lib/tauri';
import { isFourK } from '../lib/fourK';
import { logger } from '../lib/logger';
import { currentRow, isSavedVersion } from '../lib/watchLater';
import type { Channel } from '../types';
import { usePlayerStore, type ToastAction } from './player-store';

/** The titles a profile has saved for later, and what it says when they change. */
interface WatchLaterState {
  playlistId: number | null;
  /** Most recently saved first. The same array until something changes. */
  items: WatchLaterItem[];
  /** The saved title a channel is a version of. */
  byChannel: Map<number, WatchLaterItem>;
  /**
   * The library the ids in `byChannel` are from, as `playlistRefreshes` counts
   * them: a refresh can give a title's id to another title. Null before the
   * first answer.
   */
  readAgainst: number | null;
  /** Whether `items` is the profile's list, not the empty one before its first answer. */
  loaded: boolean;
  /** Whether reading the profile's list failed while there is none to show. */
  failed: boolean;
  /**
   * Reads the profile's list, and tells which titles arrived in the library
   * since the last read of the same profile. Never rejects.
   */
  load: (playlistId: number | null) => Promise<void>;
  /**
   * The bookmark on a library title: saves it, switches a title saved in the
   * other kind (4K or not) to this one, or removes it. Like the other writes
   * here it never rejects; the toast says when it failed.
   */
  toggleChannel: (channel: Channel) => Promise<void>;
  /** The bookmark on the card of a saved title: removes it, whichever version the card opens. */
  removeChannel: (channel: Channel) => Promise<void>;
  /** Saves a TMDB title the library does not have. */
  saveTitle: (title: SaveTitle) => Promise<void>;
  remove: (item: WatchLaterItem) => Promise<void>;
  /**
   * The backend took a film off the list because it was watched. `unmark`
   * takes back a mark set by hand, which Undo then does too; what playback
   * recorded stays.
   */
  leftWatched: (title: SavedTitle, unmark?: () => Promise<void>) => Promise<void>;
  /** The list was left: its titles are no longer "New". */
  markSeen: () => Promise<void>;
}

const NOTHING_LOADED = {
  items: [] as WatchLaterItem[],
  byChannel: new Map<number, WatchLaterItem>(),
  readAgainst: null,
  loaded: false,
  failed: false,
};

/**
 * Bumped by every load and every change made here. An answer whose request
 * is no longer the latest may be older than what is shown, so it is dropped.
 */
let latestRequest = 0;

function withItems(items: WatchLaterItem[]) {
  const byChannel = new Map<number, WatchLaterItem>();
  for (const item of items) for (const id of item.channel_ids) byChannel.set(id, item);
  return { items, byChannel, loaded: true, failed: false };
}

/** The profile on screen; the list may still be on its way to it after a switch. */
const currentPlaylistId = () => usePlayerStore.getState().currentPlaylist?.id ?? null;

/** The library on screen, as `readAgainst` names it. */
const currentLibrary = () => usePlayerStore.getState().playlistRefreshes;

async function readItems(playlistId: number): Promise<WatchLaterItem[]> {
  const answer = await getWatchLater(playlistId);
  return Array.isArray(answer) ? answer : [];
}

/** Loads the list of the profile on screen, whichever that is by now. */
export const reloadWatchLater = () => useWatchLaterStore.getState().load(currentPlaylistId());

type Toast = NonNullable<ReturnType<typeof usePlayerStore.getState>['toast']>;

/** The last notice shown here, and the profile it is about. */
let notice: { toast: Toast; playlistId: number | null } | null = null;

/** Every notice here goes through this: one about another profile than the one on screen is dropped. */
function notify(playlistId: number | null, message: string, action?: ToastAction) {
  if (playlistId !== currentPlaylistId()) return;
  usePlayerStore.getState().showToast(message, action);
  const { toast } = usePlayerStore.getState();
  notice = toast && { toast, playlistId };
}

/** The last notice, while it is still the toast on screen. */
function showingNotice() {
  return notice && notice.toast === usePlayerStore.getState().toast ? notice : null;
}

/** Takes down a notice about another profile than `playlistId`, if it is still showing. */
function dropNoticeOfOthers(playlistId: number | null) {
  const showing = showingNotice();
  if (showing && showing.playlistId !== playlistId) usePlayerStore.getState().dismissToast();
}

function failed(playlistId: number | null, err: unknown) {
  logger.error('Failed to update Watch later:', err);
  notify(playlistId, "Couldn't update Watch later.");
}

/** The stored half of an item, which is all the backend takes back. */
function savedTitle(item: SavedTitle): SavedTitle {
  return {
    id: item.id,
    playlist_id: item.playlist_id,
    content_type: item.content_type,
    tmdb_id: item.tmdb_id,
    lib_key: item.lib_key,
    title: item.title,
    original_title: item.original_title,
    year: item.year,
    alt_titles: item.alt_titles,
    poster_path: item.poster_path,
    four_k: item.four_k,
    state: item.state,
    added_at: item.added_at,
  };
}

/**
 * The row a bookmark stands for and the saved title it is a version of. What
 * the store holds answers that only for the library it was read against. While
 * it lags behind, or could not be read, the list is asked for here: what is on
 * screen waits for the next load. Null when there is nothing to act on.
 */
async function savedNow(
  channel: Channel
): Promise<{ row: Channel; saved: WatchLaterItem | undefined } | null> {
  const playlistId = currentPlaylistId();
  const library = currentLibrary();
  const held = useWatchLaterStore.getState();
  if (held.playlistId === playlistId && held.readAgainst === library) {
    return { row: channel, saved: held.byChannel.get(channel.id) };
  }
  if (playlistId === null) return null;
  let items: WatchLaterItem[];
  try {
    items = await readItems(playlistId);
  } catch (err) {
    failed(playlistId, err);
    return null;
  }
  if (playlistId !== currentPlaylistId()) return null;
  const row = currentRow(channel, usePlayerStore.getState().channels);
  if (!row) return null;
  // Refreshed again meanwhile: this answer is as old as the one held
  if (library !== currentLibrary()) return savedNow(row);
  return { row, saved: withItems(items).byChannel.get(row.id) };
}

const UNDO = 'Undo';

/** Undo of a removal. */
async function restore(title: SavedTitle, unmark?: () => Promise<void>): Promise<void> {
  try {
    await restoreToWatchLater(savedTitle(title));
  } catch (err) {
    failed(title.playlist_id, err);
    return;
  }
  await unmark?.();
  await reloadWatchLater();
}

/** The backend has taken `title` off its list: so does this one, and says so with an Undo. */
async function takenOff(title: SavedTitle, message: string, unmark?: () => Promise<void>) {
  if (title.playlist_id !== currentPlaylistId()) return;
  // Gone at once, and no load that started before the removal brings it back
  latestRequest++;
  const { items } = useWatchLaterStore.getState();
  if (items.some((i) => i.id === title.id)) {
    useWatchLaterStore.setState(withItems(items.filter((i) => i.id !== title.id)));
  }
  notify(title.playlist_id, message, {
    label: UNDO,
    run: () => void restore(title, unmark),
  });
  await reloadWatchLater();
}

/**
 * Titles that were waited for and that the library has now. Never in place of
 * an Undo, which could not be had back; "New" in the list tells of them too.
 */
function announceArrivals(playlistId: number, before: WatchLaterItem[], items: WatchLaterItem[]) {
  const waited = new Set(before.filter((i) => i.state === 'waiting').map((i) => i.id));
  const arrived = items.filter((i) => i.state === 'new' && waited.has(i.id));
  if (arrived.length === 0 || showingNotice()?.toast.action?.label === UNDO) return;
  const others = arrived.length > 1 ? ` and ${arrived.length - 1} more` : '';
  notify(playlistId, `Now in your library: ${arrived[0].title}${others}`, {
    label: 'Show',
    run: () => usePlayerStore.getState().requestSection('later'),
  });
}

export const useWatchLaterStore = create<WatchLaterState>((set, get) => ({
  playlistId: null,
  ...NOTHING_LOADED,

  load: async (playlistId) => {
    const request = ++latestRequest;
    const readAgainst = currentLibrary();
    // Another profile's titles never show under this one
    if (get().playlistId !== playlistId) {
      set({ playlistId, ...NOTHING_LOADED });
      dropNoticeOfOthers(playlistId);
    }
    if (get().failed) set({ failed: false });
    if (playlistId === null) return;
    let items: WatchLaterItem[];
    try {
      items = await readItems(playlistId);
    } catch (err) {
      logger.warn('Could not load Watch later:', err);
      // A list already read is still the best answer there is
      if (request === latestRequest && !get().loaded) set({ failed: true });
      return;
    }
    if (request !== latestRequest) return;
    const before = get();
    if (before.readAgainst !== readAgainst) set({ readAgainst });
    // Unchanged (nearly every reload): keep the same objects, so no card
    // re-renders for nothing. Both came from the same serializer.
    if (before.loaded && JSON.stringify(before.items) === JSON.stringify(items)) return;
    set(withItems(items));
    announceArrivals(playlistId, before.items, items);
  },

  toggleChannel: async (channel) => {
    if (channel.content_type === 'live') return;
    const playlistId = currentPlaylistId();
    const now = await savedNow(channel);
    if (!now) return;
    const { row, saved } = now;
    if (saved && isSavedVersion(saved, row, usePlayerStore.getState().channels)) {
      await get().remove(saved);
      return;
    }
    try {
      await saveChannelForLater(row.id, isFourK(row));
    } catch (err) {
      failed(playlistId, err);
      return;
    }
    await reloadWatchLater();
  },

  removeChannel: async (channel) => {
    const now = await savedNow(channel);
    if (now?.saved) await get().remove(now.saved);
    // The card stood for another title: the list is what is out of date
    else if (now) await reloadWatchLater();
  },

  saveTitle: async (saving) => {
    const playlistId = currentPlaylistId();
    if (playlistId === null) return;
    const { tmdb_id, content_type, title, original_title, year, poster_path } = saving;
    try {
      await saveTitleForLater(playlistId, {
        tmdb_id,
        content_type,
        title,
        original_title,
        year,
        poster_path,
      });
    } catch (err) {
      failed(playlistId, err);
      return;
    }
    await reloadWatchLater();
  },

  remove: async (item) => {
    try {
      await removeFromWatchLater(item.id);
    } catch (err) {
      failed(item.playlist_id, err);
      return;
    }
    await takenOff(item, `Removed ${item.title} from Watch later`);
  },

  leftWatched: (title, unmark) =>
    takenOff(title, `Watched. Removed ${title.title} from Watch later`, unmark),

  markSeen: async () => {
    const { playlistId, items } = get();
    if (playlistId === null || !items.some((i) => i.state === 'new')) return;
    try {
      await markWatchLaterSeen(playlistId);
    } catch (err) {
      // Nobody asked for this one: the titles stay "New" until the next visit
      logger.warn('Could not mark Watch later as seen:', err);
      return;
    }
    if (get().playlistId !== playlistId) return;
    // An answer from before this would show them as new again
    latestRequest++;
    set(withItems(get().items.map((i) => (i.state === 'new' ? { ...i, state: 'seen' } : i))));
    await reloadWatchLater();
  },
}));
