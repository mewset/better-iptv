import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';
import {
  getWatchLater,
  markWatchLaterSeen,
  removeFromWatchLater,
  restoreToWatchLater,
  saveChannelForLater,
  saveTitleForLater,
  WATCH_LATER_CHANGED_EVENT,
  type SavedTitle,
  type TitleHit,
  type WatchLaterChanged,
  type WatchLaterItem,
} from '../lib/tauri';
import { isFourK } from '../lib/fourK';
import { logger } from '../lib/logger';
import { TMDB_CARD_EVENT, type TmdbCardEvent } from '../lib/tmdb';
import { isSavedVersion } from '../lib/watchLater';
import { progressKey } from '../lib/watchProgress';
import type { Channel } from '../types';
import { usePlayerStore } from './player-store';
import { useProgressStore } from './progress-store';

/** The titles a profile has saved for later, and what it says when they change. */
interface WatchLaterState {
  playlistId: number | null;
  /** Most recently saved first. The same array until something changes. */
  items: WatchLaterItem[];
  /** The saved title a channel is a version of. */
  byChannel: Map<number, WatchLaterItem>;
  /** Whether `items` is the profile's list, not the empty one before its first answer. */
  loaded: boolean;
  /**
   * Reads the profile's list and tells what changed since the last read of
   * the same profile. Never rejects.
   */
  load: (playlistId: number | null) => Promise<void>;
  /**
   * The bookmark on a library title: saves it, switches a title saved in the
   * other kind (4K or not) to this one, or removes it. Like the other writes
   * here it never rejects; the toast says when it failed.
   */
  toggleChannel: (channel: Channel) => Promise<void>;
  /** Saves a TMDB title the library does not have. */
  saveTitle: (hit: TitleHit) => Promise<void>;
  remove: (item: WatchLaterItem) => Promise<void>;
  /** The list was left: its titles are no longer "New". */
  markSeen: () => Promise<void>;
}

const NOTHING_LOADED = {
  items: [] as WatchLaterItem[],
  byChannel: new Map<number, WatchLaterItem>(),
  loaded: false,
};

/**
 * Bumped by every load and every change made here. An answer whose request
 * is no longer the latest may be older than what is shown, so it is dropped.
 */
let latestRequest = 0;

/** Titles whose removal is on its way to the backend, so a load that misses them stays quiet. */
const removing = new Set<number>();

function withItems(items: WatchLaterItem[]) {
  const byChannel = new Map<number, WatchLaterItem>();
  for (const item of items) for (const id of item.channel_ids) byChannel.set(id, item);
  return { items, byChannel, loaded: true };
}

function failed(err: unknown) {
  logger.error('Failed to update Watch later:', err);
  usePlayerStore.getState().showToast("Couldn't update Watch later.");
}

