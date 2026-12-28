import type { Channel } from '../types';
import { isFourK } from './fourK';
import { shouldBlockChannel, type ParentalBlockSettings } from './parentalControls';
import type { TitleHit, WatchLaterItem } from './tauri';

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

/**
 * The row a title has in the library now; null when it has left it. A refresh
 * can give a title a new id, and its old id to another title, so the row goes
 * by what the title is: its id counts only while it still names that title.
 */
export function currentRow(title: Channel, channels: Channel[]): Channel | null {
  const fourK = isFourK(title);
  let found: Channel | null = null;
  for (const c of channels) {
    if (c.name !== title.name || c.content_type !== title.content_type) continue;
    // The group alone can tell the 4K version from the other
    if (isFourK(c) !== fourK) continue;
    if (c.id === title.id) return c;
    found ??= c;
  }
  return found;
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

/**
 * The library's rows with these ids. The library, which can be a hundred
 * thousand rows, is read once here and not once per title.
 */
export function rowsById(
  ids: { readonly size: number; has: (id: number) => boolean },
  channels: Channel[]
): Map<number, Channel> {
  const rows = new Map<number, Channel>();
  if (ids.size === 0) return rows;
  for (const channel of channels) if (ids.has(channel.id)) rows.set(channel.id, channel);
  return rows;
}

const versionsOf = (item: WatchLaterItem, rows: ReadonlyMap<number, Channel>): Channel[] =>
  item.channel_ids.flatMap((id) => rows.get(id) ?? []);

/**
 * The channels whose bookmark is lit: `isSavedVersion` for the whole list,
 * with the kind that opens settled once per title.
 */
export function savedVersionIds(
  items: WatchLaterItem[],
  rows: ReadonlyMap<number, Channel>
): Set<number> {
  const ids = new Set<number>();
  for (const item of items) {
    const versions = versionsOf(item, rows);
    const opens = pickVersion(item, versions);
    if (!opens) continue;
    const fourK = isFourK(opens);
    for (const c of versions) if (isFourK(c) === fourK) ids.add(c.id);
  }
  return ids;
}

/** A saved title the library has. */
export interface ReadyTitle {
  item: WatchLaterItem;
  /** The version that opens. */
  channel: Channel;
  /** Every version is blocked by the parental controls. */
  blocked: boolean;
}

/**
 * The saved titles that can be watched, the new ones first. An allowed
 * version goes before a blocked one. A title whose rows are not among `rows`
 * (the library is still loading) is not in it.
 */
export function readyTitles(
  items: WatchLaterItem[],
  rows: ReadonlyMap<number, Channel>,
  isBlocked: (channel: Channel) => boolean
): ReadyTitle[] {
  const ready: ReadyTitle[] = [];
  for (const item of items) {
    const versions = versionsOf(item, rows);
    const allowed = versions.filter((c) => !isBlocked(c));
    const blocked = allowed.length === 0;
    const channel = pickVersion(item, blocked ? versions : allowed);
    if (channel) ready.push({ item, channel, blocked });
  }
  const isNew = (t: ReadyTitle) => t.item.state === 'new';
  return [...ready.filter(isNew), ...ready.filter((t) => !isNew(t))];
}

/**
 * The part of `readyTitles` that the Watch later list shows: a title whose
 * every version is blocked is left out in hide mode, and drawn locked or
 * blurred otherwise.
 */
export function listedTitles(
  items: WatchLaterItem[],
  rows: ReadonlyMap<number, Channel>,
  parental: ParentalBlockSettings,
  visibility: 'hide' | 'lock' | 'blur'
): ReadyTitle[] {
  const ready = readyTitles(items, rows, (c) => shouldBlockChannel(c, parental));
  return visibility === 'hide' ? ready.filter((t) => !t.blocked) : ready;
}

/**
 * Where the list's marker goes for a title that has left it: to the one that
 * took its place in `order`, as the list was, else to the one before it.
 * Null when none of them `isThere` any more.
 */
export function neighbourOf(
  id: number,
  order: number[],
  isThere: (id: number) => boolean
): number | null {
  const at = order.indexOf(id);
  const after = order.slice(at + 1);
  const before = order.slice(0, Math.max(at, 0)).reverse();
  return [...after, ...before].find(isThere) ?? null;
}

/**
 * The rows a search missed because the library names the title differently:
 * for each TMDB hit without a row among `results`, the version that opens.
 * `isShown` is what else narrows the search (category, parental hiding); an
 * allowed version goes before a blocked one, as in `readyTitles`.
 */
export function rowsUnderOtherNames(
  hits: TitleHit[],
  results: Channel[],
  channels: Channel[],
  isShown: (channel: Channel) => boolean,
  isBlocked: (channel: Channel) => boolean
): Channel[] {
  const ids = new Set(hits.flatMap((hit) => hit.channel_ids));
  const found = rowsById(ids, results);
  const unfound = hits.filter((hit) => !hit.channel_ids.some((id) => found.has(id)));
  const rows = rowsById(new Set(unfound.flatMap((hit) => hit.channel_ids)), channels);
  const joined = new Set<Channel>();
  for (const hit of unfound) {
    const versions = hit.channel_ids.flatMap((id) => rows.get(id) ?? []).filter(isShown);
    const opens =
      pickVersion(
        hit,
        versions.filter((c) => !isBlocked(c))
      ) ?? pickVersion(hit, versions);
    if (opens) joined.add(opens);
  }
  return [...joined];
}
