import { vi } from 'vitest';

const CARD = 300;
/** How much of a list is in view, to begin with. */
export const VIEW = 600;
let view = VIEW;

/** Makes the window shorter or taller. */
export const showOnly = (height: number) => {
  view = height;
};

/**
 * jsdom has no layout: this gives the cards of the grids one, each on a line
 * of its own in document order, in a list that scrolls and shows `VIEW` of
 * it. Undone by `vi.restoreAllMocks()`.
 */
export function layOutCards() {
  view = VIEW;
  const scrollerOf = (el: globalThis.Element) =>
    el.closest<globalThis.HTMLElement>('[role="region"].overflow-y-auto');
  vi.spyOn(globalThis.Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: globalThis.Element
  ) {
    if (scrollerOf(this) === this) return new globalThis.DOMRect(0, 0, 200, view);
    const scroller = this.getAttribute('role') === 'gridcell' ? scrollerOf(this) : null;
    if (!scroller) return new globalThis.DOMRect(0, 0, 0, 0);
    const at = [...scroller.querySelectorAll('[role="gridcell"]')].indexOf(this);
    return new globalThis.DOMRect(0, at * CARD - scroller.scrollTop, 200, CARD);
  });
  // What `block: 'nearest'` does
  globalThis.Element.prototype.scrollIntoView = vi.fn(function (this: globalThis.Element) {
    const scroller = scrollerOf(this);
    if (!scroller) return;
    const { top, bottom } = this.getBoundingClientRect();
    if (top < 0) scroller.scrollTop += top;
    else if (bottom > view) scroller.scrollTop += bottom - view;
  });
}

/** Whether a card is wholly in the part of its list that shows. */
export function inView(card: globalThis.Element): boolean {
  const { top, bottom } = card.getBoundingClientRect();
  return top >= 0 && bottom <= view;
}
