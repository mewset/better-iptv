//! Watch progress commands, and the recording the playback commands and the
//! background task share (`playback::progress`).

use crate::commands::with_db;
use crate::db::models::Channel;
use crate::db::watch_later::SavedTitle;
use crate::error::AppError;
use crate::playback::ipc::{self, Snapshot};
use crate::playback::progress::{self, Session, WatchProgress};
use crate::state::AppState;
use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, State};

/// How often the background task asks MPV where it is.
pub const RECORD_EVERY: Duration = Duration::from_secs(5);

/// Carries the `SavedTitle` that left the watch later list because playback
/// finished it.
pub const WATCHED_EVENT: &str = "watch-later-watched";

/// The longest a save holds anything up. A player that is alive but does not
/// answer must not hang Stop or the next start: on Windows a pipe read has no
/// timeout of its own, so the wait is bounded here, the same on every system.
const RECORD_DEADLINE: Duration = Duration::from_secs(2);

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Ask MPV where it is and save it for the session playing. Returns the film
/// that left the watch later list. A snapshot taken while the session changed
/// is dropped: it may come from the new player.
fn record(
    pool: &Pool<SqliteConnectionManager>,
    watching: &Mutex<Option<Session>>,
    snapshot: impl FnOnce() -> Option<Snapshot>,
) -> Result<Option<SavedTitle>, AppError> {
    let Some(mut seen) = watching.lock().ok().and_then(|guard| guard.clone()) else {
        return Ok(None);
    };
    let Some(snap) = snapshot() else {
        return Ok(None);
    };
    let writes = progress::step(&mut seen, snap);
    let title = seen.title.clone();
    // The session keeps what was seen even if saving it fails: the next
    // snapshot is compared with where the player was, not with what is stored
    match watching.lock() {
        Ok(mut guard) => match guard.as_mut() {
            Some(current) if current.id == seen.id => *current = seen,
            _ => return Ok(None),
        },
        Err(_) => return Ok(None),
    }
    if writes.is_empty() {
        return Ok(None);
    }
    Ok(progress::apply(&*pool.get()?, &title, &writes, now())?)
}

fn record_blocking(state: &AppState) {
    match record(&state.pool, &state.watching, || {
        ipc::snapshot(&ipc::socket_path())
    }) {
        Ok(Some(title)) => {
            if let Err(e) = state.app.emit(WATCHED_EVENT, title) {
                log::warn!("Failed to emit {WATCHED_EVENT}: {e}");
            }
        }
        Ok(None) => {}
        Err(e) => log::warn!("Could not save watch progress: {e}"),
    }
}

/// Save where the current session is now, waiting at most `RECORD_DEADLINE`.
pub async fn record_now(state: &AppState) {
    let recorder = state.clone();
    in_turn(&state.recording, RECORD_DEADLINE, move || {
        record_blocking(&recorder)
    })
    .await;
}

/// Runs `record` when the one before it is done. The deadline covers the wait
/// for its turn too, and one that never got its turn is not run. One that is
/// past the deadline goes on in the background and keeps its turn; `record`
/// drops its snapshot if the session has changed by the time the player answers.
async fn in_turn(
    turns: &Arc<tokio::sync::Mutex<()>>,
    deadline: Duration,
    record: impl FnOnce() + Send + 'static,
) {
    let turns = turns.clone();
    let recorded = tokio::time::timeout(deadline, async move {
        let turn = turns.lock_owned().await;
        tokio::task::spawn_blocking(move || {
            let _turn = turn;
            record();
        })
        .await
    });
    if recorded.await.is_err() {
        log::warn!("The player did not say where it is in time; going on without it");
    }
}

/// Before MPV is replaced or stopped: save the session's last position and
/// end it, so a snapshot of the next player is never put down to it.
pub async fn end_session(state: &AppState) {
    record_now(state).await;
    clear_session(state);
}

/// Clear the previous session only after a start has replaced the main player.
pub fn clear_session(state: &AppState) {
    if let Ok(mut guard) = state.watching.lock() {
        *guard = None;
    }
}

