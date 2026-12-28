import {
  memo,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type Ref,
} from 'react';
import { Bookmark, Search } from 'lucide-react';
import { gridCellId, useGridKeyboardNav, type GridKeyboardNav } from '../hooks/useGridKeyboardNav';
import { getGridClasses, useResponsiveGrid } from '../hooks/useResponsiveGrid';
import type { WatchLaterItem } from '../lib/tauri';
import type { ReadyTitle } from '../lib/watchLater';
import type { Channel } from '../types';
import { MissingPosterCard } from './MissingPosterCard';

/** What MainScreen asks of the view when a page that covered it closes. */
export interface WatchLaterHandle {
  /**
   * Gives the list the focus back, on the saved title with this id while it
   * is still there. `showRing` as in `useGridKeyboardNav`.
   */
  focus: (showRing: boolean, titleId: number | null) => void;
}

interface WatchLaterViewProps {
  ready: ReadyTitle[];
  waiting: WatchLaterItem[];
  /** Draws the poster of a title the library has. */
  renderReady: (title: ReadyTitle) => ReactNode;
  onOpenReady: (channel: Channel) => void;
  onOpenMissing: (item: WatchLaterItem) => void;
  onRemove: (item: WatchLaterItem) => void;
  /** The empty list's button. */
  onSearch: () => void;
  /** Whether a search also finds titles the library does not have (TMDB is on). */
  findsMissing: boolean;
  handleRef?: Ref<WatchLaterHandle>;
  /** Where the list is scrolled to, kept by MainScreen as for Home. */
  scrollTopRef?: { current: number };
}

type Part = 'ready' | 'waiting';

const cellOf = (item: WatchLaterItem) => document.getElementById(gridCellId(item));

/** `useGridKeyboardNav` for a grid that is not virtualised: every cell is there to be measured. */
function useTitleNav(
  items: WatchLaterItem[],
  { columns, windowRows }: { columns: number; windowRows: number },
  scrollerRef: { current: HTMLDivElement | null },
  onActivate: (item: WatchLaterItem) => void
) {
  return useGridKeyboardNav({
    items,
    columns,
    pageRows: Math.max(windowRows - 1, 1),
    listKey: 'later',
    firstVisibleIndex: () => {
      const top = scrollerRef.current?.getBoundingClientRect().top ?? 0;
      return items.findIndex((i) => (cellOf(i)?.getBoundingClientRect().bottom ?? 0) > top);
    },
    onActivate,
    scrollToIndex: (index) => cellOf(items[index])?.scrollIntoView({ block: 'nearest' }),
  });
}

/** One waiting title. Memoised, so its handlers are the same until the title changes. */
const WaitingCard = memo(function WaitingCard({
  item,
  onOpen,
  onRemove,
}: {
  item: WatchLaterItem;
  onOpen: (item: WatchLaterItem) => void;
  onRemove: (item: WatchLaterItem) => void;
}) {
  return (
    <MissingPosterCard
      title={item.title}
      year={item.year}
      posterUrl={item.poster_url}
      isSeries={item.content_type === 'series'}
      saved
      mode="list"
      onToggle={() => onRemove(item)}
      onOpen={() => onOpen(item)}
    />
  );
});

