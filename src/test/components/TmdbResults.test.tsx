import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TmdbResults } from '../../components/TmdbResults';
import { titleHit } from '../watchLaterFixtures';

const hits = [titleHit(1, 'Shrek 5'), titleHit(2, 'Dune: Part Three')];

function show(props: Partial<React.ComponentProps<typeof TmdbResults>> = {}) {
  const handlers = { onToggle: vi.fn(), onOpen: vi.fn(), onRetry: vi.fn() };
  const view = render(
    <TmdbResults
      status="ok"
      hits={hits}
      columns={7}
      isSaved={() => false}
      {...handlers}
      {...props}
    />
  );
  return { ...handlers, ...view };
}

describe('TmdbResults', () => {
  it('lists the titles, says what they are and where they come from', () => {
    show();
    expect(screen.getByRole('region', { name: 'Not in library' })).toBeInTheDocument();
    expect(screen.getByText('Becomes playable if your provider adds it')).toBeInTheDocument();
    expect(screen.getByText('Results from')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'TMDB' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('saves with the button and opens with the card', () => {
    const { onToggle, onOpen } = show({ isSaved: (hit) => hit.tmdb_id === 2 });
    expect(screen.getByText('Saved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Shrek 5 to Watch later' }));
    expect(onToggle).toHaveBeenCalledWith(hits[0]);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('article')[1]);
    expect(onOpen).toHaveBeenCalledWith(hits[1]);
  });

  it('holds the place of one row while TMDB is asked', () => {
    show({ status: 'loading', hits: [] });
    const section = screen.getByRole('region', { name: 'Not in library' });
    expect(section).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Searching TMDB…')).toBeInTheDocument();
    expect(screen.getAllByTestId('tmdb-placeholder')).toHaveLength(7);
    expect(screen.queryByText('Results from')).toBeNull();
  });

  it('says that TMDB did not answer and offers to ask again', () => {
    const { onRetry } = show({ status: 'error', hits: [] });
    expect(
      screen.getByText('Couldn’t reach TMDB, so only your library is shown.')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it.each(['ok', 'off', 'idle'] as const)('shows nothing without titles (%s)', (status) => {
    expect(show({ status, hits: [] }).container).toBeEmptyDOMElement();
  });
});
