import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { categorySectionType, usePlayerStore, type Section } from '../stores/player-store';
import { useEpgStore } from '../stores/epg-store';
import {
  getChannelGroups,
  getStalePlaylistIds,
  getSeriesInfo,
  getXtreamSeriesId,
  getLocalSeriesInfo,
  getTmdbStatus,
  getFeaturedTitles,
  type FeaturedTitle,
  type CategoryGroups,
  type TmdbCard,
  type TitleHit,
  type TmdbDetails,
  type SaveTitle,
  type WatchLaterItem,
} from '../lib/tauri';
import { CategoryBar } from './CategoryBar';
import { SearchTypeTabs, SEARCH_TYPES, type SearchType } from './SearchTypeTabs';
import { TmdbResults, hitItem } from './TmdbResults';
import { TitleSortMenu } from './TitleSortMenu';
import { GuideView } from './GuideView';
import { ChannelGridPlaceholder } from './ChannelGridPlaceholder';
import { ChannelLoadError } from './ChannelLoadError';
import { sectionLoadStatus } from '../lib/channelLoad';
import { lookAheadChannels } from '../lib/gridLookahead';
import { HomeView } from './HomeView';
import { WatchLaterView, type WatchLaterHandle } from './WatchLaterView';
import { ChannelCard } from './ChannelCard';
import { PosterCard } from './PosterCard';
import { MoviesHero } from './MoviesHero';
import { NowPlayingBar } from './NowPlayingBar';
import { Toast } from './Toast';
import { Rail } from './Rail';
import { TopBar } from './TopBar';
import { Search, Star } from 'lucide-react';
import DetailView from './DetailView';
import { MissingTitleView } from './MissingTitleView';
import Settings, { type SettingsHandle } from './Settings';
import PinEntryModal from './modals/PinEntryModal';
import ConfirmationModal from './modals/ConfirmationModal';
import RefreshModal from './modals/RefreshModal';
import TmdbMatchModal from './modals/TmdbMatchModal';
import { cardFromDetails, homeGateOpen } from '../lib/tmdb';
import type { Channel, Episode, SeriesInfo } from '../types';
import { fetchSeriesInfo } from '../lib/seriesInfo';
import { dockQueue, queueFrom } from '../lib/seriesQueue';
import { cleanEpisodeTitle } from '../lib/episodeTitle';
import { finaleOf, nextUp } from '../lib/watchProgress';
import { useProgressStore } from '../stores/progress-store';
import { reloadWatchLater, useWatchLaterStore } from '../stores/watch-later-store';
import { logger } from '../lib/logger';
import { reloadAfterPlaylistRefresh } from '../lib/afterPlaylistRefresh';
import { useResponsiveGrid, getGridClasses } from '../hooks/useResponsiveGrid';
import { guideAnswered, nowNextFor, useNowNext } from '../hooks/useNowNext';
import { useNow } from '../hooks/useNow';
import { startEpgEvents } from '../lib/epgEvents';
import { startWatchLaterEvents } from '../lib/watchLaterEvents';
import {
  currentRow,
  listedTitles,
  neighbourOf,
  readyTitles,
  rowsById,
  rowsUnderOtherNames,
  savedVersionIds,
  type ReadyTitle,
} from '../lib/watchLater';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { gridCellId, useGridKeyboardNav } from '../hooks/useGridKeyboardNav';
import { useChannelPlayback } from '../hooks/useChannelPlayback';
import { isAdultContent, shouldBlockChannel } from '../lib/parentalControls';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useChannelFilter } from '../hooks/useChannelFilter';
import { useTitleRatings } from '../hooks/useTitleRatings';
import { useUpdateCheck } from '../hooks/useUpdateCheck';
import { useTmdbCards } from '../hooks/useTmdbCards';
import { useTitleNav } from '../hooks/useTitleNav';
import { useTmdbTitleSearch } from '../hooks/useTmdbTitleSearch';
import { useHomeRows } from '../hooks/useHomeRows';
import type { HomeHeroItem, HomePickView, HomeRailSpec } from './HomeView';
import { greeting } from '../lib/greeting';
import { openUrl } from '@tauri-apps/plugin-opener';
import { newestTitles } from '../lib/newestTitle';
import { cardEpg, formatClockAt } from '../lib/epgTime';

const SECTION_TITLES: Record<Section, string> = {
  home: 'Home',
  live: 'Live TV',
  vod: 'Movies',
  series: 'Series',
  favorites: 'Favorites',
  later: 'Watch later',
  guide: 'TV Guide',
};

/** A Home genre row with fewer titles than this after parental filtering is dropped. */
const HOME_MIN_TITLES = 3;
/** Home's favourite and Watch later rows show this many at most: they are not virtualised. */
const HOME_ROW_MAX = 24;
/** Titles the Home banner rotates through, the day's pick included. */
const HOME_HERO_MAX = 10;
/** The date beside Home's greeting in the top bar: "Sunday, 15 November". */
const HOME_DATE = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
/**
 * The list's top padding (`pt-5`): the virtualiser's offsets start below it,
 * so a row scrolled to its end by `scrollToIndex` needs this much more.
 */
const LIST_PADDING_TOP = 20;
/** The list's bottom padding (`pb-32`), which is what the dock covers while something plays. */
const DOCK_CLEARANCE = 128;
/** What a section without a category bar, or a failed fetch, shows: no chips. */
const NO_CATEGORIES: CategoryGroups = { pinned: [], others: [] };

// [singular, plural] count nouns per section. While a search spans every
// content type the list is no longer one kind, so it counts "results".
const SECTION_COUNT_NOUNS: Record<Exclude<Section, 'guide' | 'home'>, [string, string]> = {
  live: ['channel', 'channels'],
  vod: ['title', 'titles'],
  series: ['series', 'series'],
  favorites: ['favorite', 'favorites'],
  later: ['title', 'titles'],
};
const RESULT_NOUNS: [string, string] = ['result in your library', 'results in your library'];

function countLabel(n: number, [one, many]: [string, string]): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

const guideDateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
/** "Thursday 24 September · 20:12" in the user's locale. */
function guideSubtitle(now: number): string {
  return `${guideDateFormat.format(now)} · ${formatClockAt(now)}`;
}

/** A stable empty list, so the banner's memos do not rebuild every render. */
const NO_FEATURED: FeaturedTitle[] = [];
/** The same for Home's rows. */
const NO_CHANNELS: Channel[] = [];
/** The same for the Watch later page. */
const NO_READY: ReadyTitle[] = [];
const NO_WAITING: WatchLaterItem[] = [];
/** The same for the search. */
const NO_HITS: TitleHit[] = [];
/** The line a poster's title takes under it; a second line is measured. */
const POSTER_TITLE_HEIGHT = 22;
/** Which title a saved one or a TMDB hit is: films and series have ids of their own. */
const tmdbKey = (title: { content_type: string; tmdb_id: number | null }) =>
  `${title.content_type}:${title.tmdb_id}`;
/** A title outside the library whose page is open. */
type MissingTitle = SaveTitle & { poster_url: string | null };
const isMissing = (title: Channel | MissingTitle): title is MissingTitle => 'tmdb_id' in title;
/** Where on screen a card's cell is; null when it is not there. */
const topOf = (cellId: string): number | null =>
  document.getElementById(cellId)?.getBoundingClientRect().top ?? null;
/** The list a card's cell scrolls in. */
const scrollerOf = (cell: globalThis.Element) => cell.closest('[role="region"]');
/** How much of a card's cell can be seen: in its list, and above the dock. */
const seenOf = (cell: globalThis.Element): 'whole' | 'part' | 'none' => {
  const list = scrollerOf(cell)?.getBoundingClientRect();
  if (!list) return 'none';
  const dock = document.getElementById('now-playing')?.getBoundingClientRect();
  const end = Math.min(list.bottom, dock?.top ?? Infinity);
  const { top, bottom } = cell.getBoundingClientRect();
  // Offsets are rounded: a pixel is no difference
  if (top >= list.top - 1 && bottom <= end + 1) return 'whole';
  return bottom > list.top + 1 && top < end - 1 ? 'part' : 'none';
};

/** The saved title a page stands for, as the list has it now. */
const savedItemOf = (title: Channel | MissingTitle): WatchLaterItem | undefined => {
  const { items, byChannel } = useWatchLaterStore.getState();
  return isMissing(title)
    ? items.find((i) => tmdbKey(i) === tmdbKey(title))
    : byChannel.get(title.id);
};

/**
 * How long a search waits after a key. Normally just over a frame: the letter
 * is painted first, then the results follow it, key by key. Where one search
 * is too much work to do between two keys it waits for a pause in the typing
 * instead: in a very long list, and in the guide, which asks the backend for
 * the programmes of every new set of rows.
 */
const KEY_PAINT_MS = 20;
const TYPING_PAUSE_MS = 300;
/** Above this a search takes longer than the gap between two keys on a slow computer. */
const LONG_LIST = 50_000;

