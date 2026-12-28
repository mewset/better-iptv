import { memo, useEffect, useState } from 'react';
import { useChannelLogo } from '../hooks/useChannelLogo';
import type { Channel } from '../types';
import type { NowNext } from '../lib/epgIpc';
import { formatClock } from '../lib/epgTime';
import { ColorBars } from './ColorBars';
import { metaLine } from '../lib/tmdb';
import type { TmdbCard } from '../lib/tauri';

interface ChannelCardProps {
  channel: Channel;
  /** Whether this channel is currently playing */
  isPlaying: boolean;
  /** Callback when play/stop button is clicked */
  onPlay: (channel: Channel) => void;
  /** Now and next on this channel as shown now (`cardEpg`), if the guide has them */
  epg?: NowNext;
  /** Rounded percent of the programme on now that has aired (`cardEpg`); null hides the line */
  progress?: number | null;
  /** Whether this channel is blocked by parental controls */
  isBlocked?: boolean;
  /** Visibility mode for blocked channels */
  parentalVisibility?: 'hide' | 'lock' | 'blur';
  /** Callback when favorite star is toggled */
  onToggleFavorite?: (channelId: number) => void;
  /** TMDB card for a movie or series shown in this live-shaped grid (search, Favorites). */
  tmdb?: TmdbCard;
  /**
   * Whether the guide has answered for this channel (or it has no guide key). Until then a
   * card without `epg` is "not known yet", not "No guide data".
   */
  guideAnswered?: boolean;
  /** Whether the bookmark is lit: this version is on the Watch later list. */
  savedForLater?: boolean;
  /** Callback when the bookmark is toggled. Movies and series only; a channel has none. */
  onToggleWatchLater?: (channel: Channel) => void;
}

/**
 * Live-shaped channel card.
 *
 * A fixed 208px shape: a 124px logo/artwork area (logo image, ColorBars
 * placeholder, playing pill, favourite star, centred play button and a
 * progress line) above an info block (name, group, now/next EPG or a quiet
 * "No guide data" line once the guide has answered). Series and VOD items
 * shown in a live-shaped grid (Favorites) reuse this same card with their
 * artwork.
 */
