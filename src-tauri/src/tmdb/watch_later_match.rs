//! Looks for the saved titles the library does not have. Rows a provider adds
//! usually have no TMDB match until they are shown, so the few that carry a
//! waiting title's name are searched here, in the background.

use crate::commands::tmdb::group_jobs;
use crate::commands::watch_later::library_of;
use crate::commands::with_db;
use crate::db::models::{LibraryChannel, TmdbKey, TmdbRow};
use crate::db::queries;
use crate::db::watch_later::{self, SavedTitle};
use crate::error::AppError;
use crate::state::AppState;
use crate::tmdb::enrich::{
    active_playlist_id, claim_key, row_is_fresh, search_and_store, EnrichJob,
};
use crate::tmdb::keys::{handle_unauthorized, read_key_settings, resolve_key};
use crate::tmdb::session::TmdbSession;
use crate::tmdb::title_keys::TitleKeys;
use crate::tmdb::{Kind, TmdbClient, TmdbError};
use crate::watch_later_domain::{channel_ids, rows_named_as, rows_to_search, settled};
use chrono::{DateTime, Datelike, Utc};
use log::{debug, warn};
use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

pub const CHANGED_EVENT: &str = "watch-later-changed";

/// A new title's names are rare in a library, so this is only reached when
/// many titles wait. The next run goes on where this one stopped.
const MAX_SEARCHES: usize = 10;

#[derive(Serialize, Clone)]
struct ChangedEvent {
    playlist_id: i64,
}

/// The saved titles the library lacks, with the library they were looked for in.
struct Missing {
    titles: Vec<SavedTitle>,
    rows: Vec<LibraryChannel>,
    ids: HashMap<TmdbKey, i64>,
}

/// A search for one library title, and when the title it may be was saved.
struct Search {
    job: EnrichJob,
    saved_at: String,
}

/// Look for a profile's missing titles (`None`: the active profile) without
/// holding up the caller.
pub fn schedule_watch_later_match(app: AppHandle, playlist_id: Option<i64>) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = match_missing(&app, playlist_id).await {
            warn!("Watch later matching failed: {e}");
        }
    });
}

async fn match_missing(app: &AppHandle, playlist_id: Option<i64>) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let pool = state.pool.clone();
    let session: Arc<TmdbSession> = state.tmdb.clone();
    let playlist_id = match playlist_id {
        Some(id) => id,
        None => match with_db(&pool, |conn| Ok(active_playlist_id(conn)?)).await? {
            Some(id) => id,
            None => return Ok(()),
        },
    };
    let tmdb = session.clone();
    let missing = with_db(&pool, move |conn| {
        missing_titles(conn, &tmdb.title_keys, playlist_id)
    })
    .await?;
    let Some(mut missing) = missing else {
        return Ok(());
    };
    fetch_translations(&pool, &session, &mut missing.titles).await?;
    let searches = with_db(&pool, move |conn| plan_searches(conn, missing)).await?;
    let stored = run_searches(&pool, &session, searches, |job| {
        let (pool, session) = (pool.clone(), session.clone());
        async move { search_and_store(&pool, &session, &job.key, &job.query, job.kind).await }
    })
    .await;
    if stored {
        if let Err(e) = app.emit(CHANGED_EVENT, ChangedEvent { playlist_id }) {
            warn!("Failed to emit {CHANGED_EVENT}: {e}");
        }
    }
    Ok(())
}

/// `None` when nothing is missing, or while TMDB is off.
fn missing_titles(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
) -> Result<Option<Missing>, AppError> {
    let stored = watch_later::list(conn, playlist_id)?;
    if stored.is_empty() || !read_key_settings(conn)?.enabled {
        return Ok(None);
    }
    let (rows, ids) = library_of(conn, keys, playlist_id, &stored)?;
    let mut titles = settled(stored, &ids);
    let channels = channel_ids(&titles, &rows, &ids);
    titles.retain(|t| t.tmdb_id.is_some() && !channels.contains_key(&t.id));
    Ok((!titles.is_empty()).then_some(Missing { titles, rows, ids }))
}

