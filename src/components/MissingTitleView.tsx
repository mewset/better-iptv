import { useEffect, useRef, useState } from 'react';
import { Bookmark, RefreshCw } from 'lucide-react';
import { getTmdbTitle, type TmdbDetails } from '../lib/tauri';
import { detailMetaLine } from '../lib/tmdb';
import { logger } from '../lib/logger';
import { usePlayerStore } from '../stores/player-store';
import { DetailHero, TrailerButton } from './DetailHero';

interface MissingTitleViewProps {
  title: {
    tmdb_id: number;
    content_type: 'vod' | 'series';
    title: string;
    year: number | null;
    poster_url: string | null;
  };
  /** Whether it is on the Watch later list. */
  saved: boolean;
  onToggle: () => void;
  onBack: () => void;
}

/**
 * The page of a title the library does not have: what its card knew at once,
 * and TMDB's details on top when they arrive. Nothing here plays.
 */
export function MissingTitleView({ title, saved, onToggle, onBack }: MissingTitleViewProps) {
  const { tmdb_id, content_type } = title;
  const [details, setDetails] = useState<TmdbDetails | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    getTmdbTitle(content_type, tmdb_id)
      .then((d) => {
        if (cancelled) return;
        setDetails(d);
        setStatus('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        logger.debug('TMDB title details failed:', err);
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [content_type, tmdb_id, attempt]);

  // As in DetailView: the page takes the focus from the grid it covers
  const viewRef = useRef<HTMLDivElement>(null);
  const takeFocus = () => viewRef.current?.focus({ preventScroll: true });
  useEffect(takeFocus, []);

  const name = details?.title || title.title;
  // What was given, or answered, before TMDB was turned off can still hold pictures
  const tmdbOff = usePlayerStore((s) => s.tmdbStatus?.enabled === false);

  return (
    <div
      ref={viewRef}
      tabIndex={-1}
      className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-bg pb-32 outline-none"
    >
      <DetailHero
        backdrop={(!tmdbOff && details?.backdrop_url) || null}
        poster={(!tmdbOff && (details?.poster_url || title.poster_url)) || null}
        label={title.title}
        eyebrow={`${content_type === 'series' ? 'SERIES' : 'MOVIE'} · NOT IN LIBRARY`}
        muted
        title={name}
        meta={detailMetaLine(details, title.year ? String(title.year) : undefined)}
        onBack={onBack}
      >
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            aria-pressed={saved}
            title={saved ? 'Remove from Watch later' : undefined}
            onClick={onToggle}
            className={`flex h-11 items-center gap-2 rounded-xl px-5 font-bold focus-visible:ring-2 focus-visible:ring-accent ${
              saved
                ? 'border border-border-strong text-text hover:bg-surface-hover'
                : 'bg-accent text-on-accent'
            }`}
          >
            <Bookmark
              className={`h-4 w-4 ${saved ? 'fill-current text-accent-text' : ''}`}
              aria-hidden="true"
            />
            {saved ? 'Saved' : 'Watch later'}
          </button>
          {details?.trailer_url && <TrailerButton url={details.trailer_url} />}
          {status === 'error' && (
            <button
              type="button"
              onClick={() => {
                // The button goes while TMDB is asked
                takeFocus();
                setAttempt((n) => n + 1);
              }}
              className="flex h-11 items-center gap-2 rounded-xl px-3 text-sm text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Try again
            </button>
          )}
        </div>
      </DetailHero>

      <p className="mx-10 mt-8 text-sm text-text">Becomes playable if your provider adds it</p>
      {status === 'loading' ? (
        <div
          className="mx-10 mt-6 h-16 max-w-[720px] shrink-0 animate-pulse rounded-lg bg-surface-2"
          aria-label="Loading details"
        />
      ) : (
        details?.overview && (
          <p className="mx-10 mt-6 max-w-[720px] text-pretty leading-relaxed text-text-muted">
            {details.overview}
          </p>
        )
      )}
    </div>
  );
}
