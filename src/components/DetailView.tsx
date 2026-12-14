import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Play,
  Star,
  Clapperboard,
  RefreshCw,
  Search,
  LayoutGrid,
  List,
  TriangleAlert,
} from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { usePlayerStore } from '../stores/player-store';
import {
  getSetting,
  getTmdbDetails,
  getTmdbSeason,
  type TmdbDetails,
  type TmdbEpisode,
} from '../lib/tauri';
import type { Channel, Episode, SeriesInfo } from '../types';
import { ColorBars } from './ColorBars';
import { logger } from '../lib/logger';
import { errorText } from '../lib/errorText';
import { pickVersion, versionLanguage, versionQuality, type Quality } from '../lib/versions';
import { airDateLabel } from '../lib/airDate';
import { cleanEpisodeTitle } from '../lib/episodeTitle';

interface DetailViewProps {
  channel: Channel;
  /** Series only. Must be memoised by the caller: it is an effect dependency. */
  loadSeries?: () => Promise<SeriesInfo>;
  onBack: () => void;
  onPlay: (channel: Channel) => void;
  onPlayEpisode: (
    episodeId: string,
    extension: string,
    title: string,
    remainingEpisodes?: Array<{ id: string; title: string; extension: string }>
  ) => void;
  onToggleFavorite: (channelId: number, currentValue?: boolean) => void;
  isPlaying: boolean;
  /** Opens the manual re-match flow. Absent: the button is not shown. */
  onFixMatch?: (channel: Channel, details: TmdbDetails) => void;
  /** Called whenever details are (re)loaded, so the grid card can follow. */
  onDetails?: (details: TmdbDetails) => void;
  /** Details chosen in the re-match modal (Task 12); applied whenever it changes. */
  detailsOverride?: TmdbDetails | null;
  /**
   * A movie's versions (standard, 4K, dubs) when it has more than one; the
   * view then offers Quality and Audio pickers and plays the chosen one.
   */
  versions?: Channel[];
}

type RemainingEpisode = { id: string; title: string; extension: string };

function byEpisodeNumber(a: Episode, b: Episode): number {
  return a.episode_num - b.episode_num;
}

function remainingFrom(episodes: Episode[], index: number): RemainingEpisode[] {
  return episodes
    .slice(index)
    .sort(byEpisodeNumber)
    .map((ep) => ({ id: ep.id, title: ep.title, extension: ep.container_extension }));
}

