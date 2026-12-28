import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import DetailView from '../../components/DetailView';
import { usePlayerStore } from '../../stores/player-store';
import type { Channel, Episode, SeriesInfo } from '../../types';
import type { TmdbDetails, WatchProgress } from '../../lib/tauri';
import { useProgressStore } from '../../stores/progress-store';
import { indexProgress } from '../../lib/watchProgress';

function setProgress(entries: WatchProgress[]) {
  useProgressStore.setState({ playlistId: null, entries, index: indexProgress(entries) });
}
function progress(
  channel_id: number,
  episode_id: string,
  position_secs: number,
  watched = false
): WatchProgress {
  return {
    channel_id,
    episode_id,
    position_secs,
    duration_secs: 2400,
    watched,
    updated_at: 1,
    played_at: 1,
  };
}

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock('../../lib/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tauri')>()),
  getTmdbDetails: vi.fn(),
  getTmdbSeason: vi.fn(async () => []),
  getSetting: vi.fn(async () => null),
}));
import { getSetting, getTmdbDetails, getTmdbSeason } from '../../lib/tauri';
import { openUrl } from '@tauri-apps/plugin-opener';
import { airDateLabel } from '../../lib/airDate';
import { invoke } from '@tauri-apps/api/core';
import { renderSettled } from '../renderSettled';

const movie: Channel = {
  id: 9,
  name: 'Shutter Island (2010)',
  group_name: 'Thriller',
  logo: 'http://img/logo.jpg',
  content_type: 'vod',
  is_favorite: false,
};
const series: Channel = {
  ...movie,
  id: 10,
  name: 'Breaking Bad',
  content_type: 'series',
};

const matched: TmdbDetails = {
  available: true,
  matched: true,
  manual: false,
  tmdb_id: 11324,
  title: 'Shutter Island',
  original_title: 'Shutter Island',
  year: 2010,
  rating: 8.2,
  poster_url: 'https://image.tmdb.org/t/p/w780/p.jpg',
  backdrop_url: 'https://image.tmdb.org/t/p/w1280/b.jpg',
  overview: 'A marshal investigates.',
  runtime_minutes: 138,
  genres: ['Drama', 'Thriller'],
  cast: [{ name: 'Leonardo DiCaprio', character: 'Teddy Daniels', photo_url: null }],
  trailer_url: 'https://www.youtube.com/watch?v=qdPw9x9h5CY',
};
const unmatched: TmdbDetails = {
  ...matched,
  matched: false,
  tmdb_id: null,
  title: null,
  overview: null,
  cast: [],
  trailer_url: null,
  genres: [],
};
const off: TmdbDetails = { ...unmatched, available: false };
/** No TMDB art either, so only the provider's pictures are in play. */
const noArt: TmdbDetails = { ...unmatched, poster_url: null, backdrop_url: null };

function episode(id: string, season: number, num: number, title: string): Episode {
  return { id, episode_num: num, title, container_extension: 'mp4', season, info: {} };
}
const info: SeriesInfo = {
  info: { name: 'Breaking Bad', plot: 'Chemistry teacher.' },
  seasons: [
    { id: '1', name: 'Season 1', season_number: '1', episode_count: 2 },
    { id: '2', name: 'Season 2', season_number: '2', episode_count: 1 },
  ],
  episodes: {
    '1': [episode('11', 1, 1, 'Pilot'), episode('12', 1, 2, "Cat's in the Bag")],
    '2': [episode('21', 2, 1, 'Seven Thirty-Seven')],
  },
};

function renderMovie(
  details: TmdbDetails,
  extra: Partial<React.ComponentProps<typeof DetailView>> = {}
) {
  vi.mocked(getTmdbDetails).mockResolvedValue(details);
  const props = {
    channel: movie,
    onBack: vi.fn(),
    onPlay: vi.fn(),
    onPlayEpisode: vi.fn(),
    onToggleFavorite: vi.fn(),
    savedForLater: false,
    onToggleWatchLater: vi.fn(),
    isPlaying: false,
    ...extra,
  };
  render(<DetailView {...props} />);
  return props;
}