export const ChannelCard = memo(function ChannelCard({
  channel,
  isPlaying,
  onPlay,
  epg,
  progress = null,
  isBlocked = false,
  parentalVisibility = 'hide',
  onToggleFavorite,
  tmdb,
  guideAnswered = false,
  savedForLater = false,
  onToggleWatchLater,
}: ChannelCardProps) {
  const { src: logoSrc, onError: onLogoError } = useChannelLogo(channel);
  const [tmdbArtFailed, setTmdbArtFailed] = useState(false);
  useEffect(() => setTmdbArtFailed(false), [tmdb?.poster_url]);
  const tmdbArt = tmdb?.poster_url && !tmdbArtFailed ? tmdb.poster_url : null;
  const artSrc = tmdbArt ?? logoSrc;
  const showLogo = Boolean(artSrc);
  // A movie or series in this grid has no programme; say what it is instead.
  const kindLabel =
    channel.content_type === 'vod' ? 'Movie' : channel.content_type === 'series' ? 'Series' : null;
  const blocked = isBlocked && parentalVisibility !== 'hide';
  // "Show blurred": the artwork itself is blurred. The overlay's
  // backdrop-filter alone is not enough: WebKitGTK does not draw it with the
  // DMA-BUF renderer off, which is how the app runs on Linux by default, and
  // the picture of a blocked title then showed through, only dimmed.
  const blurMode = blocked && parentalVisibility === 'blur';

  const current = epg?.now ?? null;
  const next = epg?.next ?? null;
  const pct = current ? progress : null;
  const nowTime = current ? formatClock(current.start) : '';
  const nextTime = next ? formatClock(next.start) : '';

  return (
    // The whole card plays the channel, because that is what every other IPTV
    // player does and what users reach for (issue #55). The card is a mouse
    // shortcut rather than a control of its own: no role or tabIndex, so it
    // neither nests a button inside a button nor adds a third tab stop to every
    // card in a 10,000-channel list. The centred Play button is the keyboard
    // and screen-reader path, and the controls layered on top stop propagation.
    <article
      onClick={() => onPlay(channel)}
      className={`group relative flex h-[208px] cursor-pointer flex-col overflow-hidden rounded-[14px] bg-surface ${
        isPlaying ? 'border-[1.5px] border-accent' : 'border border-border'
      }`}
    >
      {/* Logo/artwork area */}
      {/* shrink-0: as a flex item the area gave way to the text block below
          when its logo was a wide one, so cards in one row had their names
          and progress lines at different heights */}
      <div
        className={`relative flex h-[124px] shrink-0 items-center justify-center bg-surface-2 ${
          blurMode ? 'overflow-hidden' : ''
        }`}
      >
        {showLogo ? (
          <img
            src={artSrc!}
            alt={channel.name}
            loading="lazy"
            decoding="async"
            // Images are draggable by default, and a click that starts with a
            // few pixels of drag becomes a drag gesture that never fires a
            // click - on the logo, the largest target on the card.
            draggable={false}
            onError={() => (tmdbArt ? setTmdbArtFailed(true) : onLogoError())}
            className={`max-h-full max-w-full object-contain p-3 ${blurMode ? 'blur-xl' : ''}`}
          />
        ) : (
          <ColorBars label={channel.name} className={blurMode ? 'blur-xl' : ''} />
        )}

        {isPlaying && (
          <span className="absolute left-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[11px] font-bold text-on-accent">
            PLAYING
          </span>
        )}

        {/* A blocked card's only control is the unlock button below: the
            favourite and play/stop buttons are not rendered here at all, so a
            blocked channel never exposes a way to favourite it (no PIN
            required) or a second, invisible tab stop underneath the overlay. */}
        {!blocked && (
          <>
            <button
              type="button"
              aria-label={channel.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite?.(channel.id);
              }}
              className={`absolute right-2 top-2 flex h-[30px] w-[30px] items-center justify-center rounded-full bg-black/35 focus-visible:ring-2 focus-visible:ring-accent ${
                channel.is_favorite
                  ? 'opacity-100'
                  : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100'
              }`}
            >
              {/* Icons are CSS masks (.icon in index.css): no component per card to render */}
              <span
                aria-hidden="true"
                className={`icon h-4 w-4 ${
                  channel.is_favorite
                    ? 'icon-star-filled text-accent-text'
                    : 'icon-star text-[#F2F2F0]/55'
                }`}
              />
            </button>

            {kindLabel && onToggleWatchLater && (
              <button
                type="button"
                aria-label={
                  savedForLater
                    ? `Remove ${channel.name} from Watch later`
                    : `Add ${channel.name} to Watch later`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleWatchLater(channel);
                }}
                // Left of the star
                className={`absolute right-11 top-2 flex h-[30px] w-[30px] items-center justify-center rounded-full bg-black/35 focus-visible:ring-2 focus-visible:ring-accent ${
                  savedForLater
                    ? 'opacity-100'
                    : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`icon h-4 w-4 ${
                    savedForLater
                      ? 'icon-bookmark-filled text-accent-text'
                      : 'icon-bookmark text-[#F2F2F0]/55'
                  }`}
                />
              </button>
            )}

            {/* Shown and hidden at once, without a fade. With WebKitGTK's DMA-BUF
                renderer (WEBKIT_DISABLE_DMABUF_RENDERER=0) WebKit now and then
                presents a stale frame; a fade repaints the card ~10 times per
                hover, and each repaint was a chance to flash an old one. */}
            <button
              type="button"
              aria-label={isPlaying ? `Stop ${channel.name}` : `Play ${channel.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onPlay(channel);
              }}
              className="absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-accent text-on-accent opacity-0 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent group-hover:opacity-100"
            >
              <span
                aria-hidden="true"
                className={`icon h-4 w-4 ${isPlaying ? 'icon-square' : 'icon-play'}`}
              />
            </button>
          </>
        )}

        {pct !== null && (
          <div data-progress className="absolute inset-x-0 bottom-0 h-[3px] bg-text/10">
            <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>

      {/* Info block: 82 px under the 124 px logo area (the card's 208 px
          less its border). Three lines of text (20 + 19.5 + 16) with their
          two gaps and the padding come to 81.5. */}
      <div className="flex flex-col gap-[5px] px-3.5 pb-1 pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text">
            {channel.name}
          </span>
          {channel.group_name && (
            <span className="shrink-0 truncate text-[11px] text-text-faint">
              {channel.group_name}
            </span>
          )}
        </div>

        {blocked ? (
          <p className="truncate text-xs text-text-faint">
            {channel.group_name ? `${channel.group_name} · Locked` : 'Locked'}
          </p>
        ) : current ? (
          <>
            <div className="flex items-baseline gap-1.5 text-[13px]">
              {nowTime && <span className="font-semibold text-accent-text">{nowTime}</span>}
              <span className="truncate text-text">{current.title}</span>
            </div>
            {next && (
              <div className="flex items-baseline gap-1.5 text-xs">
                {nextTime && <span className="text-text-faint">{nextTime}</span>}
                <span className="truncate text-text-faint">{next.title}</span>
              </div>
            )}
          </>
        ) : next ? (
          <>
            <p className="text-[13px] text-text-muted">Off air</p>
            <div className="flex items-baseline gap-1.5 text-xs">
              {nextTime && <span className="text-text-faint">{nextTime}</span>}
              <span className="truncate text-text-faint">{next.title}</span>
            </div>
          </>
        ) : kindLabel ? (
          <p className="truncate text-xs text-text-faint">
            {`${kindLabel} · ${metaLine(tmdb, channel.group_name ?? '')}`}
          </p>
        ) : (
          // Blank until the guide has answered; the nbsp keeps the line's height
          <p className="text-xs text-text-faint">{guideAnswered ? 'No guide data' : '\u00A0'}</p>
        )}
      </div>

      {blocked && (
        // backdrop-blur on a list item is otherwise off-limits (see global
        // constraints), but the parental "blur" visibility mode is this
        // exception by definition: it is the opt-in feature this button
        // renders, not incidental glass styling, so the blur stays. It adds
        // to the blur on the artwork above where the web view draws it.
        <button
          type="button"
          aria-label={`Unlock ${channel.name} with PIN`}
          onClick={(e) => {
            e.stopPropagation();
            onPlay(channel);
          }}
          className={`absolute inset-0 flex flex-col items-center justify-center gap-2 text-text focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
            blurMode ? 'bg-bg/55 backdrop-blur-md' : 'bg-bg/80'
          }`}
        >
          <span aria-hidden="true" className="icon icon-lock h-7 w-7" />
          <span className="text-xs font-semibold text-text">Enter PIN to watch</span>
        </button>
      )}
    </article>
  );
});
