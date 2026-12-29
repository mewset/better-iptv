import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PosterCard } from '../../components/PosterCard';
import type { Channel } from '../../types';

const movie: Channel = {
  id: 9,
  name: 'Past Lives',
  group_name: 'Drama',
  logo: 'http://img/poster.jpg',
  content_type: 'vod',
  is_favorite: false,
};

describe('PosterCard', () => {
  it('opens on a click on the frame and on the Play button', () => {
    const onOpen = vi.fn();
    render(<PosterCard channel={movie} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play Past Lives' }));
    expect(onOpen).toHaveBeenCalledWith(movie);
  });
  it('labels a series card as a series; its button plays it', () => {
    const onPlay = vi.fn();
    const series = { ...movie, content_type: 'series' as const };
    render(<PosterCard channel={series} onOpen={vi.fn()} onPlay={onPlay} />);
    expect(screen.getByText('Series')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play Past Lives' }));
    expect(onPlay).toHaveBeenCalledWith(series);
  });
  it("wears a 4K badge when the provider marks the title 4K, beside a series' tag", () => {
    const { rerender } = render(<PosterCard channel={movie} onOpen={vi.fn()} />);
    expect(screen.queryByText('4K')).toBeNull();
    rerender(<PosterCard channel={{ ...movie, name: 'Dune [UHD]' }} onOpen={vi.fn()} />);
    expect(screen.getByText('4K')).toBeInTheDocument();
    rerender(
      <PosterCard
        channel={{ ...movie, content_type: 'series', group_name: '4K Series' }}
        onOpen={vi.fn()}
      />
    );
    expect(screen.getByText('4K')).toBeInTheDocument();
    expect(screen.getByText('Series')).toBeInTheDocument();
  });
  it('shows no badge on a blocked card', () => {
    render(
      <PosterCard
        channel={{ ...movie, name: 'Dune 4K' }}
        onOpen={vi.fn()}
        isBlocked
        parentalVisibility="blur"
      />
    );
    expect(screen.queryByText('4K')).toBeNull();
  });
  it('does not render the artwork in lock mode and asks for the PIN', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <PosterCard channel={movie} onOpen={onOpen} isBlocked parentalVisibility="lock" />
    );
    expect(container.querySelector('img')).toBeNull();
    // It does not name the title to a screen reader either
    expect(container.innerHTML).not.toContain('Past Lives');
    fireEvent.click(screen.getByRole('button', { name: 'Enter PIN to watch' }));
    expect(onOpen).toHaveBeenCalledWith(movie);
  });
  it('blurs the artwork in blur mode', () => {
    const { container } = render(
      <PosterCard channel={movie} onOpen={vi.fn()} isBlocked parentalVisibility="blur" />
    );
    expect(container.querySelector('img')?.className).toMatch(/blur/);
    expect(container.innerHTML).not.toContain('Past Lives');
  });
  it('does not name a blurred title without artwork', () => {
    const { container } = render(
      <PosterCard
        channel={{ ...movie, logo: undefined }}
        onOpen={vi.fn()}
        isBlocked
        parentalVisibility="blur"
      />
    );
    expect(container.querySelector('[data-bars]')).not.toBeNull();
    expect(container.innerHTML).not.toContain('Past Lives');
  });
});

const tmdb = {
  channel_id: 9,
  tmdb_id: 11324,
  title: 'Past Lives',
  year: 2023,
  rating: 7.9,
  poster_url: 'https://image.tmdb.org/t/p/w342/p.jpg',
  backdrop_url: null,
  genres: ['Drama'],
};

