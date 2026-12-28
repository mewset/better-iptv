import type { Channel } from '../types';
import { isFourK } from './fourK';
import type { WatchLaterItem } from './tauri';

/**
 * The version of a title that opens and plays: of the wanted kind (4K or
 * not) when the library has one, else any. The lowest id of them, so the
 * answer does not depend on the order of the list.
 */
export function pickVersion(
  item: { channel_ids: number[]; four_k?: boolean },
  channels: Channel[]
): Channel | null {
  const wanted = item.four_k ?? false;
  let best: Channel | null = null;
  let bestFits = false;
  for (const channel of channels) {
    if (!item.channel_ids.includes(channel.id)) continue;
    const fits = isFourK(channel) === wanted;
    if (best === null || (fits === bestFits ? channel.id < best.id : fits)) {
      best = channel;
      bestFits = fits;
    }
  }
  return best;
}

/** Whether `channel` is a version of the saved title, of the kind that opens. */
export function isSavedVersion(
  item: WatchLaterItem,
  channel: Channel,
  channels: Channel[]
): boolean {
  if (!item.channel_ids.includes(channel.id)) return false;
  const opens = pickVersion(item, channels);
  return opens !== null && isFourK(opens) === isFourK(channel);
}