function TitleGrid({
  labelId,
  items,
  columns,
  nav,
  renderCard,
}: {
  labelId: string;
  items: WatchLaterItem[];
  columns: number;
  nav: GridKeyboardNav<WatchLaterItem>;
  renderCard: (index: number) => ReactNode;
}) {
  const rows = Array.from({ length: Math.ceil(items.length / columns) }, (_, row) => row * columns);
  return (
    <div
      role="grid"
      aria-labelledby={labelId}
      aria-rowcount={rows.length}
      aria-colcount={columns}
      {...nav.gridProps}
      className="flex flex-col gap-5 outline-none"
    >
      {rows.map((start, row) => (
        <div
          key={start}
          role="row"
          aria-rowindex={row + 1}
          className={`grid ${getGridClasses(columns)} gap-4`}
        >
          {items.slice(start, start + columns).map((item, column) => {
            const index = start + column;
            const isActive = nav.activeIndex === index;
            return (
              <div
                key={item.id}
                id={nav.cellId(item)}
                role="gridcell"
                aria-selected={isActive}
                data-grid-index={index}
                className={`min-w-0 rounded-xl ${
                  isActive && nav.ringVisible
                    ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg'
                    : ''
                }`}
              >
                {renderCard(index)}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const HEADING = 'font-display text-xl font-semibold text-text';

/**
 * The Watch later page: the saved titles the library has, then those it does
 * not have. Parental controls and which version opens are MainScreen's; it
 * shows this view only once the list and the library are read.
 */
export function WatchLaterView({
  ready,
  waiting,
  renderReady,
  onOpenReady,
  onOpenMissing,
  onRemove,
  onSearch,
  findsMissing,
  handleRef,
  scrollTopRef,
}: WatchLaterViewProps) {
  const grid = useResponsiveGrid('poster');
  const scrollerRef = useRef<HTMLDivElement>(null);
  const searchButtonRef = useRef<globalThis.HTMLButtonElement>(null);
  const readyItems = useMemo(() => ready.map((title) => title.item), [ready]);
  const parts = {
    ready: {
      items: readyItems,
      nav: useTitleNav(readyItems, grid, scrollerRef, (item) => {
        const title = ready.find((t) => t.item === item);
        if (title) onOpenReady(title.channel);
      }),
    },
    waiting: { items: waiting, nav: useTitleNav(waiting, grid, scrollerRef, onOpenMissing) },
  };

  /** Focuses a part's card at `index`, or whatever is left of the page when the part is gone. */
  const focusPart = (part: Part, showRing: boolean, index?: number) => {
    if (parts[part].items.length > 0) {
      parts[part].nav.focus(showRing, index);
      return;
    }
    const other = parts[part === 'ready' ? 'waiting' : 'ready'];
    if (other.items.length > 0) other.nav.focus(showRing);
    else searchButtonRef.current?.focus({ preventScroll: true });
  };

  useImperativeHandle(handleRef, () => ({
    focus: (showRing, titleId) => {
      for (const part of ['ready', 'waiting'] as const) {
        const index = parts[part].items.findIndex((i) => i.id === titleId);
        if (index !== -1) return focusPart(part, showRing, index);
      }
      focusPart('ready', showRing);
    },
  }));

  // Before paint, so coming back never shows the top first.
  useLayoutEffect(() => {
    if (scrollerRef.current && scrollTopRef) scrollerRef.current.scrollTop = scrollTopRef.current;
    // Mount only: afterwards the view itself is the source of the position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A title that leaves the list takes its card along, and the focus with it
  // if a button on the card had it. The browser would leave it on nothing:
  // the card that took its place gets it instead.
  const heldFocus = useRef<{
    element: globalThis.HTMLElement;
    part: Part;
    index: number | undefined;
    byKeyboard: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const held = heldFocus.current;
    if (!held || held.element.isConnected) return;
    heldFocus.current = null;
    focusPart(held.part, held.byKeyboard, held.index);
  });

  if (ready.length === 0 && waiting.length === 0) {
    return (
      <div
        role="region"
        aria-label="Watch later"
        className="flex flex-1 flex-col items-center gap-3 overflow-y-auto px-10 py-24 text-center text-text-muted"
      >
        <Bookmark className="h-6 w-6 shrink-0" aria-hidden="true" />
        <p className="text-base font-medium text-text">Nothing saved yet</p>
        <p className="max-w-md text-sm">
          Heard about something good? Search for it and press Watch later
          {findsMissing ? ', even if your provider doesn’t have it yet' : ''}.
        </p>
        <button
          ref={searchButtonRef}
          type="button"
          onClick={onSearch}
          className="mt-2 flex h-10 shrink-0 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
        >
          <Search className="h-4 w-4" aria-hidden="true" />
          Search for a title
        </button>
      </div>
    );
  }

  return (
    <div
      ref={scrollerRef}
      role="region"
      aria-label="Watch later"
      onScroll={(e) => {
        if (scrollTopRef) scrollTopRef.current = e.currentTarget.scrollTop;
      }}
      onFocus={(e) => {
        const cell = e.target.closest<globalThis.HTMLElement>('[data-grid-index]');
        heldFocus.current = {
          element: e.target,
          part: parts.ready.nav.gridProps.ref.current?.contains(e.target) ? 'ready' : 'waiting',
          index: cell ? Number(cell.dataset.gridIndex) : undefined,
          byKeyboard: e.target.matches(':focus-visible'),
        };
      }}
      onBlur={() => {
        heldFocus.current = null;
      }}
      // The scroll padding keeps a card the arrows bring into view clear of
      // the dock, and the heading in view with the first row
      className="flex flex-1 scroll-pb-32 scroll-pt-16 flex-col gap-9 overflow-y-auto px-10 pb-32 pt-6"
    >
      {ready.length > 0 && (
        <section aria-labelledby="later-ready">
          <h2 id="later-ready" className={`mb-4 ${HEADING}`}>
            Ready to watch
          </h2>
          <TitleGrid
            labelId="later-ready"
            items={readyItems}
            columns={grid.columns}
            nav={parts.ready.nav}
            renderCard={(index) => renderReady(ready[index])}
          />
        </section>
      )}
      {waiting.length > 0 && (
        <section aria-labelledby="later-waiting">
          <div className="mb-4 flex items-baseline gap-3">
            <h2 id="later-waiting" className={HEADING}>
              Not in library
            </h2>
            <span className="text-[13px] text-text-muted">
              Becomes playable if your provider adds it
            </span>
          </div>
          <TitleGrid
            labelId="later-waiting"
            items={waiting}
            columns={grid.columns}
            nav={parts.waiting.nav}
            renderCard={(index) => (
              <WaitingCard item={waiting[index]} onOpen={onOpenMissing} onRemove={onRemove} />
            )}
          />
        </section>
      )}
    </div>
  );
}
