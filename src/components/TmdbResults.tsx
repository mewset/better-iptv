import { memo, type ReactNode } from 'react';
import { getGridClasses } from '../hooks/useResponsiveGrid';
import type { GridKeyboardNav } from '../hooks/useGridKeyboardNav';
import type { TmdbSearchStatus } from '../hooks/useTmdbTitleSearch';
import type { TitleHit } from '../lib/tauri';
import tmdbLogo from '../assets/tmdb/tmdb-blue-short.svg';
import { MissingPosterCard } from './MissingPosterCard';
import { TitleGrid } from './TitleGrid';

/** A hit as an item of the keyboard grid. */
export const hitItem = (hit: TitleHit) => ({ id: hit.tmdb_id, hit });

interface TmdbResultsProps {
  status: TmdbSearchStatus;
  /** The titles the library does not have, of the type on screen. */
  hits: TitleHit[];
  columns: number;
  /** The keyboard in `hits`, as `hitItem`s: MainScreen's, which has another grid above. */
  nav: GridKeyboardNav<ReturnType<typeof hitItem>>;
  isSaved: (hit: TitleHit) => boolean;
  onToggle: (hit: TitleHit) => void;
  onOpen: (hit: TitleHit) => void;
  onRetry: () => void;
}

/** One hit. Memoised, so its handlers are the same until the title changes. */
const HitCard = memo(function HitCard({
  hit,
  saved,
  onToggle,
  onOpen,
}: {
  hit: TitleHit;
  saved: boolean;
  onToggle: (hit: TitleHit) => void;
  onOpen: (hit: TitleHit) => void;
}) {
  return (
    <MissingPosterCard
      title={hit.title}
      year={hit.year}
      rating={hit.rating}
      posterUrl={hit.poster_url}
      isSeries={hit.content_type === 'series'}
      saved={saved}
      mode="search"
      onToggle={() => onToggle(hit)}
      onOpen={() => onOpen(hit)}
    />
  );
});

function Section({
  note,
  busy,
  aside,
  children,
}: {
  note: string;
  busy?: boolean;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby="tmdb-results" aria-busy={busy}>
      <div className="mb-4 flex items-baseline gap-3">
        <h2 id="tmdb-results" className="shrink-0 font-display text-xl font-semibold text-text">
          Not in library
        </h2>
        <span className="min-w-0 flex-1 text-[13px] text-text-muted">{note}</span>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * What TMDB adds below the library's search results: the titles the library
 * does not have, or that TMDB is being asked or did not answer. At most ten
 * cards, so they are not virtualised.
 */
export function TmdbResults({
  status,
  hits,
  columns,
  nav,
  isSaved,
  onToggle,
  onOpen,
  onRetry,
}: TmdbResultsProps) {
  if (status === 'loading') {
    return (
      <Section note="Searching TMDB…" busy>
        <div className={`grid ${getGridClasses(columns)} gap-4`} aria-hidden="true">
          {Array.from({ length: columns }, (_, i) => (
            <div
              key={i}
              data-testid="tmdb-placeholder"
              className="aspect-[2/3] rounded-xl bg-surface-2"
            />
          ))}
        </div>
      </Section>
    );
  }

  if (status === 'error') {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm text-text-muted">
        <p role="status">Couldn’t reach TMDB, so only your library is shown.</p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg border border-border-strong px-3 py-1.5 text-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Try again
        </button>
      </div>
    );
  }

  if (hits.length === 0) return null;
  return (
    <Section
      note="Becomes playable if your provider adds it"
      aside={
        <span className="flex shrink-0 items-center gap-2 text-xs text-text-faint">
          Results from <img src={tmdbLogo} alt="TMDB" className="h-3 w-auto" />
        </span>
      }
    >
      <TitleGrid
        labelId="tmdb-results"
        items={hits.map(hitItem)}
        columns={columns}
        nav={nav}
        renderCard={(index) => (
          <HitCard
            hit={hits[index]}
            saved={isSaved(hits[index])}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        )}
      />
    </Section>
  );
}
