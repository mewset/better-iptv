import { memo, useEffect, useState } from 'react';
import { useChannelLogo } from '../hooks/useChannelLogo';
import { Play, Star, Lock, Check, Bookmark } from 'lucide-react';
import type { Channel } from '../types';
import { isFourK } from '../lib/fourK';
import { ColorBars } from './ColorBars';
import { metaLine, votesText } from '../lib/tmdb';
import type { TmdbCard, WatchLaterItem } from '../lib/tauri';
import { useProgressStore } from '../stores/progress-store';
import { progressFraction, progressKey } from '../lib/watchProgress';

interface PosterCardProps {
  channel: Channel;
  /**
   * Frame click: opens the title (detail view for movies and series). The
   * card of a saved title hands that over too, as Play does.
   */
  onOpen: (channel: Channel, saved?: WatchLaterItem) => void;
  /** Overlay Play for movies: plays directly. Falls back to `onOpen`. */
  onPlay?: (channel: Channel, saved?: WatchLaterItem) => void;
  /** TMDB card data when known. */
  tmdb?: TmdbCard;
  /** Whether this channel is blocked by parental controls */
  isBlocked?: boolean;
  /** Visibility mode for blocked channels */
  parentalVisibility?: 'hide' | 'lock' | 'blur';
  /** Callback when the favourite star is toggled; without it the card has no star */
  onToggleFavorite?: (channelId: number) => void;
  /** TMDB's vote count, shown after the rating (the grid passes it while sorted by rating). */
  votes?: number;
  /** Whether the bookmark is lit: this version is on the Watch later list. */
  savedForLater?: boolean;
  /** Callback when the bookmark is toggled; without it the card has none */
  onToggleWatchLater?: (channel: Channel) => void;
  /**
   * The saved title this card stands for, instead of a library row: the card
   * has its name, and the bookmark removes it through `onRemoveSaved`.
   */
  saved?: WatchLaterItem;
  onRemoveSaved?: (item: WatchLaterItem) => void;
  /** The title, written under the poster instead of in the hover overlay. */
  title?: string;
  /** Marks a title that arrived in the library since the list was last left. */
  isNew?: boolean;
  /** A small bookmark on the poster, where a saved title must show without hover. */
  savedMark?: boolean;
}

/** 2/3, the target poster ratio. */
const TARGET_RATIO = 2 / 3;

/** The star and the bookmark in the overlay. */
const OVERLAY_BUTTON =
  'flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#F2F2F0]/10 focus-visible:ring-2 focus-visible:ring-accent';
const overlayIcon = (on: boolean) =>
  `h-4 w-4 ${on ? 'fill-current text-accent' : 'text-[#A9ADB6]'}`;

/**
 * Poster-shaped card for movies and series: an uncropped 2:3 frame with a
 * meta line underneath, and a hover/focus overlay carrying the title and
 * primary action. Shares its parental-control and click-target conventions
 * with the live `ChannelCard`.
 */