describe('DetailView: the bookmark', () => {
  beforeEach(() => {
    vi.mocked(getTmdbDetails).mockReset();
    usePlayerStore.setState({ currentSeries: null, selectedSeason: null });
  });

  it.each([
    ['a film', movie],
    ['a series', series],
  ])('is there for %s, right after the star', async (_, channel) => {
    const props = renderMovie(off, { channel });
    const star = await screen.findByRole('button', { name: 'Add to favorites' });
    const bookmark = screen.getByRole('button', { name: 'Add to Watch later' });
    expect(star.nextElementSibling).toBe(bookmark);
    expect(bookmark.querySelector('.fill-current')).toBeNull();
    fireEvent.click(bookmark);
    expect(props.onToggleWatchLater).toHaveBeenCalledOnce();
  });

  it('is not there for a title that has left the library', async () => {
    renderMovie(off, { onToggleWatchLater: undefined });
    await screen.findByRole('button', { name: 'Add to favorites' });
    expect(screen.queryByRole('button', { name: /Watch later/ })).toBeNull();
  });

  it('is lit for a saved title', async () => {
    renderMovie(off, { savedForLater: true });
    const bookmark = await screen.findByRole('button', { name: 'Remove from Watch later' });
    expect(bookmark.querySelector('.fill-current')).not.toBeNull();
  });
});

