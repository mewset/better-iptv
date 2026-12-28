//! Watch progress: where each film and episode was left, and whether it was
//! watched. While MPV plays a film or episodes, a background task asks it
//! where it is every few seconds (`ipc::snapshot`) and `step` turns each
//! answer into writes to `watch_progress`.
//!
//! A row is keyed by the channel (the film, or the series) and the episode's
//! id as the frontend knows it ('' for a film): the provider's episode id
//! for Xtream, the `series_episodes` row id for M3U. Channel ids and M3U
//! episode ids survive a playlist refresh (`merge_channels`,
//! `replace_series_episodes`), and the rows go with their channel.
//!
//! `played_at` is written by playback only. A mark made by hand changes
//! whether a title is watched, never which episode was played last.

use super::ipc::Snapshot;
use crate::commands::tmdb::cache_key_for;
use crate::db::models::{Channel, TmdbKey};
use crate::db::queries;
use crate::db::watch_later::{remove_watched, SavedTitle};
use crate::db::write_transaction;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;

/// Played this far through, a title counts as watched (end credits).
pub const WATCHED_FRACTION: f64 = 0.9;
/// Less than this in is an accidental start, not worth resuming.
pub const MIN_POSITION_SECS: f64 = 30.0;

/// What MPV is playing, as far as progress is concerned.
#[derive(Debug, Clone, PartialEq)]
pub struct Session {
    /// Tells a session from the one that replaced it while a snapshot was taken.
    pub id: u64,
    /// The film, or the series the episodes belong to.
    pub channel_id: i64,
    /// The title that row had when playback started (`title_of`): a refresh can
    /// give the row to another one while this plays on.
    pub title: TmdbKey,
    /// The queued episodes' ids in playlist order; empty for a film.
    pub episodes: Vec<String>,
    /// The playlist entry seen last, to notice MPV moving to the next episode.
    pub last_playlist_pos: usize,
    /// Whether MPV was seen playing that entry (it knew its length). An
    /// entry it could not open is moved on from without ever playing.
    pub last_entry_played: bool,
    /// Whether the film was past `WATCHED_FRACTION` when seen last. Kept here
    /// and not read from the stored position, which unmarking the film deletes
    /// while it plays on.
    pub film_past_end: bool,
}

impl Session {
    /// Playback of a stored film, or of episodes of a stored series, starting.
    pub fn new(id: u64, channel_id: i64, channel: &Channel, episodes: Vec<String>) -> Self {
        Self {
            id,
            channel_id,
            title: title_of(channel),
            episodes,
            last_playlist_pos: 0,
            last_entry_played: false,
            film_past_end: false,
        }
    }
}

