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
import { isSavedVersion } from '../lib/watchLater';
import type { Channel } from '../types';
import { usePlayerStore, type ToastAction } from './player-store';

/** The titles a profile has saved for later, and what it says when they change. */
interface WatchLaterState {
  playlistId: number | null;
  /** Most recently saved first. The same array until something changes. */
  items: WatchLaterItem[];
  /** The saved title a channel is a version of. */
  byChannel: Map<number, WatchLaterItem>;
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
    // Another profile's titles never show under this one
    if (get().playlistId !== playlistId) {
      set({ playlistId, ...NOTHING_LOADED });
      dropNoticeOfOthers(playlistId);
    }
    if (get().failed) set({ failed: false });
    if (playlistId === null) return;
    let items: WatchLaterItem[];
    try {
      const answer = await getWatchLater(playlistId);
      items = Array.isArray(answer) ? answer : [];
    } catch (err) {
      logger.warn('Could not load Watch later:', err);
      // A list already read is still the best answer there is
      if (request === latestRequest && !get().loaded) set({ failed: true });
      return;
    }
    if (request !== latestRequest) return;
    const before = get();
    // Unchanged (nearly every reload): keep the same objects, so no card
    // re-renders for nothing. Both came from the same serializer.
    if (before.loaded && JSON.stringify(before.items) === JSON.stringify(items)) return;
    set(withItems(items));
    announceArrivals(playlistId, before.items, items);
  },

  toggleChannel: async (channel) => {
    if (channel.content_type === 'live') return;
    const playlistId = currentPlaylistId();
    const saved = get().byChannel.get(channel.id);
    if (saved && isSavedVersion(saved, channel, usePlayerStore.getState().channels)) {
      await get().remove(saved);
      return;
    }
    try {
      await saveChannelForLater(channel.id, isFourK(channel));
    } catch (err) {
      failed(playlistId, err);
      return;
    }
    await reloadWatchLater();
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
