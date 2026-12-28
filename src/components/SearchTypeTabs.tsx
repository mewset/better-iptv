import { memo } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils';

export type SearchType = 'vod' | 'series' | 'live';

/** Tab order and labels. */
export const SEARCH_TYPES: ReadonlyArray<{ type: SearchType; label: string }> = [
  { type: 'vod', label: 'Movies' },
  { type: 'series', label: 'Series' },
  { type: 'live', label: 'Live TV' },
];

interface SearchTypeTabsProps {
  counts: Record<SearchType, number>;
  active: SearchType;
  onSelect: (type: SearchType) => void;
  /** Types to show although the library has nothing: TMDB knows titles there. */
  alsoShow?: ReadonlySet<SearchType>;
  /** How many titles outside the library follow below the results of the active tab. */
  more?: number;
  onShowMore?: () => void;
}

/**
 * While searching, the results are split by type so each gets its own card:
 * posters for Movies and Series, channel cards for Live TV. Types without a
 * result are left out. Those only TMDB has titles for come last and without a
 * number, so that a late answer moves no tab. No animation.
 */
export const SearchTypeTabs = memo(function SearchTypeTabs({
  counts,
  active,
  onSelect,
  alsoShow,
  more = 0,
  onShowMore,
}: SearchTypeTabsProps) {
  const inLibrary = SEARCH_TYPES.filter(({ type }) => counts[type] > 0);
  const elsewhere = SEARCH_TYPES.filter(({ type }) => counts[type] === 0 && alsoShow?.has(type));
  const shown = [...inLibrary, ...elsewhere];
  if (shown.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Result types"
      className="flex h-[54px] items-stretch gap-[26px] border-b border-border"
    >
      {shown.map(({ type, label }) => {
        const on = type === active;
        return (
          <button
            key={type}
            type="button"
            aria-pressed={on}
            onClick={() => onSelect(type)}
            className={cn(
              'flex shrink-0 items-center gap-2 whitespace-nowrap border-y-2 border-t-transparent text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              on
                ? 'border-b-accent font-semibold text-text'
                : 'border-b-transparent font-medium text-text-muted hover:text-text'
            )}
          >
            {label}
            {counts[type] > 0 && (
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-xs font-semibold',
                  on ? 'bg-accent text-on-accent' : 'bg-text/10 text-text-muted'
                )}
              >
                {counts[type].toLocaleString()}
              </span>
            )}
          </button>
        );
      })}
      {more > 0 && (
        <button
          type="button"
          onClick={onShowMore}
          className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-medium text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          {more} more not in library
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
});