export default function MainScreen() {
  // Search & filters
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const contentTypeFilter = usePlayerStore((s) => s.contentTypeFilter);
  const categoryFilter = usePlayerStore((s) => s.categoryFilter);
  // Movies and Series can be sorted; a search keeps the playlist order
  const sortSection =
    contentTypeFilter === 'vod' || contentTypeFilter === 'series' ? contentTypeFilter : null;
  const titleSort = usePlayerStore((s) => (sortSection ? s.titleSorts[sortSection] : null));
  useTitleRatings();
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const setContentTypeFilter = usePlayerStore((s) => s.setContentTypeFilter);
  const setCategoryFilter = usePlayerStore((s) => s.setCategoryFilter);
  const setCategoryGroups = usePlayerStore((s) => s.setCategoryGroups);
  const searchWait = usePlayerStore((s) =>
    s.contentTypeFilter === 'guide' || s.channels.length > LONG_LIST
      ? TYPING_PAUSE_MS
      : KEY_PAINT_MS
  );
  const debouncedSearchQuery = useDebouncedValue(searchQuery, searchWait);
  const trimmedQuery = debouncedSearchQuery.trim();

  // Consolidated channel filtering (content type, category, parental, search)
  const searchResults = useChannelFilter(debouncedSearchQuery);
  // A search spans every content type. The results are shown one type at a
  // time (SearchTypeTabs) so each gets its own card: posters for Movies and
  // Series, channel cards for Live TV. The guide keeps its own live search.
  const searching = trimmedQuery !== '' && contentTypeFilter !== 'guide';
  // "Highest rated" ranks by TMDB's vote-weighted rating and shows the votes;
  // a title TMDB only knows the year of has none to show
  const titleRatings = usePlayerStore((s) => s.titleRatings);

  // Playback (hook handles MPV status polling)
  const {
    currentChannel,
    isPlaying,
    play: playChannelAction,
    stop: stopPlaybackAction,
    playEpisode: playEpisodeAction,
    playLocalEpisodes: playLocalEpisodesAction,
  } = useChannelPlayback();
  const currentPlaylist = usePlayerStore((s) => s.currentPlaylist);
  const toggleChannelFavorite = usePlayerStore((s) => s.toggleChannelFavorite);

  // Parental
  const parentalEnabled = usePlayerStore((s) => s.parentalEnabled);
  const parentalUnlocked = usePlayerStore((s) => s.parentalUnlocked);
  const blockedChannelIds = usePlayerStore((s) => s.blockedChannelIds);
  const blockedCategories = usePlayerStore((s) => s.blockedCategories);
  const parentalAutoDetect = usePlayerStore((s) => s.parentalAutoDetect);
  const parentalVisibility = usePlayerStore((s) => s.parentalVisibility);
  const loadParentalSettings = usePlayerStore((s) => s.loadParentalSettings);
  const homeParental = useMemo(
    () => ({
      enabled: parentalEnabled,
      autoDetect: parentalAutoDetect,
      blockedIds: blockedChannelIds,
      blockedCategories,
      unlocked: parentalUnlocked,
    }),
    [parentalEnabled, parentalAutoDetect, blockedChannelIds, blockedCategories, parentalUnlocked]
  );
  const channelLoad = usePlayerStore((s) => s.channelLoad);
  const retryChannels = usePlayerStore((s) => s.retryChannels);
  const loadStatus = sectionLoadStatus(contentTypeFilter, trimmedQuery !== '', channelLoad);
  const allChannels = usePlayerStore((s) => s.channels);

  // What TMDB adds to a search. A title the library has under another name
  // joins the results, at their end so that no card moves; the others are
  // listed below them. The library itself is searched once per query and gone
  // through once per answer, never per render.
  // Not under Live TV or in the guide: a search for a channel stays in the app.
  const asksTmdb = contentTypeFilter !== 'live' && contentTypeFilter !== 'guide';
  const searchable =
    asksTmdb && sectionLoadStatus(contentTypeFilter, true, channelLoad) === 'loaded';
  const tmdbSearch = useTmdbTitleSearch(
    searchable ? searchQuery : '',
    currentPlaylist?.id ?? null,
    asksTmdb && searching ? trimmedQuery : ''
  );
  const tmdbHits = useMemo(
    () => [...tmdbSearch.movies, ...tmdbSearch.series].filter((h) => !isAdultContent(h.title)),
    [tmdbSearch.movies, tmdbSearch.series]
  );
  const missingHits = useMemo(() => tmdbHits.filter((h) => h.channel_ids.length === 0), [tmdbHits]);
  const joinedRows = useMemo(() => {
    const isBlocked = (c: Channel) => shouldBlockChannel(c, homeParental);
    const rows = rowsUnderOtherNames(
      tmdbHits,
      searchResults,
      allChannels,
      (c) =>
        (!categoryFilter || c.group_name === categoryFilter) &&
        !(parentalVisibility === 'hide' && isBlocked(c)),
      isBlocked
    );
    // Mostly none: the same array then, and nothing below is worked out again
    return rows.length > 0 ? rows : NO_CHANNELS;
  }, [tmdbHits, searchResults, allChannels, categoryFilter, homeParental, parentalVisibility]);

  const [chosenSearchType, setChosenSearchType] = useState<SearchType | null>(null);
  useEffect(() => {
    if (!searching) setChosenSearchType(null);
  }, [searching]);
  /** What the library's own search found; `searchCounts` adds the joined rows. */
  const foundCounts = useMemo(() => {
    const counts: Record<SearchType, number> = { vod: 0, series: 0, live: 0 };
    if (!searching) return counts;
    for (const c of searchResults) counts[c.content_type] += 1;
    return counts;
  }, [searching, searchResults]);
  const searchCounts = useMemo(() => {
    const counts = { ...foundCounts };
    for (const c of joinedRows) counts[c.content_type] += 1;
    return counts;
  }, [foundCounts, joinedRows]);
  // A tab chosen for TMDB's titles stays while TMDB is asked about the next query
  const asking = tmdbSearch.status === 'loading';
  const tmdbTypes = useMemo(() => {
    const types = new Set<SearchType>(missingHits.map((h) => h.content_type));
    if (asking && chosenSearchType && chosenSearchType !== 'live') types.add(chosenSearchType);
    return types;
  }, [missingHits, asking, chosenSearchType]);
  // The chosen tab while it has results; else the section's own type; else
  // the type with the most results. TMDB, which answers later, has no say in
  // that: only when the library found nothing at all does it choose.
  const searchType = useMemo((): SearchType => {
    const has = (type: SearchType) => searchCounts[type] > 0 || tmdbTypes.has(type);
    if (chosenSearchType && has(chosenSearchType)) return chosenSearchType;
    const own = SEARCH_TYPES.find((t) => t.type === contentTypeFilter)?.type;
    if (own && foundCounts[own] > 0) return own;
    const most = SEARCH_TYPES.reduce((best, t) =>
      foundCounts[t.type] > foundCounts[best.type] ? t : best
    ).type;
    if (foundCounts[most] > 0) return most;
    return SEARCH_TYPES.find((t) => has(t.type))?.type ?? 'vod';
  }, [chosenSearchType, searchCounts, foundCounts, tmdbTypes, contentTypeFilter]);
  const filteredChannels = useMemo(() => {
    if (!searching) return searchResults;
    const found = searchResults.filter((c) => c.content_type === searchType);
    const joined = joinedRows.filter((c) => c.content_type === searchType);
    return joined.length > 0 ? [...found, ...joined] : found;
  }, [searching, searchResults, joinedRows, searchType]);
  // TMDB has no channels. That it did not answer is about the whole search,
  // though, and is said under every tab.
  const posterResults = searching && searchType !== 'live';
  const tmdbFailed = tmdbSearch.status === 'error';
  const shownHits = useMemo(
    () => (posterResults ? missingHits.filter((h) => h.content_type === searchType) : NO_HITS),
    [posterResults, missingHits, searchType]
  );
  // "No matches" waits for TMDB's answer. Without library results the section
  // below speaks alone, except in a category: the way to search the rest of
  // the library is offered whatever TMDB does.
  const unanswered = searching && (asking || tmdbFailed);
  const leftToTmdb =
    searching &&
    filteredChannels.length === 0 &&
    !categoryFilter &&
    (unanswered || shownHits.length > 0);

  // TMDB status drives the Home gate: feature on, own key, background scan on.
  // The first status comes from the store (App fetched it during boot); this
  // component only refreshes it afterwards.
  const tmdbStatus = usePlayerStore((s) => s.tmdbStatus);
  const setTmdbStatus = usePlayerStore((s) => s.setTmdbStatus);
  const refreshTmdbStatus = useCallback(() => {
    getTmdbStatus()
      .then(setTmdbStatus)
      .catch((err) => logger.warn('Failed to read TMDB status:', err));
  }, [setTmdbStatus]);
  // App already holds a status when it mounts us: skip the first fetch, and
  // the start section is already decided.
  const hadStatusOnMount = useRef(tmdbStatus !== null);
  const skipFirstRefresh = useRef(hadStatusOnMount.current);
  useEffect(() => {
    if (skipFirstRefresh.current) {
      skipFirstRefresh.current = false;
      return;
    }
    refreshTmdbStatus();
  }, [refreshTmdbStatus, currentPlaylist?.id]);
  const homeAvailable = homeGateOpen(tmdbStatus);

  // Start on Home once, when the first status arrives and the user is still
  // on the default section and has not begun to search. Any later status
  // change only closes the gate.
  const startSectionDecided = useRef(hadStatusOnMount.current);
  useEffect(() => {
    if (startSectionDecided.current) return;
    if (searchQuery !== '') startSectionDecided.current = true;
    if (startSectionDecided.current || tmdbStatus === null) return;
    startSectionDecided.current = true;
    if (homeAvailable && usePlayerStore.getState().contentTypeFilter === 'live') {
      setContentTypeFilter('home');
    }
  }, [searchQuery, tmdbStatus, homeAvailable, setContentTypeFilter]);

  // The movie or series open in the detail view.
  const [detailChannel, setDetailChannel] = useState<Channel | null>(null);
  // Or the title the library does not have; never both.
  const [missingTitle, setMissingTitle] = useState<MissingTitle | null>(null);
  // The profile the title was opened under. A title belongs to one
  // provider: after a profile switch its id means nothing to the new one.
  const [detailPlaylistId, setDetailPlaylistId] = useState<number | null>(null);
  const [view, setView] = useState<'browse' | 'detail' | 'settings'>('browse');
  // Manual TMDB re-match: the title being matched, and the details the
  // dialog stored, handed to DetailView so it shows them without a reload.
  const [matchTarget, setMatchTarget] = useState<{ channel: Channel; query: string } | null>(null);
  const [matchOverride, setMatchOverride] = useState<TmdbDetails | null>(null);
  const setTmdbCards = usePlayerStore((s) => s.setTmdbCards);
  // Which Settings section opens with the view (the guide's empty state asks for 'epg').
  const [settingsTab, setSettingsTab] = useState('general');
  // The section G and Escape return to when leaving the guide.
  const guideReturnRef = useRef<Exclude<Section, 'guide'>>('live');
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  // Which control opened the profile menu, so focus returns there on close.
  const [profileMenuFromRail, setProfileMenuFromRail] = useState(false);
  const railProfileRef = useRef<globalThis.HTMLButtonElement>(null);
  // Open Settings' unsaved-edits check; leaving the view goes through it.
  const settingsRef = useRef<SettingsHandle>(null);
  const playlists = usePlayerStore((s) => s.playlists);
  const activeProfileId = usePlayerStore((s) => s.activeProfileId);
  const [showPinModal, setShowPinModal] = useState(false);
  const [pendingChannel, setPendingChannel] = useState<Channel | null>(null);
  // True when the PIN was asked for opening the detail view, not for playing.
  const [pendingOpen, setPendingOpen] = useState(false);
  // The Watch later page: how to focus it again, and where it was scrolled
  // to, while a title covers it.
  const laterRef = useRef<WatchLaterHandle>(null);
  const laterScrollTop = useRef(0);
  // The saved titles of its two parts as they are listed now, and what to
  // return to from the page that is open: the title, and its part of the
  // list as it was then, for when the title has left it.
  const laterParts = useRef<number[][]>([]);
  const openedRef = useRef<{
    title: Channel | MissingTitle;
    section: Section;
    laterId: number | null;
    laterPart: number[];
    /** Where on screen its card was; null when it was opened from something else. */
    top: number | null;
  } | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<globalThis.HTMLInputElement>(null);
  const [showStalePrompt, setShowStalePrompt] = useState(false);
  const [stalePlaylistId, setStalePlaylistId] = useState<number | null>(null);
  const [showRefreshModal, setShowRefreshModal] = useState(false);

  const update = useUpdateCheck();
  // Movies and series get the poster grid, channels the live one. A search
  // shows one type at a time, each in its own; Favorites, which mixes them,
  // has the live one.
  const kind = searching
    ? searchType === 'live'
      ? 'live'
      : 'poster'
    : contentTypeFilter === 'vod' || contentTypeFilter === 'series' || contentTypeFilter === 'later'
      ? 'poster'
      : 'live';
  const { columns, estimatedRowHeight, windowRows } = useResponsiveGrid(kind);

  // Boot (App.tsx) normally has the settings in before this mounts; this covers the
  // first-run Setup path, a remount, and a boot load that failed (which leaves the
  // defaults in place until this retry succeeds)
  useEffect(() => {
    loadParentalSettings();
  }, [loadParentalSettings]);

  // Check for stale playlists on mount
  useEffect(() => {
    const playlistId = currentPlaylist?.id;
    if (!playlistId) return;

    // An answer that arrives after a profile switch is about the profile
    // that was left, and must not ask to refresh it under the new one's name.
    let cancelled = false;
    getStalePlaylistIds()
      .then((ids) => {
        if (cancelled || !ids.includes(playlistId)) return;
        setStalePlaylistId(playlistId);
        setShowStalePrompt(true);
      })
      .catch((err) => logger.error('Failed to check stale playlists:', err));
    return () => {
      cancelled = true;
    };
  }, [currentPlaylist?.id]);

  // Fetch categories (pinned ones included) when playlist or content type changes
  useEffect(() => {
    const contentType = categorySectionType(contentTypeFilter);
    if (!currentPlaylist?.id || !contentType) {
      setCategoryGroups(NO_CATEGORIES);
      return;
    }

    // null until the answer, so the category row keeps its height instead of the list jumping
    setCategoryGroups(null);
    // A late answer for the previous section must not replace this one's
    let cancelled = false;
    getChannelGroups(currentPlaylist.id, contentType)
      .then((groups) => {
        if (!cancelled) setCategoryGroups(groups);
      })
      .catch((err) => {
        if (cancelled) return;
        logger.error('Failed to fetch categories:', err);
        setCategoryGroups(NO_CATEGORIES);
      });
    return () => {
      cancelled = true;
    };
  }, [currentPlaylist?.id, contentTypeFilter, setCategoryGroups]);

  // Pre-compute parental blocking results (avoids per-card shouldBlockChannel calls)
  const blockedMap = useMemo(() => {
    if (!parentalEnabled || parentalUnlocked) return new Map<number, boolean>();

    const map = new Map<number, boolean>();
    for (const channel of filteredChannels) {
      if (channel.id) {
        map.set(
          channel.id,
          shouldBlockChannel(channel, {
            enabled: parentalEnabled,
            autoDetect: parentalAutoDetect,
            blockedIds: blockedChannelIds,
            blockedCategories: blockedCategories,
            unlocked: parentalUnlocked,
          })
        );
      }
    }
    return map;
  }, [
    filteredChannels,
    parentalEnabled,
    parentalUnlocked,
    parentalAutoDetect,
    blockedChannelIds,
    blockedCategories,
  ]);

  const {
    rows: homeRows,
    pick: homePick,
    featured: homeFeatured,
    loading: homeLoading,
    progress: homeProgress,
  } = useHomeRows(currentPlaylist?.id ?? null, homeAvailable && contentTypeFilter === 'home');
  // Same rule as the hero: `isAdultContent` regardless of the parental
  // settings, plus the parental block. The backend sends twelve per row; a
  // row under three is dropped.
  const homeVisibleRows = useMemo(() => {
    return homeRows
      .map((row) => ({
        ...row,
        items: row.items.filter((item) => {
          const c = item.channel;
          return !isAdultContent(c.name, c.group_name) && !shouldBlockChannel(c, homeParental);
        }),
      }))
      .filter((row) => row.items.length >= HOME_MIN_TITLES);
  }, [homeRows, homeParental]);
  // The pick goes through the same parental rule as the rows; a blocked
  // title means no hero rather than a fallback.
  const homePickView = useMemo<HomePickView | null>(() => {
    if (!homePick) return null;
    const channel = homePick.item.channel;
    if (
      isAdultContent(channel.name, channel.group_name) ||
      shouldBlockChannel(channel, homeParental)
    ) {
      return null;
    }
    return {
      channel,
      card: homePick.item,
      note:
        homePick.source === 'trending' ? 'Trending on TMDB today' : 'Highest rated in your library',
    };
  }, [homePick, homeParental]);

  // The "Recently added" hero: the newest title of the Movies or Series
  // section, shown only while browsing it unfiltered (no category, no
  // search). Two guards keep it from ever featuring the wrong thing:
  // 1. `isAdultContent` runs regardless of the parental settings (the hero
  //    is a full-width showcase, not a list entry), on top of the parental
  //    block map for lock/blur mode (hide already removed those).
  // 2. Only a title with a TMDB match is shown. TMDB searches run with
  //    `include_adult=false`, so anything the name heuristic misses never
  //    gets a card. Until the newest candidate's card has arrived the hero
  //    stays hidden rather than showing provider art; `heroWarmupIds` below
  //    asks for the candidates as soon as channels load, so this is a one-off
  //    per profile.
  const HERO_CANDIDATES = 10;
  const HERO_ROTATE_MS = 6_000;
  const tmdbCards = usePlayerStore((s) => s.tmdbCards);
  const vodChannels = usePlayerStore((s) => s.vodChannels);
  const seriesChannels = usePlayerStore((s) => s.seriesChannels);
  const heroSafe = (c: Channel) => !isAdultContent(c.name, c.group_name);

  // Home: a rotating banner, then rows. Everything on Home goes through the
  // rule above (`isAdultContent` always, plus the parental block); blocked
  // titles are left out rather than locked or blurred.
  const homeOn = homeAvailable && contentTypeFilter === 'home';
  const favoriteChannels = usePlayerStore((s) => s.favoriteChannels);
  const homeSafe = useCallback(
    (c: Channel) => !isAdultContent(c.name, c.group_name) && !shouldBlockChannel(c, homeParental),
    [homeParental]
  );
  // The banner: the day's pick, then trending and popular titles. The hook
  // hands over the pick and the others with their cards in one go, so the
  // list is whole from its first frame and never re-orders under the viewer.
  const homeHero = useMemo((): HomeHeroItem[] => {
    if (!homeOn) return [];
    const hero: HomeHeroItem[] = [];
    if (homePickView) {
      hero.push({
        channel: homePickView.channel,
        card: homePickView.card,
        eyebrow: 'Our pick of the day',
        note: homePickView.note,
      });
    }
    const wanted = new Set(homeFeatured.map((f) => f.card.channel_id));
    const channelOf = new Map<number, Channel>();
    for (const list of [vodChannels, seriesChannels]) {
      for (const c of list) if (wanted.has(c.id)) channelOf.set(c.id, c);
    }
    for (const f of homeFeatured) {
      if (hero.length >= HOME_HERO_MAX) break;
      const channel = channelOf.get(f.card.channel_id);
      if (!channel || !homeSafe(channel) || hero.some((h) => h.channel.id === channel.id)) continue;
      hero.push({
        channel,
        card: f.card,
        eyebrow: f.source === 'trending' ? 'Trending today' : 'Popular',
      });
    }
    return hero;
  }, [homeOn, homePickView, homeFeatured, vodChannels, seriesChannels, homeSafe]);
  // Watch later: what the library has of the saved titles. The library is
  // gone through once per change of either, and only for the rows they name.
  const laterItems = useWatchLaterStore((s) => s.items);
  const laterByChannel = useWatchLaterStore((s) => s.byChannel);
  const laterRead = useWatchLaterStore((s) => s.loaded);
  const laterFailed = useWatchLaterStore((s) => s.failed);
  const toggleWatchLater = useWatchLaterStore((s) => s.toggleChannel);
  const removeFromLater = useWatchLaterStore((s) => s.remove);
  const laterRows = useMemo(
    () => rowsById(laterByChannel, allChannels),
    [laterByChannel, allChannels]
  );
  const savedForLaterIds = useMemo(
    () => savedVersionIds(laterItems, laterRows),
    [laterItems, laterRows]
  );
  // The open page's own row, which everything on it goes by: a refresh behind
  // the page may have given the title's id to another one. Null when the
  // library has no such title, or is not read yet; the page then shows the
  // row it was opened with.
  const detailRow = useMemo(
    () => detailChannel && currentRow(detailChannel, allChannels),
    [detailChannel, allChannels]
  );
  const pageChannel = detailRow ?? detailChannel;
  const homeLater = useMemo(
    () =>
      homeOn
        ? readyTitles(laterItems, laterRows, (c) => !homeSafe(c))
            .filter((t) => !t.blocked)
            .slice(0, HOME_ROW_MAX)
        : NO_READY,
    [homeOn, laterItems, laterRows, homeSafe]
  );
  // The page. A waiting title has no card that could be locked, only a name to
  // judge it by: a blocked one is left out.
  const laterOn = contentTypeFilter === 'later';
  const laterReady = useMemo(() => {
    if (!laterOn) return NO_READY;
    return listedTitles(laterItems, laterRows, homeParental, parentalVisibility);
  }, [laterOn, laterItems, laterRows, homeParental, parentalVisibility]);
  const laterWaiting = useMemo(
    () =>
      laterOn
        ? laterItems.filter(
            (i) =>
              i.channel_ids.length === 0 &&
              !shouldBlockChannel({ id: 0, name: i.title }, homeParental)
          )
        : NO_WAITING,
    [laterOn, laterItems, homeParental]
  );
  useEffect(() => {
    laterParts.current = [laterReady.map((t) => t.item.id), laterWaiting.map((i) => i.id)];
  }, [laterReady, laterWaiting]);
  // Rows the backend knows and `channels` does not have yet are on their way:
  // with nothing else to show the page is loading, not empty.
  const laterStatus =
    loadStatus !== 'loaded'
      ? loadStatus
      : laterFailed
        ? 'error'
        : !laterRead ||
            (laterReady.length + laterWaiting.length === 0 &&
              laterItems.some(
                (i) => i.channel_ids.length > 0 && !i.channel_ids.some((id) => laterRows.has(id))
              ))
          ? 'loading'
          : 'loaded';

  const homeRails = useMemo((): HomeRailSpec[] => {
    if (!homeOn) return [];
    const live: Channel[] = [];
    const titles: Channel[] = [];
    for (const c of favoriteChannels) {
      if (!homeSafe(c)) continue;
      const list = c.content_type === 'live' ? live : titles;
      if (list.length < HOME_ROW_MAX) list.push(c);
    }
    return [
      {
        key: 'live',
        title: 'On now',
        subtitle: 'Your favourite channels',
        kind: 'live',
        items: live,
      },
      {
        key: 'later',
        title: SECTION_TITLES.later,
        kind: 'poster',
        items: homeLater.map((t) => t.channel),
      },
      { key: 'favourites', title: 'Your favourites', kind: 'poster', items: titles },
      // The day's genre rows, grouped under one heading
      ...homeVisibleRows.map((row): HomeRailSpec => ({
        key: `genre-${row.content_type}-${row.genre}`,
        title: `${row.genre} ${row.content_type === 'vod' ? 'movies' : 'series'}`,
        kind: 'poster',
        items: row.items.map((item) => item.channel),
        group: { title: "Today's genres", subtitle: 'A new set every day' },
      })),
    ];
  }, [homeOn, favoriteChannels, homeLater, homeSafe, homeVisibleRows]);
  // The genre rows come with their cards; the others ask for theirs.
  const homeRowCards = useMemo(() => {
    const cards = new Map<number, TmdbCard>();
    for (const row of homeVisibleRows)
      for (const item of row.items) cards.set(item.channel_id, item);
    return cards;
  }, [homeVisibleRows]);
  const homeLiveChannels = useMemo(
    () => homeRails.find((r) => r.key === 'live')?.items ?? NO_CHANNELS,
    [homeRails]
  );
  const homeCardIds = useMemo(
    () =>
      homeRails
        .filter((r) => r.key === 'later' || r.key === 'favourites')
        .flatMap((r) => r.items.map((c) => c.id)),
    [homeRails]
  );
  // The banner's titles for the section: TMDB's trending today, then popular
  // recent releases, from the backend; refreshed every ten minutes (the
  // trending list itself changes once a day).
  const playlistRefreshes = usePlayerStore((s) => s.playlistRefreshes);
  const [featured, setFeatured] = useState<{ section: string; items: FeaturedTitle[] } | null>(
    null
  );
  useEffect(() => {
    const pid = currentPlaylist?.id;
    if (!pid || (contentTypeFilter !== 'vod' && contentTypeFilter !== 'series')) return;
    const section = contentTypeFilter;
    let alive = true;
    const load = () =>
      getFeaturedTitles(pid, section)
        .then((items) => {
          if (alive) setFeatured({ section, items });
        })
        .catch((err) => logger.warn('Could not load featured titles:', err));
    void load();
    const timer = setInterval(load, 10 * 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [currentPlaylist?.id, contentTypeFilter, playlistRefreshes]);
  const featuredItems = useMemo(
    () =>
      featured?.section === contentTypeFilter && Array.isArray(featured.items)
        ? featured.items
        : NO_FEATURED,
    [featured, contentTypeFilter]
  );

  const heroWarmupIds = useMemo(
    () => [
      ...newestTitles(vodChannels.filter(heroSafe), HERO_CANDIDATES).map((c) => c.id),
      ...newestTitles(seriesChannels.filter(heroSafe), HERO_CANDIDATES).map((c) => c.id),
      ...featuredItems.map((f) => f.channel_id),
    ],
    [vodChannels, seriesChannels, featuredItems]
  );
  // The candidates depend on the list alone. Each arriving TMDB card (up to
  // five a second during the background scan) only re-checks these ten
  // instead of re-ranking the whole section. Featured titles when TMDB has
  // any for the section; else the provider's newest additions.
  const heroCandidates = useMemo((): { channel: Channel; eyebrow: string }[] => {
    if (
      (contentTypeFilter !== 'vod' && contentTypeFilter !== 'series') ||
      categoryFilter ||
      trimmedQuery !== ''
    ) {
      return [];
    }
    const eligible = filteredChannels.filter((c) => !blockedMap.get(c.id!) && heroSafe(c));
    if (featuredItems.length > 0) {
      const byId = new Map(eligible.map((c) => [c.id, c]));
      const picked = featuredItems.flatMap((f) => {
        const channel = byId.get(f.channel_id);
        if (!channel) return [];
        return [{ channel, eyebrow: f.source === 'trending' ? 'Trending today' : 'Popular' }];
      });
      if (picked.length > 0) return picked;
    }
    return newestTitles(eligible, HERO_CANDIDATES).map((channel) => ({
      channel,
      eyebrow: 'Recently added',
    }));
  }, [
    contentTypeFilter,
    categoryFilter,
    trimmedQuery,
    filteredChannels,
    blockedMap,
    featuredItems,
  ]);
  // The banner rotates through those that TMDB has artwork for, in order,
  // every HERO_ROTATE_MS. It holds still while the pointer or the focus is
  // on it and while the window is hidden, and swaps at once (no cross-fade;
  // see the DMA-BUF stale-frame note in ChannelCard).
  const heroPool = useMemo(
    () => heroCandidates.filter((h) => tmdbCards.has(h.channel.id)),
    [heroCandidates, tmdbCards]
  );
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroHeld, setHeroHeld] = useState(false);
  // A new list (section, category, genre...) starts on its first title; the
  // pool only growing as TMDB answers keeps the current one.
  useEffect(() => setHeroIndex(0), [heroCandidates]);
  useEffect(() => {
    if (heroPool.length < 2 || heroHeld) return;
    const timer = setInterval(() => {
      if (!document.hidden) setHeroIndex((i) => i + 1);
    }, HERO_ROTATE_MS);
    return () => clearInterval(timer);
  }, [heroPool.length, heroHeld]);
  const heroItem = heroPool.length > 0 ? heroPool[heroIndex % heroPool.length] : null;
  const heroChannel = heroItem?.channel ?? null;
  const showHero = heroChannel !== null;

  // Virtual scrolling setup - virtualize by rows (dynamic items per row).
  // Live and poster rows are genuinely different heights (fixed 208px vs a
  // formula that depends on the viewport and, until Task 13's rail lands,
  // real padding this component doesn't model). `estimatedRowHeight` is only
  // the *initial guess* for a not-yet-rendered row; each row measures its own
  // actual height via `measureElement` below, which is what keeps rows from
  // overlapping when that guess is wrong or when a kind switch would
  // otherwise leave stale cached sizes from the other kind's rows.
  //
  // The hero (when shown) is virtual row 0, ahead of every card row: card
  // rows shift by one so their `startIndex` math still lines up with
  // `filteredChannels`. Its `340 + 20` estimate is only the initial guess -
  // like every other row, it measures its own real height via
  // `measureElement`.
  const gridRowCount = Math.ceil(filteredChannels.length / columns);
  const rowCount = gridRowCount + (showHero ? 1 : 0);

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) =>
      showHero && index === 0
        ? 340 + 20
        : estimatedRowHeight + (posterResults ? POSTER_TITLE_HEIGHT : 0),
    // One row above and below the view: every mounted card costs render and layout time on
    // the first frame and on every list switch. The guide and TMDB look-ahead is separate
    // (LOOKAHEAD_ROWS), so this only has to cover scrolling.
    overscan: 1,
    // Only `scrollToIndex` reads this (keyboard navigation): the row it brings
    // into view ends above the dock rather than underneath it.
    scrollPaddingEnd: LIST_PADDING_TOP + (currentChannel ? DOCK_CLEARANCE : 0),
  });

  // A `kind` (and therefore column count) switch invalidates every cached row
  // measurement: a Live row and a Movies row can coincidentally share the
  // same rowCount, so TanStack Virtual has no other signal that the old
  // sizes no longer apply. Force a remeasure so the new kind's rows don't
  // inherit the previous kind's cached heights. Showing/hiding the hero shifts
  // every card row's index by one, which needs the same remeasure.
  // Before paint: the browser reports the new rows' real heights right after
  // layout, and a later `measure()` would throw those away for good.
  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [kind, columns, showHero, rowVirtualizer]);

  // A new list starts at the top: switching section, picking a category
  // chip, changing the sort, or starting/clearing a search all replace
  // `filteredChannels`, and
  // a scroll offset left over from the previous list would land the user
  // somewhere arbitrary in the new one. Returning from the detail view is
  // not a new list, so it keeps its place (nothing here changes then).
  // The virtualiser's offset is reset during render, before it picks the
  // rows below, so the first render of the new list already starts at the
  // top instead of mounting rows at the old list's depth. The DOM follows
  // before paint.
  const listKey = `${contentTypeFilter}\u0000${categoryFilter ?? ''}\u0000${trimmedQuery}\u0000${titleSort ?? ''}\u0000${searching ? searchType : ''}`;
  const [renderedListKey, setRenderedListKey] = useState(listKey);
  if (renderedListKey !== listKey) {
    setRenderedListKey(listKey);
    rowVirtualizer.scrollOffset = 0;
  }
  useLayoutEffect(() => {
    if (parentRef.current) parentRef.current.scrollTop = 0;
  }, [listKey]);

  // The cards in view plus a look-ahead of their own, taken from the visible
  // row range rather than the mounted rows, so the DOM overscan and the data
  // prefetch are tuned apart. They feed the EPG and TMDB lookups, so a
  // 15,000-channel list only ever asks about what is on screen or close to it.
  const virtualItems = rowVirtualizer.getVirtualItems();
  // getVirtualItems() above has just computed it; null until the list has a size
  const firstVisibleRow = rowVirtualizer.range?.startIndex ?? null;
  const lastVisibleRow = rowVirtualizer.range?.endIndex ?? null;
  const visibleChannels = useMemo(() => {
    // Placeholders are on screen until the section is loaded: no lookups for hidden cards
    if (loadStatus !== 'loaded' || firstVisibleRow === null || lastVisibleRow === null) return [];
    return lookAheadChannels(filteredChannels, columns, showHero, firstVisibleRow, lastVisibleRow);
  }, [firstVisibleRow, lastVisibleRow, showHero, columns, filteredChannels, loadStatus]);

  // Guide events feed the epg store for every view below; one listener each.
  useEffect(() => startEpgEvents(), []);
  useEffect(() => startWatchLaterEvents(), []);
  // Now/next for the live cards in view. The playing channel always rides
  // along so the dock stays fresh, also in sections without a grid; a card
  // and the dock of one channel read the same entry.
  // Home's On now row takes the grid's place there.
  const nowNext = useNowNext(homeOn ? homeLiveChannels : visibleChannels, currentChannel);
  // Keys the guide has answered, so a card says "No guide data" only after a real miss.
  // nowNext already changes with every answer that has entries; this adds all-miss batches.
  const guideFetched = useEpgStore((s) => s.fetchedIn);
  // One clock for the cards' and the dock's progress and the header.
  const now = useNow();

  // The rows of the Watch later page that are in view, as the page reports them
  const [laterInView, setLaterInView] = useState({ first: 0, last: 0 });
  const handleLaterInView = useCallback(
    (first: number, last: number) =>
      setLaterInView((was) => (was.first === first && was.last === last ? was : { first, last })),
    []
  );
  // Visible poster rows feed the TMDB lookup, after the hero candidates of
  // both sections so the banner is warm before its section opens. Live rows
  // never do.
  const visibleCardIds = useMemo(() => {
    const { first, last } = laterInView;
    const ids: number[] = [
      ...heroWarmupIds,
      ...homeCardIds,
      ...lookAheadChannels(laterReady, columns, false, first, last).map((t) => t.channel.id),
    ];
    for (const c of visibleChannels) {
      // Live rows (search results, Favorites) still hold movies and series.
      if (kind === 'poster' || c.content_type !== 'live') ids.push(c.id);
    }
    return ids;
  }, [kind, columns, heroWarmupIds, homeCardIds, laterReady, laterInView, visibleChannels]);
  useTmdbCards(visibleCardIds);

  /** Every way into a title's page comes through here, so Back knows which card to return to. */
  const openDetail = useCallback((title: Channel | MissingTitle) => {
    const laterId = savedItemOf(title)?.id ?? null;
    let cell: string;
    if (laterRef.current && laterId !== null) cell = gridCellId({ id: laterId });
    else if (isMissing(title)) cell = gridCellId({ id: title.tmdb_id }, 'tmdb');
    else cell = gridCellId(title);
    openedRef.current = {
      title,
      section: usePlayerStore.getState().contentTypeFilter,
      laterId,
      laterPart: laterParts.current.find((ids) => laterId !== null && ids.includes(laterId)) ?? [],
      top: topOf(cell),
    };
    setDetailChannel(isMissing(title) ? null : title);
    setMissingTitle(isMissing(title) ? title : null);
    setDetailPlaylistId(usePlayerStore.getState().currentPlaylist?.id ?? null);
    setMatchOverride(null);
    setView('detail');
  }, []);
  // A saved title TMDB never matched, whose row has left the library, has no
  // page: a search shows what there is by that name.
  const openWaiting = useCallback(
    (item: WatchLaterItem) => {
      if (item.tmdb_id !== null) {
        openDetail({ ...item, tmdb_id: item.tmdb_id });
        return;
      }
      setSearchQuery(item.title);
      searchInputRef.current?.focus();
    },
    [openDetail, setSearchQuery]
  );

  // Poster click: parental check, then the detail view (movies and series).
  const handleOpenTitle = useCallback(
    (channel: Channel) => {
      const s = usePlayerStore.getState();
      const isBlocked = shouldBlockChannel(channel, {
        enabled: s.parentalEnabled,
        autoDetect: s.parentalAutoDetect,
        blockedIds: s.blockedChannelIds,
        blockedCategories: s.blockedCategories,
        unlocked: s.parentalUnlocked,
      });
      if (isBlocked) {
        setPendingChannel(channel);
        setPendingOpen(true);
        setShowPinModal(true);
        return;
      }
      openDetail(channel);
    },
    [openDetail]
  );

  // Start a channel once it is allowed: play it, or open the detail view
  // when it is a series (the hook answers that instead of playing).
  // Play on a series carries on where the series' page would: the episode
  // left part-way (from where it was), else the next unwatched one, else the
  // first, with the rest of the series queued behind it. Without its episodes
  // (the provider failed) the page opens instead.
  const playSeries = useCallback(
    async (channel: Channel) => {
      if (!currentPlaylist) return;
      // A provider can take its time. The series is not started once another
      // profile is on screen, or a refresh may have given its id away.
      const refreshes = usePlayerStore.getState().playlistRefreshes;
      const isStale = () => {
        const s = usePlayerStore.getState();
        return s.currentPlaylist?.id !== currentPlaylist.id || s.playlistRefreshes !== refreshes;
      };
      let info: SeriesInfo;
      try {
        info = await fetchSeriesInfo(channel.id, currentPlaylist);
      } catch (err) {
        logger.error('Failed to load series to play:', err);
        if (!isStale()) openDetail(channel);
        return;
      }
      if (isStale()) return;
      // A failed start reports itself; the page stays closed
      try {
        const progress = useProgressStore.getState();
        progress.setFinale(channel.id, finaleOf(info));
        const up = nextUp(info, channel.id, progress.index);
        if (!up) {
          openDetail(channel);
          return;
        }
        const names = [channel.name, info.info.name ?? ''];
        const titleOf = (ep: Episode) =>
          cleanEpisodeTitle(ep.title, names) || `Episode ${ep.episode_num}`;
        const queue = queueFrom(info, up.episode.id, titleOf);
        const title = up.episode.title || titleOf(up.episode);
        const queued = {
          series: channel,
          queue: dockQueue(
            info,
            queue.map((e) => e.id),
            titleOf
          ),
        };
        if (
          currentPlaylist.url &&
          currentPlaylist.xtream_username &&
          currentPlaylist.xtream_password
        ) {
          await playEpisodeAction(
            up.episode.id,
            up.episode.container_extension,
            title,
            currentPlaylist,
            queue,
            channel.id,
            up.resumeSecs,
            queued
          );
        } else {
          await playLocalEpisodesAction(
            queue.map((e) => Number(e.id)),
            title,
            up.resumeSecs,
            queued
          );
        }
      } catch (err) {
        logger.error('Failed to play series:', err);
      }
    },
    [currentPlaylist, openDetail, playEpisodeAction, playLocalEpisodesAction]
  );

  // A series' Play button plays it (`playSeries`); opening a series any
  // other way (a click on its card, Enter on its row) opens its page.
  const startChannel = useCallback(
    async (channel: Channel, playSeriesNow: boolean) => {
      const result = await playChannelAction(channel);
      if (result?.type !== 'series') return;
      if (playSeriesNow) await playSeries(result.channel);
      else openDetail(result.channel);
    },
    [playChannelAction, playSeries, openDetail]
  );

  const guardedStart = useCallback(
    async (channel: Channel, playSeriesNow: boolean) => {
      // Read parental state at call time (not render time) for callback stability
      const {
        parentalEnabled: enabled,
        parentalAutoDetect: autoDetect,
        blockedChannelIds: blockedIds,
        blockedCategories: blockedCats,
        parentalUnlocked: unlocked,
      } = usePlayerStore.getState();

      const isBlocked = shouldBlockChannel(channel, {
        enabled,
        autoDetect,
        blockedIds,
        blockedCategories: blockedCats,
        unlocked,
      });

      if (isBlocked) {
        setPendingChannel(channel);
        // After the PIN, a series opened any way but Play opens its page
        setPendingOpen(!playSeriesNow && channel.content_type === 'series');
        setShowPinModal(true);
        return;
      }

      await startChannel(channel, playSeriesNow);
    },
    [startChannel]
  );

  /** A Play button: plays a series' next episode. */
  const handlePlayChannel = useCallback(
    (channel: Channel) => guardedStart(channel, true),
    [guardedStart]
  );
  /** A click on a card, or Enter on a row: plays a channel, opens a series. */
  const handleActivateChannel = useCallback(
    (channel: Channel) => guardedStart(channel, false),
    [guardedStart]
  );

  // A saved title is started from what the library has of it now, not from
  // the row its card was drawn with. Home leaves out more than the page does,
  // and has a version of its own for a title then.
  const startSaved = useCallback(
    async (item: WatchLaterItem, start: (channel: Channel) => unknown) => {
      const isBlocked = (c: Channel) =>
        homeOn ? !homeSafe(c) : shouldBlockChannel(c, homeParental);
      const title = await useWatchLaterStore.getState().readyNow(item, isBlocked);
      if (title) start(title.channel);
    },
    [homeOn, homeSafe, homeParental]
  );
  const openSaved = useCallback(
    (_: Channel, item?: WatchLaterItem) => void (item && startSaved(item, handleOpenTitle)),
    [startSaved, handleOpenTitle]
  );
  const playSaved = useCallback(
    (_: Channel, item?: WatchLaterItem) => void (item && startSaved(item, handlePlayChannel)),
    [startSaved, handlePlayChannel]
  );

  const handlePlayEpisode = useCallback(
    async (
      episodeId: string,
      extension: string,
      title: string,
      remainingEpisodes?: Array<{ id: string; title: string; extension: string }>,
      startSecs?: number
    ) => {
      if (!currentPlaylist) return;
      // The series the episodes belong to, for watch progress
      const seriesChannelId = pageChannel?.id;
      const ids =
        remainingEpisodes && remainingEpisodes.length > 0
          ? remainingEpisodes.map((ep) => ep.id)
          : [episodeId];
      // The page's series, for the dock's names of the queued episodes
      const series = usePlayerStore.getState().currentSeries;
      const names = [pageChannel?.name ?? '', series?.info.name ?? ''];
      const queued =
        pageChannel && series
          ? {
              series: pageChannel,
              queue: dockQueue(
                series,
                ids,
                (ep) => cleanEpisodeTitle(ep.title, names) || `Episode ${ep.episode_num}`
              ),
            }
          : undefined;
      try {
        if (
          currentPlaylist.url &&
          currentPlaylist.xtream_username &&
          currentPlaylist.xtream_password
        ) {
          await playEpisodeAction(
            episodeId,
            extension,
            title,
            currentPlaylist,
            remainingEpisodes,
            seriesChannelId,
            startSecs,
            queued
          );
        } else {
          await playLocalEpisodesAction(ids.map(Number), title, startSecs, queued);
        }
      } catch (err) {
        logger.error('Failed to play episode:', err);
      }
    },
    [currentPlaylist, pageChannel, playEpisodeAction, playLocalEpisodesAction]
  );

  // Xtream profiles fetch the series from the provider; M3U profiles read
  // the episodes grouped at import. Memoised: DetailView re-loads when it changes.
  const pageId = pageChannel?.id ?? null;
  const loadSeries = useCallback(async (): Promise<SeriesInfo> => {
    if (pageId === null) throw new Error('No series selected');
    // Never ask a different profile's provider about this series.
    if (currentPlaylist?.id !== detailPlaylistId) {
      throw new Error('The series belongs to another profile');
    }
    const url = currentPlaylist?.url;
    const username = currentPlaylist?.xtream_username;
    const password = currentPlaylist?.xtream_password;
    if (url && username && password) {
      const seriesId = await getXtreamSeriesId(pageId);
      if (seriesId === null) {
        logger.error('No Xtream series id in the URL of channel', pageId);
        throw new Error('Failed to load series: Invalid URL format');
      }
      return getSeriesInfo(url, username, password, seriesId);
    }
    return getLocalSeriesInfo(pageId);
  }, [pageId, detailPlaylistId, currentPlaylist]);
  // Movies have nothing to load; DetailView skips the loader when it is absent.
  const seriesLoader = pageChannel?.content_type === 'series' ? loadSeries : undefined;

  const handlePinSuccess = useCallback(() => {
    setShowPinModal(false);
    if (pendingChannel) {
      if (pendingOpen) {
        openDetail(pendingChannel);
        setPendingChannel(null);
        return;
      }
      startChannel(pendingChannel, true)
        .then(() => {
          setPendingChannel(null);
        })
        .catch((err) => {
          logger.error('Failed to play channel after PIN:', err);
        });
    }
  }, [pendingChannel, pendingOpen, openDetail, startChannel]);

  // Keyboard navigation in the grid. Enter does what a click on the card
  // does: a poster opens its title, a live-shaped card plays (or opens a
  // series' page).
  const firstVisibleCard = useCallback(
    () => Math.max((firstVisibleRow ?? 0) - (showHero ? 1 : 0), 0) * columns,
    [firstVisibleRow, showHero, columns]
  );
  const scrollToCard = useCallback(
    (index: number) => {
      const row = Math.floor(index / columns) + (showHero ? 1 : 0);
      // To the virtualiser the end of the last row is the end of the page,
      // which in a search is past TMDB's titles, with the row out of view
      if (searching && row === rowCount - 1) {
        const cell = document.getElementById(gridCellId(filteredChannels[index]));
        if (cell) cell.scrollIntoView({ block: 'nearest' });
        else rowVirtualizer.scrollToIndex(row, { align: 'start' });
        return;
      }
      rowVirtualizer.scrollToIndex(row, { align: 'auto' });
    },
    [rowVirtualizer, columns, showHero, searching, rowCount, filteredChannels]
  );
  const gridNav = useGridKeyboardNav({
    items: filteredChannels,
    columns,
    pageRows: Math.max(windowRows - 1, 1),
    listKey,
    firstVisibleIndex: firstVisibleCard,
    onActivate: kind === 'poster' ? handleOpenTitle : handleActivateChannel,
    scrollToIndex: scrollToCard,
  });
  // After the library's, which goes first when an arrow finds nothing focused
  const hitItems = useMemo(() => shownHits.map(hitItem), [shownHits]);
  const hitNav = useTitleNav({
    items: hitItems,
    grid: { columns, windowRows },
    scrollerRef: parentRef,
    onActivate: ({ hit }) => openDetail(hit),
    listKey,
    name: 'tmdb',
  });

  const closeDetail = useCallback(() => {
    setDetailChannel(null);
    setMissingTitle(null);
    setDetailPlaylistId(null);
    setMatchOverride(null);
    setView('browse');
  }, []);

  // A detail view takes the focus, and its grid is unmounted meanwhile. When
  // it closes the grid gets the focus back, or it would be left on the page,
  // where Enter does nothing until an arrow key is pressed. The ring shows
  // only if the keyboard closed the view (Escape, Enter on Back).
  const lastInputRef = useRef<'keyboard' | 'pointer'>('pointer');
  useEffect(() => {
    const onKey = () => (lastInputRef.current = 'keyboard');
    const onPointer = () => (lastInputRef.current = 'pointer');
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);
  // The card is the one the page was opened from, or the one that stands for
  // the title now: it may have been taken off the list or have arrived in the
  // library meanwhile.
  const focusGrid = gridNav.focus;
  const focusHits = hitNav.focus;
  const tmdbResultsRef = useRef<HTMLDivElement>(null);
  const focusOpened = (showRing: boolean) => {
    const opened = openedRef.current;
    const title = opened?.title ?? null;
    // The lists come back scrolled as they were. That stands while the whole
    // card shows, and for one that was cut off where it is when it was opened.
    const reveal = (cellId: string, scroll?: () => void, top = opened?.top ?? null) => {
      // Opened from something else than a card: nothing to return to
      if (opened?.top === null) return;
      const cell = document.getElementById(cellId);
      const seen = cell ? seenOf(cell) : 'none';
      if (seen === 'whole') return;
      if (seen === 'part' && top !== null && Math.abs(topOf(cellId)! - top) <= 1) return;
      if (scroll) scroll();
      else cell?.scrollIntoView({ block: 'nearest' });
      // For StrictMode, which mounts the page once more and restores this
      if (cell && laterRef.current) laterScrollTop.current = scrollerOf(cell)?.scrollTop ?? 0;
    };
    // By what it is: its id may be another title's since a refresh
    const row = title && !isMissing(title) ? currentRow(title, allChannels) : null;

    if (laterRef.current) {
      if (!opened) return;
      const { laterId, laterPart } = opened;
      const listed = new Set(laterParts.current.flat());
      const saved = isMissing(opened.title) ? savedItemOf(opened.title) : row && savedItemOf(row);
      const now = saved?.id ?? laterId;
      const target =
        now === null || listed.has(now)
          ? now
          : neighbourOf(laterId ?? now, laterPart, (id) => listed.has(id));
      laterRef.current.focus(showRing, target);
      if (target !== null) reveal(gridCellId({ id: target }));
      return;
    }
    if (opened && opened.section !== contentTypeFilter) {
      // Closed by going elsewhere: that list starts at its top
      focusGrid(showRing);
      return;
    }

    const toHit = (index: number) => {
      focusHits(showRing, index);
      reveal(gridCellId({ id: shownHits[index].tmdb_id }, 'tmdb'));
    };
    const toRow = (index: number, cutOffHere = false) => {
      const cellId = gridCellId(filteredChannels[index]);
      focusGrid(showRing, index);
      reveal(cellId, () => scrollToCard(index), cutOffHere ? topOf(cellId) : undefined);
    };
    const missing = title && isMissing(title) ? title : null;
    const isTitle = (hit: TitleHit) => missing !== null && tmdbKey(hit) === tmdbKey(missing);
    const hitIndex = shownHits.findIndex(isTitle);
    if (hitIndex !== -1) {
      toHit(hitIndex);
      return;
    }
    const rowIds = missing ? (tmdbHits.find(isTitle)?.channel_ids ?? []) : row ? [row.id] : [];
    const rowIndex = filteredChannels.findIndex((c) => rowIds.includes(c.id));
    if (rowIndex !== -1) {
      toRow(rowIndex);
    } else if (tmdbSearch.status === 'loading' && (missing || filteredChannels.length === 0)) {
      // TMDB is being asked again: the card is there when it has answered
      tmdbResultsRef.current?.focus({ preventScroll: true });
    } else if (shownHits.length > 0 && (!opened || missing || filteredChannels.length === 0)) {
      toHit(0);
    } else if (filteredChannels.length > 0) {
      // No card to return to: the first one in view, where it is
      toRow(Math.min(firstVisibleCard(), filteredChannels.length - 1), true);
    }
  };
  // What was waited for takes the focus over from its section; when TMDB did
  // not answer the library's results do, or the arrows would do nothing
  useEffect(() => {
    const waiting = tmdbResultsRef.current;
    if (tmdbSearch.status === 'loading' || !waiting || document.activeElement !== waiting) return;
    focusOpened(lastInputRef.current === 'keyboard');
    // Only when the answer comes, with what is on screen then
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbSearch.status]);
  const detailWasOpenRef = useRef(false);
  useEffect(() => {
    const open = view === 'detail';
    if (detailWasOpenRef.current && !open) focusOpened(lastInputRef.current === 'keyboard');
    detailWasOpenRef.current = open;
    // Only when a page closes, with what is on screen then
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const handleFixMatch = useCallback((channel: Channel, details: TmdbDetails) => {
    setMatchTarget({ channel, query: details.title ?? channel.name });
  }, []);

  // Fresh details (the load or a re-match) update the grid card too. A manual
  // no-match yields no card, so the grid keeps the old one until the next
  // profile switch; the detail view already shows the provider data.
  const handleDetails = useCallback(
    (details: TmdbDetails) => {
      if (pageId === null) return;
      const card = cardFromDetails(pageId, details);
      if (card) setTmdbCards([card]);
    },
    [pageId, setTmdbCards]
  );

  // A profile switch closes the detail view. The render below already
  // hides the page the moment the profiles differ, so it unmounts before
  // its load effect could run with the new profile; this effect then resets
  // the state so the view is really back to browse.
  const currentPlaylistId = currentPlaylist?.id ?? null;
  const pageTitle = detailChannel?.name ?? missingTitle?.title ?? null;
  const detailOpen =
    view === 'detail' && pageTitle !== null && detailPlaylistId === currentPlaylistId;
  useEffect(() => {
    if (view === 'detail' && detailPlaylistId !== currentPlaylistId) closeDetail();
  }, [view, detailPlaylistId, currentPlaylistId, closeDetail]);

  const handleSection = useCallback(
    (section: Section) => {
      const from = usePlayerStore.getState().contentTypeFilter;
      if (section === 'guide' && from !== 'guide') guideReturnRef.current = from;
      setContentTypeFilter(section);
      closeDetail();
    },
    [setContentTypeFilter, closeDetail]
  );

  // The gate closed while Home was open (scan or key turned off in Settings).
  useEffect(() => {
    if (tmdbStatus !== null && !homeAvailable && contentTypeFilter === 'home') {
      handleSection('live');
    }
  }, [tmdbStatus, homeAvailable, contentTypeFilter, handleSection]);

  // Settings' Metadata tab can change any of the three gate inputs. Whatever
  // way the view leaves 'settings' (Escape, the Close button, or a rail
  // section click that goes through leaveSettingsThen), refresh the status
  // once, in this one place, so the gate and rail entry reflect the change.
  const prevView = useRef(view);
  useEffect(() => {
    if (prevView.current === 'settings' && view !== 'settings') refreshTmdbStatus();
    prevView.current = view;
  }, [view, refreshTmdbStatus]);

  // Home's scroll position, for as long as the section is Home: HomeView is
  // unmounted while a title or Settings is open and returns to this place.
  const homeScrollTop = useRef(0);
  useEffect(() => {
    if (contentTypeFilter !== 'home') homeScrollTop.current = 0;
  }, [contentTypeFilter]);

  // Watch later is read again when it opens. Leaving the section is what
  // makes its titles no longer "New": a title, Settings and a search only
  // cover it. The scroll position is kept as Home's is.
  const lastSection = useRef(contentTypeFilter);
  useEffect(() => {
    const from = lastSection.current;
    lastSection.current = contentTypeFilter;
    if (contentTypeFilter === 'later') void reloadWatchLater();
    else if (from === 'later') void useWatchLaterStore.getState().markSeen();
  }, [contentTypeFilter]);
  useEffect(() => {
    laterScrollTop.current = 0;
  }, [contentTypeFilter, currentPlaylistId]);

  // TMDB's titles below the search results. The backend keeps the ids of
  // saved titles current, so a corrected match shows here too.
  const savedTmdbTitles = useMemo(
    () => new Map(laterItems.filter((i) => i.tmdb_id !== null).map((i) => [tmdbKey(i), i])),
    [laterItems]
  );
  const isSavedTitle = useCallback(
    (title: SaveTitle) => savedTmdbTitles.has(tmdbKey(title)),
    [savedTmdbTitles]
  );
  const saveForLater = useWatchLaterStore((s) => s.saveTitle);
  const toggleTitle = useCallback(
    (title: SaveTitle) => {
      const item = savedTmdbTitles.get(tmdbKey(title));
      void (item ? removeFromLater(item) : saveForLater(title));
    },
    [savedTmdbTitles, removeFromLater, saveForLater]
  );
  const showTmdbResults = useCallback(() => {
    tmdbResultsRef.current?.scrollIntoView({ block: 'start' });
    focusHits(true, 0);
  }, [focusHits]);
  // The button goes while TMDB is asked; the focus stays where it was
  const retryTmdb = tmdbSearch.retry;
  const askTmdbAgain = useCallback(() => {
    // The titles that come are not where a page was opened
    openedRef.current = null;
    tmdbResultsRef.current?.focus({ preventScroll: true });
    retryTmdb();
  }, [retryTmdb]);

  // The search box is part of browsing, Home included: a search there shows
  // its results in Home's place, and emptying it brings Home back.
  const searchShown = view === 'browse';

  // Navigating away from Settings asks it first: unsaved edits get a
  // "Discard changes?" dialog, and `go` runs only on Discard.
  const leaveSettingsThen = useCallback(
    (go: () => void) => {
      if (view === 'settings' && settingsRef.current) settingsRef.current.requestLeave(go);
      else go();
    },
    [view]
  );

  // A rail or G section change also clears the search: it spans every
  // content type, so a leftover query would make the new section look empty.
  const handleRailSection = useCallback(
    (section: Section) =>
      leaveSettingsThen(() => {
        setSearchQuery('');
        handleSection(section);
      }),
    [leaveSettingsThen, handleSection, setSearchQuery]
  );

  const requestedSection = usePlayerStore((s) => s.requestedSection);
  const requestSection = usePlayerStore((s) => s.requestSection);
  useEffect(() => {
    if (requestedSection === null) return;
    requestSection(null);
    handleRailSection(requestedSection);
  }, [requestedSection, requestSection, handleRailSection]);

  const openSettings = useCallback((tab = 'general') => {
    setSettingsTab(tab);
    setView('settings');
  }, []);

  // G: guide <-> the section it was entered from. Settings keeps G to itself
  // (its text fields and Ctrl+1-7), so the toggle does nothing there.
  const handleToggleGuide = useCallback(() => {
    if (view === 'settings') return;
    setSearchQuery('');
    if (contentTypeFilter === 'guide') {
      handleSection(guideReturnRef.current);
    } else {
      handleSection('guide');
    }
  }, [view, contentTypeFilter, handleSection, setSearchQuery]);

  // Escape, after Settings / the profile menu / the guide's detail panel had
  // their chance (they preventDefault). True means "handled, keep playing".
  // Settings closes itself (respecting its inner dialogs), so a 'settings'
  // view only swallows the key here.
  // Each press undoes one thing, the innermost first: a search is emptied,
  // then its box is left, then the open view closes, and only a press with
  // nothing left to undo stops playback. Someone clearing a search while
  // watching does not lose the stream.
  const handleEscapeView = useCallback((): boolean => {
    if (view === 'settings') return true;
    if (detailOpen) {
      closeDetail();
      return true;
    }
    if (searchShown) {
      if (searchQuery !== '') {
        setSearchQuery('');
        return true;
      }
      const box = searchInputRef.current;
      if (box && document.activeElement === box) {
        box.blur();
        return true;
      }
    }
    if (contentTypeFilter === 'guide') {
      handleSection(guideReturnRef.current);
      return true;
    }
    return false;
  }, [
    view,
    detailOpen,
    closeDetail,
    searchShown,
    searchQuery,
    setSearchQuery,
    contentTypeFilter,
    handleSection,
  ]);

  // Global keyboard shortcuts (Space=stop, /=focus search, G=guide,
  // Escape=empty the search or close the view, else stop)
  useKeyboardShortcuts(searchInputRef, {
    onToggleGuide: handleToggleGuide,
    onEscapeView: handleEscapeView,
  });

  const handleOpenUpdate = useCallback(() => {
    if (!update) return;
    openUrl(update.url).catch((err) => logger.warn('Failed to open the release page:', err));
  }, [update]);

  const activeProfile = playlists.find((p) => p.id === activeProfileId);
  const profileInitial = activeProfile?.name.trim().charAt(0).toUpperCase() || '?';

  // Title and count follow the section; the count is the filtered list, not
  // the playlist total.
  let title = SECTION_TITLES[contentTypeFilter];
  let subtitle =
    contentTypeFilter === 'guide'
      ? guideSubtitle(now)
      : contentTypeFilter === 'home' && trimmedQuery === ''
        ? ''
        : loadStatus !== 'loaded'
          ? // No count until the list is whole; the nbsp keeps the line's height
            '\u00A0'
          : countLabel(
              searching ? searchResults.length + joinedRows.length : filteredChannels.length,
              trimmedQuery || contentTypeFilter === 'home'
                ? RESULT_NOUNS
                : SECTION_COUNT_NOUNS[contentTypeFilter]
            );
  // Home is greeted by the clock in the top bar, with the date beside it; a
  // search from Home keeps "Home" with its count.
  if (contentTypeFilter === 'home' && trimmedQuery === '') {
    const date = new Date(now);
    title = greeting(date);
    subtitle = HOME_DATE.format(date);
  }
  if (laterOn && !searching && laterStatus === 'loaded') {
    const saved = laterReady.length + laterWaiting.length;
    subtitle =
      saved === 0
        ? ''
        : `${countLabel(saved, SECTION_COUNT_NOUNS.later)} · ${laterReady.length.toLocaleString()} ready to watch`;
  } else if (laterOn && !searching) {
    subtitle = '\u00A0';
  }
  // A search spans every section, so it is titled as one, not after the
  // section it was started from; the tabs below split it by type.
  if (searching && contentTypeFilter !== 'home') {
    title = 'Search';
    if (loadStatus === 'loaded') subtitle = `${subtitle} for “${trimmedQuery}”`;
  }
  if (view === 'settings') {
    title = 'Settings';
    subtitle = 'Ctrl+1–7 switches sections';
  } else if (detailOpen) {
    subtitle = pageTitle;
  }

  return (
    <div className="flex h-screen bg-bg text-text">
      <Rail
        section={contentTypeFilter}
        onSection={handleRailSection}
        view={view === 'settings' ? 'settings' : 'browse'}
        onSettings={() => openSettings()}
        profileInitial={profileInitial}
        onProfile={() => {
          setProfileMenuFromRail(true);
          setProfileMenuOpen(true);
        }}
        profileButtonRef={railProfileRef}
        homeAvailable={homeAvailable}
      />
      <main className="relative flex min-w-0 flex-1 flex-col">
        <TopBar
          title={title}
          subtitle={subtitle}
          searchRef={searchInputRef}
          query={searchQuery}
          onQuery={setSearchQuery}
          update={update}
          onOpenUpdate={handleOpenUpdate}
          showSearch={searchShown}
          profileMenuOpen={profileMenuOpen}
          onProfileMenuOpenChange={(open) => {
            if (open) setProfileMenuFromRail(false);
            setProfileMenuOpen(open);
          }}
          profileMenuReturnFocus={profileMenuFromRail ? railProfileRef : undefined}
        />

        {view === 'settings' ? (
          <Settings
            onClose={() => {
              setView('browse');
            }}
            initialTab={settingsTab}
            leaveRef={settingsRef}
          />
        ) : detailOpen && detailChannel && pageChannel ? (
          // Its own error screen covers an unparsable Xtream URL.
          <DetailView
            key={detailChannel.id}
            channel={pageChannel}
            inLibrary={detailRow !== null}
            loadSeries={seriesLoader}
            onBack={closeDetail}
            onPlay={handlePlayChannel}
            onPlayEpisode={handlePlayEpisode}
            onToggleFavorite={toggleChannelFavorite}
            savedForLater={detailRow !== null && savedForLaterIds.has(detailRow.id)}
            onToggleWatchLater={detailRow ? () => toggleWatchLater(detailRow) : undefined}
            isPlaying={isPlaying && currentChannel?.id === pageChannel.id}
            onFixMatch={handleFixMatch}
            onDetails={handleDetails}
            detailsOverride={matchOverride}
          />
        ) : detailOpen && missingTitle ? (
          <MissingTitleView
            key={tmdbKey(missingTitle)}
            title={missingTitle}
            saved={isSavedTitle(missingTitle)}
            onToggle={() => toggleTitle(missingTitle)}
            onBack={closeDetail}
          />
        ) : contentTypeFilter === 'home' && trimmedQuery === '' ? (
          <HomeView
            hero={homeHero}
            rails={homeRails}
            renderPoster={(channel, rail, index) => (
              <PosterCard
                channel={channel}
                onOpen={rail.key === 'later' ? openSaved : handleOpenTitle}
                onPlay={rail.key === 'later' ? playSaved : handlePlayChannel}
                tmdb={tmdbCards.get(channel.id) ?? homeRowCards.get(channel.id)}
                onToggleFavorite={toggleChannelFavorite}
                savedForLater={savedForLaterIds.has(channel.id)}
                onToggleWatchLater={toggleWatchLater}
                // Its row is of saved titles, whichever version a card opens
                saved={rail.key === 'later' ? homeLater[index].item : undefined}
                onRemoveSaved={removeFromLater}
                // Home leaves blocked titles out altogether
                isBlocked={false}
                parentalVisibility={parentalVisibility}
              />
            )}
            renderLive={(channel) => (
              <ChannelCard
                channel={channel}
                isPlaying={currentChannel?.id === channel.id && isPlaying}
                onPlay={handleActivateChannel}
                onToggleFavorite={toggleChannelFavorite}
                {...cardEpg(nowNextFor(nowNext, channel), now)}
                guideAnswered={guideAnswered(guideFetched, channel)}
                isBlocked={false}
                parentalVisibility={parentalVisibility}
              />
            )}
            onPlay={handlePlayChannel}
            onOpenTitle={handleOpenTitle}
            playingId={isPlaying ? (currentChannel?.id ?? null) : null}
            loading={homeLoading}
            progress={homeProgress ?? tmdbStatus?.background_progress ?? null}
            scrollTopRef={homeScrollTop}
          />
        ) : laterOn && !searching ? (
          laterStatus === 'loaded' ? (
            <WatchLaterView
              ready={laterReady}
              waiting={laterWaiting}
              renderReady={({ item, channel, blocked }) => (
                <PosterCard
                  channel={channel}
                  title={item.title}
                  onOpen={openSaved}
                  onPlay={playSaved}
                  tmdb={tmdbCards.get(channel.id)}
                  isNew={item.state === 'new'}
                  saved={item}
                  onRemoveSaved={removeFromLater}
                  isBlocked={blocked}
                  parentalVisibility={parentalVisibility}
                />
              )}
              onOpenReady={({ channel, item }) => openSaved(channel, item)}
              onRowsInView={handleLaterInView}
              onOpenMissing={openWaiting}
              onRemove={removeFromLater}
              onSearch={() => searchInputRef.current?.focus()}
              findsMissing={tmdbStatus?.enabled ?? false}
              handleRef={laterRef}
              scrollTopRef={laterScrollTop}
            />
          ) : (
            <div className="flex-1 overflow-y-auto px-10 pb-32 pt-6">
              {laterStatus === 'loading' ? (
                <ChannelGridPlaceholder kind={kind} columns={columns} rows={windowRows} />
              ) : loadStatus === 'loaded' ? (
                <ChannelLoadError
                  message="Couldn't load Watch later."
                  onRetry={() => void reloadWatchLater()}
                />
              ) : (
                <ChannelLoadError onRetry={retryChannels} />
              )}
            </div>
          )
        ) : contentTypeFilter === 'guide' ? (
          <GuideView
            channels={filteredChannels}
            query={trimmedQuery}
            playingChannelId={isPlaying ? (currentChannel?.id ?? null) : null}
            onPlay={handlePlayChannel}
            onOpenEpgSettings={() => openSettings('epg')}
            dockVisible={Boolean(currentChannel)}
            blockedMap={blockedMap}
            loadStatus={loadStatus}
            onRetry={retryChannels}
          />
        ) : (
          <>
            <div className={searching ? 'px-10' : 'flex items-start gap-3 px-10 pt-6'}>
              {searching ? (
                <SearchTypeTabs
                  counts={searchCounts}
                  active={searchType}
                  onSelect={setChosenSearchType}
                  alsoShow={tmdbTypes}
                  more={filteredChannels.length > 0 ? shownHits.length : 0}
                  onShowMore={showTmdbResults}
                />
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <CategoryBar />
                  </div>
                  {sortSection && (
                    // pt-3 lines it up with the chips inside the category row
                    <div className="pt-3">
                      <TitleSortMenu section={sortSection} />
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Channel list with virtual scrolling */}
            <div
              ref={parentRef}
              // The scroll padding is for the arrows in TMDB's titles, as on
              // the Watch later page: clear of the dock, the heading in view
              className="flex-1 scroll-pb-32 scroll-pt-16 overflow-y-auto px-10 pb-32 pt-5"
              id="channel-list"
              role="region"
              aria-label="Channel list"
            >
              {loadStatus === 'loading' ? (
                <ChannelGridPlaceholder kind={kind} columns={columns} rows={windowRows} />
              ) : loadStatus === 'error' ? (
                <ChannelLoadError onRetry={retryChannels} />
              ) : leftToTmdb ? null : filteredChannels.length === 0 ? (
                // The empty state names what narrows the list: the search,
                // the category it ran inside, or a Favorites nobody filled.
                <div className="flex flex-col items-center gap-3 py-16 text-center text-text-muted">
                  {trimmedQuery ? (
                    <>
                      <Search className="h-6 w-6" aria-hidden="true" />
                      {!unanswered && (
                        <p>
                          No matches for &ldquo;{trimmedQuery}&rdquo;
                          {categoryFilter ? ` in ${categoryFilter}` : ''}
                        </p>
                      )}
                      {categoryFilter && (
                        <button
                          type="button"
                          onClick={() => setCategoryFilter(null)}
                          className="rounded-lg border border-border-strong px-3 py-1.5 text-sm text-text hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          Search everything
                        </button>
                      )}
                      {tmdbSearch.status === 'off' && (
                        <p className="text-sm">
                          Turn on TMDB in Settings to save titles your provider doesn’t have.
                        </p>
                      )}
                    </>
                  ) : contentTypeFilter === 'favorites' ? (
                    <>
                      <Star className="h-6 w-6" aria-hidden="true" />
                      <p>No favorites yet. Use the star on a channel, movie or series.</p>
                    </>
                  ) : (
                    <p>Nothing in this section yet</p>
                  )}
                </div>
              ) : (
                // The grid holds the keyboard focus and names its active card
                // (`useGridKeyboardNav`); the ring is drawn on that card's cell,
                // so the grid itself shows no outline.
                <div
                  role="grid"
                  aria-label={SECTION_TITLES[contentTypeFilter]}
                  aria-rowcount={gridRowCount}
                  aria-colcount={columns}
                  {...gridNav.gridProps}
                  className="outline-none"
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                  }}
                >
                  {virtualItems.map((virtualRow) => {
                    const isHeroRow = showHero && virtualRow.index === 0;

                    if (isHeroRow) {
                      return (
                        <div
                          key={virtualRow.key}
                          ref={rowVirtualizer.measureElement}
                          data-index={virtualRow.index}
                          // Not a row of cards: the arrows skip it, Tab reaches its buttons.
                          role="presentation"
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            transform: `translateY(${virtualRow.start}px)`,
                          }}
                        >
                          {/* pb-5 (20px) carries the gap below the hero, the
                              same estimate the virtualiser's initial guess
                              uses (340 + 20); the row still measures its own
                              real height via `measureElement` above. */}
                          <div
                            className="pb-5"
                            onMouseEnter={() => setHeroHeld(true)}
                            onMouseLeave={() => setHeroHeld(false)}
                            onFocus={() => setHeroHeld(true)}
                            onBlur={(e) => {
                              if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node))
                                setHeroHeld(false);
                            }}
                          >
                            <MoviesHero
                              key={heroChannel!.id}
                              rotation={{
                                index: heroIndex % heroPool.length,
                                count: heroPool.length,
                                onSelect: setHeroIndex,
                              }}
                              channel={heroChannel!}
                              eyebrow={heroItem!.eyebrow}
                              onPlay={handlePlayChannel}
                              onOpen={handleOpenTitle}
                              isPlaying={isPlaying && currentChannel?.id === heroChannel!.id}
                              tmdb={tmdbCards.get(heroChannel!.id)}
                            />
                          </div>
                        </div>
                      );
                    }

                    const cardRowIndex = showHero ? virtualRow.index - 1 : virtualRow.index;
                    const startIndex = cardRowIndex * columns;
                    const rowItems = filteredChannels.slice(startIndex, startIndex + columns);

                    return (
                      <div
                        key={virtualRow.key}
                        ref={rowVirtualizer.measureElement}
                        data-index={virtualRow.index}
                        role="row"
                        aria-rowindex={cardRowIndex + 1}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {/* No forced height: the row measures its own real
                            content height via `measureElement` above, since a
                            formula-only estimate drifts from the actual layout
                            (padding, scrollbar). `pb-4` carries the 16px row
                            gap inside the measured element, because rows are
                            absolutely positioned and stacked by `translateY`
                            rather than a normal-flow gap. */}
                        <div className={`grid ${getGridClasses(columns)} gap-4 pb-4`}>
                          {rowItems.map((channel, column) => {
                            const isChannelBlocked = blockedMap.get(channel.id!) ?? false;
                            const cardIndex = startIndex + column;
                            const isActive = gridNav.activeIndex === cardIndex;

                            return (
                              // The cell carries the grid semantics and the
                              // keyboard ring, so the memoised cards render
                              // only when their own data changes.
                              <div
                                key={channel.id}
                                id={gridNav.cellId(channel)}
                                role="gridcell"
                                aria-selected={isActive}
                                data-grid-index={cardIndex}
                                className={`min-w-0 ${kind === 'poster' ? 'rounded-xl' : 'rounded-[14px]'} ${
                                  isActive && gridNav.ringVisible
                                    ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg'
                                    : ''
                                }`}
                              >
                                {kind === 'poster' ? (
                                  <PosterCard
                                    channel={channel}
                                    // Results are told apart by name, so without hover
                                    title={searching ? channel.name : undefined}
                                    onOpen={handleOpenTitle}
                                    onPlay={handlePlayChannel}
                                    tmdb={tmdbCards.get(channel.id)}
                                    onToggleFavorite={toggleChannelFavorite}
                                    savedForLater={savedForLaterIds.has(channel.id)}
                                    savedMark={searching && savedForLaterIds.has(channel.id)}
                                    onToggleWatchLater={toggleWatchLater}
                                    isBlocked={isChannelBlocked}
                                    parentalVisibility={parentalVisibility}
                                    votes={
                                      titleSort === 'rating' && !trimmedQuery
                                        ? titleRatings[sortSection ?? 'vod']?.[channel.id]?.votes ||
                                          undefined
                                        : undefined
                                    }
                                  />
                                ) : (
                                  <ChannelCard
                                    channel={channel}
                                    isPlaying={currentChannel?.id === channel.id && isPlaying}
                                    onPlay={handleActivateChannel}
                                    onToggleFavorite={toggleChannelFavorite}
                                    savedForLater={savedForLaterIds.has(channel.id)}
                                    onToggleWatchLater={toggleWatchLater}
                                    {...cardEpg(nowNextFor(nowNext, channel), now)}
                                    guideAnswered={guideAnswered(guideFetched, channel)}
                                    tmdb={tmdbCards.get(channel.id)}
                                    isBlocked={isChannelBlocked}
                                    parentalVisibility={parentalVisibility}
                                  />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Outside the virtualiser: at most ten cards, in a grid of
                  their own. The negative margin takes back the scroll padding
                  when the link above jumps here. */}
              {searching && loadStatus === 'loaded' && (
                <div
                  ref={tmdbResultsRef}
                  tabIndex={-1}
                  className={`-scroll-mt-16 outline-none ${filteredChannels.length > 0 ? 'pt-5' : ''}`}
                >
                  <TmdbResults
                    status={posterResults || tmdbFailed ? tmdbSearch.status : 'idle'}
                    hits={shownHits}
                    columns={columns}
                    nav={hitNav}
                    isSaved={isSavedTitle}
                    onToggle={toggleTitle}
                    onOpen={openDetail}
                    onRetry={askTmdbAgain}
                  />
                </div>
              )}
            </div>
          </>
        )}

        {/* Now Playing Bar. Not over Settings, where it would cover Save and
            Cancel; playback carries on and the dock returns on leaving. */}
        {currentChannel && view !== 'settings' && (
          <NowPlayingBar
            channel={currentChannel}
            epg={nowNextFor(nowNext, currentChannel)}
            now={now}
            onStop={stopPlaybackAction}
          />
        )}
        <Toast aboveDock={Boolean(currentChannel) && view !== 'settings'} />
      </main>

      {/* PIN Entry Modal for blocked channels */}
      <PinEntryModal
        isOpen={showPinModal}
        onClose={() => {
          setShowPinModal(false);
          setPendingChannel(null);
        }}
        onSuccess={handlePinSuccess}
        mode="verify"
        title="Enter PIN to access this channel"
      />

      <TmdbMatchModal
        isOpen={matchTarget !== null}
        channel={matchTarget?.channel ?? null}
        initialQuery={matchTarget?.query ?? ''}
        onClose={() => setMatchTarget(null)}
        onMatched={(details) => {
          setMatchOverride(details);
          // Watch later follows the corrected match, and so does a search
          void reloadWatchLater();
          usePlayerStore.getState().matchChanged();
        }}
      />

      {/* Stale playlist prompt */}
      <ConfirmationModal
        isOpen={showStalePrompt}
        onClose={() => setShowStalePrompt(false)}
        onConfirm={() => {
          setShowStalePrompt(false);
          setShowRefreshModal(true);
        }}
        title="Playlist update available"
        message="Your playlist hasn't been updated in over 7 days. Would you like to refresh it now?"
        confirmText="Refresh now"
        cancelText="Later"
      />

      {/* Refresh modal */}
      {stalePlaylistId && currentPlaylist && (
        <RefreshModal
          isOpen={showRefreshModal}
          onClose={() => {
            setShowRefreshModal(false);
            setStalePlaylistId(null);
          }}
          playlistId={stalePlaylistId}
          playlistName={currentPlaylist.name}
          onRefreshComplete={() => reloadAfterPlaylistRefresh(stalePlaylistId)}
        />
      )}
    </div>
  );
}