/// Fill in the names the titles go by in other languages, once per title.
/// Stops at the first request that fails; the next run tries again.
async fn fetch_translations(
    pool: &Pool<SqliteConnectionManager>,
    session: &TmdbSession,
    titles: &mut [SavedTitle],
) -> Result<(), AppError> {
    if titles.iter().all(|t| !t.alt_titles.is_empty()) {
        return Ok(());
    }
    let Some(resolved) = resolve_key(pool, session).await? else {
        return Ok(());
    };
    let client = TmdbClient::new(&resolved.key);
    for t in titles.iter_mut().filter(|t| t.alt_titles.is_empty()) {
        let (Some(tmdb_id), Some(kind)) = (t.tmdb_id, Kind::from_content_type(&t.content_type))
        else {
            continue;
        };
        let mut names = match client.translations(kind, tmdb_id).await {
            Ok(names) => names,
            Err(e) => {
                debug!("TMDB translations of {tmdb_id} failed: {e}");
                if e == TmdbError::Unauthorized {
                    handle_unauthorized(pool, session, &resolved).await?;
                }
                break;
            }
        };
        if names.is_empty() {
            // Its own name says that they were fetched
            names.push(t.title.clone());
        }
        t.alt_titles = names.clone();
        let id = t.id;
        with_db(pool, move |conn| {
            Ok(watch_later::set_alt_titles(conn, id, &names)?)
        })
        .await?;
    }
    Ok(())
}

/// One search per library title that may be a missing one, for the title
/// saved last first.
fn plan_searches(conn: &Connection, missing: Missing) -> Result<Vec<Search>, AppError> {
    let Missing { titles, rows, ids } = missing;
    let this_year = Utc::now().year();
    let rows = rows_named_as(&titles, rows, this_year);
    let mut searches = Vec::new();
    for t in &titles {
        let channels =
            queries::get_channels_by_ids(conn, &rows_to_search(t, &rows, &ids, this_year))?;
        searches.extend(group_jobs(&channels).into_iter().map(|job| Search {
            job,
            saved_at: t.added_at.clone(),
        }));
    }
    Ok(searches)
}

/// Whether `key` is unmatched and TMDB has not been asked since the title was
/// saved, or so long ago that it may know more now.
fn needs_search(conn: &Connection, key: &TmdbKey, saved_at: &str) -> Result<bool, AppError> {
    let Some(row) = queries::get_tmdb_row(conn, key)? else {
        return Ok(true);
    };
    if row.manual || row.tmdb_id.is_some() {
        return Ok(false);
    }
    let time = |stamp: &str| DateTime::parse_from_rfc3339(stamp).ok();
    let before_the_save = time(&row.searched_at) < time(saved_at);
    Ok(before_the_save || !row_is_fresh(conn, key)?)
}

