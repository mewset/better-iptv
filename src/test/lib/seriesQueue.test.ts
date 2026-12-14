import { describe, it, expect } from 'vitest';
import { providerDetails, queueFrom } from '../../lib/seriesQueue';
import type { Episode, SeriesInfo } from '../../types';

function ep(id: string, num: number): Episode {
  return { id, episode_num: num, title: id, container_extension: 'mkv', season: 0, info: {} };
}
const show: SeriesInfo = {
  info: { name: 'Show' },
  seasons: [],
  episodes: { '0': [ep('s1', 1)], '1': [ep('11', 1), ep('12', 2)], '2': [ep('21', 1)] },
};

describe('queueFrom', () => {
  it('queues the whole series, titled for the player, and starts at the episode', () => {
    expect(queueFrom(show, '12', (e) => `Name ${e.id}`)).toEqual({
      queue: [
        { id: '11', title: 'S1 E1 · Name 11', extension: 'mkv' },
        { id: '12', title: 'S1 E2 · Name 12', extension: 'mkv' },
        { id: '21', title: 'S2 E1 · Name 21', extension: 'mkv' },
      ],
      start: 1,
    });
  });

  it('keeps specials apart, and knows no unknown episode', () => {
    const special = queueFrom(show, 's1', (e) => e.id);
    expect(special.queue.map((e) => e.id)).toEqual(['s1']);
    expect(special.start).toBe(0);
    expect(queueFrom(show, 'nope', (e) => e.id)).toEqual({ queue: [], start: 0 });
  });

  it('queues a very long series around the episode', () => {
    const many: SeriesInfo = {
      info: { name: 'Long' },
      seasons: [],
      episodes: { '1': Array.from({ length: 500 }, (_, i) => ep(`e${i + 1}`, i + 1)) },
    };
    const { queue, start } = queueFrom(many, 'e450', (e) => e.id);
    expect(queue).toHaveLength(400);
    expect(queue[start].id).toBe('e450');
    expect(queue[queue.length - 1].id).toBe('e500');
  });

  it("carries each episode's length, air date and plot for the player's list", () => {
    const withInfo: SeriesInfo = {
      info: { name: 'Show' },
      seasons: [],
      episodes: {
        '1': [
          {
            ...ep('11', 1),
            info: { duration: '00:52:10', releaseDate: '2024-10-18', plot: '  A bid.  ' },
          },
          ep('12', 2),
        ],
      },
    };
    const { queue } = queueFrom(withInfo, '11', (e) => e.id);
    expect(queue[0].about).toMatch(/^52 min · /);
    expect(queue[0].plot).toBe('A bid.');
    // Nothing known: no fields
    expect(queue[1]).toEqual({ id: '12', title: 'S1 E2 · 12', extension: 'mkv' });
    expect(providerDetails(ep('9', 9))).toEqual({ runtime: null, aired: null, plot: null });
  });
});
