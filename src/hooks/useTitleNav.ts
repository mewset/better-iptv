import { gridCellId, useGridKeyboardNav, type GridKeyboardNav } from './useGridKeyboardNav';

/**
 * `useGridKeyboardNav` for a `TitleGrid`, which is not virtualised: every
 * cell is there to be measured.
 *
 * Where two grids are on screen the arrows stay within the one that has the
 * focus, Tab leads to the next, and an arrow pressed with the focus on
 * nothing (or down from the search box) goes to the first one there is: the
 * one whose hook is called first.
 */
export function useTitleNav<T extends { id: number }>({
  items,
  grid,
  scrollerRef,
  onActivate,
  listKey,
  name,
}: {
  items: T[];
  grid: { columns: number; windowRows: number };
  scrollerRef: { current: HTMLDivElement | null };
  onActivate: (item: T) => void;
  listKey: string;
  /** As in `useGridKeyboardNav`. */
  name?: string;
}): GridKeyboardNav<T> {
  const cellOf = (item: T) => document.getElementById(gridCellId(item, name));
  return useGridKeyboardNav({
    items,
    columns: grid.columns,
    pageRows: Math.max(grid.windowRows - 1, 1),
    listKey,
    name,
    firstVisibleIndex: () => {
      const top = scrollerRef.current?.getBoundingClientRect().top ?? 0;
      return items.findIndex((i) => (cellOf(i)?.getBoundingClientRect().bottom ?? 0) > top);
    },
    onActivate,
    scrollToIndex: (index) => cellOf(items[index])?.scrollIntoView({ block: 'nearest' }),
  });
}
