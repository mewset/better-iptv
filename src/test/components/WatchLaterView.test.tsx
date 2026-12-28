import { beforeEach, describe, it, expect, vi } from 'vitest';
import { createRef } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { WatchLaterView, type WatchLaterHandle } from '../../components/WatchLaterView';
import type { Channel } from '../../types';
import { savedItem, waitingItem } from '../watchLaterFixtures';

const entry = (id: number, title: string) => ({
  item: savedItem(id, title),
  channel: {
    id: id * 10,
    name: title,
    content_type: 'vod',
    is_favorite: false,
  } as Channel,
  blocked: false,
});

type Props = React.ComponentProps<typeof WatchLaterView>;

function props(extra: Partial<Props> = {}): Props {
  return {
    ready: [entry(1, 'Arrival'), entry(2, 'Heat'), entry(3, 'Whiplash')],
    waiting: [waitingItem(4, 'Dune: Part Three'), waitingItem(5, 'Shrek 5')],
    renderReady: ({ channel }) => <button type="button">{`Remove ${channel.name}`}</button>,
    onOpenReady: vi.fn(),
    onRowsInView: vi.fn(),
    onOpenMissing: vi.fn(),
    onRemove: vi.fn(),
    onSearch: vi.fn(),
    findsMissing: true,
    ...extra,
  };
}

const readyGrid = () => screen.getByRole('grid', { name: 'Ready to watch' });
const waitingGrid = () => screen.getByRole('grid', { name: 'Not in library' });

describe('WatchLaterView', () => {
  beforeEach(() => {
    // jsdom does no layout
    globalThis.Element.prototype.scrollIntoView = vi.fn();
  });

  it('has a heading and a grid for each part', () => {
    render(<WatchLaterView {...props()} />);
    expect(screen.getByRole('heading', { name: 'Ready to watch' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Not in library' })).toBeInTheDocument();
    expect(screen.getByText('Becomes playable if your provider adds it')).toBeInTheDocument();
    expect(within(readyGrid()).getAllByRole('gridcell')).toHaveLength(3);
    expect(within(waitingGrid()).getAllByRole('gridcell')).toHaveLength(2);
  });

  it('loads no picture from TMDB while it is off, also of a list read before', () => {
    const poster_url = 'https://image.tmdb.org/t/p/w342/p.jpg';
    const waiting = [waitingItem(4, 'Shrek 5', { poster_url })];
    const { container, rerender } = render(<WatchLaterView {...props({ waiting })} />);
    expect(container.querySelector(`img[src="${poster_url}"]`)).not.toBeNull();
    rerender(<WatchLaterView {...props({ waiting, findsMissing: false })} />);
    expect(container.querySelector('img[src*="image.tmdb.org"]')).toBeNull();
    expect(within(waitingGrid()).getAllByRole('gridcell')).toHaveLength(1);
  });

  it('leaves out a part without titles', () => {
    render(<WatchLaterView {...props({ waiting: [] })} />);
    expect(screen.queryByRole('heading', { name: 'Not in library' })).toBeNull();
  });

  it('says what to do when nothing is saved', () => {
    const onSearch = vi.fn();
    const { rerender } = render(
      <WatchLaterView {...props({ ready: [], waiting: [], onSearch })} />
    );
    expect(screen.getByText('Nothing saved yet')).toBeInTheDocument();
    expect(screen.getByText(/even if your provider doesn’t have it yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Search for a title' }));
    expect(onSearch).toHaveBeenCalledTimes(1);

    // Without TMDB a search only finds what the library has
    rerender(<WatchLaterView {...props({ ready: [], waiting: [], findsMissing: false })} />);
    expect(screen.queryByText(/even if your provider/)).toBeNull();
  });

  it('opens the active title of either grid on Enter', () => {
    const p = props();
    render(<WatchLaterView {...p} />);
    fireEvent.focus(readyGrid());
    fireEvent.keyDown(readyGrid(), { key: 'ArrowRight' });
    fireEvent.keyDown(readyGrid(), { key: 'Enter' });
    expect(p.onOpenReady).toHaveBeenCalledWith(p.ready[1]);

    fireEvent.focus(waitingGrid());
    fireEvent.keyDown(waitingGrid(), { key: 'Enter' });
    expect(p.onOpenMissing).toHaveBeenCalledWith(p.waiting[0]);
  });

  it('removes a missing title from its card', () => {
    const p = props();
    render(<WatchLaterView {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Shrek 5 from Watch later' }));
    expect(p.onRemove).toHaveBeenCalledWith(p.waiting[1]);
    expect(p.onOpenMissing).not.toHaveBeenCalled();
  });

  it('keeps the focus in the grid when the card that had it is removed', () => {
    const p = props();
    const { rerender } = render(<WatchLaterView {...p} />);
    act(() => screen.getByRole('button', { name: 'Remove Heat' }).focus());

    rerender(<WatchLaterView {...p} ready={[p.ready[0], p.ready[2]]} />);
    expect(readyGrid()).toHaveFocus();
    // The card that took its place
    expect(readyGrid()).toHaveAttribute('aria-activedescendant', 'grid-cell-3');
  });

  it('moves on to what is left when a grid empties under the focus', () => {
    const p = props({ ready: [entry(1, 'Arrival')] });
    const { rerender } = render(<WatchLaterView {...p} />);
    act(() => screen.getByRole('button', { name: 'Remove Arrival' }).focus());
    rerender(<WatchLaterView {...p} ready={[]} />);
    expect(waitingGrid()).toHaveFocus();

    rerender(<WatchLaterView {...p} ready={[]} waiting={[]} />);
    expect(screen.getByRole('button', { name: 'Search for a title' })).toHaveFocus();
  });

  it('takes no focus that has gone elsewhere', () => {
    const p = props();
    const list = (ready: Props['ready']) => (
      <>
        <input aria-label="Elsewhere" />
        <WatchLaterView {...p} ready={ready} />
      </>
    );
    const { rerender } = render(list(p.ready));
    act(() => screen.getByRole('button', { name: 'Remove Heat' }).focus());
    act(() => screen.getByLabelText('Elsewhere').focus());
    rerender(list([p.ready[0], p.ready[2]]));
    expect(screen.getByLabelText('Elsewhere')).toHaveFocus();
  });

  it('comes back to the title that was opened', () => {
    const handleRef = createRef<WatchLaterHandle>();
    render(<WatchLaterView {...props({ handleRef })} />);
    act(() => handleRef.current!.focus(true, 5));
    expect(waitingGrid()).toHaveFocus();
    expect(waitingGrid()).toHaveAttribute('aria-activedescendant', 'grid-cell-5');
    // Gone meanwhile
    act(() => handleRef.current!.focus(true, 99));
    expect(readyGrid()).toHaveFocus();
  });
});
