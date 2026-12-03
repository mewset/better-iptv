import type { Episode, SeriesInfo } from '../types';
import { episodesInOrder } from './watchProgress';

/** An episode queued in the player: its id, its title there, its container. */
export type QueuedEpisode = { id: string; title: string; extension: string };

/** Most episodes queued in the player at once. */
export const MAX_QUEUE = 400;

/** The player's queue and the episode in it to start at. */
export type SeriesQueue = { queue: QueuedEpisode[]; start: number };

/**
 * What the player gets when an episode starts: the whole series in viewing
 * order (specials apart: only when starting in them), each titled "S2 E5 ·
 * Name" for the player's title and episode list, and where in it the episode
 * is. The player's episode list shows every season, earlier episodes
 * included. A series past MAX_QUEUE episodes is queued around the episode.
 */
export function queueFrom(
  series: SeriesInfo,
  episodeId: string,
  titleOf: (episode: Episode) => string
): SeriesQueue {
  const order = episodesInOrder(series);
  const at = order.findIndex((e) => e.episode.id === episodeId);
  if (at === -1) return { queue: [], start: 0 };
  const special = order[at].season === '0';
  const group = order.filter((e) => (e.season === '0') === special);
  const index = group.findIndex((e) => e.episode.id === episodeId);
  const from = Math.max(0, Math.min(index - Math.floor(MAX_QUEUE / 2), group.length - MAX_QUEUE));
  return {
    queue: group.slice(from, from + MAX_QUEUE).map(({ season, episode }) => ({
      id: episode.id,
      title: `S${season} E${episode.episode_num} · ${titleOf(episode)}`,
      extension: episode.container_extension,
    })),
    start: index - from,
  };
}
