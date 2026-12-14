import type { Episode, SeriesInfo } from '../types';
import { episodesInOrder } from './watchProgress';
import { airDateLabel } from './airDate';

/** An episode queued in the player: its id, its title there, its container. */
export type QueuedEpisode = {
  id: string;
  title: string;
  extension: string;
  /** For the player's episode list: "52 min · 1 Nov 2024" */
  about?: string;
  /** For the player's episode list: what happens in it */
  plot?: string;
};

/** What the player's episode list shows of an episode beyond its title. */
export type EpisodeDetails = {
  runtime?: string | null;
  aired?: string | null;
  plot?: string | null;
};

/** "00:52:10" → "52 min"; anything else as it is. */
function runtimeLabel(raw: string | undefined): string | null {
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec(raw?.trim() ?? '');
  if (m) {
    const minutes = Number(m[1]) * 60 + Number(m[2]) + (Number(m[3]) >= 30 ? 1 : 0);
    return minutes > 0 ? `${minutes} min` : null;
  }
  return raw?.trim() || null;
}

/** The provider's own details of an episode (the series page adds TMDB's). */
export function providerDetails(episode: Episode): EpisodeDetails {
  return {
    runtime: runtimeLabel(episode.info?.duration),
    aired: airDateLabel(episode.info?.releaseDate),
    plot: episode.info?.plot?.trim() || null,
  };
}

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
  titleOf: (episode: Episode) => string,
  detailsOf: (episode: Episode) => EpisodeDetails = providerDetails
): SeriesQueue {
  const order = episodesInOrder(series);
  const at = order.findIndex((e) => e.episode.id === episodeId);
  if (at === -1) return { queue: [], start: 0 };
  const special = order[at].season === '0';
  const group = order.filter((e) => (e.season === '0') === special);
  const index = group.findIndex((e) => e.episode.id === episodeId);
  const from = Math.max(0, Math.min(index - Math.floor(MAX_QUEUE / 2), group.length - MAX_QUEUE));
  return {
    queue: group.slice(from, from + MAX_QUEUE).map(({ season, episode }) => {
      const details = detailsOf(episode);
      const about = [details.runtime, details.aired].filter(Boolean).join(' · ');
      return {
        id: episode.id,
        title: `S${season} E${episode.episode_num} · ${titleOf(episode)}`,
        extension: episode.container_extension,
        ...(about ? { about } : {}),
        ...(details.plot ? { plot: details.plot } : {}),
      };
    }),
    start: index - from,
  };
}
