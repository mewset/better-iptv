import { memo, useEffect, useState } from 'react';
import { Bookmark } from 'lucide-react';
import { ColorBars } from './ColorBars';
import { metaLine } from '../lib/tmdb';

interface MissingPosterCardProps {
  title: string;
  year: number | null;
  rating?: number | null;
  posterUrl: string | null;
  isSeries: boolean;
  /** Whether it is on the Watch later list. */
  saved: boolean;
  /**
   * `list`: on the Watch later page, which says it is missing and offers to
   * remove it on hover or focus. `search`: a TMDB hit, whose save button
   * always shows.
   */
  mode: 'search' | 'list';
  onToggle: () => void;
  onOpen: () => void;
}

const PILL =
  'rounded-full bg-[#0F1013]/85 px-2 py-0.5 text-[11px] font-semibold leading-4 text-[#F2F2F0]';

/**
 * The poster of a title the library does not have: faded, and without Play.
 * Click targets and the text on the artwork follow `PosterCard`. Nothing
 * fades or moves gradually (see the DMA-BUF note in ChannelCard).
 */
export const MissingPosterCard = memo(function MissingPosterCard({
  title,
  year,
  rating = null,
  posterUrl,
  isSeries,
  saved,
  mode,
  onToggle,
  onOpen,
}: MissingPosterCardProps) {
  const [posterFailed, setPosterFailed] = useState(false);
  useEffect(() => setPosterFailed(false), [posterUrl]);
  const poster = posterFailed ? null : posterUrl;
  const inList = mode === 'list';

  const button = (
    <button
      type="button"
      aria-label={saved ? `Remove ${title} from Watch later` : `Add ${title} to Watch later`}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`flex h-9 w-full items-center justify-center gap-1.5 rounded-[10px] border border-[#F2F2F0]/15 bg-[#0F1013]/85 text-sm font-semibold hover:bg-[#0F1013] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
        saved && !inList ? 'text-accent' : 'text-[#F2F2F0]'
      }`}
    >
      <Bookmark
        className={`h-4 w-4 shrink-0 ${saved ? 'fill-current text-accent' : ''}`}
        aria-hidden="true"
      />
      {inList ? 'Remove' : saved ? 'Saved' : 'Watch later'}
    </button>
  );

  return (
    <article onClick={onOpen} className="group relative flex cursor-pointer flex-col gap-2">
      <div
        className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border group-focus-within:border-accent group-hover:border-accent group-hover:shadow-2xl ${
          poster ? 'bg-surface-2' : 'bg-[#0F1013]'
        }`}
      >
        {poster ? (
          <img
            src={poster}
            alt={title}
            loading="lazy"
            decoding="async"
            // A click that starts with a few pixels of drag must stay a click
            draggable={false}
            onError={() => setPosterFailed(true)}
            className="h-full w-full object-cover opacity-60 grayscale"
          />
        ) : (
          <>
            <ColorBars label="" className="opacity-60 grayscale" />
            {/* Above the pills and the button, which take the lower third */}
            <div className="absolute inset-x-0 bottom-1/3 top-0 flex items-center justify-center px-3 text-center">
              <span className="line-clamp-4 font-display text-sm font-semibold text-[#F2F2F0] [text-shadow:0_2px_12px_rgba(0,0,0,.6)]">
                {title}
              </span>
            </div>
          </>
        )}

        <div className="absolute inset-x-2 bottom-2 flex flex-col">
          <div className="flex gap-1">
            {inList && <span className={PILL}>Not in library</span>}
            {isSeries && <span className={PILL}>Series</span>}
          </div>
          {/* In the list the button has no height until it is wanted, rather
              than being taken out: Tab still reaches it. */}
          <div
            className={
              inList
                ? 'h-0 overflow-hidden opacity-0 group-focus-within:mt-2 group-focus-within:h-9 group-focus-within:opacity-100 group-hover:mt-2 group-hover:h-9 group-hover:opacity-100'
                : 'mt-2'
            }
          >
            {button}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-0.5">
        <span title={title} className="line-clamp-2 text-sm font-medium text-text-muted">
          {title}
        </span>
        <span className="truncate text-xs text-text-faint">{metaLine({ year, rating }, '')}</span>
      </div>
    </article>
  );
});
