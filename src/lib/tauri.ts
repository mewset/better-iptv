import { invoke } from '@tauri-apps/api/core';
import type { Channel, Playlist, SeriesInfo, MergeResult, UpdateInfo } from '../types';

// ========== MPV Commands ==========

export async function checkMpvInstalled(): Promise<boolean> {
  return await invoke('check_mpv_installed');
}

/**
 * Which mpv window a start opened. 'main' is the one the app follows (the
 * now-playing bar, Stop). 'extra' opens beside it when Settings → Playback
 * allows multiple windows; the viewer handles that one in mpv alone.
 */
export type PlayerWindow = 'main' | 'extra';

/** Play a channel; a film can start `startSecs` in (resuming). */
export async function playChannel(channelId: number, startSecs?: number): Promise<PlayerWindow> {
  return await invoke(
    'play_channel',
    startSecs === undefined ? { channelId } : { channelId, startSecs }
  );
}

export async function stopPlayback(): Promise<void> {
  await invoke('stop_playback');
}

/**
 * Whether MPV is still playing and, when it stopped by itself, what failed:
 * 'stream' when the provider refused the stream, 'player' when mpv itself
 * could not start (video output, configuration). null when it was closed.
 */
export interface PlaybackStatus {
  playing: boolean;
  failure: 'player' | 'stream' | null;
}

export async function getPlaybackStatus(): Promise<PlaybackStatus> {
  return await invoke('playback_status');
}

// ========== Playlist Commands ==========

export async function importPlaylist(name: string, source: string): Promise<Playlist> {
  return await invoke('import_playlist', { name, source });
}

export async function importXtreamPlaylist(
  name: string,
  serverUrl: string,
  username: string,
  password: string
): Promise<Playlist> {
  return await invoke('import_xtream_playlist', {
    name,
    serverUrl,
    username,
    password,
  });
}

export async function getPlaylists(): Promise<Playlist[]> {
  return await invoke('get_playlists');
}

export async function deletePlaylist(id: number): Promise<void> {
  await invoke('delete_playlist', { id });
}

/**
 * The Xtream subscription expiry for a playlist, RFC 3339, or null.
 *
 * Null covers an M3U playlist, an account with no expiry date, and a provider
 * that could not be reached with nothing stored from an earlier check.
 */
export async function getSubscriptionExpiry(playlistId: number): Promise<string | null> {
  return await invoke('get_subscription_expiry', { playlistId });
}

export async function refreshPlaylist(playlistId: number): Promise<MergeResult> {
  return await invoke('refresh_playlist', { playlistId });
}

export async function getStalePlaylistIds(): Promise<number[]> {
  return await invoke('get_stale_playlist_ids');
}

/**
 * Channel count per playlist, for the profile cards. A playlist with no
 * channels is absent from the map rather than mapped to 0.
 *
 * serde turns the Rust side's `HashMap<i64, i64>` keys into JSON object keys,
 * which are always strings, so the wire payload has string keys even though
 * they are playlist ids; this converts them back to numbers.
 */
export async function getPlaylistChannelCounts(): Promise<Record<number, number>> {
  const raw = await invoke<Record<string, number>>('get_playlist_channel_counts');
  return Object.fromEntries(Object.entries(raw).map(([id, count]) => [Number(id), count]));
}

// ========== Channel Commands ==========

export const LIVE_TYPES = ['live'] as const;
export const LIBRARY_TYPES = ['vod', 'series'] as const;

export async function getChannels(
  playlistId?: number,
  contentTypes?: ReadonlyArray<'live' | 'vod' | 'series'>
): Promise<Channel[]> {
  return await invoke('get_channels', { playlistId, contentTypes });
}

export async function toggleFavorite(channelId: number): Promise<void> {
  await invoke('toggle_favorite', { channelId });
}

/** A section's categories: the pinned ones in pin order, then the rest in provider order. */
export interface CategoryGroups {
  pinned: string[];
  others: string[];
}

export async function getChannelGroups(
  playlistId: number,
  contentType: string
): Promise<CategoryGroups> {
  return await invoke('get_channel_groups', { playlistId, contentType });
}

/** Pins or unpins a category in one section of a profile; answers with the section's categories. */
export async function setCategoryPinned(
  playlistId: number,
  contentType: string,
  groupName: string,
  pinned: boolean
): Promise<CategoryGroups> {
  return await invoke('set_category_pinned', { playlistId, contentType, groupName, pinned });
}

// ========== Series Commands ==========

export interface PlaylistEpisode {
  id: string;
  title: string;
  extension: string;
}

/** The Xtream series id behind a series row, or null when its URL has none. */
export async function getXtreamSeriesId(channelId: number): Promise<number | null> {
  return await invoke('get_xtream_series_id', { channelId });
}

