import type { ReactNode } from 'react';
import type { GridKeyboardNav } from '../hooks/useGridKeyboardNav';
import { getGridClasses } from '../hooks/useResponsiveGrid';

/**
 * A poster grid with the app's keyboard navigation (`useTitleNav`) for lists
 * short enough not to be virtualised.
 */
export function TitleGrid<T extends { id: number }>({
  labelId,
  items,
  columns,
  nav,
  renderCard,
}: {
  labelId: string;
  items: T[];
  columns: number;
  nav: GridKeyboardNav<T>;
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