/// Runs the searches one at a time, `MAX_SEARCHES` at most, until one gets no
/// answer. True when at least one result was stored. `search` is injected so
/// tests can count it.
async fn run_searches<F, Fut>(
    pool: &Pool<SqliteConnectionManager>,
    session: &TmdbSession,
    searches: Vec<Search>,
    search: F,
) -> bool
where
    F: Fn(EnrichJob) -> Fut,
    Fut: Future<Output = Result<Option<TmdbRow>, AppError>>,
{
    let mut stored = 0;
    for Search { job, saved_at } in searches {
        if stored == MAX_SEARCHES {
            break;
        }
        let claim = claim_key(&job.key);
        if !session.try_claim(&claim) {
            continue;
        }
        // Asked under the claim: the answer may have been stored since the plan
        let key = job.key.clone();
        let needed = with_db(pool, move |conn| needs_search(conn, &key, &saved_at)).await;
        let result = match needed {
            Ok(true) => search(job).await,
            Ok(false) => {
                session.release(&claim);
                continue;
            }
            Err(e) => Err(e),
        };
        session.release(&claim);
        match result {
            Ok(Some(_)) => stored += 1,
            Ok(None) => break,
            Err(e) => {
                warn!("Watch later search failed: {e}");
                break;
            }
        }
    }
    stored > 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::Channel;
    use crate::db::mutations::{create_channel, set_setting, set_tmdb_manual, upsert_tmdb_search};
    use crate::db::schema::init_schema;
    use crate::db::test_helpers::create_test_playlist;
    use crate::db::watch_later::SavedState;
    use crate::tmdb::keys::TMDB_ENABLED_KEY;
    use std::cell::RefCell;

    const SAVED: &str = "2026-12-28T10:00:00.000Z";

    type TestPool = Pool<SqliteConnectionManager>;

    fn pool() -> (TestPool, i64) {
        let pool = Pool::builder()
            .max_size(1)
            .build(SqliteConnectionManager::memory())
            .unwrap();
        let conn = pool.get().unwrap();
        init_schema(&conn).unwrap();
        let playlist_id = create_test_playlist(&conn, "Test");
        drop(conn);
        (pool, playlist_id)
    }

    fn add_film(pool: &TestPool, playlist_id: i64, name: &str) -> i64 {
        let channel = Channel {
            id: None,
            playlist_id,
            name: name.into(),
            url: "http://x".into(),
            logo: None,
            group_name: None,
            epg_id: None,
            tvg_name: None,
            content_type: "vod".into(),
            is_favorite: false,
            sort_order: 0,
            category_order: 0,
            created_at: None,
            rating: None,
        };
        create_channel(&pool.get().unwrap(), &channel).unwrap()
    }

    fn save(pool: &TestPool, playlist_id: i64, tmdb_id: Option<i64>, title: &str) {
        let t = SavedTitle {
            id: 0,
            playlist_id,
            content_type: "vod".into(),
            tmdb_id,
            lib_key: None,
            title: title.into(),
            original_title: None,
            year: None,
            alt_titles: vec![title.into()],
            poster_path: None,
            four_k: false,
            state: SavedState::Waiting,
            added_at: SAVED.into(),
        };
        watch_later::insert(&pool.get().unwrap(), &t).unwrap();
    }

    fn row(key: &TmdbKey, tmdb_id: Option<i64>, searched_at: String) -> TmdbRow {
        TmdbRow {
            key: key.clone(),
            tmdb_id,
            manual: false,
            title: None,
            original_title: None,
            release_year: None,
            rating: None,
            vote_count: None,
            poster_path: None,
            backdrop_path: None,
            overview: None,
            genre_ids: None,
            runtime_minutes: None,
            genres: None,
            cast_json: None,
            trailer_youtube_key: None,
            searched_at,
            details_fetched_at: None,
        }
    }

    fn key(title: &str) -> TmdbKey {
        TmdbKey {
            title: title.into(),
            year: 0,
            content_type: "vod".into(),
        }
    }

    fn plan(pool: &TestPool, playlist_id: i64) -> Vec<Search> {
        let conn = pool.get().unwrap();
        match missing_titles(&conn, &TitleKeys::default(), playlist_id).unwrap() {
            Some(missing) => plan_searches(&conn, missing).unwrap(),
            None => Vec::new(),
        }
    }

    /// One run in which TMDB knows none of the names: the titles searched,
    /// and whether anything was stored. `None` answers after `answers` searches.
    async fn run(pool: &TestPool, playlist_id: i64, answers: usize) -> (Vec<String>, bool) {
        let session = TmdbSession::default();
        let asked = RefCell::new(Vec::new());
        let stored = run_searches(pool, &session, plan(pool, playlist_id), |job| {
            asked.borrow_mut().push(job.key.title.clone());
            let answered = asked.borrow().len() <= answers;
            let pool = pool.clone();
            async move {
                if !answered {
                    return Ok(None);
                }
                let miss = row(&job.key, None, Utc::now().to_rfc3339());
                let conn = pool.get()?;
                upsert_tmdb_search(&conn, &miss)?;
                Ok(Some(miss))
            }
        })
        .await;
        assert!(asked
            .borrow()
            .iter()
            .all(|title| session.try_claim(&claim_key(&key(title)))));
        (asked.into_inner(), stored)
    }

    #[tokio::test]
    async fn a_miss_is_not_searched_again_on_the_next_run() {
        let (pool, playlist_id) = pool();
        add_film(&pool, playlist_id, "Heat");
        save(&pool, playlist_id, Some(949), "Heat");
        assert_eq!(
            run(&pool, playlist_id, 99).await,
            (vec!["heat".to_string()], true)
        );
        assert_eq!(run(&pool, playlist_id, 99).await, (vec![], false));
    }

    #[tokio::test]
    async fn a_run_stops_at_the_first_search_without_an_answer() {
        let (pool, playlist_id) = pool();
        for (id, title) in [(1, "Heat"), (2, "Ronin"), (3, "Collateral")] {
            add_film(&pool, playlist_id, title);
            save(&pool, playlist_id, Some(id), title);
        }
        let (asked, stored) = run(&pool, playlist_id, 1).await;
        assert_eq!((asked.len(), stored), (2, true));
        let (asked, stored) = run(&pool, playlist_id, 0).await;
        assert_eq!((asked.len(), stored), (1, false));
    }

    #[tokio::test]
    async fn a_run_makes_ten_searches_and_the_next_goes_on() {
        let (pool, playlist_id) = pool();
        for id in 1..=12 {
            let title = format!("Film number {id}");
            add_film(&pool, playlist_id, &title);
            save(&pool, playlist_id, Some(id), &title);
        }
        assert_eq!(run(&pool, playlist_id, 99).await.0.len(), 10);
        assert_eq!(run(&pool, playlist_id, 99).await.0.len(), 2);
    }

    #[tokio::test]
    async fn a_title_being_searched_elsewhere_is_left_to_that_search() {
        let (pool, playlist_id) = pool();
        add_film(&pool, playlist_id, "Heat");
        save(&pool, playlist_id, Some(949), "Heat");
        let session = TmdbSession::default();
        assert!(session.try_claim(&claim_key(&key("heat"))));
        let stored = run_searches(
            &pool,
            &session,
            plan(&pool, playlist_id),
            |job| async move { panic!("searched {job:?}") },
        )
        .await;
        assert!(!stored);
        assert!(!session.try_claim(&claim_key(&key("heat"))), "still theirs");
    }

    #[test]
    fn a_miss_from_before_the_save_or_an_old_one_is_searched_again() {
        let (pool, _) = pool();
        let conn = pool.get().unwrap();
        let heat = key("heat");
        let now = Utc::now();
        let ago = |days| (now - chrono::Duration::days(days)).to_rfc3339();
        assert!(
            needs_search(&conn, &heat, &ago(1)).unwrap(),
            "never searched"
        );

        upsert_tmdb_search(&conn, &row(&heat, None, ago(2))).unwrap();
        assert!(needs_search(&conn, &heat, &ago(1)).unwrap());
        assert!(!needs_search(&conn, &heat, &ago(3)).unwrap());

        upsert_tmdb_search(&conn, &row(&heat, None, ago(8))).unwrap();
        assert!(needs_search(&conn, &heat, &ago(9)).unwrap(), "stale");

        upsert_tmdb_search(&conn, &row(&heat, Some(1), ago(2))).unwrap();
        assert!(!needs_search(&conn, &heat, &ago(1)).unwrap(), "matched");
        set_tmdb_manual(&conn, &heat, None, &ago(2)).unwrap();
        assert!(!needs_search(&conn, &heat, &ago(1)).unwrap(), "manual");
    }

    #[test]
    fn only_titles_with_an_id_and_no_rows_are_looked_for() {
        let (pool, playlist_id) = pool();
        for title in ["Heat", "Ronin", "Collateral"] {
            add_film(&pool, playlist_id, title);
        }
        save(&pool, playlist_id, Some(949), "Heat");
        save(&pool, playlist_id, Some(8195), "Ronin");
        save(&pool, playlist_id, None, "Collateral");
        let conn = pool.get().unwrap();
        set_tmdb_manual(&conn, &key("ronin"), Some(8195), SAVED).unwrap();
        let missing = missing_titles(&conn, &TitleKeys::default(), playlist_id)
            .unwrap()
            .unwrap();
        let titles: Vec<_> = missing.titles.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, ["Heat"]);
    }

    #[test]
    fn nothing_is_looked_for_while_tmdb_is_off() {
        let (pool, playlist_id) = pool();
        add_film(&pool, playlist_id, "Heat");
        save(&pool, playlist_id, Some(949), "Heat");
        set_setting(&pool.get().unwrap(), TMDB_ENABLED_KEY, "0").unwrap();
        assert!(plan(&pool, playlist_id).is_empty());
    }
}
