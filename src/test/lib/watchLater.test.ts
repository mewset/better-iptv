import { describe, it, expect } from 'vitest';
import {
  currentRow,
  isSavedVersion,
  neighbourOf,
  pickVersion,
  readyTitles,
  rowsById,
  rowsUnderOtherNames,
  savedVersionIds,
} from '../../lib/watchLater';
import type { WatchLaterItem } from '../../lib/tauri';
import type { Channel } from '../../types';
import { titleHit } from '../watchLaterFixtures';

const film = (id: number, name: string): Channel => ({
  id,
  name,
  content_type: 'vod',
  is_favorite: false,
});

const hd = film(7, 'Dune');
const hdToo = film(5, 'Dune (2021)');
const uhd = film(3, 'Dune 4K');
const uhdToo = film(9, 'Dune UHD');
const other = film(1, 'Alien');
const channels = [other, hd, uhdToo, uhd, hdToo];

const saved = (four_k: boolean, channel_ids: number[]): WatchLaterItem => ({
  id: 1,
  playlist_id: 1,
  content_type: 'vod',
  tmdb_id: 438631,
  lib_key: null,
  title: 'Dune',
  original_title: null,
  year: 2021,
  alt_titles: [],
  poster_path: null,
  four_k,
  state: 'seen',
  added_at: '2026-12-28 10:00:00',
  poster_url: null,
  channel_ids,
});

describe('pickVersion', () => {
  it('takes the 4K version when 4K is wanted, the lowest id of them', () => {
    expect(pickVersion({ channel_ids: [3, 5, 7, 9], four_k: true }, channels)).toBe(uhd);
  });

  it('falls back to any version when 4K is wanted and absent', () => {
    expect(pickVersion({ channel_ids: [5, 7], four_k: true }, channels)).toBe(hdToo);
  });

  it('takes a version that is not 4K when 4K is not wanted', () => {
    expect(pickVersion({ channel_ids: [3, 5, 7, 9], four_k: false }, channels)).toBe(hdToo);
    expect(pickVersion({ channel_ids: [3, 5, 7, 9] }, channels)).toBe(hdToo);
  });

  it('falls back to 4K when nothing else is there', () => {
    expect(pickVersion({ channel_ids: [3, 9] }, channels)).toBe(uhd);
  });

  it('has no answer for a title without a row in the channels held', () => {
    expect(pickVersion({ channel_ids: [] }, channels)).toBeNull();
    expect(pickVersion({ channel_ids: [404] }, channels)).toBeNull();
  });
});