/// Which title a row is: its cache key, which a changed quality tag leaves
/// alone. A name with nothing in it to make a key of stands for itself.
fn title_of(channel: &Channel) -> TmdbKey {
    match cache_key_for(channel) {
        Some((key, _, _)) => key,
        None => TmdbKey {
            title: channel.name.clone(),
            year: 0,
            content_type: channel.content_type.clone(),
        },
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Write {
    Progress {
        channel_id: i64,
        episode_id: String,
        position: f64,
        duration: f64,
        /// The film went past `WATCHED_FRACTION` here; never set for an episode.
        finishes_film: bool,
    },
    /// Episodes only: a film is finished by its position.
    Watched { channel_id: i64, episode_id: String },
}

/// The writes one snapshot calls for. An episode MPV was seen playing and
/// then moved on to the next from (it ended, or Next) is watched; one it
/// never played (it could not open it) is not. A jump of more than one
/// episode (the episode list, or the player settling on the entry it starts
/// at in a queue of the whole series) marks nothing. The current file's position is
/// kept once it is past the first half minute. Nothing without a length (a
/// live stream, or a file still opening). A film is finished by the write that
/// takes it past the end, and again if it is taken back and gets there anew.
pub fn step(session: &mut Session, snap: Snapshot) -> Vec<Write> {
    let mut writes = Vec::new();
    if !session.episodes.is_empty()
        && session.last_entry_played
        && snap.playlist_pos == session.last_playlist_pos + 1
    {
        if let Some(id) = session.episodes.get(session.last_playlist_pos) {
            writes.push(Write::Watched {
                channel_id: session.channel_id,
                episode_id: id.clone(),
            });
        }
    }
    if snap.playlist_pos != session.last_playlist_pos {
        session.last_entry_played = false;
    }
    session.last_playlist_pos = snap.playlist_pos;
    session.last_entry_played |= snap.duration.is_some();

    let episode_id = if session.episodes.is_empty() {
        String::new()
    } else {
        match session.episodes.get(snap.playlist_pos) {
            Some(id) => id.clone(),
            None => return writes,
        }
    };
    if let Some(duration) = snap.duration {
        let is_kept = snap.position >= MIN_POSITION_SECS;
        let film_past_end =
            session.episodes.is_empty() && is_kept && is_past_end(snap.position, duration);
        let finishes_film = film_past_end && !session.film_past_end;
        session.film_past_end = film_past_end;
        if is_kept {
            writes.push(Write::Progress {
                channel_id: session.channel_id,
                episode_id,
                position: snap.position.min(duration),
                duration,
                finishes_film,
            });
        }
    }
    writes
}

fn is_past_end(position: f64, duration: f64) -> bool {
    position >= duration * WATCHED_FRACTION
}

/// Takes a film just watched off the watch later list. When that fails, only
/// the list is left as it was: the title can be removed by hand, but where the
/// film was left would be lost.
fn leave_watch_later(
    tx: &mut Transaction<'_>,
    channel_id: i64,
) -> rusqlite::Result<Option<SavedTitle>> {
    let savepoint = tx.savepoint()?;
    match remove_watched(&savepoint, channel_id) {
        Ok(removed) => {
            savepoint.commit()?;
            Ok(removed)
        }
        Err(e) => {
            log::warn!("Could not take a watched film off the watch later list: {e}");
            savepoint.finish()?;
            Ok(None)
        }
    }
}

/// Apply the writes of a session that plays `title`. One whose row is another
/// title by now, or gone, is dropped. Watched sticks: watching again from the
/// start keeps the mark. Returns the film that left the watch later list
/// because it was finished.
pub fn apply(
    conn: &Connection,
    title: &TmdbKey,
    writes: &[Write],
    now: i64,
) -> rusqlite::Result<Option<SavedTitle>> {
    let mut tx = write_transaction(conn)?;
    let mut removed = None;
    for write in writes {
        let (Write::Progress { channel_id, .. } | Write::Watched { channel_id, .. }) = write;
        let row = queries::get_channel_by_id(&tx, *channel_id)?;
        if row.is_none_or(|row| title_of(&row) != *title) {
            continue;
        }
        match write {
            Write::Progress {
                channel_id,
                episode_id,
                position,
                duration,
                finishes_film,
            } => {
                let watched = is_past_end(*position, *duration);
                tx.execute(
                    "INSERT INTO watch_progress
                        (channel_id, episode_id, position_secs, duration_secs, watched,
                         updated_at, played_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                     ON CONFLICT (channel_id, episode_id) DO UPDATE SET
                        position_secs = excluded.position_secs,
                        duration_secs = excluded.duration_secs,
                        watched = MAX(watched, excluded.watched),
                        updated_at = excluded.updated_at,
                        played_at = excluded.played_at",
                    params![channel_id, episode_id, position, duration, watched, now],
                )?;
                if *finishes_film {
                    removed = leave_watch_later(&mut tx, *channel_id)?;
                }
            }
            Write::Watched {
                channel_id,
                episode_id,
            } => {
                tx.execute(
                    "INSERT INTO watch_progress
                        (channel_id, episode_id, watched, updated_at, played_at)
                     VALUES (?1, ?2, 1, ?3, ?3)
                     ON CONFLICT (channel_id, episode_id) DO UPDATE SET
                        watched = 1, updated_at = excluded.updated_at,
                        played_at = excluded.played_at",
                    params![channel_id, episode_id, now],
                )?;
            }
        }
    }
    tx.commit()?;
    Ok(removed)
}

/// Mark a title watched by hand, or forget it altogether (unwatched: no
/// progress either). Leaves `played_at` alone. Returns the film that left the
/// watch later list because it was not marked before.
pub fn set_watched(
    conn: &Connection,
    channel_id: i64,
    episode_id: &str,
    watched: bool,
    now: i64,
) -> rusqlite::Result<Option<SavedTitle>> {
    let mut tx = write_transaction(conn)?;
    let mut removed = None;
    if watched {
        let is_film_unmarked = episode_id.is_empty()
            && !tx
                .query_row(
                    "SELECT watched FROM watch_progress WHERE channel_id = ?1 AND episode_id = ''",
                    [channel_id],
                    |row| row.get(0),
                )
                .optional()?
                .unwrap_or(false);
        tx.execute(
            "INSERT INTO watch_progress
                (channel_id, episode_id, position_secs, duration_secs, watched, updated_at)
             VALUES (?1, ?2, 0, 0, 1, ?3)
             ON CONFLICT (channel_id, episode_id) DO UPDATE SET
                watched = 1, updated_at = excluded.updated_at",
            params![channel_id, episode_id, now],
        )?;
        if is_film_unmarked {
            removed = leave_watch_later(&mut tx, channel_id)?;
        }
    } else {
        tx.execute(
            "DELETE FROM watch_progress WHERE channel_id = ?1 AND episode_id = ?2",
            params![channel_id, episode_id],
        )?;
    }
    tx.commit()?;
    Ok(removed)
}

/// Takes back a mark by hand on a film, and only that: what playback recorded
/// stays, a finished film included, and a row it never wrote to was the mark's
/// own. Call it in a write transaction.
pub fn take_back_mark(conn: &Connection, channel_id: i64) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM watch_progress
         WHERE channel_id = ?1 AND episode_id = '' AND played_at IS NULL",
        [channel_id],
    )?;
    conn.execute(
        "UPDATE watch_progress SET watched = position_secs >= duration_secs * ?2
         WHERE channel_id = ?1 AND episode_id = ''",
        params![channel_id, WATCHED_FRACTION],
    )?;
    Ok(())
}

/// One title's progress, as the frontend gets it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WatchProgress {
    pub channel_id: i64,
    /// '' for a film.
    pub episode_id: String,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub watched: bool,
    /// Seconds since the epoch.
    pub updated_at: i64,
    /// When playback last touched it, in seconds since the epoch; `None` for
    /// a title only marked by hand.
    pub played_at: Option<i64>,
}

