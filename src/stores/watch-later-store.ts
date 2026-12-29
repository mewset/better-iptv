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
import {
  currentRow,
  isSavedVersion,
  listedTitles,
  readyTitles,
  rowsById,
  type ReadyTitle,
} from '../lib/watchLater';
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
  /** The titles seen waiting whose arrival has not been told yet. */
  awaited: ReadonlySet<number>;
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
  /**
   * What the library has now of a saved title a card stands for: the only way
   * to play or open one. Null when it has nothing, or could not be asked; the
   * toast says so.
   */
  readyNow: (
    item: WatchLaterItem,
    isBlocked: (channel: Channel) => boolean
  ) => Promise<ReadyTitle | null>;
  /** Saves a TMDB title the library does not have. */
  saveTitle: (title: SaveTitle) => Promise<void>;
  remove: (item: WatchLaterItem) => Promise<void>;
  /**
   * The backend took a film off the list because it was watched. Undo takes
   * back a mark set by hand too; what playback recorded stays.
   */
  leftWatched: (title: SavedTitle, mark?: HandMark) => Promise<void>;
  /** The list was left: its titles are no longer "New". */
  markSeen: () => Promise<void>;
}

/** A film marked as watched by hand. */
interface HandMark {
  channelId: number;
  /** Reads the marks again, for when this one is taken back. */
  reload: () => Promise<void>;
}

const NOTHING_LOADED = {
  items: [] as WatchLaterItem[],
  byChannel: new Map<number, WatchLaterItem>(),
  readAgainst: null,
  loaded: false,
  failed: false,
  awaited: new Set<number>(),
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
 * The titles as they are for the library on screen, which is what decides
 * whatever a click does. Those the store holds, unless the library has been
 * refreshed since they were read: they are then read again here. Null, which
 * the toast has told of, when that failed; and when the profile was left.
 */
async function currentItems(): Promise<WatchLaterItem[] | null> {
  const playlistId = currentPlaylistId();
  const library = currentLibrary();
  const held = useWatchLaterStore.getState();
  if (held.playlistId === playlistId && held.readAgainst === library) return held.items;
  if (playlistId === null) return null;
  let items: WatchLaterItem[];
  try {
    items = await readItems(playlistId);
  } catch (err) {
    failed(playlistId, err);
    return null;
  }
  if (playlistId !== currentPlaylistId()) return null;
  // Refreshed again meanwhile: this answer is as old as the one held
  return library === currentLibrary() ? items : currentItems();
}

const UNDO = 'Undo';

/** Undo of a removal. */
async function restore(title: SavedTitle, mark?: HandMark): Promise<void> {
  try {
    await restoreToWatchLater(savedTitle(title), mark?.channelId ?? null);
  } catch (err) {
    failed(title.playlist_id, err);
    return;
  }
  await mark?.reload();
  await reloadWatchLater();
}

/** The backend has taken `title` off its list: so does this one, and says so with an Undo. */
async function takenOff(title: SavedTitle, message: string, mark?: HandMark) {
  if (title.playlist_id !== currentPlaylistId()) return;
  // Gone at once, and no load that started before the removal brings it back
  latestRequest++;
  const { items } = useWatchLaterStore.getState();
  if (items.some((i) => i.id === title.id)) {
    useWatchLaterStore.setState(withItems(items.filter((i) => i.id !== title.id)));
  }
  notify(title.playlist_id, message, {
    label: UNDO,
    run: () => void restore(title, mark),
  });
  await reloadWatchLater();
}

/**
 * Tells of the titles that were waited for and that the list shows now, and
 * returns those still to be told of: the backend can know of a title before
 * its row is on screen. A title the parental controls block is told of once it
 * is unlocked: its card does not name it either. Never in place of an Undo,
 * which could not be had back; "New" in the list tells of them too.
 */
function announceArrivals(
  playlistId: number,
  awaited: ReadonlySet<number>,
  items: WatchLaterItem[]
): ReadonlySet<number> {
  const arrived = items.filter((i) => i.state === 'new' && awaited.has(i.id));
  if (arrived.length === 0) return awaited;
  const s = usePlayerStore.getState();
  const shown = listedTitles(
    arrived,
    rowsById(new Set(arrived.flatMap((i) => i.channel_ids)), s.channels),
    {
      enabled: s.parentalEnabled,
      autoDetect: s.parentalAutoDetect,
      blockedIds: s.blockedChannelIds,
      blockedCategories: s.blockedCategories,
      unlocked: s.parentalUnlocked,
    },
    'hide'
  ).map((t) => t.item);
  if (shown.length === 0) return awaited;
  if (showingNotice()?.toast.action?.label !== UNDO) {
    const others = shown.length > 1 ? ` and ${shown.length - 1} more` : '';
    notify(playlistId, `Now in your library: ${shown[0].title}${others}`, {
      label: 'Show',
      run: () => usePlayerStore.getState().requestSection('later'),
    });
  }
  const told = new Set(shown.map((i) => i.id));
  return new Set([...awaited].filter((id) => !told.has(id)));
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
    if (!before.loaded || JSON.stringify(before.items) !== JSON.stringify(items)) {
      set(withItems(items));
    }
    const waiting = items.filter((i) => i.state === 'waiting').map((i) => i.id);
    set({ awaited: announceArrivals(playlistId, new Set([...before.awaited, ...waiting]), items) });
  },

  toggleChannel: async (channel) => {
    if (channel.content_type === 'live') return;
    const playlistId = currentPlaylistId();
    const items = await currentItems();
    if (!items) return;
    const { channels } = usePlayerStore.getState();
    const row = currentRow(channel, channels);
    if (!row) {
      failed(playlistId, 'The title is not in the library');
      return;
    }
    const saved = items.find((i) => i.channel_ids.includes(row.id));
    if (saved && isSavedVersion(saved, row, channels)) {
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

  readyNow: async (item, isBlocked) => {
    const shown = get().items;
    const items = await currentItems();
    if (!items) return null;
    // Read here, so what is on screen is of an older library: it follows
    if (items !== shown) void reloadWatchLater();
    const now = items.filter((i) => i.id === item.id);
    const rows = rowsById(
      new Set(now.flatMap((i) => i.channel_ids)),
      usePlayerStore.getState().channels
    );
    const [title] = readyTitles(now, rows, isBlocked);
    if (!title) failed(item.playlist_id, 'The title is not in the library');
    return title ?? null;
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

  leftWatched: (title, mark) =>
    takenOff(title, `Watched. Removed ${title.title} from Watch later`, mark),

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