describe('PosterCard with TMDB data', () => {
  it('prefers the TMDB poster and shows year and rating instead of the group', () => {
    const { container } = render(<PosterCard channel={movie} onOpen={vi.fn()} tmdb={tmdb} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(tmdb.poster_url);
    expect(screen.getByText('2023 · ★ 7.9')).toBeInTheDocument();
    expect(screen.queryByText('Drama')).not.toBeInTheDocument();
  });
  it('falls back to the provider logo when the TMDB poster fails to load', () => {
    const { container } = render(<PosterCard channel={movie} onOpen={vi.fn()} tmdb={tmdb} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(movie.logo);
  });
  it('shows a new TMDB poster after a re-match even though the old one failed', () => {
    const { container, rerender } = render(
      <PosterCard channel={movie} onOpen={vi.fn()} tmdb={tmdb} />
    );
    fireEvent.error(container.querySelector('img')!);
    const rematched = { ...tmdb, poster_url: 'https://image.tmdb.org/t/p/w342/new.jpg' };
    rerender(<PosterCard channel={movie} onOpen={vi.fn()} tmdb={rematched} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(rematched.poster_url);
  });
  it('keeps the group line without TMDB data', () => {
    render(<PosterCard channel={movie} onOpen={vi.fn()} />);
    expect(screen.getByText('Drama')).toBeInTheDocument();
  });
  it('draws the hover overlay dark with light text in both themes', () => {
    // It sits on the artwork, not on the page: from the page colour the
    // light theme put dark text on a pale haze over a dark poster
    render(<PosterCard channel={movie} onOpen={vi.fn()} />);
    const title = screen.getByText(movie.name, { selector: 'span' });
    expect(title).toHaveClass('text-[#F2F2F0]');
    expect(title.parentElement).toHaveClass('from-[#0F1013]/95', 'via-[#0F1013]/40');
    expect(title.parentElement?.className).not.toMatch(/\bfrom-bg\b|\btext-text\b/);
  });

  it('plays a movie from the overlay button when onPlay is given, and opens otherwise', () => {
    const onOpen = vi.fn();
    const onPlay = vi.fn();
    render(<PosterCard channel={movie} onOpen={onOpen} onPlay={onPlay} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play Past Lives' }));
    expect(onPlay).toHaveBeenCalledWith(movie);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('article'));
    expect(onOpen).toHaveBeenCalledWith(movie);
  });
});

describe('PosterCard and Watch later', () => {
  it('saves and removes with the bookmark, without opening the title', () => {
    const onOpen = vi.fn();
    const onToggleWatchLater = vi.fn();
    const { rerender } = render(
      <PosterCard channel={movie} onOpen={onOpen} onToggleWatchLater={onToggleWatchLater} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add Past Lives to Watch later' }));
    expect(onToggleWatchLater).toHaveBeenCalledWith(movie);

    rerender(
      <PosterCard
        channel={movie}
        onOpen={onOpen}
        onToggleWatchLater={onToggleWatchLater}
        savedForLater
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove Past Lives from Watch later' }));
    expect(onToggleWatchLater).toHaveBeenCalledTimes(2);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('has a star or a bookmark only when it can be toggled', () => {
    render(<PosterCard channel={movie} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /favorites/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Watch later/ })).toBeNull();
  });

  it('writes a given title under the poster instead of over it', () => {
    const { container } = render(
      <PosterCard channel={movie} onOpen={vi.fn()} title="Past Lives (2023)" />
    );
    expect(screen.getAllByText('Past Lives (2023)')).toHaveLength(1);
    expect(screen.getByText('Past Lives (2023)')).toHaveClass('line-clamp-2');
    // The frame itself no longer names it
    expect(container.querySelector('article > div')).not.toHaveTextContent('Past Lives');
  });

  it('marks a new title, and a saved one where it is asked to', () => {
    render(<PosterCard channel={movie} onOpen={vi.fn()} isNew savedMark />);
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByTitle('In Watch later')).toBeInTheDocument();
  });

  it('gives nothing of it away on a blocked card', () => {
    render(
      <PosterCard
        channel={movie}
        onOpen={vi.fn()}
        onToggleWatchLater={vi.fn()}
        title="Past Lives"
        isNew
        savedMark
        isBlocked
        parentalVisibility="lock"
      />
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText('Past Lives')).toBeNull();
    expect(screen.queryByText('New')).toBeNull();
    expect(screen.queryByTitle('In Watch later')).toBeNull();
  });
});