/// Every title with progress in a profile, most recently watched first.
pub fn list(conn: &Connection, playlist_id: i64) -> rusqlite::Result<Vec<WatchProgress>> {
    let mut stmt = conn.prepare(
        "SELECT w.channel_id, w.episode_id, w.position_secs, w.duration_secs, w.watched,
                w.updated_at, w.played_at
         FROM watch_progress w JOIN channels c ON c.id = w.channel_id
         WHERE c.playlist_id = ?1
         ORDER BY w.updated_at DESC, w.rowid DESC",
    )?;
    let rows = stmt.query_map(params![playlist_id], |row| {
        Ok(WatchProgress {
            channel_id: row.get(0)?,
            episode_id: row.get(1)?,
            position_secs: row.get(2)?,
            duration_secs: row.get(3)?,
            watched: row.get(4)?,
            updated_at: row.get(5)?,
            played_at: row.get(6)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::watch_later::{restore, save_channel};
    use crate::db::models::TmdbRow;
    use crate::db::mutations::upsert_tmdb_search;
    use crate::db::test_helpers::{
        create_test_channel, create_test_playlist, setup_test_db, tmdb_row,
    };
    use crate::db::watch_later;

    fn snap(position: f64, duration: Option<f64>, playlist_pos: usize) -> Snapshot {
        Snapshot {
            position,
            duration,
            playlist_pos,
        }
    }

    fn key(title: &str, content_type: &str) -> TmdbKey {
        TmdbKey {
            title: title.into(),
            year: 0,
            content_type: content_type.into(),
        }
    }

    fn film(channel_id: i64) -> Session {
        Session {
            id: 1,
            channel_id,
            title: key("film", "vod"),
            episodes: vec![],
            last_playlist_pos: 0,
            last_entry_played: false,
            film_past_end: false,
        }
    }

    fn row(conn: &Connection, id: i64) -> Channel {
        queries::get_channel_by_id(conn, id).unwrap().unwrap()
    }

    /// `apply` for a session that plays what its row is now.
    fn apply(
        conn: &Connection,
        writes: &[Write],
        now: i64,
    ) -> rusqlite::Result<Option<SavedTitle>> {
        let mut removed = None;
        for write in writes {
            let (Write::Progress { channel_id, .. } | Write::Watched { channel_id, .. }) = write;
            let title = title_of(&row(conn, *channel_id));
            removed = super::apply(conn, &title, std::slice::from_ref(write), now)?;
        }
        Ok(removed)
    }

    fn episodes(channel_id: i64, ids: &[&str]) -> Session {
        Session {
            episodes: ids.iter().map(|s| s.to_string()).collect(),
            ..film(channel_id)
        }
    }

    #[test]
    fn a_film_keeps_its_position_once_past_the_first_half_minute() {
        let mut s = film(7);
        assert_eq!(step(&mut s, snap(12.0, Some(6000.0), 0)), vec![]);
        assert_eq!(
            step(&mut s, snap(600.0, Some(6000.0), 0)),
            vec![Write::Progress {
                channel_id: 7,
                episode_id: String::new(),
                position: 600.0,
                duration: 6000.0,
                finishes_film: false,
            }]
        );
    }

    #[test]
    fn nothing_is_kept_without_a_length() {
        let mut s = film(7);
        assert_eq!(step(&mut s, snap(600.0, None, 0)), vec![]);
    }

    #[test]
    fn moving_to_the_next_episode_marks_the_last_one_watched() {
        let mut s = episodes(3, &["e1", "e2", "e3"]);
        step(&mut s, snap(1500.0, Some(2400.0), 0));
        let writes = step(&mut s, snap(40.0, Some(2400.0), 1));
        assert_eq!(
            writes,
            vec![
                Write::Watched {
                    channel_id: 3,
                    episode_id: "e1".into()
                },
                Write::Progress {
                    channel_id: 3,
                    episode_id: "e2".into(),
                    position: 40.0,
                    duration: 2400.0,
                    finishes_film: false,
                }
            ]
        );
        // Out of the queue's range: nothing to attribute the position to,
        // and a jump marks nothing
        assert_eq!(step(&mut s, snap(40.0, Some(2400.0), 9)), vec![]);
    }

    #[test]
    fn an_episode_the_player_could_not_open_is_not_marked_watched() {
        let mut s = episodes(3, &["e1", "e2", "e3"]);
        step(&mut s, snap(2390.0, Some(2400.0), 0));
        // e2 fails to open: seen without a length, then the player moves on
        let writes = step(&mut s, snap(0.0, None, 1));
        assert!(writes.contains(&Write::Watched {
            channel_id: 3,
            episode_id: "e1".into()
        }));
        let writes = step(&mut s, snap(40.0, Some(2400.0), 2));
        assert!(writes.iter().all(|w| !matches!(w, Write::Watched { .. })));
    }

    #[test]
    fn starting_inside_a_queue_or_jumping_marks_nothing_watched() {
        // The whole series is queued and play starts at the sixth entry; MPV
        // may first report the top of the playlist, then the entry
        let mut s = Session {
            last_playlist_pos: 5,
            ..episodes(3, &["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"])
        };
        assert_eq!(step(&mut s, snap(0.0, None, 0)), vec![]);
        let writes = step(&mut s, snap(40.0, Some(2400.0), 5));
        assert!(writes.iter().all(|w| !matches!(w, Write::Watched { .. })));
        // From the episode list: 6 to 8, skipping 7, marks nothing
        assert!(step(&mut s, snap(40.0, Some(2400.0), 7))
            .iter()
            .all(|w| !matches!(w, Write::Watched { .. })));
        // Then to the next one: 8 is watched
        assert!(
            step(&mut s, snap(40.0, Some(2400.0), 8)).contains(&Write::Watched {
                channel_id: 3,
                episode_id: "e8".into()
            })
        );
    }

    #[test]
    fn progress_is_stored_listed_per_profile_and_marked_watched() {
        let conn = setup_test_db();
        let p1 = create_test_playlist(&conn, "One");
        let p2 = create_test_playlist(&conn, "Two");
        let a = create_test_channel(&conn, p1, "Film");
        let b = create_test_channel(&conn, p2, "Other");
        let progress = |c: i64, e: &str, pos: f64| Write::Progress {
            channel_id: c,
            episode_id: e.into(),
            position: pos,
            duration: 6000.0,
            finishes_film: false,
        };
        apply(&conn, &[progress(a, "", 600.0)], 100).unwrap();
        apply(&conn, &[progress(b, "", 900.0)], 200).unwrap();
        apply(&conn, &[progress(a, "", 1200.0)], 300).unwrap();

        let rows = list(&conn, p1).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].position_secs, 1200.0);
        assert!(!rows[0].watched);
        assert_eq!(rows[0].updated_at, 300);

        // Past 90 %: watched; going back keeps the mark
        apply(&conn, &[progress(a, "", 5500.0)], 400).unwrap();
        assert!(list(&conn, p1).unwrap()[0].watched);
        apply(&conn, &[progress(a, "", 60.0)], 500).unwrap();
        assert!(list(&conn, p1).unwrap()[0].watched);

        // Unwatched forgets the title
        set_watched(&conn, a, "", false, 600).unwrap();
        assert!(list(&conn, p1).unwrap().is_empty());
    }

    #[test]
    fn only_playback_sets_played_at() {
        let conn = setup_test_db();
        let p = create_test_playlist(&conn, "One");
        let series = create_test_channel(&conn, p, "Series");
        let played = |e: &str| {
            list(&conn, p)
                .unwrap()
                .into_iter()
                .find(|r| r.episode_id == e)
                .and_then(|r| r.played_at)
        };

        apply(
            &conn,
            &[Write::Progress {
                channel_id: series,
                episode_id: "s3e5".into(),
                position: 600.0,
                duration: 2400.0,
                finishes_film: false,
            }],
            100,
        )
        .unwrap();
        // A hand-made mark, new or on a played row, leaves played_at as it was
        set_watched(&conn, series, "s1e1", true, 200).unwrap();
        set_watched(&conn, series, "s3e5", true, 300).unwrap();
        assert_eq!(played("s1e1"), None);
        assert_eq!(played("s3e5"), Some(100));

        // Moving on in the player is playback
        apply(
            &conn,
            &[Write::Watched {
                channel_id: series,
                episode_id: "s3e6".into(),
            }],
            400,
        )
        .unwrap();
        assert_eq!(played("s3e6"), Some(400));
    }

    #[test]
    fn rows_go_with_their_channel() {
        let conn = setup_test_db();
        let p = create_test_playlist(&conn, "One");
        let a = create_test_channel(&conn, p, "Film");
        set_watched(&conn, a, "e1", true, 1).unwrap();
        conn.execute("DELETE FROM channels WHERE id = ?1", [a])
            .unwrap();
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM watch_progress", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }

    /// A profile with a film or series called `name`.
    fn library(name: &str, content_type: &str) -> (Connection, i64, i64) {
        let conn = setup_test_db();
        let playlist_id = create_test_playlist(&conn, "One");
        let id = add_title(&conn, playlist_id, name, content_type);
        (conn, playlist_id, id)
    }

    fn add_title(conn: &Connection, playlist_id: i64, name: &str, content_type: &str) -> i64 {
        let id = create_test_channel(conn, playlist_id, name);
        conn.execute(
            "UPDATE channels SET content_type = ?2 WHERE id = ?1",
            params![id, content_type],
        )
        .unwrap();
        id
    }

    /// Saves the title and returns it as stored.
    fn save(conn: &Connection, playlist_id: i64, channel_id: i64) -> SavedTitle {
        save_channel(conn, channel_id, false, "2026-12-28T10:00:00.000Z").unwrap();
        let mut saved = watch_later::list(conn, playlist_id).unwrap();
        assert_eq!(saved.len(), 1);
        saved.remove(0)
    }

    fn is_saved(conn: &Connection, playlist_id: i64) -> bool {
        !watch_later::list(conn, playlist_id).unwrap().is_empty()
    }

    /// Playback is seen at `percent` of the film; returns what left the list.
    fn play_to(conn: &Connection, session: &mut Session, percent: f64) -> Option<SavedTitle> {
        let writes = step(session, snap(percent * 60.0, Some(6000.0), 0));
        apply(conn, &writes, 100).unwrap()
    }

    #[test]
    fn finishing_a_film_removes_it() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        let saved = save(&conn, p, film);
        let mut session = self::film(film);
        assert_eq!(play_to(&conn, &mut session, 89.0), None);
        assert!(is_saved(&conn, p));
        assert_eq!(play_to(&conn, &mut session, 90.0), Some(saved));
        assert!(!is_saved(&conn, p));

        let (conn, p, film) = library("Heat (1995)", "vod");
        let saved = save(&conn, p, film);
        assert_eq!(
            set_watched(&conn, film, "", true, 100).unwrap(),
            Some(saved)
        );
        assert!(!is_saved(&conn, p));
    }

    #[test]
    fn finishing_a_film_that_is_not_saved_removes_nothing() {
        let (conn, p, heat) = library("Heat (1995)", "vod");
        save(&conn, p, heat);
        let ronin = add_title(&conn, p, "Ronin (1998)", "vod");
        assert_eq!(play_to(&conn, &mut film(ronin), 95.0), None);
        let dune = add_title(&conn, p, "Dune (2021)", "vod");
        assert_eq!(set_watched(&conn, dune, "", true, 100).unwrap(), None);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn finishing_another_version_removes_it_too() {
        let (conn, p, hd) = library("Heat (1995) HD", "vod");
        let uhd = add_title(&conn, p, "Heat (1995) 4K", "vod");
        let saved = save(&conn, p, hd);
        assert_eq!(play_to(&conn, &mut film(uhd), 90.0), Some(saved));
        assert!(!is_saved(&conn, p));
    }

    #[test]
    fn restored_after_finishing_it_stays() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        save(&conn, p, film);
        let mut session = self::film(film);
        let removed = play_to(&conn, &mut session, 95.0).unwrap();
        restore(&conn, removed, None).unwrap();
        assert_eq!(play_to(&conn, &mut session, 96.0), None);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn a_watched_film_saved_again_leaves_when_it_is_finished_again() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        play_to(&conn, &mut self::film(film), 97.0);
        let saved = save(&conn, p, film);
        let mut session = self::film(film);
        assert_eq!(play_to(&conn, &mut session, 5.0), None);
        assert!(is_saved(&conn, p));
        assert_eq!(play_to(&conn, &mut session, 91.0), Some(saved));
        assert!(!is_saved(&conn, p));
    }

    #[test]
    fn a_film_restored_after_a_mark_by_hand_stays_while_it_plays_on() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        save(&conn, p, film);
        let mut session = self::film(film);
        play_to(&conn, &mut session, 50.0);
        let removed = set_watched(&conn, film, "", true, 100).unwrap().unwrap();
        assert_eq!(play_to(&conn, &mut session, 95.0), None);
        restore(&conn, removed, Some(film)).unwrap();
        assert_eq!(play_to(&conn, &mut session, 96.0), None);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn a_new_session_finishes_a_film_left_past_its_end_again() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        play_to(&conn, &mut self::film(film), 97.0);
        let saved = save(&conn, p, film);
        assert_eq!(play_to(&conn, &mut self::film(film), 97.0), Some(saved));
    }

    #[test]
    fn a_film_taken_back_is_finished_again_in_the_same_session() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        let mut session = self::film(film);
        // Back to 50 %, and to the first seconds, of which nothing is kept
        for back_to in [50.0, 0.1] {
            play_to(&conn, &mut session, 95.0);
            let saved = save(&conn, p, film);
            assert_eq!(play_to(&conn, &mut session, back_to), None);
            assert_eq!(play_to(&conn, &mut session, 95.0), Some(saved));
        }
    }

    #[test]
    fn a_film_only_marked_by_hand_was_never_played_to_its_end() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        set_watched(&conn, film, "", true, 100).unwrap();
        let saved = save(&conn, p, film);
        // Marked already: nothing changes, so nothing is finished
        assert_eq!(set_watched(&conn, film, "", true, 200).unwrap(), None);
        assert_eq!(play_to(&conn, &mut self::film(film), 91.0), Some(saved));
    }

    #[test]
    fn unmarking_a_film_leaves_the_list_alone() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        save(&conn, p, film);
        assert_eq!(set_watched(&conn, film, "", false, 100).unwrap(), None);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn an_episode_never_removes_a_series() {
        let (conn, p, series) = library("Dark", "series");
        save(&conn, p, series);
        let writes = [
            Write::Watched {
                channel_id: series,
                episode_id: "e1".into(),
            },
            Write::Progress {
                channel_id: series,
                episode_id: "e2".into(),
                position: 2300.0,
                duration: 2400.0,
                finishes_film: false,
            },
        ];
        assert_eq!(apply(&conn, &writes, 100).unwrap(), None);
        assert_eq!(set_watched(&conn, series, "e3", true, 200).unwrap(), None);
        assert_eq!(set_watched(&conn, series, "", true, 300).unwrap(), None);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn a_film_that_cannot_leave_the_list_is_still_watched() {
        let (conn, p, film) = library("Heat (1995)", "vod");
        save(&conn, p, film);
        conn.execute_batch(
            "UPDATE watch_later SET title = 'Before';
             CREATE TRIGGER refuse BEFORE DELETE ON watch_later
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
        // Matched since it was saved, so that settling has a change to undo
        let key = watch_later::list(&conn, p).unwrap()[0].lib_key.clone();
        let row = TmdbRow {
            title: Some("After".into()),
            ..tmdb_row(&key.unwrap(), Some(949), "2026-12-28T10:00:00Z")
        };
        upsert_tmdb_search(&conn, &row).unwrap();
        let before = watch_later::list(&conn, p).unwrap();

        let is_watched = || list(&conn, p).unwrap().iter().any(|r| r.watched);
        assert_eq!(play_to(&conn, &mut self::film(film), 95.0), None);
        assert!(is_watched());
        set_watched(&conn, film, "", false, 200).unwrap();
        assert_eq!(set_watched(&conn, film, "", true, 300).unwrap(), None);
        assert!(is_watched());
        assert_eq!(watch_later::list(&conn, p).unwrap(), before);
    }

    /// A refresh gives the row to another title, or the same one another name.
    fn rename(conn: &Connection, id: i64, name: &str) {
        conn.execute(
            "UPDATE channels SET name = ?2 WHERE id = ?1",
            params![id, name],
        )
        .unwrap();
    }

    /// What `session` writes when it is seen at `percent` of the film.
    fn seen_at(
        conn: &Connection,
        session: &mut Session,
        percent: f64,
    ) -> rusqlite::Result<Option<SavedTitle>> {
        let writes = step(session, snap(percent * 60.0, Some(6000.0), 0));
        assert!(!writes.is_empty());
        super::apply(conn, &session.title.clone(), &writes, 200)
    }

    #[test]
    fn a_film_whose_row_became_another_one_writes_nothing_to_it() {
        for name in ["Moonfall (2022)", "[REC]"] {
            let (conn, p, id) = library("Arrival (2016)", "vod");
            let mut session = Session::new(1, id, &row(&conn, id), vec![]);
            rename(&conn, id, name);
            // The film that took the row over is saved, or cannot be
            let _ = save_channel(&conn, id, false, "2026-12-28T10:00:00.000Z");
            let saved = watch_later::list(&conn, p).unwrap();
            assert_eq!(seen_at(&conn, &mut session, 50.0).unwrap(), None);
            assert_eq!(seen_at(&conn, &mut session, 95.0).unwrap(), None);
            assert!(list(&conn, p).unwrap().is_empty(), "{name}");
            assert_eq!(watch_later::list(&conn, p).unwrap(), saved);
        }
    }

    #[test]
    fn a_film_whose_row_is_gone_writes_nothing() {
        let (conn, p, id) = library("Arrival (2016)", "vod");
        let mut session = Session::new(1, id, &row(&conn, id), vec![]);
        conn.execute("DELETE FROM channels", []).unwrap();
        assert_eq!(seen_at(&conn, &mut session, 95.0).unwrap(), None);
        assert!(list(&conn, p).unwrap().is_empty());
    }

    #[test]
    fn a_changed_quality_tag_is_the_same_film() {
        let (conn, p, id) = library("Arrival (2016) HD", "vod");
        let saved = save(&conn, p, id);
        let mut session = Session::new(1, id, &row(&conn, id), vec![]);
        rename(&conn, id, "Arrival (2016) 4K");
        assert_eq!(seen_at(&conn, &mut session, 95.0).unwrap(), Some(saved));
        assert!(list(&conn, p).unwrap()[0].watched);
    }

    #[test]
    fn a_name_without_a_cache_key_is_a_title_too() {
        let (conn, p, id) = library("[REC] (2007)", "vod");
        assert!(cache_key_for(&row(&conn, id)).is_none());
        let mut session = Session::new(1, id, &row(&conn, id), vec![]);
        seen_at(&conn, &mut session, 50.0).unwrap();
        assert_eq!(list(&conn, p).unwrap().len(), 1);
    }

    #[test]
    fn episodes_go_to_the_series_they_were_started_from() {
        let (conn, p, id) = library("Dark", "series");
        let queue = vec!["e1".to_string(), "e2".to_string()];
        let mut session = Session::new(1, id, &row(&conn, id), queue);
        seen_at(&conn, &mut session, 50.0).unwrap();
        let before = list(&conn, p).unwrap();
        assert_eq!(before.len(), 1);

        rename(&conn, id, "1899");
        // On to the next episode: both the mark and the position are Dark's
        let writes = step(&mut session, snap(600.0, Some(2400.0), 1));
        assert_eq!(writes.len(), 2);
        super::apply(&conn, &session.title, &writes, 300).unwrap();
        assert_eq!(list(&conn, p).unwrap(), before);
    }

    /// Marks a saved film by hand after `percent` of it, if any, was played,
    /// and returns what left the list with the progress from before the mark.
    fn mark_saved(
        conn: &Connection,
        playlist_id: i64,
        id: i64,
        percent: Option<f64>,
    ) -> (SavedTitle, Vec<WatchProgress>) {
        save(conn, playlist_id, id);
        if let Some(percent) = percent {
            play_to(conn, &mut film(id), percent);
        }
        let before = list(conn, playlist_id).unwrap();
        let removed = set_watched(conn, id, "", true, 500).unwrap().unwrap();
        (removed, before)
    }

    #[test]
    fn undo_of_a_mark_keeps_where_the_film_was_left() {
        let (conn, p, id) = library("Heat (1995)", "vod");
        let (removed, before) = mark_saved(&conn, p, id, Some(40.0));
        restore(&conn, removed, Some(id)).unwrap();
        let after = list(&conn, p).unwrap();
        let kept = |rows: &[WatchProgress]| -> Vec<_> {
            rows.iter()
                .map(|r| (r.position_secs, r.duration_secs, r.watched, r.played_at))
                .collect()
        };
        assert_eq!(kept(&after), kept(&before));
        assert_eq!(kept(&after), [(2400.0, 6000.0, false, Some(100))]);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn undo_of_a_mark_removes_the_row_the_mark_made() {
        let (conn, p, id) = library("Heat (1995)", "vod");
        let (removed, before) = mark_saved(&conn, p, id, None);
        assert!(before.is_empty());
        restore(&conn, removed, Some(id)).unwrap();
        assert!(list(&conn, p).unwrap().is_empty());
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn undo_of_a_mark_leaves_what_playback_finished_since() {
        let (conn, p, id) = library("Heat (1995)", "vod");
        let (removed, _) = mark_saved(&conn, p, id, Some(40.0));
        play_to(&conn, &mut film(id), 95.0);
        restore(&conn, removed, Some(id)).unwrap();
        assert!(list(&conn, p).unwrap()[0].watched);
    }

    #[test]
    fn undo_of_a_mark_leaves_the_film_that_took_the_row_over_alone() {
        let (conn, p, id) = library("Heat (1995)", "vod");
        let (removed, _) = mark_saved(&conn, p, id, Some(40.0));
        rename(&conn, id, "Moonfall (2022)");
        let before = list(&conn, p).unwrap();
        restore(&conn, removed, Some(id)).unwrap();
        assert_eq!(list(&conn, p).unwrap(), before);
        assert!(is_saved(&conn, p));
    }

    #[test]
    fn a_mark_is_not_taken_back_when_the_title_cannot_be_put_back() {
        let (conn, p, id) = library("Heat (1995)", "vod");
        let (removed, _) = mark_saved(&conn, p, id, Some(40.0));
        let before = list(&conn, p).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER refuse BEFORE INSERT ON watch_later
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
        assert!(restore(&conn, removed, Some(id)).is_err());
        assert_eq!(list(&conn, p).unwrap(), before);
    }
}