export async function getSeriesInfo(
  serverUrl: string,
  username: string,
  password: string,
  seriesId: number
): Promise<SeriesInfo> {
  return await invoke('get_series_info', {
    serverUrl,
    username,
    password,
    seriesId,
  });
}

export async function playEpisodeWithSeason(
  serverUrl: string,
  username: string,
  password: string,
  episodes: PlaylistEpisode[],
  seriesChannelId?: number,
  startSecs?: number
): Promise<PlayerWindow> {
  return await invoke('play_episode_with_season', {
    serverUrl,
    username,
    password,
    episodes,
    // Left out when unknown, so older payloads stay as they were
    ...(seriesChannelId === undefined ? {} : { seriesChannelId }),
    ...(startSecs === undefined ? {} : { startSecs }),
  });
}

/** Seasons and episodes of an M3U series (grouped at import, stored locally). */
export async function getLocalSeriesInfo(channelId: number): Promise<SeriesInfo> {
  return await invoke('get_local_series_info', { channelId });
}

/** Queue stored M3U episodes in MPV, in the order given. */
export async function playSeriesEpisodes(
  episodeIds: number[],
  startSecs?: number
): Promise<PlayerWindow> {
  return await invoke(
    'play_series_episodes',
    startSecs === undefined ? { episodeIds } : { episodeIds, startSecs }
  );
}

/** What the now-playing dock shows of the player. */
export interface PlayerState {
  paused: boolean;
  /** Which file of the playlist plays (the episode, in a queue of them). */
  playlist_pos: number;
}

/** Whether the player is paused and which entry plays; null without a player. */
export async function playerState(): Promise<PlayerState | null> {
  return await invoke('player_state');
}

/** Pause or resume the player; whether it took it. */
export async function playerSetPaused(paused: boolean): Promise<boolean> {
  return await invoke('player_set_paused', { paused });
}

// ========== Watch progress ==========

/** Where a film or an episode was left. */
export interface WatchProgress {
  /** The film, or the series. */
  channel_id: number;
  /** The episode's id; '' for a film. */
  episode_id: string;
  position_secs: number;
  duration_secs: number;
  watched: boolean;
  /** Seconds since the epoch. */
  updated_at: number;
  /** When playback last touched it; null for a title only marked by hand. */
  played_at: number | null;
}

/** Every title with progress in a profile, most recently watched first. */
export async function getWatchProgress(playlistId: number): Promise<WatchProgress[]> {
  return await invoke('get_watch_progress', { playlistId });
}

/**
 * Mark a film (no episode) or an episode watched, or forget its progress.
 * Answers with the film if the mark took it off Watch later.
 */
export async function setWatched(
  channelId: number,
  episodeId: string | null,
  watched: boolean
): Promise<SavedTitle | null> {
  return await invoke('set_watched', { channelId, episodeId, watched });
}

// ========== Watch later ==========

export const WATCH_LATER_CHANGED_EVENT = 'watch-later-changed';

/** Payload of the `watch-later-changed` Tauri event. */
export interface WatchLaterChanged {
  playlist_id: number;
}

/** Playback finished a film on the list, which took it off. Payload: its `SavedTitle`. */
export const WATCH_LATER_WATCHED_EVENT = 'watch-later-watched';

/** What TMDB data is cached under: a normalised library title, its year (0 for none) and type. */
export interface TmdbKey {
  title: string;
  year: number;
  content_type: 'vod' | 'series';
}

/** A title on a profile's Watch later list, as the backend stores it. */
export interface SavedTitle {
  id: number;
  playlist_id: number;
  content_type: 'vod' | 'series';
  /** The title's current TMDB match. */
  tmdb_id: number | null;
  /** The library row it was saved from; null for a title saved from TMDB. */
  lib_key: TmdbKey | null;
  title: string;
  original_title: string | null;
  year: number | null;
  alt_titles: string[];
  poster_path: string | null;
  /** The 4K version was the one saved. */
  four_k: boolean;
  /** Not in the library yet, there since the list was last left, or neither. */
  state: 'waiting' | 'new' | 'seen';
  added_at: string;
}

export interface WatchLaterItem extends SavedTitle {
  poster_url: string | null;
  /** The library's versions of the title, ascending; empty when it has none. */
  channel_ids: number[];
}

/** What saving a TMDB title stores. */
export interface SaveTitle {
  tmdb_id: number;
  content_type: 'vod' | 'series';
  title: string;
  original_title: string | null;
  year: number | null;
  poster_path: string | null;
}