describe('isSavedVersion', () => {
  it('marks every version of the chosen kind and none of the other', () => {
    const item = saved(true, [3, 5, 7, 9]);
    expect([uhd, uhdToo, hd, hdToo].map((c) => isSavedVersion(item, c, channels))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('marks the other kind when the chosen one is absent, since that is what opens', () => {
    expect(isSavedVersion(saved(true, [5, 7]), hd, channels)).toBe(true);
  });

  it('never marks another title', () => {
    expect(isSavedVersion(saved(false, [5, 7]), other, channels)).toBe(false);
  });
});

describe('the list against the library', () => {
  const item = (id: number, channel_ids: number[], extra: Partial<WatchLaterItem> = {}) => ({
    ...saved(false, channel_ids),
    id,
    ...extra,
  });
  const rowsOf = (items: WatchLaterItem[]) =>
    rowsById(new Map(items.flatMap((i) => i.channel_ids.map((id) => [id, i]))), channels);
  const allowed = () => false;

  it('keeps only the rows the saved titles have', () => {
    expect([...rowsOf([item(1, [7, 404])]).keys()]).toEqual([7]);
    expect(rowsOf([]).size).toBe(0);
  });

  it('lights the versions of the kind that opens', () => {
    const items = [item(1, [3, 5, 7, 9], { four_k: true })];
    expect([...savedVersionIds(items, rowsOf(items))].sort()).toEqual([3, 9]);
    const plain = [item(1, [3, 5, 7, 9])];
    expect([...savedVersionIds(plain, rowsOf(plain))].sort()).toEqual([5, 7]);
  });

  it('lists new titles first, otherwise in the order they were saved', () => {
    const items = [item(1, [1]), item(2, [7], { state: 'new' }), item(3, [3]), item(4, [])];
    const ready = readyTitles(items, rowsOf(items), allowed);
    expect(ready.map((t) => [t.item.id, t.channel.id])).toEqual([
      [2, 7],
      [1, 1],
      [3, 3],
    ]);
  });

  it('leaves out a title whose rows are not loaded yet', () => {
    const items = [item(1, [404])];
    expect(readyTitles(items, rowsOf(items), allowed)).toEqual([]);
  });

  it('opens a version that is allowed, and is blocked only when every one is', () => {
    const items = [item(1, [3, 5])];
    const rows = rowsOf(items);
    expect(readyTitles(items, rows, (c) => c === hdToo)).toMatchObject([
      { channel: uhd, blocked: false },
    ]);
    expect(readyTitles(items, rows, () => true)).toMatchObject([{ channel: hdToo, blocked: true }]);
  });
});

describe('rowsUnderOtherNames', () => {
  type Rule = (channel: Channel) => boolean;
  const none: Rule = () => false;
  const all: Rule = () => true;
  const join = (ids: number[], results: Channel[], shown = all, blocked = none) =>
    rowsUnderOtherNames(
      [titleHit(1, 'A', { channel_ids: ids }), titleHit(2, 'Not here')],
      results,
      channels,
      shown,
      blocked
    ).map((c) => c.id);

  it('adds the version that opens, and nothing for a title already found', () => {
    expect(join([3, 7, 5], [])).toEqual([5]);
    expect(join([3, 7, 5], [uhd])).toEqual([]);
  });

  it('takes an allowed version before a blocked one, and a blocked one before none', () => {
    const only = (id: number) => (c: Channel) => c.id === id;
    expect(join([3, 7, 5], [], all, only(5))).toEqual([7]);
    expect(join([5], [], all, only(5))).toEqual([5]);
  });

  it('adds nothing the search is narrowed away from', () => {
    expect(join([5], [], none)).toEqual([]);
  });
});

describe('neighbourOf', () => {
  const there =
    (...ids: number[]) =>
    (id: number) =>
      ids.includes(id);

  it('is the title that took its place, else the one before it', () => {
    expect(neighbourOf(2, [1, 2, 3, 4], there(1, 3, 4))).toBe(3);
    expect(neighbourOf(4, [1, 2, 3, 4], there(1, 2, 3))).toBe(3);
  });

  it('passes over titles that have left too', () => {
    expect(neighbourOf(2, [1, 2, 3, 4], there(1, 4))).toBe(4);
    expect(neighbourOf(3, [1, 2, 3], there(1))).toBe(1);
  });

  it('is nothing when none is left', () => {
    expect(neighbourOf(1, [1], there())).toBeNull();
  });
});

describe('currentRow', () => {
  it('is the row with the same id while that is still the title', () => {
    expect(currentRow(hd, [film(2, 'Dune'), hd])).toBe(hd);
  });

  it('follows the title to a new id, past the film that took its old one', () => {
    const moved = film(70, 'Dune');
    expect(currentRow(hd, [film(7, 'Alien'), moved])).toBe(moved);
  });

  it('tells a series and a 4K version of the same name apart', () => {
    const series: Channel = { ...film(70, 'Dune'), content_type: 'series' };
    const inFourK: Channel = { ...film(71, 'Dune'), group_name: '4K' };
    expect(currentRow(hd, [series, inFourK])).toBeNull();
  });

  it('is nothing when the title has left', () => {
    expect(currentRow(hd, [other])).toBeNull();
  });
});
