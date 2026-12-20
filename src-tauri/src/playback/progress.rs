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
use rusqlite::{params, Connection};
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
    /// The queued episodes' ids in playlist order; empty for a film.
    pub episodes: Vec<String>,
    /// The playlist entry seen last, to notice MPV moving to the next episode.
    pub last_playlist_pos: usize,
    /// Whether MPV was seen playing that entry (it knew its length). An
    /// entry it could not open is moved on from without ever playing.
    pub last_entry_played: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Write {
    Progress {
        channel_id: i64,
        episode_id: String,
        position: f64,
        duration: f64,
    },
    Watched {
        channel_id: i64,
        episode_id: String,
    },
}

/// The writes one snapshot calls for. An episode MPV was seen playing and
/// then moved on to the next from (it ended, or Next) is watched; one it
/// never played (it could not open it) is not. A jump of more than one
/// episode (the episode list, or the player settling on the entry it starts
/// at in a queue of the whole series) marks nothing. The current file's position is
/// kept once it is past the first half minute. Nothing without a length (a
/// live stream, or a file still opening).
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
        if snap.position >= MIN_POSITION_SECS {
            writes.push(Write::Progress {
                channel_id: session.channel_id,
                episode_id,
                position: snap.position.min(duration),
                duration,
            });
        }
    }
    writes
}

/// Apply writes. Watched sticks: watching again from the start keeps the mark.
pub fn apply(conn: &Connection, writes: &[Write], now: i64) -> rusqlite::Result<()> {
    for write in writes {
        match write {
            Write::Progress {
                channel_id,
                episode_id,
                position,
                duration,
            } => {
                let watched = *position >= duration * WATCHED_FRACTION;
                conn.execute(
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
            }
            Write::Watched {
                channel_id,
                episode_id,
            } => {
                conn.execute(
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
    Ok(())
}

/// Mark a title watched by hand, or forget it altogether (unwatched: no
/// progress either). Leaves `played_at` alone.
pub fn set_watched(
    conn: &Connection,
    channel_id: i64,
    episode_id: &str,
    watched: bool,
    now: i64,
) -> rusqlite::Result<()> {
    if watched {
        conn.execute(
            "INSERT INTO watch_progress
                (channel_id, episode_id, position_secs, duration_secs, watched, updated_at)
             VALUES (?1, ?2, 0, 0, 1, ?3)
             ON CONFLICT (channel_id, episode_id) DO UPDATE SET
                watched = 1, updated_at = excluded.updated_at",
            params![channel_id, episode_id, now],
        )?;
    } else {
        conn.execute(
            "DELETE FROM watch_progress WHERE channel_id = ?1 AND episode_id = ?2",
            params![channel_id, episode_id],
        )?;
    }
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
    use crate::db::test_helpers::{create_test_channel, create_test_playlist, setup_test_db};

    fn snap(position: f64, duration: Option<f64>, playlist_pos: usize) -> Snapshot {
        Snapshot {
            position,
            duration,
            playlist_pos,
        }
    }

    fn film(channel_id: i64) -> Session {
        Session {
            id: 1,
            channel_id,
            episodes: vec![],
            last_playlist_pos: 0,
            last_entry_played: false,
        }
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
                duration: 6000.0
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
                    duration: 2400.0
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
}
