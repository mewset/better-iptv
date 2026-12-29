import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  getFeaturedTitles,
  getHomePick,
  getHomeRows,
  getTmdbCards,
  type FeaturedTitle,
  type HomePick,
  type HomeRow,
  type TmdbCard,
} from '../lib/tauri';
import { TMDB_BACKGROUND_PROGRESS_EVENT, type TmdbBackgroundProgress } from '../lib/tmdb';
import { logger } from '../lib/logger';
import { usePlayerStore } from '../stores/player-store';
import { useNow } from './useNow';

/** One of the banner's other titles: trending today or popular, with its card. */
export interface HomeFeatured {
  card: TmdbCard;
  source: FeaturedTitle['source'];
}

/** How many featured titles the banner asks cards for; it shows at most ten in all. */
const FEATURED_MAX = 24;

interface Banner {
  pick: HomePick | null;
  featured: HomeFeatured[];
}
const NO_ROWS: HomeRow[] = [];
const NO_BANNER: Banner = { pick: null, featured: [] };

/** What an answer is of: a profile's library, as `playlistRefreshes` counts them. */
type Held<T> = { of: string; value: T } | null;

export interface HomeRowsState {
  rows: HomeRow[];
  /** "Our pick of the day"; null until loaded, when nothing qualifies, or when the pick failed. */
  pick: HomePick | null;
  /**
   * The banner's titles after the pick, movies and series taking turns, each
   * with its card. They arrive together with the pick in one update, so the
   * banner never re-orders under the viewer.
   */
  featured: HomeFeatured[];
  loading: boolean;
  /** The latest background-scan progress event, for the empty state. */
  progress: TmdbBackgroundProgress | null;
}

/**
 * The day's Home rows and banner for a profile. Loads when `enabled` (the gate is open
 * and Home is the section), again on a profile switch or a playlist refresh,
 * and again when the background scan reports itself finished, since that is
 * when new titles qualify. The titles come with their rows, which only hold
 * for the library they were read from: those of another one are never shown. Errors are logged and leave the page empty; Home is not a task
 * the user started, so no toast.
 */
export function useHomeRows(playlistId: number | null, enabled: boolean): HomeRowsState {
  const [rows, setRows] = useState<Held<HomeRow[]>>(null);
  const [banner, setBanner] = useState<Held<Banner>>(null);
  const [progress, setProgress] = useState<TmdbBackgroundProgress | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // The local calendar date the rows were planned for, from the shared
  // clock. The command's plan is a pure function of the date, so a date
  // change means a different day's rows exist server-side even though
  // nothing else changed; the fetch effect below depends on it, so a tick
  // that crosses midnight refetches.
  const homeDate = new Date(useNow()).toDateString();
  const refreshes = usePlayerStore((s) => s.playlistRefreshes);
  // A corrected TMDB match can move a title to other rows, or out of them
  const matchChanges = usePlayerStore((s) => s.matchChanges);
  const library = enabled && playlistId !== null ? `${playlistId}/${refreshes}` : null;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listen<TmdbBackgroundProgress>(TMDB_BACKGROUND_PROGRESS_EVENT, (event) => {
      const p = event.payload;
      setProgress(p);
      if (!p.running && p.total > 0 && p.done === p.total) setReloadKey((k) => k + 1);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((err) => logger.warn('Failed to listen for TMDB scan progress:', err));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [enabled]);

  useEffect(() => {
    if (library === null || playlistId === null) {
      setRows(null);
      setBanner(null);
      setProgress(null);
      return;
    }
    let cancelled = false;
    getHomeRows(playlistId)
      .catch((err) => {
        logger.error('Failed to load Home rows:', err);
        return NO_ROWS;
      })
      .then((value) => {
        if (!cancelled) setRows({ of: library, value });
      });
    // The banner is independent of the rows: a failed pick or list leaves the rows up.
    void loadBanner(playlistId).then((value) => {
      if (!cancelled) setBanner({ of: library, value });
    });
    return () => {
      cancelled = true;
    };
  }, [library, playlistId, reloadKey, homeDate, matchChanges]);

  // A scan-finish reload of the same library keeps what is on screen until
  // the answer; only a library without one yet shows the skeleton
  const rowsNow = rows !== null && rows.of === library ? rows.value : null;
  const bannerNow = banner !== null && banner.of === library ? banner.value : NO_BANNER;
  return {
    rows: rowsNow ?? NO_ROWS,
    pick: bannerNow.pick,
    featured: bannerNow.featured,
    loading: library !== null && rowsNow === null,
    progress,
  };
}

/**
 * The pick and the featured titles with their cards, all settled before the
 * banner sees any of it. Each part fails on its own, logged, and is left out.
 */
async function loadBanner(playlistId: number): Promise<Banner> {
  const featuredOf = (contentType: 'vod' | 'series') =>
    getFeaturedTitles(playlistId, contentType)
      .then((items) => (Array.isArray(items) ? items : []))
      .catch((err) => {
        logger.warn(`Could not load Home's featured ${contentType}:`, err);
        return [] as FeaturedTitle[];
      });
  const [pick, vod, series] = await Promise.all([
    getHomePick(playlistId).catch((err) => {
      logger.error('Failed to load the Home pick:', err);
      return null;
    }),
    featuredOf('vod'),
    featuredOf('series'),
  ]);
  // Movies and series take turns, each list in its own rank order
  const order: FeaturedTitle[] = [];
  for (let i = 0; i < Math.max(vod.length, series.length); i++) {
    if (vod[i]) order.push(vod[i]);
    if (series[i]) order.push(series[i]);
  }
  const wanted = order.slice(0, FEATURED_MAX);
  if (wanted.length === 0) return { pick, featured: [] };
  const cards = await getTmdbCards(wanted.map((f) => f.channel_id)).catch((err) => {
    logger.warn("Could not load the cards for Home's banner:", err);
    return [] as TmdbCard[];
  });
  const byId = new Map(cards.map((c) => [c.channel_id, c]));
  const featured = wanted.flatMap((f) => {
    const card = byId.get(f.channel_id);
    return card ? [{ card, source: f.source }] : [];
  });
  return { pick, featured };
}