/** The stored half of an item, which is all the backend takes back. */
function savedTitle(item: WatchLaterItem): SavedTitle {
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

/** The profile on screen; the list may still be on its way to it after a switch. */
const currentPlaylistId = () => usePlayerStore.getState().currentPlaylist?.id ?? null;
const reload = () => useWatchLaterStore.getState().load(currentPlaylistId());

/** Undo of a removal. `markedId` is the film whose watched mark, set by hand, goes too. */
async function restore(item: WatchLaterItem, markedId?: number): Promise<void> {
  try {
    await restoreToWatchLater(savedTitle(item));
  } catch (err) {
    failed(err);
    return;
  }
  // This reloads the list as well
  if (markedId !== undefined) await useProgressStore.getState().setWatched(markedId, null, false);
  else await reload();
}

/** Titles the library has now and did not have before. */
function announceArrivals(before: WatchLaterState, items: WatchLaterItem[]) {
  const known = new Set(before.items.filter((i) => i.state === 'new').map((i) => i.id));
  const arrived = items.filter(
    (i) =>
      i.state === 'new' &&
      !known.has(i.id) &&
      // Two saved titles that proved to be one: the library had it already
      !i.channel_ids.some((id) => before.byChannel.has(id))
  );
  if (arrived.length === 0) return;
  const others = arrived.length > 1 ? ` and ${arrived.length - 1} more` : '';
  const { showToast, requestSection } = usePlayerStore.getState();
  showToast(`Now in your library: ${arrived[0].title}${others}`, {
    label: 'Show',
    run: () => requestSection('later'),
  });
}

/** A film the backend took off the list because it was watched. */
async function announceWatched(before: WatchLaterState, items: WatchLaterItem[]) {
  const kept = new Set(items.map((i) => i.id));
  // A row that another title has now was merged into it, not removed
  const taken = new Set(items.flatMap((i) => i.channel_ids));
  const gone = before.items.filter(
    (i) =>
      i.content_type === 'vod' &&
      !kept.has(i.id) &&
      !removing.has(i.id) &&
      !i.channel_ids.some((id) => taken.has(id))
  );
  if (gone.length === 0) return;

  // The progress held may be older than the list: any event reloads the list,
  // while the progress follows every 15 s. Read now, it includes the mark
  // that took the film off the list.
  await useProgressStore.getState().load(before.playlistId);
  if (useWatchLaterStore.getState().playlistId !== before.playlistId) return;
  const { index, markedByHand } = useProgressStore.getState();
  const watched = gone.find((i) =>
    i.channel_ids.some((id) => index.byKey.get(progressKey(id))?.watched)
  );
  if (!watched) return;
  // The version marked last is the one that took the film off the list
  const markedId = [...markedByHand].filter((id) => watched.channel_ids.includes(id)).pop();
  usePlayerStore.getState().showToast(`Watched. Removed ${watched.title} from Watch later`, {
    label: 'Undo',
    run: () => void restore(watched, markedId),
  });
}

export const useWatchLaterStore = create<WatchLaterState>((set, get) => ({
  playlistId: null,
  ...NOTHING_LOADED,

  load: async (playlistId) => {
    const request = ++latestRequest;
    // Another profile's titles never show under this one
    if (get().playlistId !== playlistId) set({ playlistId, ...NOTHING_LOADED });
    if (playlistId === null) return;
    let items: WatchLaterItem[];
    try {
      const answer = await getWatchLater(playlistId);
      items = Array.isArray(answer) ? answer : [];
    } catch (err) {
      logger.warn('Could not load Watch later:', err);
      return;
    }
    if (request !== latestRequest) return;
    const before = get();
    // Unchanged (nearly every reload): keep the same objects, so no card
    // re-renders for nothing. Both came from the same serializer.
    if (before.loaded && JSON.stringify(before.items) === JSON.stringify(items)) return;
    set(withItems(items));
    if (!before.loaded) return;
    announceArrivals(before, items);
    await announceWatched(before, items);
  },

  toggleChannel: async (channel) => {
    if (channel.content_type === 'live') return;
    const saved = get().byChannel.get(channel.id);
    if (saved && isSavedVersion(saved, channel, usePlayerStore.getState().channels)) {
      await get().remove(saved);
      return;
    }
    try {
      await saveChannelForLater(channel.id, isFourK(channel));
    } catch (err) {
      failed(err);
      return;
    }
    await reload();
  },

  saveTitle: async (hit) => {
    const playlistId = currentPlaylistId();
    if (playlistId === null) return;
    const { tmdb_id, content_type, title, original_title, year, poster_path } = hit;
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
      failed(err);
      return;
    }
    await reload();
  },

  remove: async (item) => {
    if (removing.has(item.id)) return;
    removing.add(item.id);
    try {
      await removeFromWatchLater(item.id);
      // Gone at once, and no load that started before the removal brings it back
      latestRequest++;
      if (get().items.some((i) => i.id === item.id)) {
        set(withItems(get().items.filter((i) => i.id !== item.id)));
      }
      usePlayerStore.getState().showToast(`Removed ${item.title} from Watch later`, {
        label: 'Undo',
        run: () => void restore(item),
      });
    } catch (err) {
      failed(err);
      return;
    } finally {
      removing.delete(item.id);
    }
    await reload();
  },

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
    // An older answer would call them new, and announce them, again
    latestRequest++;
    set(withItems(get().items.map((i) => (i.state === 'new' ? { ...i, state: 'seen' } : i))));
    await reload();
  },
}));

/**
 * Reloads the list when the backend says it changed, and when a TMDB match
 * may have found a title that is waited for. Returns its stop.
 */
export function startWatchLaterEvents(): () => void {
  const changed = listen<WatchLaterChanged>(WATCH_LATER_CHANGED_EVENT, ({ payload }) => {
    if (payload.playlist_id === currentPlaylistId()) void reload();
  });
  const matched = listen<TmdbCardEvent>(TMDB_CARD_EVENT, ({ payload }) => {
    const { items } = useWatchLaterStore.getState();
    if (items.some((i) => i.state === 'waiting' && i.tmdb_id === payload.card.tmdb_id)) {
      void reload();
    }
  });
  return () => {
    for (const listener of [changed, matched]) void listener.then((unlisten) => unlisten());
  };
}
