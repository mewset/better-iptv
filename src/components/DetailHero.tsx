import { useState, type ReactNode } from 'react';
import { ChevronLeft, Clapperboard } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { logger } from '../lib/logger';
import { ColorBars } from './ColorBars';

interface DetailHeroProps {
  backdrop: string | null;
  poster: string | null;
  /** Names the colour bars that stand in for missing art. */
  label: string;
  eyebrow: string;
  /** An eyebrow without the accent, for a title that cannot be played. */
  muted?: boolean;
  title: string;
  meta: string;
  onBack: () => void;
  /** What follows the meta line: progress and buttons. */
  children: ReactNode;
}

/** The top of a title's page: backdrop, Back, poster and name. */
export function DetailHero({
  backdrop,
  poster,
  label,
  eyebrow,
  muted = false,
  title,
  meta,
  onBack,
  children,
}: DetailHeroProps) {
  // The URLs that failed to load, not flags: a changed URL gets a fresh try
  // without an effect. A failed backdrop falls back to the blurred poster; a
  // failed poster shows the ColorBars placeholder in the band and the frame.
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const backdropOk = backdrop !== null && backdrop !== failedBackdrop;
  const posterOk = poster !== null && poster !== failedPoster;

  return (
    <>
      {/* Backdrop band */}
      <div className="relative h-[280px] shrink-0 overflow-hidden bg-surface-2">
        {backdropOk ? (
          <img
            src={backdrop}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => setFailedBackdrop(backdrop)}
            className="h-full w-full object-cover"
          />
        ) : posterOk ? (
          <img
            src={poster}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => setFailedPoster(poster)}
            className="h-full w-full scale-110 object-cover opacity-30 blur-2xl"
          />
        ) : (
          <ColorBars label={label} />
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
            <ColorBars label={label} />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-end gap-3 pb-2">
          <span
            className={`text-xs font-bold tracking-[0.12em] ${muted ? 'text-text-muted' : 'text-accent-text'}`}
          >
            {eyebrow}
          </span>
          <h1 className="font-display text-[40px] font-bold leading-none text-text">{title}</h1>
          {meta && <p className="text-[13px] text-text-muted">{meta}</p>}
          {children}
        </div>
      </div>
    </>
  );
}

export function TrailerButton({ url }: { url: string }) {
  return (
    <button
      type="button"
      onClick={() => openUrl(url).catch((err) => logger.warn('Failed to open trailer:', err))}
      className="flex h-11 items-center gap-2 rounded-xl border border-border-strong px-4 font-semibold text-text hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Clapperboard className="h-4 w-4" aria-hidden="true" />
      Trailer
    </button>
  );
}
