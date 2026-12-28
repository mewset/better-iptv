import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MissingPosterCard } from '../../components/MissingPosterCard';

const POSTER = 'https://image.tmdb.org/t/p/w342/p.jpg';

function renderCard(props: Partial<React.ComponentProps<typeof MissingPosterCard>> = {}) {
  const onToggle = vi.fn();
  const onOpen = vi.fn();
  const view = render(
    <MissingPosterCard
      title="Dune: Part Three"
      year={2026}
      rating={7.4}
      posterUrl={POSTER}
      isSeries={false}
      saved
      mode="list"
      onToggle={onToggle}
      onOpen={onOpen}
      {...props}
    />
  );
  return { ...view, onToggle, onOpen };
}

describe('MissingPosterCard', () => {
  it('is a faded poster in the list, which says that it is missing and can be removed', () => {
    const { container, onToggle, onOpen } = renderCard();
    expect(container.querySelector('img')).toHaveClass('opacity-60', 'grayscale');
    expect(screen.getByText('Not in library')).toBeInTheDocument();
    expect(screen.getByText('Dune: Part Three')).toBeInTheDocument();
    expect(screen.getByText('2026 · ★ 7.4')).toBeInTheDocument();

    const remove = screen.getByRole('button', {
      name: 'Remove Dune: Part Three from Watch later',
    });
    expect(remove).toHaveTextContent('Remove');
    fireEvent.click(remove);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('opens on a click anywhere else', () => {
    const { onOpen } = renderCard();
    fireEvent.click(screen.getByRole('article'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('offers to save in the search, and says when it is saved', () => {
    const { unmount } = renderCard({ mode: 'search', saved: false });
    expect(
      screen.getByRole('button', { name: 'Add Dune: Part Three to Watch later' })
    ).toHaveTextContent('Watch later');
    // The section's heading says it there
    expect(screen.queryByText('Not in library')).toBeNull();
    unmount();

    renderCard({ mode: 'search' });
    expect(
      screen.getByRole('button', { name: 'Remove Dune: Part Three from Watch later' })
    ).toHaveTextContent('Saved');
  });

  it('writes the title on colour bars without a poster, or when it fails to load', () => {
    const { container, unmount } = renderCard({ posterUrl: null });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-bars]')).not.toBeNull();
    // On the bars, and under the frame like every other card
    expect(screen.getAllByText('Dune: Part Three')).toHaveLength(2);
    unmount();

    const failing = renderCard();
    fireEvent.error(failing.container.querySelector('img')!);
    expect(failing.container.querySelector('[data-bars]')).not.toBeNull();
  });

  it('tells a series from a film', () => {
    renderCard({ isSeries: true, year: null, rating: null });
    expect(screen.getByText('Series')).toBeInTheDocument();
  });
});