describe('DetailView for a movie', () => {
  beforeEach(() => {
    vi.mocked(getTmdbDetails).mockReset();
    vi.mocked(getTmdbSeason).mockClear();
    usePlayerStore.setState({ currentSeries: null, selectedSeason: null });
  });

  it('shows provider data at once and TMDB data when it arrives', async () => {
    renderMovie(matched);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Shutter Island (2010)' })
    ).toBeInTheDocument();
    expect(await screen.findByText('A marshal investigates.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Shutter Island' })).toBeInTheDocument();
    expect(screen.getByText('2010 · Drama, Thriller · 138 min · ★ 8.2')).toBeInTheDocument();
    expect(screen.getByText('Leonardo DiCaprio')).toBeInTheDocument();
    expect(screen.getByText('Teddy Daniels')).toBeInTheDocument();
    expect(screen.getByText('MOVIE · Thriller')).toBeInTheDocument();
  });

  it('hides the cast when Settings turns it off', async () => {
    vi.mocked(getSetting).mockResolvedValueOnce('0');
    renderMovie(matched);
    expect(await screen.findByRole('heading', { name: 'Shutter Island' })).toBeInTheDocument();
    await waitFor(() => expect(getSetting).toHaveBeenCalledWith('detail_show_cast'));
    await waitFor(() => expect(screen.queryByText('Leonardo DiCaprio')).not.toBeInTheDocument());
    expect(screen.queryByRole('region', { name: 'Cast' })).not.toBeInTheDocument();
  });

  it('plays, opens the trailer in the browser and toggles the favourite', async () => {
    const props = renderMovie(matched);
    await screen.findByText('A marshal investigates.');
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(props.onPlay).toHaveBeenCalledWith(movie);
    fireEvent.click(screen.getByRole('button', { name: 'Trailer' }));
    expect(openUrl).toHaveBeenCalledWith(matched.trailer_url);
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    expect(props.onToggleFavorite).toHaveBeenCalledWith(9, false);
  });

  it('toggling a title that is not loaded yet flips it in DetailView', async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    usePlayerStore.setState({ channels: [], pendingFavorites: new Map() });
    renderMovie(matched, { onToggleFavorite: usePlayerStore.getState().toggleChannelFavorite });
    await screen.findByText('A marshal investigates.');
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    expect(
      await screen.findByRole('button', { name: 'Remove from favorites' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from favorites' }));
    expect(await screen.findByRole('button', { name: 'Add to favorites' })).toBeInTheDocument();
  });

  it('takes the focus when it opens, so the arrows scroll it and Tab starts at Back', async () => {
    renderMovie(matched);
    const view = document.activeElement as HTMLElement;
    expect(view).toHaveAttribute('tabindex', '-1');
    expect(view).toContainElement(screen.getByRole('button', { name: 'Back' }));
    // The ring belongs on controls, not around the whole view.
    expect(view.className).toContain('outline-none');
    await screen.findByText('A marshal investigates.');
  });

  it('offers "Wrong title?" only when a handler is given and TMDB is available', async () => {
    const onFixMatch = vi.fn();
    renderMovie(matched, { onFixMatch });
    await screen.findByText('A marshal investigates.');
    fireEvent.click(screen.getByRole('button', { name: 'Wrong title?' }));
    expect(onFixMatch).toHaveBeenCalledWith(movie, matched);
  });

  it('shows "Find on TMDB" for an unmatched title and nothing TMDB-related when off', async () => {
    const onFixMatch = vi.fn();
    renderMovie(unmatched, { onFixMatch });
    expect(await screen.findByRole('button', { name: 'Find on TMDB' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Trailer' })).not.toBeInTheDocument();
  });

  it('renders provider data only when TMDB is off', async () => {
    renderMovie(off, { onFixMatch: vi.fn() });
    await waitFor(() => expect(getTmdbDetails).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /TMDB|Wrong title/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  it('resumes a film left part-way, or starts it over', async () => {
    setProgress([progress(9, '', 1200)]);
    const props = renderMovie(unmatched);
    expect(screen.getByText('20 min left')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume from 20:00' }));
    expect(props.onPlay).toHaveBeenCalledWith(movie);

    vi.mocked(invoke).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    // The position is forgotten first, so the film plays from the start
    await waitFor(() => expect(props.onPlay).toHaveBeenCalledTimes(2));
    expect(invoke).toHaveBeenCalledWith('set_watched', {
      channelId: 9,
      episodeId: null,
      watched: false,
    });
    // A store write after the render: inside act, like any other update
    act(() => setProgress([]));
  });

  it('marks a film watched', async () => {
    setProgress([]);
    renderMovie(unmatched);
    vi.mocked(invoke).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as watched' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('set_watched', {
        channelId: 9,
        episodeId: null,
        watched: true,
      })
    );
  });

  it('survives a failing TMDB lookup', async () => {
    vi.mocked(getTmdbDetails).mockRejectedValue(new Error('offline'));
    render(
      <DetailView
        channel={movie}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onPlayEpisode={vi.fn()}
        onToggleFavorite={vi.fn()}
        savedForLater={false}
        onToggleWatchLater={vi.fn()}
        isPlaying={false}
      />
    );
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });
});

describe('DetailView for a series', () => {
  beforeEach(() => {
    vi.mocked(getTmdbDetails).mockReset();
    vi.mocked(getTmdbSeason).mockReset();
    vi.mocked(getTmdbSeason).mockResolvedValue([]);
    usePlayerStore.setState({ currentSeries: null, selectedSeason: null });
  });

  function renderSeries(
    loadSeries = vi.fn().mockResolvedValue(info),
    details: TmdbDetails = unmatched
  ) {
    vi.mocked(getTmdbDetails).mockResolvedValue(details);
    const onPlayEpisode = vi.fn();
    const onBack = vi.fn();
    render(
      <DetailView
        channel={series}
        loadSeries={loadSeries}
        onBack={onBack}
        onPlay={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onToggleFavorite={vi.fn()}
        savedForLater={false}
        onToggleWatchLater={vi.fn()}
        isPlaying={false}
      />
    );
    return { loadSeries, onPlayEpisode, onBack };
  }

  function renderSeriesIn(seriesInfo: SeriesInfo, details: TmdbDetails, channel: Channel = series) {
    vi.mocked(getTmdbDetails).mockResolvedValue(details);
    return render(
      <DetailView
        channel={channel}
        loadSeries={vi.fn().mockResolvedValue(seriesInfo)}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onPlayEpisode={vi.fn()}
        onToggleFavorite={vi.fn()}
        savedForLater={false}
        onToggleWatchLater={vi.fn()}
        isPlaying={false}
      />
    );
  }

  it('loads the series with the first season selected and lists its episodes', async () => {
    const { loadSeries } = renderSeries();
    expect(await screen.findByText('Pilot')).toBeInTheDocument();
    expect(loadSeries).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('tab', { name: 'Season 1' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('Seven Thirty-Seven')).not.toBeInTheDocument();
    expect(screen.getByText('Chemistry teacher.')).toBeInTheDocument();
  });

  it('carries on with the episode left part-way, on its season, from where it was', async () => {
    // The latest entry decides: episode 2, left part-way
    setProgress([
      { ...progress(10, '12', 300), updated_at: 5, played_at: 5 },
      { ...progress(10, '11', 2300, true), updated_at: 4, played_at: 4 },
    ]);
    const { onPlayEpisode } = renderSeries();
    await screen.findByText('Pilot');
    expect(screen.getByRole('button', { name: 'Pilot: watched' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(
      screen.getByRole('button', { name: "Mark Cat's in the Bag as watched" })
    ).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: /Resume S1 E2/ }));
    expect(onPlayEpisode).toHaveBeenLastCalledWith(
      '12',
      'mp4',
      "Cat's in the Bag",
      [{ id: '12', title: "Cat's in the Bag", extension: 'mp4' }],
      300
    );
    act(() => setProgress([]));
  });

  it('marks a whole season watched', async () => {
    setProgress([]);
    renderSeries();
    await screen.findByText('Pilot');
    vi.mocked(invoke).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Mark season watched' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('set_watched', {
        channelId: 10,
        episodeId: '12',
        watched: true,
      })
    );
    expect(invoke).toHaveBeenCalledWith('set_watched', {
      channelId: 10,
      episodeId: '11',
      watched: true,
    });
  });

  it('Play S1 E1 and an episode row both pass the remaining episodes in order', async () => {
    const { onPlayEpisode } = renderSeries();
    await screen.findByText('Pilot');
    fireEvent.click(screen.getByRole('button', { name: 'Play S1 E1' }));
    expect(onPlayEpisode).toHaveBeenLastCalledWith(
      '11',
      'mp4',
      'Pilot',
      [
        { id: '11', title: 'Pilot', extension: 'mp4' },
        { id: '12', title: "Cat's in the Bag", extension: 'mp4' },
      ],
      undefined
    );
    fireEvent.click(screen.getByRole('button', { name: "Play Cat's in the Bag" }));
    expect(onPlayEpisode).toHaveBeenLastCalledWith(
      '12',
      'mp4',
      "Cat's in the Bag",
      [{ id: '12', title: "Cat's in the Bag", extension: 'mp4' }],
      undefined
    );
  });

  it('switches the episodes between list and tiles; a tile plays its episode', async () => {
    const { onPlayEpisode } = renderSeries();
    await screen.findByText('Pilot');
    const list = screen.getByRole('button', { name: 'List view' });
    const tiles = screen.getByRole('button', { name: 'Tiles view' });
    expect(list).toHaveAttribute('aria-pressed', 'true');
    // These episodes have no thumbnail: the list shows an "E2" placeholder,
    // a tile shows it plus its episode badge
    expect(screen.getAllByText('E2')).toHaveLength(1);

    fireEvent.click(tiles);
    expect(tiles).toHaveAttribute('aria-pressed', 'true');
    expect(list).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByText('E2')).toHaveLength(2);
    expect(screen.getByText('Pilot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: "Play Cat's in the Bag" }));
    expect(onPlayEpisode).toHaveBeenLastCalledWith(
      '12',
      'mp4',
      "Cat's in the Bag",
      [{ id: '12', title: "Cat's in the Bag", extension: 'mp4' }],
      undefined
    );

    fireEvent.click(list);
    expect(screen.getAllByText('E2')).toHaveLength(1);
  });

  it('an episode without a title is played under the title its row shows', async () => {
    const untitled: SeriesInfo = {
      ...info,
      episodes: { '1': [episode('11', 1, 1, ''), episode('12', 1, 2, '')], '2': [] },
    };
    const { onPlayEpisode } = renderSeries(vi.fn().mockResolvedValue(untitled));
    fireEvent.click(await screen.findByRole('button', { name: 'Play Episode 2' }));
    expect(onPlayEpisode.mock.lastCall?.[2]).toBe('Episode 2');
    fireEvent.click(screen.getByRole('button', { name: 'Play S1 E1' }));
    expect(onPlayEpisode.mock.lastCall?.[2]).toBe('Episode 1');
  });

  it('switches seasons', async () => {
    renderSeries();
    await screen.findByText('Pilot');
    fireEvent.click(screen.getByRole('tab', { name: 'Season 2' }));
    expect(screen.getByText('Seven Thirty-Seven')).toBeInTheDocument();
    expect(screen.queryByText('Pilot')).not.toBeInTheDocument();
  });

  it('fills missing episode plot and thumbnail from TMDB for a matched series', async () => {
    vi.mocked(getTmdbSeason).mockResolvedValue([
      {
        season: 1,
        episode: 1,
        title: 'Pilot',
        overview: 'Walter starts cooking.',
        still_url: 'https://image.tmdb.org/t/p/w342/s.jpg',
        runtime_minutes: 58,
        air_date: '2008-01-20',
      },
    ]);
    renderSeries(vi.fn().mockResolvedValue(info), { ...matched, title: 'Breaking Bad' });
    expect(await screen.findByText('Walter starts cooking.')).toBeInTheDocument();
    // The air date leads the line, before the length
    expect(screen.getByText(`${airDateLabel('2008-01-20')} · 58 min`)).toBeInTheDocument();
    await waitFor(() => expect(getTmdbSeason).toHaveBeenCalledWith(10, 1));
  });

  it('an empty value from the provider counts as missing, so TMDB fills it', async () => {
    vi.mocked(getTmdbSeason).mockResolvedValue([
      {
        season: 1,
        episode: 1,
        title: 'Pilot',
        overview: 'Walter starts cooking.',
        still_url: 'https://image.tmdb.org/t/p/w342/s.jpg',
        runtime_minutes: 58,
        air_date: '2008-01-20',
      },
    ]);
    const blank: SeriesInfo = {
      ...info,
      episodes: {
        ...info.episodes,
        '1': [
          { ...episode('11', 1, 1, 'Pilot'), info: { movie_image: '', plot: '', duration: '' } },
        ],
      },
    };
    const { container } = renderSeriesIn(blank, { ...matched, title: 'Breaking Bad' });
    expect(await screen.findByText('Walter starts cooking.')).toBeInTheDocument();
    // The air date leads the line, before the length
    expect(screen.getByText(`${airDateLabel('2008-01-20')} · 58 min`)).toBeInTheDocument();
    expect(
      container.querySelector('img[src="https://image.tmdb.org/t/p/w342/s.jpg"]')
    ).not.toBeNull();
  });

  it('an empty cover address shows the placeholder, not an empty picture frame', async () => {
    const noCover: SeriesInfo = { ...info, info: { ...info.info, cover: '' } };
    const { container } = renderSeriesIn(noCover, noArt, { ...series, logo: undefined });
    expect(await screen.findByText('Pilot')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    // The band and the poster frame.
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(2);
  });

  it('an empty cover address falls back to the picture the list showed', async () => {
    const noCover: SeriesInfo = { ...info, info: { ...info.info, cover: '' } };
    const { container } = renderSeriesIn(noCover, noArt);
    expect(await screen.findByText('Pilot')).toBeInTheDocument();
    expect(container.querySelectorAll(`img[src="${series.logo}"]`)).toHaveLength(2);
  });

  it('a series without seasons shows no season strip', async () => {
    renderSeriesIn({ ...info, seasons: [], episodes: {} }, unmatched);
    expect(await screen.findByText('No episodes available')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Seasons' })).not.toBeInTheDocument();
  });

  it('shows the loader error and offers a way back', async () => {
    const { onBack } = renderSeries(vi.fn().mockRejectedValue(new Error('Series not found')));
    expect(await screen.findByText('Series not found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('a series that failed to load says why and can be tried again', async () => {
    const loadSeries = vi
      .fn()
      .mockRejectedValueOnce({ code: 'Network', details: 'The provider did not answer.' })
      .mockResolvedValue(info);
    renderSeries(loadSeries);

    expect(await screen.findByText('The provider did not answer.')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Try again' });
    // The failed view holds the focus, so Tab goes to its buttons.
    expect(document.activeElement).toContainElement(retry);

    fireEvent.click(retry);

    expect(await screen.findByText('Pilot')).toBeInTheDocument();
    expect(loadSeries).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(document.activeElement).toContainElement(screen.getByRole('button', { name: 'Back' }));
  });
});

describe('DetailView broken art', () => {
  beforeEach(() => {
    vi.mocked(getTmdbDetails).mockReset();
    usePlayerStore.setState({ currentSeries: null, selectedSeason: null });
  });

  it('a broken image falls back to ColorBars', async () => {
    vi.mocked(getTmdbDetails).mockResolvedValue(off);
    const { container } = await renderSettled(
      <DetailView
        channel={movie}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onPlayEpisode={vi.fn()}
        onToggleFavorite={vi.fn()}
        savedForLater={false}
        onToggleWatchLater={vi.fn()}
        isPlaying={false}
      />
    );
    // Provider cover only: a blurred backdrop copy and the poster.
    const imgs = Array.from(container.querySelectorAll('img'));
    expect(imgs).toHaveLength(2);
    imgs.forEach((img) => fireEvent.error(img));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(2);
  });

  it('a title saved with an empty picture address shows the placeholder', async () => {
    vi.mocked(getTmdbDetails).mockResolvedValue(noArt);
    const { container } = await renderSettled(
      <DetailView
        channel={{ ...movie, logo: '' }}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onPlayEpisode={vi.fn()}
        onToggleFavorite={vi.fn()}
        savedForLater={false}
        onToggleWatchLater={vi.fn()}
        isPlaying={false}
      />
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(2);
  });

  it('a broken backdrop falls back to the blurred poster before ColorBars', async () => {
    vi.mocked(getTmdbDetails).mockResolvedValue(matched);
    const { container } = render(
      <DetailView
        channel={movie}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onPlayEpisode={vi.fn()}
        onToggleFavorite={vi.fn()}
        savedForLater={false}
        onToggleWatchLater={vi.fn()}
        isPlaying={false}
      />
    );
    const backdrop = await waitFor(() => {
      const img = container.querySelector(`img[src="${matched.backdrop_url}"]`);
      expect(img).not.toBeNull();
      return img!;
    });
    fireEvent.error(backdrop);
    // The band now shows the poster, blurred, and the frame keeps the sharp one.
    const posters = container.querySelectorAll(`img[src="${matched.poster_url}"]`);
    expect(posters).toHaveLength(2);
    expect(posters[0].className).toContain('blur-2xl');
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(0);

    fireEvent.error(posters[0]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(2);
  });
});
