import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MissingTitleView } from '../../components/MissingTitleView';
import type { TmdbDetails, TmdbStatus } from '../../lib/tauri';
import { usePlayerStore } from '../../stores/player-store';
import { renderSettled, settle } from '../renderSettled';

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock('../../lib/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tauri')>()),
  getTmdbTitle: vi.fn(),
}));
import { getTmdbTitle } from '../../lib/tauri';
import { openUrl } from '@tauri-apps/plugin-opener';

const film = {
  tmdb_id: 500,
  content_type: 'vod' as const,
  title: 'Shrek 5',
  year: 2027,
  poster_url: 'https://image.tmdb.org/t/p/w342/p.jpg',
};

const details: TmdbDetails = {
  available: true,
  matched: true,
  manual: false,
  tmdb_id: 500,
  title: 'Shrek 5',
  original_title: 'Shrek 5',
  year: 2027,
  rating: 7,
  poster_url: 'https://image.tmdb.org/t/p/w780/p.jpg',
  backdrop_url: 'https://image.tmdb.org/t/p/w1280/b.jpg',
  overview: 'The ogre is back.',
  runtime_minutes: 95,
  genres: ['Animation', 'Comedy'],
  cast: [],
  trailer_url: 'https://www.youtube.com/watch?v=x',
};
/** What the backend answers while TMDB is off. */
const off: TmdbDetails = {
  ...details,
  available: false,
  matched: false,
  tmdb_id: null,
  title: null,
  original_title: null,
  year: null,
  rating: null,
  poster_url: null,
  backdrop_url: null,
  overview: null,
  runtime_minutes: null,
  genres: [],
  trailer_url: null,
};

type Props = React.ComponentProps<typeof MissingTitleView>;
const props = (extra: Partial<Props> = {}): Props => ({
  title: film,
  saved: true,
  onToggle: vi.fn(),
  onBack: vi.fn(),
  ...extra,
});
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('MissingTitleView', () => {
  beforeEach(() => {
    vi.mocked(getTmdbTitle).mockReset().mockResolvedValue(details);
    vi.mocked(openUrl).mockClear();
  });

  it('loads no picture from TMDB once it is turned off', async () => {
    const { container } = await renderSettled(<MissingTitleView {...props()} />);
    const pictures = () => container.querySelectorAll('img[src*="image.tmdb.org"]').length;
    expect(pictures()).toBeGreaterThan(0);
    const before = usePlayerStore.getState().tmdbStatus;
    act(() => usePlayerStore.setState({ tmdbStatus: { enabled: false } as TmdbStatus }));
    expect(pictures()).toBe(0);
    expect(container.innerHTML).not.toContain('image.tmdb.org');
    act(() => usePlayerStore.setState({ tmdbStatus: before }));
  });

  it('shows what it was given until the details arrive', async () => {
    let answer!: (d: TmdbDetails) => void;
    vi.mocked(getTmdbTitle).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<MissingTitleView {...props()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Shrek 5' })).toBeInTheDocument();
    expect(screen.getByText('MOVIE · NOT IN LIBRARY')).toBeInTheDocument();
    expect(screen.getByText('2027')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Shrek 5' })).toHaveAttribute('src', film.poster_url);
    expect(screen.getByText('Becomes playable if your provider adds it')).toBeInTheDocument();
    expect(getTmdbTitle).toHaveBeenCalledWith('vod', 500);

    await act(async () => answer(details));
    expect(screen.getByText('2027 · Animation, Comedy · 95 min · ★ 7.0')).toBeInTheDocument();
    expect(screen.getByText('The ogre is back.')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Shrek 5' })).toHaveAttribute('src', details.poster_url);
  });

  it('leaves an answer that comes late to the title it was asked for', async () => {
    const answers = new Map<number, (d: TmdbDetails) => void>();
    vi.mocked(getTmdbTitle).mockImplementation(
      (_type, id) => new Promise((resolve) => answers.set(id, resolve))
    );
    const { rerender } = render(<MissingTitleView {...props()} />);
    rerender(<MissingTitleView {...props({ title: { ...film, tmdb_id: 501, title: 'Dune' } })} />);
    await act(async () =>
      answers.get(501)!({ ...details, tmdb_id: 501, title: 'Dune', overview: 'Sand.' })
    );
    await act(async () => answers.get(500)!(details));
    expect(screen.getByText('Sand.')).toBeInTheDocument();
    expect(screen.queryByText('The ogre is back.')).not.toBeInTheDocument();
  });

  it('has nothing that plays, no favourite and no watched mark', async () => {
    await renderSettled(<MissingTitleView {...props()} />);
    expect(buttons()).toEqual(['Back', 'Saved', 'Trailer']);
    fireEvent.click(screen.getByRole('button', { name: 'Trailer' }));
    expect(openUrl).toHaveBeenCalledWith(details.trailer_url);
  });

  it('names a series', async () => {
    await renderSettled(
      <MissingTitleView {...props({ title: { ...film, content_type: 'series' } })} />
    );
    expect(screen.getByText('SERIES · NOT IN LIBRARY')).toBeInTheDocument();
    expect(getTmdbTitle).toHaveBeenCalledWith('series', 500);
  });

  it('keeps what it was given when the details fail, and asks again', async () => {
    vi.mocked(getTmdbTitle).mockRejectedValue(new Error('no answer'));
    const { container } = await renderSettled(<MissingTitleView {...props()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Shrek 5' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Shrek 5' })).toHaveAttribute('src', film.poster_url);
    expect(screen.queryByLabelText('Loading details')).toBeNull();

    vi.mocked(getTmdbTitle).mockResolvedValue(details);
    const again = screen.getByRole('button', { name: 'Try again' });
    act(() => again.focus());
    fireEvent.click(again);
    await settle();
    expect(screen.getByText('The ogre is back.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    // The button took the focus along: the page has it, not nothing
    expect(container.firstElementChild).toHaveFocus();
  });

  it('shows what it was given while TMDB is off, with nothing to try again', async () => {
    vi.mocked(getTmdbTitle).mockResolvedValue(off);
    await renderSettled(<MissingTitleView {...props()} />);
    expect(screen.getByText('2027')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Shrek 5' })).toHaveAttribute('src', film.poster_url);
    expect(buttons()).toEqual(['Back', 'Saved']);
  });

  it('saves and takes off, and goes back', async () => {
    const p = props({ saved: false });
    const { rerender } = await renderSettled(<MissingTitleView {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Watch later' }));
    expect(p.onToggle).toHaveBeenCalledTimes(1);
    rerender(<MissingTitleView {...p} saved />);
    expect(screen.getByRole('button', { name: 'Saved' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(p.onBack).toHaveBeenCalledTimes(1);
  });

  it('takes the focus, so the keyboard starts on the page', async () => {
    const { container } = await renderSettled(<MissingTitleView {...props()} />);
    expect(container.firstElementChild).toHaveFocus();
  });
});