export const PosterCard = memo(function PosterCard({
  channel,
  onOpen,
  onPlay,
  tmdb,
  isBlocked = false,
  parentalVisibility = 'hide',
  onToggleFavorite,
  votes,
  savedForLater = false,
  onToggleWatchLater,
  saved,
  onRemoveSaved,
  title,
  isNew = false,
  savedMark = false,
}: PosterCardProps) {
  const [tmdbArtFailed, setTmdbArtFailed] = useState(false);
  // A re-match brings a new poster URL; give it a chance even if the old one failed.
  useEffect(() => {
    setTmdbArtFailed(false);
  }, [tmdb?.poster_url]);
  const { src: logoSrc, onError: onLogoError } = useChannelLogo(channel);
  const [fit, setFit] = useState<'cover' | 'contain'>('cover');
  const isSeries = channel.content_type === 'series';
  const name = title ?? saved?.title ?? channel.name;
  const bookmarked = saved !== undefined || savedForLater;
  // The provider's own 4K mark, in the name or the category (`isFourK`)
  const fourK = isFourK(channel);
  // How far through: a film's own progress, a series' episode left part-way
  const progress = useProgressStore((s) =>
    isSeries ? s.index.latestByChannel.get(channel.id) : s.index.byKey.get(progressKey(channel.id))
  );
  const watched = !isSeries && (progress?.watched ?? false);
  const fraction = progress && !progress.watched ? progressFraction(progress) : 0;
  const blocked = isBlocked && parentalVisibility !== 'hide';
  const lockMode = blocked && parentalVisibility === 'lock';
  const blurMode = blocked && parentalVisibility === 'blur';
  // Artwork is not rendered at all in lock mode (nothing to reveal via
  // inspecting the DOM); in blur mode it renders blurred underneath the
  // overlay, same as the live card.
  // A TMDB poster wins over the provider logo; if it fails to load, the
  // provider logo gets its turn before the ColorBars placeholder.
  const tmdbArt = tmdb?.poster_url && !tmdbArtFailed ? tmdb.poster_url : null;
  const artSrc = tmdbArt ?? logoSrc;
  const showArt = Boolean(artSrc) && !lockMode;

  const handleLoad = (e: React.SyntheticEvent<globalThis.HTMLImageElement>) => {
    const img = e.currentTarget;
    if (!img.naturalWidth || !img.naturalHeight) return;
    const ratio = img.naturalWidth / img.naturalHeight;
    const deviates = Math.abs(ratio - TARGET_RATIO) / TARGET_RATIO > 0.1;
    setFit(deviates ? 'contain' : 'cover');
  };

  const start = (how: typeof onOpen) => (saved ? how(channel, saved) : how(channel));

  return (
    // Same mouse-shortcut convention as ChannelCard (issue #55): the frame's
    // onClick is the click target everyone reaches for, the Play/Open button
    // in the overlay is the keyboard path, and every inner control stops
    // propagation so it doesn't also trigger the frame's onClick.
    <article
      onClick={() => start(onOpen)}
      className="group relative flex cursor-pointer flex-col gap-2"
    >
      <div
        className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border bg-surface-2 group-focus-within:border-accent group-hover:border-accent group-hover:shadow-2xl`}
      >
        {showArt ? (
          <img
            src={artSrc!}
            // A blocked title stays unnamed, to a screen reader too
            alt={blocked ? '' : name}
            loading="lazy"
            decoding="async"
            // Images are draggable by default, and a click that starts with a
            // few pixels of drag becomes a drag gesture that never fires a
            // click - on the poster, the largest target on the card.
            draggable={false}
            onError={() => (tmdbArt ? setTmdbArtFailed(true) : onLogoError())}
            onLoad={handleLoad}
            className={`h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'} ${
              blurMode ? 'blur-xl' : ''
            }`}
          />
        ) : (
          !lockMode && (
            <>
              <ColorBars label={name} className={blurMode ? 'blur-xl' : ''} />
              {!blocked && (
                <div className="absolute inset-x-0 bottom-[16%] px-3 text-center">
                  <span className="line-clamp-2 font-display text-sm font-semibold text-[#F2F2F0] [text-shadow:0_2px_12px_rgba(0,0,0,.6)]">
                    {name}
                  </span>
                </div>
              )}
            </>
          )
        )}

        {!blocked && savedMark && (
          <span
            title="In Watch later"
            className="absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[#0F1013]/85 text-accent"
          >
            <Bookmark className="h-3.5 w-3.5 fill-current" aria-label="In Watch later" />
          </span>
        )}

        {!blocked && (isNew || isSeries || fourK) && (
          <div className="absolute bottom-2 left-2 flex gap-1">
            {isNew && (
              <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-bold text-on-accent">
                New
              </span>
            )}
            {fourK && (
              <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-bold text-on-accent">
                4K
              </span>
            )}
            {isSeries && (
              <span className="rounded-full bg-bg/70 px-2 py-0.5 text-[11px] font-semibold text-text">
                Series
              </span>
            )}
          </div>
        )}

        {!blocked && watched && (
          <span
            title="Watched"
            className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-accent text-on-accent"
          >
            <Check className="h-4 w-4" aria-label="Watched" />
          </span>
        )}
        {!blocked && fraction > 0 && (
          <span
            role="progressbar"
            aria-label="Watched"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(fraction * 100)}
            className="absolute inset-x-0 bottom-0 h-1 bg-text/20"
          >
            <span className="block h-full bg-accent" style={{ width: `${fraction * 100}%` }} />
          </span>
        )}

        {/* A blocked card's only control is the unlock button below: the
            favourite and Play/Open controls are not rendered here at all, so
            a blocked title never exposes a way to favourite it (no PIN
            required) or a second, invisible tab stop underneath the overlay. */}
        {!blocked && (
          <div
            // The one allowed gradient (see global constraints): a scrim
            // behind the hover/focus overlay's title and controls, not
            // decoration. Shown at once, without a fade or a zoom: with the
            // WebKitGTK DMA-BUF renderer every repaint of an animation is a
            // chance to flash a stale frame (see ChannelCard).
            //
            // Dark with light text in both themes, like the label over the
            // colour bars above: this sits on the poster, not on the page.
            // From the page colour the light theme laid a pale haze over the
            // artwork and put dark text on it (measured 3.0:1 on a dark
            // poster, against 16:1 in the dark theme).
            //
            // Without the title in it the scrim would be no taller than the
            // buttons, hence the padding.
            className={`absolute inset-x-0 bottom-0 flex flex-col justify-end gap-2 bg-gradient-to-t from-[#0F1013]/95 via-[#0F1013]/40 to-transparent p-2.5 opacity-0 focus-within:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 ${
              title === undefined ? '' : 'pt-10'
            }`}
          >
            {title === undefined && (
              <span className="truncate font-display text-lg font-bold text-[#F2F2F0]">{name}</span>
            )}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={`Play ${name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  // A series plays its next episode (MainScreen's playSeries)
                  start(onPlay ?? onOpen);
                }}
                // Narrow enough to sit beside both the star and the bookmark
                className="flex h-9 min-w-0 flex-1 items-center justify-center gap-1 rounded-[10px] bg-accent px-1.5 text-sm font-semibold text-on-accent focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Play</span>
              </button>
              {onToggleFavorite && (
                <button
                  type="button"
                  aria-label={channel.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite(channel.id);
                  }}
                  className={OVERLAY_BUTTON}
                >
                  <Star className={overlayIcon(channel.is_favorite)} aria-hidden="true" />
                </button>
              )}
              {(saved ? onRemoveSaved : onToggleWatchLater) && (
                <button
                  type="button"
                  aria-label={
                    bookmarked ? `Remove ${name} from Watch later` : `Add ${name} to Watch later`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (saved) onRemoveSaved?.(saved);
                    else onToggleWatchLater?.(channel);
                  }}
                  className={OVERLAY_BUTTON}
                >
                  <Bookmark className={overlayIcon(bookmarked)} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {blocked && (
          // backdrop-blur on a list item is otherwise off-limits (see global
          // constraints), but the parental "blur" visibility mode is this
          // exception by definition: it is the opt-in feature this button
          // renders, not incidental glass styling, so the blur stays.
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              start(onOpen);
            }}
            className={`absolute inset-0 flex flex-col items-center justify-center gap-2 text-text focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
              blurMode ? 'bg-bg/55 backdrop-blur-md' : 'bg-bg/80'
            }`}
          >
            <Lock className="h-7 w-7" aria-hidden="true" />
            <span className="text-xs font-semibold text-text">Enter PIN to watch</span>
          </button>
        )}
      </div>

      <div className="flex flex-col gap-0.5">
        {/* A blocked title stays unnamed, as where the name is in the overlay */}
        {title !== undefined && !blocked && (
          <span title={title} className="line-clamp-2 text-sm font-medium text-text">
            {title}
          </span>
        )}
        <span className="truncate text-xs text-text-faint">
          {metaLine(tmdb, channel.group_name ?? '')}
          {votes !== undefined && tmdb?.rating != null && ` · ${votesText(votes)}`}
        </span>
      </div>
    </article>
  );
});
