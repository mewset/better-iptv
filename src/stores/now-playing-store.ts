import { create } from 'zustand';
import type { Channel } from '../types';

/** One episode in the player's queue, as the dock names it. */
export interface DockEpisode {
  id: string;
  /** "S1 E2" */
  code: string;
  /** The episode's own name */
  name: string;
}

/** The episodes a series start queued, in the player's order. */
export interface QueuedSeries {
  series: Channel;
  queue: DockEpisode[];
}

/** What plays, beyond the stand-in channel the player store keeps. */
export type NowPlaying =
  { kind: 'live' | 'film'; channel: Channel } | ({ kind: 'episode' } & QueuedSeries);

interface NowPlayingState {
  info: NowPlaying | null;
  /** Read from the player while something plays (also paused in MPV itself). */
  paused: boolean;
  /** Which entry of the player's playlist plays; indexes `queue`. */
  playlistPos: number;
  setInfo: (info: NowPlaying | null) => void;
  setPlayer: (paused: boolean, playlistPos: number) => void;
  setPaused: (paused: boolean) => void;
}

/**
 * What the now-playing dock shows: the kind of thing that plays, the film or
 * series it belongs to with the episode queue, and the player's own state.
 */
export const useNowPlayingStore = create<NowPlayingState>((set) => ({
  info: null,
  paused: false,
  playlistPos: 0,
  setInfo: (info) => set({ info, paused: false, playlistPos: 0 }),
  setPlayer: (paused, playlistPos) => set({ paused, playlistPos }),
  setPaused: (paused) => set({ paused }),
}));