/** A TMDB search result, with the library's versions of it. */
export interface TitleHit extends SaveTitle {
  rating: number | null;
  poster_url: string | null;
  channel_ids: number[];
}

export interface TitleSearch {
  /** False while TMDB is off; nothing was searched then. */
  enabled: boolean;
  movies: TitleHit[];
  series: TitleHit[];
}

/** A profile's list, most recently saved first. */
export async function getWatchLater(playlistId: number): Promise<WatchLaterItem[]> {
  return await invoke('get_watch_later', { playlistId });
}

/** Saves a movie or series of the library; for one already saved only the 4K choice changes. */
export async function saveChannelForLater(channelId: number, fourK: boolean): Promise<void> {
  await invoke('save_channel_for_later', { channelId, fourK });
}

export async function saveTitleForLater(playlistId: number, hit: SaveTitle): Promise<void> {
  await invoke('save_title_for_later', { playlistId, hit });
}

export async function removeFromWatchLater(id: number): Promise<void> {
  await invoke('remove_from_watch_later', { id });
}

/**
 * Puts a removed title back where it was. `marked` is the channel whose mark
 * by hand took it off: that mark is taken back with it, and nothing else.
 */
export async function restoreToWatchLater(saved: SavedTitle, marked: number | null): Promise<void> {
  await invoke('restore_to_watch_later', { saved, marked });
}

export async function markWatchLaterSeen(playlistId: number): Promise<void> {
  await invoke('mark_watch_later_seen', { playlistId });
}

/** Movies and series on TMDB, at most ten of each; rejects when TMDB could not be asked. */
export async function searchTmdbTitles(playlistId: number, query: string): Promise<TitleSearch> {
  return await invoke('search_tmdb_titles', { playlistId, query });
}

/** Details of a TMDB title that needs no library row. */
export async function getTmdbTitle(
  contentType: 'vod' | 'series',
  tmdbId: number
): Promise<TmdbDetails> {
  return await invoke('get_tmdb_title', { contentType, tmdbId });
}

// ========== Settings Commands ==========

export async function getSetting(key: string): Promise<string | null> {
  return await invoke('get_setting', { key });
}

export async function setSetting(key: string, value: string): Promise<void> {
  await invoke('set_setting', { key, value });
}

// ========== Profile Management Commands ==========

export async function getActiveProfileId(): Promise<number | null> {
  return await invoke('get_active_profile_id');
}

export async function setActiveProfileId(profileId: number): Promise<void> {
  return await invoke('set_active_profile_id', { profileId });
}

export async function renamePlaylist(playlistId: number, newName: string): Promise<void> {
  return await invoke('rename_playlist', { playlistId, newName });
}

// ========== Parental Controls Commands ==========

export async function setParentalPin(pin: string): Promise<void> {
  return await invoke('set_parental_pin', { pin });
}

export async function verifyParentalPin(pin: string): Promise<boolean> {
  return await invoke('verify_parental_pin', { pin });
}

export async function resetParentalPin(): Promise<void> {
  return await invoke('reset_parental_pin');
}

export async function setBlockedChannels(channelIds: number[]): Promise<void> {
  return await invoke('set_blocked_channels', { channelIds });
}

export interface ParentalSettings {
  enabled: boolean;
  has_pin: boolean;
  auto_detect: boolean;
  blocked_channels: number[];
  blocked_categories: string[];
  unlock_duration: string;
  visibility: 'hide' | 'lock' | 'blur';
}

export async function getParentalSettings(): Promise<ParentalSettings> {
  return await invoke('get_parental_settings');
}

// ========== Update Check ==========

export async function checkForUpdate(): Promise<UpdateInfo | null> {
  return await invoke('check_for_update');
}

// ========== TMDB Commands ==========

export interface TmdbCard {
  channel_id: number;
  tmdb_id: number;
  title: string;
  year: number | null;
  rating: number | null;
  poster_url: string | null;
  backdrop_url: string | null;
  genres: string[];
}

export interface TmdbCastMember {
  name: string;
  character: string | null;
  photo_url: string | null;
}

export interface TmdbDetails {
  /** A key resolved and the feature is on. False: provider data only, no "Wrong title?". */
  available: boolean;
  matched: boolean;
  manual: boolean;
  tmdb_id: number | null;
  title: string | null;
  original_title: string | null;
  year: number | null;
  rating: number | null;
  poster_url: string | null;
  backdrop_url: string | null;
  overview: string | null;
  runtime_minutes: number | null;
  genres: string[];
  cast: TmdbCastMember[];
  trailer_url: string | null;
}

export interface TmdbEpisode {
  season: number;
  episode: number;
  title: string | null;
  overview: string | null;
  still_url: string | null;
  runtime_minutes: number | null;
  air_date: string | null;
}