/** "2010 · Drama, Thriller · 138 min · ★ 8.2" from whatever is known. */
function metaRow(d: TmdbDetails | null, fallbackYear?: string): string {
  const parts = [
    d?.year ? String(d.year) : (fallbackYear ?? null),
    d && d.genres.length > 0 ? d.genres.slice(0, 3).join(', ') : null,
    d?.runtime_minutes ? `${d.runtime_minutes} min` : null,
    d?.rating != null ? `★ ${d.rating.toFixed(1)}` : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

/**
 * Full-screen title view for movies and series (canvas board 3). Provider
 * data renders at once; TMDB details layer on top when they arrive. Series
 * keep the season/episode flow of the old series view, with TMDB filling gaps in
 * the episode rows.
 */
/** A small segmented choice for the version pickers; no transitions (#95). */
function VersionPicker<T extends string | null>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ value: T; text: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-[0.12em] text-text-muted">
        {label}
      </span>
      <div className="flex gap-1 rounded-xl bg-surface-2 p-1">
        {options.map((option) => (
          <button
            key={option.text}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
            className={`h-8 rounded-lg px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              option.value === value
                ? 'bg-accent text-on-accent'
                : 'text-text-muted hover:text-text'
            }`}
          >
            {option.text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** How a series' episodes are shown: rows with the plot, or a grid of thumbnails. */
type EpisodeView = 'list' | 'tiles';
const EPISODE_VIEW_KEY = 'better-iptv:episode-view';

function loadEpisodeView(): EpisodeView {
  try {
    return globalThis.localStorage?.getItem(EPISODE_VIEW_KEY) === 'tiles' ? 'tiles' : 'list';
  } catch {
    return 'list';
  }
}

function saveEpisodeView(view: EpisodeView): void {
  try {
    globalThis.localStorage?.setItem(EPISODE_VIEW_KEY, view);
  } catch {
    // The choice still holds for this view
  }
}

export default function DetailView({
  channel,
  loadSeries,
  onBack,
  onPlay,
  onPlayEpisode,
  onToggleFavorite,
  isPlaying,
  onFixMatch,
  onDetails,
  detailsOverride = null,
  versions,
}: DetailViewProps) {
  const isSeries = channel.content_type === 'series';

  // Versions: start on the viewer's preferred one, then follow the pickers.
  // A language without the chosen quality plays the copy it has.
  const versionPrefs = usePlayerStore((s) => s.versionPrefs);
  const versionList = !isSeries && versions && versions.length > 1 ? versions : null;
  const [chosenVersion, setChosenVersion] = useState<{
    quality: Quality;
    language: string | null;
  }>(() => {
    const start = versionList ? pickVersion(versionList, versionPrefs) : channel;
    return { quality: versionQuality(start), language: versionLanguage(start) };
  });
  const playChannel = useMemo(() => {
    if (!versionList) return channel;
    const lang = (c: Channel) => versionLanguage(c);
    return (
      versionList.find(
        (c) => lang(c) === chosenVersion.language && versionQuality(c) === chosenVersion.quality
      ) ??
      versionList.find((c) => lang(c) === chosenVersion.language) ??
      channel
    );
  }, [versionList, chosenVersion, channel]);
  const languages = useMemo(
    () => [...new Set((versionList ?? []).map((c) => versionLanguage(c)))],
    [versionList]
  );
  const qualities = useMemo(
    () => [
      ...new Set(
        (versionList ?? [])
          .filter((c) => versionLanguage(c) === versionLanguage(playChannel))
          .map((c) => versionQuality(c))
      ),
    ],
    [versionList, playChannel]
  );
  // The channel prop is a snapshot; favourite state lives in the store.
  // A title not in the store yet (library still loading) may have a pending toggle.
  const isFavorite = usePlayerStore(
    (s) =>
      s.channels.find((c) => c.id === channel.id)?.is_favorite ??
      s.pendingFavorites.get(channel.id) ??
      channel.is_favorite
  );

  // ----- TMDB details -----
  const [details, setDetails] = useState<TmdbDetails | null>(null);
  const [tmdbEpisodes, setTmdbEpisodes] = useState<Map<string, TmdbEpisode[]>>(new Map());
  const [detailsState, setDetailsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setDetailsState('loading');
    getTmdbDetails(channel.id)
      .then((d) => {
        if (cancelled) return;
        setDetails(d);
        setDetailsState('ready');
        onDetails?.(d);
      })
      .catch((err) => {
        if (cancelled) return;
        logger.debug('TMDB details failed:', err);
        setDetailsState('error');
      });
    return () => {
      cancelled = true;
    };
    // onDetails is intentionally not a dependency: the parent passes a new
    // closure each render, and re-fetching on that would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id, attempt]);

  // A manual re-match (Task 12) arrives through this prop.
  useEffect(() => {
    if (!detailsOverride) return;
    setDetails(detailsOverride);
    setDetailsState('ready');
    setTmdbEpisodes(new Map());
    onDetails?.(detailsOverride);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailsOverride]);

  // ----- series data (provider seasons and episodes) -----
  const { currentSeries, selectedSeason, setCurrentSeries, setSelectedSeason } = usePlayerStore();
  const [seriesLoading, setSeriesLoading] = useState(isSeries);
  const [seriesError, setSeriesError] = useState('');
  // The URLs that failed to load, not flags: a changed URL gets a fresh try
  // without an effect. A failed backdrop falls back to the blurred poster; a
  // failed poster shows the ColorBars placeholder in the band and the frame.
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  // Bumped by "Try again" after a failed load, like `attempt` for the details.
  const [seriesAttempt, setSeriesAttempt] = useState(0);
  const [episodeView, setEpisodeViewState] = useState<EpisodeView>(loadEpisodeView);
  const setEpisodeView = (view: EpisodeView) => {
    setEpisodeViewState(view);
    saveEpisodeView(view);
  };
  // Settings > Metadata > "Show the cast"; on unless turned off
  const [showCast, setShowCast] = useState(true);
  useEffect(() => {
    let alive = true;
    getSetting('detail_show_cast')
      .then((value) => {
        if (alive) setShowCast(value !== '0');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!isSeries || !loadSeries) return;
    let cancelled = false;
    (async () => {
      try {
        setSeriesLoading(true);
        setSeriesError('');
        const info = await loadSeries();
        if (cancelled) return;
        setCurrentSeries(info);
        // Open on the first season that has episodes: panels often list a
        // "Season 0" (specials) or upcoming seasons with nothing to play.
        const firstPlayable =
          info.seasons.find((s) => (info.episodes[s.season_number]?.length ?? 0) > 0) ??
          info.seasons[0];
        if (firstPlayable) setSelectedSeason(firstPlayable.season_number);
      } catch (err) {
        if (cancelled) return;
        logger.error('Failed to load series info:', err);
        setSeriesError(errorText(err));
      } finally {
        if (!cancelled) setSeriesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      setCurrentSeries(null);
      setSelectedSeason(null);
    };
  }, [isSeries, loadSeries, seriesAttempt, setCurrentSeries, setSelectedSeason]);

  // The view takes the focus when it opens, and again when the failed screen
  // and the title swap places: the grid that held the focus is unmounted, and
  // without this Tab would start over from the top of the page. On the scroll
  // container, so the arrow keys scroll it and the next Tab is its first button.
  const viewRef = useRef<HTMLDivElement>(null);
  const seriesFailed = isSeries && seriesError !== '';
  useEffect(() => {
    viewRef.current?.focus({ preventScroll: true });
  }, [seriesFailed]);

  // TMDB episodes for the selected season of a matched series.
  useEffect(() => {
    if (!isSeries || !details?.matched || !selectedSeason || tmdbEpisodes.has(selectedSeason)) {
      return;
    }
    let cancelled = false;
    const season = selectedSeason;
    getTmdbSeason(channel.id, Number(season))
      .then((eps) => {
        if (cancelled) return;
        setTmdbEpisodes((prev) => new Map(prev).set(season, eps));
      })
      .catch((err) => logger.debug('TMDB season failed:', err));
    return () => {
      cancelled = true;
    };
  }, [isSeries, details?.matched, selectedSeason, channel.id, tmdbEpisodes]);

  // Episodes of the selected season in episode order.
  const seasonEpisodes = useMemo(
    () =>
      selectedSeason && currentSeries
        ? [...(currentSeries.episodes[selectedSeason] ?? [])].sort(byEpisodeNumber)
        : [],
    [selectedSeason, currentSeries]
  );
  const tmdbBySeasonEpisode = useMemo(() => {
    const map = new Map<number, TmdbEpisode>();
    for (const e of tmdbEpisodes.get(selectedSeason ?? '') ?? []) map.set(e.episode, e);
    return map;
  }, [tmdbEpisodes, selectedSeason]);

  const providerPlot = isSeries ? currentSeries?.info.plot : undefined;
  // `||` throughout: a provider that has no value often sends an empty one,
  // which must not hide the next source (or leave a picture frame empty).
  const providerCover = isSeries ? currentSeries?.info.cover || channel.logo : channel.logo;
  // `matched && !title` means a manual pick whose detail fetch failed: keep
  // the provider title but leave the TMDB affordances in place.
  const title = details?.matched && details.title ? details.title : channel.name;
  const overview = details?.overview || providerPlot || '';
  const poster = details?.poster_url || providerCover || null;
  const backdrop = details?.backdrop_url ?? null;
  const backdropOk = backdrop !== null && backdrop !== failedBackdrop;
  const posterOk = poster !== null && poster !== failedPoster;
  const eyebrow = `${isSeries ? 'SERIES' : 'MOVIE'}${channel.group_name ? ` · ${channel.group_name}` : ''}`;
  const meta = metaRow(
    details,
    isSeries ? currentSeries?.info.releaseDate?.slice(0, 4) : undefined
  );
  const tmdbOn = details?.available ?? false;
  const seasons = currentSeries?.seasons ?? [];
  const firstEpisode = seasonEpisodes[0];

  // The title an episode's row shows, which is also what the dock shows while
  // it plays: the provider's own title is often empty.
  // The episode's own name: providers often prefix it with the series and
  // its code ("Absentia - S01E01 - Comeback"), which this view already shows.
  const seriesNames = [channel.name, currentSeries?.info.name ?? '', title];
  const shownTitle = (episode: Episode): string =>
    cleanEpisodeTitle(episode.title, seriesNames) ||
    tmdbBySeasonEpisode.get(episode.episode_num)?.title ||
    `Episode ${episode.episode_num}`;
  // Playback keeps the provider's full title (the player shows it without the
  // series around it), as the rest of the queue does (`remainingFrom`).
  const playTitle = (episode: Episode): string => episode.title || shownTitle(episode);
  const playFrom = (index: number) => {
    const episode = seasonEpisodes[index];
    if (!episode) return;
    onPlayEpisode(
      episode.id,
      episode.container_extension,
      playTitle(episode),
      remainingFrom(seasonEpisodes, index)
    );
  };

  if (seriesFailed) {
    return (
      <div
        ref={viewRef}
        tabIndex={-1}
        className="flex h-full min-h-0 flex-1 items-center justify-center bg-bg px-10 pb-32 outline-none"
      >
        {/* The same shape as a channel list that failed to load. */}
        <div
          role="alert"
          className="flex max-w-[560px] flex-col items-center gap-4 text-center text-text-muted"
        >
          <TriangleAlert className="h-6 w-6" aria-hidden="true" />
          <p>{seriesError}</p>
          <div className="flex justify-center gap-2">
            <button
              type="button"
              onClick={() => setSeriesAttempt((n) => n + 1)}
              className="h-10 rounded-xl bg-accent px-4 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={onBack}
              className="h-10 rounded-xl border border-border-strong px-4 text-sm font-semibold text-text transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Go back
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={viewRef}
      tabIndex={-1}
      className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-bg pb-32 outline-none"
    >
      {/* Backdrop band */}
      <div className="relative h-[280px] shrink-0 overflow-hidden bg-surface-2">
        {backdrop && backdropOk ? (
          <img
            src={backdrop}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => setFailedBackdrop(backdrop)}
            className="h-full w-full object-cover"
          />
        ) : poster && posterOk ? (
          <img
            src={poster}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => setFailedPoster(poster)}
            className="h-full w-full scale-110 object-cover opacity-30 blur-2xl"
          />
        ) : (
          <ColorBars label={channel.name} />
        )}
        {/* The one allowed gradient: a bottom scrim so the header reads over the art. */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-bg via-bg/40 to-transparent"
        />
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="absolute left-10 top-6 flex items-center gap-1 rounded-lg bg-bg/60 px-3 py-2 text-sm text-text hover:bg-bg/80 focus-visible:ring-2 focus-visible:ring-accent"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </button>
      </div>

      {/* Header */}
      <div className="relative -mt-24 flex gap-8 px-10">
        <div className="relative h-[300px] w-[200px] shrink-0 overflow-hidden rounded-xl border border-border bg-surface-2">
          {posterOk ? (
            <img
              src={poster}
              alt={title}
              draggable={false}
              onError={() => setFailedPoster(poster)}
              className="h-full w-full object-cover"
            />
          ) : (
            <ColorBars label={channel.name} />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-end gap-3 pb-2">
          <span className="text-xs font-bold tracking-[0.12em] text-accent-text">{eyebrow}</span>
          <h1 className="font-display text-[40px] font-bold leading-none text-text">{title}</h1>
          {meta && <p className="text-[13px] text-text-muted">{meta}</p>}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {isSeries ? (
              <button
                type="button"
                onClick={() => playFrom(0)}
                disabled={!firstEpisode}
                className="flex h-11 items-center gap-2 rounded-xl bg-accent px-5 font-bold text-on-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
              >
                <Play className="h-4 w-4" aria-hidden="true" />
                {selectedSeason
                  ? `Play S${selectedSeason} E${firstEpisode?.episode_num ?? 1}`
                  : 'Play'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onPlay(playChannel)}
                disabled={isPlaying}
                className="flex h-11 items-center gap-2 rounded-xl bg-accent px-5 font-bold text-on-accent focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default"
              >
                {!isPlaying && <Play className="h-4 w-4" aria-hidden="true" />}
                {isPlaying ? 'Playing' : 'Play'}
              </button>
            )}
            {details?.trailer_url && (
              <button
                type="button"
                onClick={() =>
                  openUrl(details.trailer_url!).catch((err) =>
                    logger.warn('Failed to open trailer:', err)
                  )
                }
                className="flex h-11 items-center gap-2 rounded-xl border border-border-strong px-4 font-semibold text-text hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Clapperboard className="h-4 w-4" aria-hidden="true" />
                Trailer
              </button>
            )}
            <button
              type="button"
              aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={() => onToggleFavorite(channel.id, isFavorite)}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-border-strong hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Star
                className={`h-5 w-5 ${isFavorite ? 'fill-current text-accent-text' : 'text-text-muted'}`}
                aria-hidden="true"
              />
            </button>
            {onFixMatch && tmdbOn && details && (
              <button
                type="button"
                onClick={() => onFixMatch(channel, details)}
                className="flex h-11 items-center gap-2 rounded-xl px-3 text-sm text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                {details.matched ? 'Wrong title?' : 'Find on TMDB'}
              </button>
            )}
            {detailsState === 'error' && (
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="flex h-11 items-center gap-2 rounded-xl px-3 text-sm text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Retry
              </button>
            )}
          </div>
          {versionList && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2">
              {qualities.length > 1 && (
                <VersionPicker
                  label="Quality"
                  options={qualities.map((q) => ({
                    value: q,
                    text: q === '4k' ? '4K' : 'Standard',
                  }))}
                  value={versionQuality(playChannel)}
                  onChange={(quality) => setChosenVersion((v) => ({ ...v, quality }))}
                />
              )}
              {languages.length > 1 && (
                <VersionPicker
                  label="Audio"
                  options={languages.map((l) => ({ value: l, text: l ?? 'Original' }))}
                  value={versionLanguage(playChannel)}
                  onChange={(language) => setChosenVersion((v) => ({ ...v, language }))}
                />
              )}
              <span className="text-xs text-text-faint">
                Plays {playChannel.name}
                {playChannel.group_name ? ` · ${playChannel.group_name.trim()}` : ''}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Overview */}
      {detailsState === 'loading' && !overview ? (
        <div
          className="mx-10 mt-8 h-16 max-w-[720px] animate-pulse rounded-lg bg-surface-2"
          aria-label="Loading details"
        />
      ) : (
        overview && (
          <p className="mx-10 mt-8 max-w-[720px] text-pretty leading-relaxed text-text-muted">
            {overview}
          </p>
        )
      )}

      {/* Cast */}
      {showCast && details && details.cast.length > 0 && (
        <section aria-label="Cast" className="mt-8 px-10">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-text-faint">
            Cast
          </h2>
          <ul className="flex gap-4 overflow-x-auto pb-2">
            {details.cast.map((member) => (
              <li key={`${member.name}-${member.character ?? ''}`} className="w-[110px] shrink-0">
                <div className="mb-2 h-[110px] w-[110px] overflow-hidden rounded-full bg-surface-2">
                  {member.photo_url && (
                    <img
                      src={member.photo_url}
                      alt=""
                      draggable={false}
                      className="h-full w-full object-cover"
                    />
                  )}
                </div>
                <p className="truncate text-sm font-semibold text-text">{member.name}</p>
                {member.character && (
                  <p className="truncate text-xs text-text-muted">{member.character}</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Seasons and episodes */}
      {isSeries && (
        <section aria-label="Episodes" className="mt-8 px-10">
          {seriesLoading ? (
            <p className="text-text-muted">Loading episodes…</p>
          ) : (
            <>
              {/* Text over an amber underline on a hairline, not pills. The tabs wrap, so a
                  series with many seasons shows them all. */}
              <div className="mb-5 flex min-h-[46px] items-start gap-4 border-b border-border">
                {seasons.length > 0 && (
                  <div
                    role="tablist"
                    aria-label="Seasons"
                    className="flex min-w-0 flex-1 flex-wrap gap-x-[26px]"
                  >
                    {seasons.map((season) => {
                      const active = selectedSeason === season.season_number;
                      return (
                        <button
                          key={season.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setSelectedSeason(season.season_number)}
                          className={`flex h-[45px] shrink-0 items-center whitespace-nowrap border-y-2 border-t-transparent text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                            active
                              ? 'border-b-accent font-semibold text-text'
                              : 'border-b-transparent font-medium text-text-muted hover:text-text'
                          }`}
                        >
                          {season.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div
                  role="group"
                  aria-label="Episode layout"
                  className="flex h-[45px] shrink-0 items-center gap-0.5"
                >
                  {(
                    [
                      ['list', 'List', List],
                      ['tiles', 'Tiles', LayoutGrid],
                    ] as const
                  ).map(([view, label, Icon]) => (
                    <button
                      key={view}
                      type="button"
                      aria-pressed={episodeView === view}
                      aria-label={`${label} view`}
                      title={`${label} view`}
                      onClick={() => setEpisodeView(view)}
                      className={`flex h-9 w-9 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                        episodeView === view
                          ? 'bg-surface-2 text-accent-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
              {seasonEpisodes.length === 0 ? (
                <p className="py-8 text-center text-text-muted">
                  {seasons.length > 0
                    ? 'No episodes available for this season'
                    : 'No episodes available'}
                </p>
              ) : (
                <ul
                  className={
                    episodeView === 'tiles'
                      ? 'grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
                      : 'flex flex-col gap-2'
                  }
                >
                  {seasonEpisodes.map((episode, index) => {
                    const tmdbEp = tmdbBySeasonEpisode.get(episode.episode_num);
                    const thumb = episode.info.movie_image || tmdbEp?.still_url || null;
                    const epTitle = shownTitle(episode);
                    const plot = episode.info.plot || tmdbEp?.overview || null;
                    const duration =
                      episode.info.duration ||
                      (tmdbEp?.runtime_minutes ? `${tmdbEp.runtime_minutes} min` : null);
                    // When it aired: helps place an episode in a show that ran for years
                    const aired =
                      airDateLabel(tmdbEp?.air_date) ?? airDateLabel(episode.info.releaseDate);
                    if (episodeView === 'tiles') {
                      // The whole thumbnail plays; the Play badge shows on hover
                      // or focus at once, without a fade (see ChannelCard).
                      return (
                        <li key={episode.id} className="flex min-w-0 flex-col gap-2">
                          <button
                            type="button"
                            aria-label={`Play ${epTitle}`}
                            onClick={() => playFrom(index)}
                            className="group relative aspect-video w-full overflow-hidden rounded-xl border border-border bg-surface-2 hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {thumb ? (
                              <img
                                src={thumb}
                                alt=""
                                draggable={false}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="flex h-full items-center justify-center text-2xl font-bold text-text-faint">
                                E{episode.episode_num}
                              </span>
                            )}
                            <span className="absolute left-2 top-2 rounded-md bg-bg/80 px-2 py-0.5 text-xs font-bold text-text">
                              E{episode.episode_num}
                            </span>
                            {duration && (
                              <span className="absolute bottom-2 right-2 rounded-md bg-bg/80 px-2 py-0.5 text-xs font-medium text-text">
                                {duration}
                              </span>
                            )}
                            <span className="absolute inset-0 m-auto hidden h-12 w-12 items-center justify-center rounded-full bg-accent text-on-accent group-hover:flex group-focus-visible:flex">
                              <Play className="h-5 w-5" aria-hidden="true" />
                            </span>
                          </button>
                          <div className="flex flex-col gap-0.5">
                            <p className="line-clamp-2 text-[15px] font-semibold text-text">
                              <span className="text-text-faint">{episode.episode_num}.</span>{' '}
                              {epTitle}
                            </p>
                            {aired && <p className="text-xs text-text-muted">{aired}</p>}
                          </div>
                        </li>
                      );
                    }
                    return (
                      <li
                        key={episode.id}
                        className="flex items-center gap-4 rounded-xl border border-border bg-surface p-3"
                      >
                        <div className="h-[90px] w-[160px] shrink-0 overflow-hidden rounded-lg bg-surface-2">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt=""
                              draggable={false}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-lg font-bold text-text-faint">
                              E{episode.episode_num}
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold text-text">
                            <span className="text-text-faint">{episode.episode_num}.</span>{' '}
                            {epTitle}
                          </p>
                          {(aired || duration) && (
                            <p className="text-xs text-text-muted">
                              {[aired, duration].filter(Boolean).join(' · ')}
                            </p>
                          )}
                          {plot && (
                            <p className="mt-1 line-clamp-2 text-sm text-text-muted">{plot}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={`Play ${epTitle}`}
                          onClick={() => playFrom(index)}
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent text-on-accent focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <Play className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
