import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NowPlayingBar } from '../../components/NowPlayingBar';
import { resetLogoFallbackSession, useLogoFallbackStore } from '../../lib/logoFallback';
import type { Channel } from '../../types';
import { nowNext, programme } from '../epgFixtures';
import { act } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useNowPlayingStore } from '../../stores/now-playing-store';
import { useProgressStore } from '../../stores/progress-store';
import { indexProgress } from '../../lib/watchProgress';

const ch: Channel = {
  id: 1,
  name: 'SVT1',
  group_name: 'Sweden',
  content_type: 'live',
  is_favorite: false,
};

const now = Date.now();
const iso = (m: number) => new Date(now + m * 60000).toISOString();

describe('NowPlayingBar', () => {
  beforeEach(() => {
    useNowPlayingStore.setState({ info: null, paused: false, playlistPos: 0 });
    useProgressStore.setState({ playlistId: null, entries: [], index: indexProgress([]) });
  });

  it('has the aria-label the harness and screen readers rely on', () => {
    render(<NowPlayingBar now={now} channel={ch} onStop={vi.fn()} />);
    expect(screen.getByRole('complementary', { name: 'Now playing' })).toBeInTheDocument();
  });

  it('renders the programme, minutes left, progress and what is next', () => {
    render(
      <NowPlayingBar
        now={now}
        channel={ch}
        epg={nowNext(programme('Rapport', iso(-15), iso(45)), programme('Sport', iso(45), iso(75)))}
        onStop={vi.fn()}
      />
    );
    expect(screen.getByText('Rapport')).toBeInTheDocument();
    expect(screen.getByText('SVT1')).toBeInTheDocument();
    expect(screen.getByText('LIVE')).toBeInTheDocument();
    expect(screen.getByText('45 min left')).toBeInTheDocument();
    expect(screen.getByText(/Next/)).toBeInTheDocument();
    expect(screen.getByText('Sport', { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  });

  it('says there is no guide when the channel has none: the name once, no bar, no NaN', () => {
    const { container } = render(<NowPlayingBar now={now} channel={ch} onStop={vi.fn()} />);
    expect(screen.getAllByText('SVT1')).toHaveLength(1);
    expect(screen.getByText('No guide for this channel')).toBeInTheDocument();
    expect(screen.queryByText('Off air')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(container.textContent).not.toMatch(/NaN|undefined|min left/);
    expect(screen.queryByText(/Next/)).toBeNull();
  });

  it('shows "Off air" with the next programme when the channel is between broadcasts', () => {
    render(
      <NowPlayingBar
        now={now}
        channel={ch}
        epg={nowNext(null, programme('Spårlöst försvunnen', iso(240), iso(300)))}
        onStop={vi.fn()}
      />
    );
    expect(screen.getByText('Off air')).toBeInTheDocument();
    expect(screen.getByText(/Spårlöst försvunnen/)).toBeInTheDocument();
  });

  it('hides an off-air entry whose next programme has started until the refetch lands', () => {
    render(
      <NowPlayingBar
        now={now}
        channel={ch}
        epg={nowNext(null, programme('Old next', iso(-5), iso(25)))}
        onStop={vi.fn()}
      />
    );
    expect(screen.queryByText('Off air')).toBeNull();
    expect(screen.queryByText(/Old next/)).toBeNull();
  });

  it('shows no minutes left when a time cannot be read', () => {
    const { container } = render(
      <NowPlayingBar
        now={now}
        channel={ch}
        epg={nowNext(programme('Rapport', iso(-15), 'not a time'))}
        onStop={vi.fn()}
      />
    );
    expect(screen.getByText('Rapport')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/min left|NaN/);
  });

  it('shows the next line only when the entry has a next programme', () => {
    const { rerender } = render(
      <NowPlayingBar
        now={now}
        channel={ch}
        epg={nowNext(programme('Rapport', iso(-15), iso(45)), programme('Sport', iso(45), iso(75)))}
        onStop={vi.fn()}
      />
    );
    expect(screen.getByText(/Next/)).toBeInTheDocument();
    expect(screen.getByText('Sport', { exact: false })).toBeInTheDocument();
    rerender(
      <NowPlayingBar
        channel={ch}
        now={now}
        epg={nowNext(programme('Rapport', iso(-15), iso(45)))}
        onStop={vi.fn()}
      />
    );
    expect(screen.queryByText(/Next/)).toBeNull();
  });

  it('hides an entry whose programme has ended at the time it is given', () => {
    const entry = nowNext(
      programme('Old show', iso(-90), iso(-30)),
      programme('Old next', iso(-30), iso(30))
    );
    const { container } = render(
      <NowPlayingBar now={now} channel={ch} epg={entry} onStop={vi.fn()} />
    );
    expect(screen.queryByText('Old show')).toBeNull();
    expect(screen.queryByText(/Old next/)).toBeNull();
    expect(container.querySelector('[data-progress]')).toBeNull();
    expect(container.textContent).not.toMatch(/min left/);
  });

  it('reads progress and minutes left at the time it is given', () => {
    const entry = nowNext(programme('Rapport', iso(-15), iso(45)));
    const { rerender } = render(
      <NowPlayingBar channel={ch} now={now} epg={entry} onStop={vi.fn()} />
    );
    expect(screen.getByText('45 min left')).toBeInTheDocument();
    rerender(<NowPlayingBar channel={ch} now={now + 30 * 60000} epg={entry} onStop={vi.fn()} />);
    expect(screen.getByText('15 min left')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '75');
  });

  it('calls onStop when the stop button is clicked', () => {
    const onStop = vi.fn();
    render(<NowPlayingBar now={now} channel={ch} onStop={onStop} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop playback' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('shows the colour-bar placeholder when the channel has no logo', () => {
    const { container } = render(<NowPlayingBar now={now} channel={ch} onStop={vi.fn()} />);
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(1);
  });

  it('resets the failed-logo state when the playing channel changes', () => {
    const chB: Channel = { ...ch, id: 2, name: 'BBC One', logo: 'http://x/bbc.png' };
    const { container, rerender } = render(
      <NowPlayingBar now={now} channel={{ ...ch, logo: 'http://x/svt1.png' }} onStop={vi.fn()} />
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    // Channel A's logo failed: falls back to ColorBars.
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(1);

    rerender(<NowPlayingBar now={now} channel={chB} onStop={vi.fn()} />);

    // Channel B has its own logo and never errored: it must render its <img>,
    // not stay stuck on channel A's failed-logo fallback.
    const imgB = container.querySelector('img');
    expect(imgB).not.toBeNull();
    expect(imgB).toHaveAttribute('src', 'http://x/bbc.png');
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(0);
  });

  it('truncates the channel name and programme instead of overflowing', () => {
    render(
      <NowPlayingBar
        now={now}
        channel={{
          ...ch,
          name: 'An Extremely Long Channel Name That Must Not Blow Out The Dock Layout',
        }}
        epg={nowNext(
          programme(
            'An Equally Long Programme Title That Must Also Not Overflow The Fixed-Height Dock',
            iso(-15),
            iso(45)
          )
        )}
        onStop={vi.fn()}
      />
    );
    const name = screen.getByText(/An Extremely Long Channel Name/);
    const title = screen.getByText(/An Equally Long Programme Title/);
    expect(name.className).toMatch(/truncate/);
    expect(name.className).toMatch(/min-w-0/);
    expect(title.className).toMatch(/truncate/);
    expect(title.className).toMatch(/min-w-0/);
  });

  describe('episodes', () => {
    const series: Channel = {
      id: 10,
      name: 'The Chosen',
      content_type: 'series',
      is_favorite: false,
    };
    // The stand-in the player store keeps: the first episode's title
    const standIn: Channel = {
      id: -1,
      name: 'The Chosen - S01E01 - I Have Called You by Name',
      content_type: 'series',
      is_favorite: false,
    };
    const entry = (episode_id: string, position_secs: number) => ({
      channel_id: 10,
      episode_id,
      position_secs,
      duration_secs: 3000,
      watched: false,
      updated_at: 5,
      played_at: 5,
    });

    beforeEach(() => {
      useNowPlayingStore.getState().setInfo({
        kind: 'episode',
        series,
        queue: [
          { id: '11', code: 'S1 E1', name: 'I Have Called You by Name' },
          { id: '12', code: 'S1 E2', name: 'Shabbat' },
        ],
      });
    });

    it('shows the entry the player plays, not the one played last', () => {
      // E2 was played further yesterday; today the queue starts at E1 again
      const entries = [entry('11', 300), entry('12', 600)];
      useProgressStore.setState({ playlistId: null, entries, index: indexProgress(entries) });
      render(<NowPlayingBar now={now} channel={standIn} onStop={vi.fn()} />);
      expect(screen.getByText('The Chosen · S1 E1')).toBeInTheDocument();
      expect(screen.getByText('I Have Called You by Name')).toBeInTheDocument();
      expect(screen.getByText('45 min left')).toBeInTheDocument();
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10');

      act(() => useNowPlayingStore.getState().setPlayer(false, 1));
      expect(screen.getByText('The Chosen · S1 E2')).toBeInTheDocument();
      expect(screen.getByText('Shabbat')).toBeInTheDocument();
      expect(screen.getByText('40 min left')).toBeInTheDocument();
    });

    it('names an episode started without a queue by its title, not as a film', () => {
      useNowPlayingStore.getState().setInfo(null);
      render(<NowPlayingBar now={now} channel={standIn} onStop={vi.fn()} />);
      expect(screen.getByText('Series')).toBeInTheDocument();
      expect(screen.getByText(standIn.name)).toBeInTheDocument();
      expect(screen.queryByText('Film')).toBeNull();
    });

    it('falls back to the stand-in title past the end of the queue', () => {
      useNowPlayingStore.getState().setPlayer(false, 5);
      render(<NowPlayingBar now={now} channel={standIn} onStop={vi.fn()} />);
      expect(screen.getByText('The Chosen')).toBeInTheDocument();
      expect(screen.getByText(standIn.name)).toBeInTheDocument();
      expect(screen.queryByText(/min left/)).toBeNull();
    });
  });

  it('pauses and resumes the player from its button', async () => {
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockResolvedValue(true);
    render(<NowPlayingBar now={now} channel={ch} onStop={vi.fn()} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pause' })));
    expect(invoke).toHaveBeenCalledWith('player_set_paused', { paused: true });
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Play' })));
    expect(invoke).toHaveBeenCalledWith('player_set_paused', { paused: false });
    expect(screen.queryByText('PAUSED')).toBeNull();
    vi.mocked(invoke).mockReset();
  });

  it('goes back to playing when the player does not take the pause', async () => {
    vi.mocked(invoke).mockResolvedValue(false);
    render(<NowPlayingBar now={now} channel={ch} onStop={vi.fn()} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pause' })));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(screen.queryByText('PAUSED')).toBeNull();
    vi.mocked(invoke).mockReset();
  });

  it('gives the Stop button a visible-only focus ring', () => {
    render(<NowPlayingBar now={now} channel={ch} onStop={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Stop playback' }).className).toMatch(
      /focus-visible:outline-none/
    );
  });
});

describe('NowPlayingBar logo fallback', () => {
  beforeEach(() => resetLogoFallbackSession());

  it('shows the placeholder after the logo and fallback fail', () => {
    useLogoFallbackStore.getState().merge({ 1: 'https://f/x.png' });
    const { container } = render(
      <NowPlayingBar now={now} channel={{ ...ch, logo: 'https://p/dead.png' }} onStop={vi.fn()} />
    );
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://f/x.png');
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('[data-bars]')).toHaveLength(1);
  });
});