export interface TmdbCandidate {
  tmdb_id: number;
  title: string;
  original_title: string;
  year: number | null;
  poster_url: string | null;
  overview: string | null;
}

export interface TmdbStatus {
  enabled: boolean;
  has_user_key: boolean;
  has_shared_key: boolean;
  user_key_rejected: boolean;
  shared_key_rejected: boolean;
  language: string;
  /** The `tmdb_background_enrich` setting. */
  background_enrich: boolean;
  /** Where the library scan stands; null until one ran this session. */
  background_progress: { done: number; total: number; running: boolean } | null;
}

/** Cached cards for these channels (max 120); misses arrive later as `tmdb-card` events. */
export async function getTmdbCards(channelIds: number[]): Promise<TmdbCard[]> {
  return await invoke('get_tmdb_cards', { channelIds });
}

export interface FeaturedTitle {
  channel_id: number;
  /** On TMDB's trending list today, or most voted among recent releases. */
  source: 'trending' | 'popular';
}

/** The Movies / Series banner's titles; empty while TMDB is off or nothing is matched. */
export async function getFeaturedTitles(
  playlistId: number,
  contentType: 'vod' | 'series'
): Promise<FeaturedTitle[]> {
  return await invoke('get_featured_titles', { playlistId, contentType });
}

/**
 * TMDB's rating, vote count and release year per title in a Movies or Series
 * section, for the "Highest rated" and "Year" sorts; empty while TMDB is off.
 */
export async function getTitleRatings(
  playlistId: number,
  contentType: 'vod' | 'series'
): Promise<Record<number, { rating: number | null; votes: number; year: number | null }>> {
  return await invoke('get_title_ratings', { playlistId, contentType });
}

export async function getTmdbStatus(): Promise<TmdbStatus> {
  return await invoke('get_tmdb_status');
}

/** Resolves when TMDB accepts the key; rejects with TMDB's message otherwise. */
export async function checkTmdbKey(key: string): Promise<void> {
  await invoke('check_tmdb_key', { key });
}

export async function getTmdbDetails(channelId: number): Promise<TmdbDetails> {
  return await invoke('get_tmdb_details', { channelId });
}

export async function getTmdbSeason(channelId: number, season: number): Promise<TmdbEpisode[]> {
  return await invoke('get_tmdb_season', { channelId, season });
}

/** One title of a Home genre row; a superset of TmdbCard plus the plot. */
export interface HomeItem {
  channel_id: number;
  tmdb_id: number;
  title: string;
  year: number | null;
  rating: number | null;
  poster_url: string | null;
  backdrop_url: string | null;
  genres: string[];
  overview: string | null;
  /** The channel row behind the slide; the backend never sends an item without it. */
  channel: Channel;
}

/** One Home genre row: a genre of movies or of series. */
export interface HomeRow {
  genre: string;
  content_type: 'vod' | 'series';
  items: HomeItem[];
}

/** The day's Home rows for a profile; empty when the gate is closed. */
export async function getHomeRows(playlistId: number): Promise<HomeRow[]> {
  return await invoke('get_home_rows', { playlistId });
}

/** "Our pick of the day": a trending title in the library, else the best rated. */
export interface HomePick {
  item: HomeItem;
  source: 'trending' | 'top_rated';
}

/** The day's pick for a profile; null when the gate is closed or nothing qualifies. */
export async function getHomePick(playlistId: number): Promise<HomePick | null> {
  return await invoke('get_home_pick', { playlistId });
}

export async function searchTmdb(
  query: string,
  contentType: 'vod' | 'series'
): Promise<TmdbCandidate[]> {
  return await invoke('search_tmdb', { query, contentType });
}

/** `null` records "not on TMDB". */
export async function setTmdbMatch(channelId: number, tmdbId: number | null): Promise<TmdbDetails> {
  return await invoke('set_tmdb_match', { channelId, tmdbId });
}

export async function deleteTmdbCache(): Promise<number> {
  return await invoke('delete_tmdb_cache');
}

// ========== Logo Commands ==========

/**
 * Reports provider logo URLs that failed to load. Returns the iptv-org fallback
 * per channel id. serde sends the HashMap<i64, String> keys as strings, so they
 * are converted back to numbers here.
 */
export async function reportDeadLogos(
  items: Array<{ channelId: number; url: string }>
): Promise<Record<number, string>> {
  const raw = await invoke<Record<string, string>>('report_dead_logos', {
    items: items.map(({ channelId, url }) => ({ channel_id: channelId, url })),
  });
  return Object.fromEntries(Object.entries(raw).map(([id, url]) => [Number(id), url]));
}