/// After MPV started a film (`channel`) or episodes of a series (its
/// `channel`): track them. The row is the one read when they were started.
pub fn begin_session(state: &AppState, channel: &Channel, episodes: Vec<String>) {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let Some(channel_id) = channel.id else {
        return;
    };
    if let Ok(mut guard) = state.watching.lock() {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        *guard = Some(Session::new(id, channel_id, channel, episodes));
    }
}

/// Records the session every few seconds, for as long as the app runs. A
/// tick is skipped while another recording still waits on the player.
pub async fn run_recorder(state: AppState) {
    let mut tick = tokio::time::interval(RECORD_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        if state.recording.try_lock().is_ok() {
            record_now(&state).await;
        }
    }
}

/// Every title with progress in a profile, most recently watched first.
#[tauri::command]
pub async fn get_watch_progress(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<Vec<WatchProgress>, AppError> {
    with_db(&state.pool, move |conn| {
        Ok(progress::list(conn, playlist_id)?)
    })
    .await
}

/// Mark a film (no episode id) or an episode watched, or forget it. Answers
/// with the film that left the watch later list for it.
#[tauri::command]
pub async fn set_watched(
    state: State<'_, AppState>,
    channel_id: i64,
    episode_id: Option<String>,
    watched: bool,
) -> Result<Option<SavedTitle>, AppError> {
    with_db(&state.pool, move |conn| {
        let episode = episode_id.unwrap_or_default();
        Ok(progress::set_watched(
            conn,
            channel_id,
            &episode,
            watched,
            now(),
        )?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::watch_later::save_channel;
    use crate::db::queries;
    use crate::db::test_helpers::{create_test_channel, create_test_playlist};
    use crate::epg::test_support::{pool_in, TestDir};
    use std::sync::mpsc;

    const SAVED_AT: &str = "2026-12-28T10:00:00.000Z";

    #[tokio::test]
    async fn recordings_are_stored_in_the_order_they_were_taken() {
        let turns = Arc::default();
        let stored = Arc::new(Mutex::new(Vec::new()));
        let (older, newer) = (stored.clone(), stored.clone());
        let deadline = Duration::from_secs(30);
        tokio::join!(
            in_turn(&turns, deadline, move || {
                std::thread::sleep(Duration::from_millis(100));
                older.lock().unwrap().push(89);
            }),
            in_turn(&turns, deadline, move || newer.lock().unwrap().push(91)),
        );
        assert_eq!(*stored.lock().unwrap(), [89, 91]);
    }

    #[tokio::test]
    async fn a_player_that_does_not_answer_holds_nothing_up_past_the_deadline() {
        let turns = Arc::default();
        let deadline = Duration::from_millis(50);
        let (answer, player) = mpsc::channel::<()>();
        // A tick, whose read has no timeout of its own
        in_turn(&turns, deadline, move || {
            let _ = player.recv();
        })
        .await;
        // Stop, meanwhile: it returns though the tick still waits
        let ran = Arc::new(Mutex::new(false));
        let stop = ran.clone();
        in_turn(&turns, deadline, move || *stop.lock().unwrap() = true).await;
        assert!(turns.try_lock().is_err(), "the tick keeps its turn");

        // The player is killed, which ends the read
        drop(answer);
        in_turn(&turns, Duration::from_secs(30), || {}).await;
        assert!(!*ran.lock().unwrap(), "given up, not run later");
    }

    fn at(percent: f64) -> impl FnOnce() -> Option<Snapshot> {
        move || {
            Some(Snapshot {
                position: percent * 60.0,
                duration: Some(6000.0),
                playlist_pos: 0,
            })
        }
    }

    /// A saved film and the session playing it.
    fn saved_film(dir: &TestDir) -> (Pool<SqliteConnectionManager>, Session) {
        let pool = pool_in(dir, 1);
        let conn = pool.get().unwrap();
        let playlist_id = create_test_playlist(&conn, "One");
        let channel_id = create_test_channel(&conn, playlist_id, "Heat (1995)");
        conn.execute("UPDATE channels SET content_type = 'vod'", [])
            .unwrap();
        save_channel(&conn, channel_id, false, SAVED_AT).unwrap();
        let channel = queries::get_channel_by_id(&conn, channel_id)
            .unwrap()
            .unwrap();
        let session = Session::new(1, channel_id, &channel, Vec::new());
        (pool, session)
    }

    #[test]
    fn a_film_is_finished_once_in_a_session() {
        let dir = TestDir::new("progress-once");
        let (pool, session) = saved_film(&dir);
        let watching = Mutex::new(Some(session));
        assert_eq!(record(&pool, &watching, at(89.0)).unwrap(), None);
        let removed = record(&pool, &watching, at(91.0)).unwrap();
        assert_eq!(removed.unwrap().title, "Heat (1995)");
        assert!(watching.lock().unwrap().as_ref().unwrap().film_past_end);
    }

    /// Records a snapshot whose write is refused.
    fn record_refused(
        pool: &Pool<SqliteConnectionManager>,
        watching: &Mutex<Option<Session>>,
        snapshot: impl FnOnce() -> Option<Snapshot>,
    ) {
        let execute = |sql: &str| pool.get().unwrap().execute_batch(sql).unwrap();
        execute(
            "CREATE TRIGGER refuse BEFORE INSERT ON watch_progress
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        );
        assert!(record(pool, watching, snapshot).is_err());
        execute("DROP TRIGGER refuse");
    }

    #[test]
    fn a_film_taken_back_is_finished_again_though_that_was_not_saved() {
        let dir = TestDir::new("progress-film-refused");
        let (pool, session) = saved_film(&dir);
        let channel_id = session.channel_id;
        let watching = Mutex::new(Some(session));
        assert!(record(&pool, &watching, at(95.0)).unwrap().is_some());
        save_channel(&pool.get().unwrap(), channel_id, false, SAVED_AT).unwrap();
        record_refused(&pool, &watching, at(50.0));
        assert!(record(&pool, &watching, at(95.0)).unwrap().is_some());
    }

    #[test]
    fn going_back_an_episode_marks_none_watched_though_the_jump_was_not_saved() {
        let dir = TestDir::new("progress-episode-refused");
        let (pool, session) = saved_film(&dir);
        let watching = Mutex::new(Some(Session {
            episodes: ["e1", "e2", "e3"].map(String::from).to_vec(),
            ..session
        }));
        let entry = |playlist_pos| {
            move || {
                Some(Snapshot {
                    playlist_pos,
                    ..at(10.0)().unwrap()
                })
            }
        };
        record(&pool, &watching, entry(0)).unwrap();
        record_refused(&pool, &watching, entry(2));
        record(&pool, &watching, entry(1)).unwrap();
        let rows = progress::list(&pool.get().unwrap(), 1).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|row| !row.watched), "{rows:?}");
    }

    #[test]
    fn a_film_that_took_over_the_row_stays_on_the_list() {
        let dir = TestDir::new("progress-row-taken");
        let (pool, session) = saved_film(&dir);
        let watching = Mutex::new(Some(session));
        pool.get()
            .unwrap()
            .execute_batch(
                "UPDATE channels SET name = 'Ronin (1998)';
                 UPDATE watch_later SET title = 'Ronin', lib_title = 'ronin', lib_year = 1998;",
            )
            .unwrap();
        assert_eq!(record(&pool, &watching, at(95.0)).unwrap(), None);
        let conn = pool.get().unwrap();
        assert_eq!(crate::db::watch_later::list(&conn, 1).unwrap().len(), 1);
        assert!(progress::list(&conn, 1).unwrap().is_empty());
    }

    #[test]
    fn a_snapshot_taken_while_the_session_changed_is_dropped() {
        let dir = TestDir::new("progress-changed");
        let (pool, session) = saved_film(&dir);
        let next = Session {
            id: 2,
            ..session.clone()
        };
        let watching = Mutex::new(Some(session));
        let removed = record(&pool, &watching, || {
            *watching.lock().unwrap() = Some(next.clone());
            at(95.0)()
        });
        assert_eq!(removed.unwrap(), None);
        assert_eq!(*watching.lock().unwrap(), Some(next));
    }
}
