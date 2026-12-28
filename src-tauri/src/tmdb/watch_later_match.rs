//! Looks for the saved titles the library does not have. Rows a provider adds
//! usually have no TMDB match until they are shown, so the few that carry a
//! waiting title's name are searched here, in the background.

use crate::commands::tmdb::cache_key_for;
use crate::commands::watch_later::{settled_list, CurrentList};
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
use crate::watch_later_domain::{rows_named_as, rows_to_search};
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

/// How many requests of each kind, translations and searches, one run makes:
/// the key may be shared by everyone. Only reached when many titles wait, and
/// the next run goes on where this one stopped.
const MAX_REQUESTS: usize = 10;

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

/// A search for one library title that may be a saved one.
struct Search {
    title_id: i64,
    tmdb_id: i64,
    saved_at: String,
    channel_id: i64,
    key: TmdbKey,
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
    let stored = match_titles(
        &pool,
        &session,
        playlist_id,
        |kind, tmdb_id| {
            let (pool, session) = (pool.clone(), session.clone());
            async move { translations_of(&pool, &session, kind, tmdb_id).await }
        },
        |job| {
            let (pool, session) = (pool.clone(), session.clone());
            async move { search_and_store(&pool, &session, &job.key, &job.query, job.kind).await }
        },
    )
    .await?;
    if stored {
        if let Err(e) = app.emit(CHANGED_EVENT, ChangedEvent { playlist_id }) {
            warn!("Failed to emit {CHANGED_EVENT}: {e}");
        }
    }
    Ok(())
}

/// The titles TMDB has for a film or series; `None` when it did not answer.
async fn translations_of(
    pool: &Pool<SqliteConnectionManager>,
    session: &TmdbSession,
    kind: Kind,
    tmdb_id: i64,
) -> Result<Option<Vec<String>>, AppError> {
    let Some(resolved) = resolve_key(pool, session).await? else {
        return Ok(None);
    };
    match TmdbClient::new(&resolved.key)
        .translations(kind, tmdb_id)
        .await
    {
        Ok(names) => Ok(Some(names)),
        Err(e) => {
            debug!("TMDB translations of {tmdb_id} failed: {e}");
            if e == TmdbError::Unauthorized {
                handle_unauthorized(pool, session, &resolved).await?;
            }
            Ok(None)
        }
    }
}

/// One run for one profile. True when at least one search result was stored.
/// The library and the list may change while it waits for TMDB, so each
/// request is preceded by a look at whether it still has a purpose. The two
/// requests are injected so tests can count them.
async fn match_titles<T, TFut, S, SFut>(
    pool: &Pool<SqliteConnectionManager>,
    session: &Arc<TmdbSession>,
    playlist_id: i64,
    translations: T,
    search: S,
) -> Result<bool, AppError>
where
    T: Fn(Kind, i64) -> TFut,
    TFut: Future<Output = Result<Option<Vec<String>>, AppError>>,
    S: Fn(EnrichJob) -> SFut,
    SFut: Future<Output = Result<Option<TmdbRow>, AppError>>,
{
    let _turn = session.lock_watch_later().await;
    let tmdb = session.clone();
    let missing = with_db(pool, move |conn| {
        missing_titles(conn, &tmdb.title_keys, playlist_id)
    })
    .await?;
    let Some(mut missing) = missing else {
        return Ok(false);
    };
    fetch_translations(pool, &mut missing.titles, translations).await?;
    let searches = tokio::task::spawn_blocking(move || plan_searches(missing)).await?;
    Ok(run_searches(pool, session, searches, search).await)
}

/// `None` when nothing is missing, or while TMDB is off.
fn missing_titles(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
) -> Result<Option<Missing>, AppError> {
    if !read_key_settings(conn)?.enabled {
        return Ok(None);
    }
    let CurrentList {
        mut titles,
        channels,
        rows,
        ids,
    } = settled_list(conn, keys, playlist_id)?;
    titles.retain(|t| t.tmdb_id.is_some() && !channels.contains_key(&t.id));
    Ok((!titles.is_empty()).then_some(Missing { titles, rows, ids }))
}

/// Fill in the names the titles go by in other languages, once per title.
/// `MAX_REQUESTS` at most, until one gets no answer; the next run goes on.
async fn fetch_translations<T, TFut>(
    pool: &Pool<SqliteConnectionManager>,
    titles: &mut [SavedTitle],
    translations: T,
) -> Result<(), AppError>
where
    T: Fn(Kind, i64) -> TFut,
    TFut: Future<Output = Result<Option<Vec<String>>, AppError>>,
{
    let mut asked = 0;
    for t in titles.iter_mut().filter(|t| t.alt_titles.is_empty()) {
        if asked == MAX_REQUESTS {
            break;
        }
        let (Some(tmdb_id), Some(kind)) = (t.tmdb_id, Kind::from_content_type(&t.content_type))
        else {
            continue;
        };
        let id = t.id;
        if !with_db(pool, move |conn| {
            Ok(watch_later::is_saved(conn, id, tmdb_id)?)
        })
        .await?
        {
            continue;
        }
        asked += 1;
        let Some(mut names) = translations(kind, tmdb_id).await? else {
            break;
        };
        if names.is_empty() {
            // Says that they were fetched. An empty name matches no row, unlike
            // the title's own, which may be another film's until the details
            // of a correction are in.
            names.push(String::new());
        }
        t.alt_titles = names.clone();
        with_db(pool, move |conn| {
            Ok(watch_later::set_alt_titles(conn, id, tmdb_id, &names)?)
        })
        .await?;
    }
    Ok(())
}

/// One search per library title that may be a missing one, for the title
/// saved last first.
fn plan_searches(missing: Missing) -> Vec<Search> {
    let Missing { titles, rows, ids } = missing;
    let this_year = Utc::now().year();
    let rows = rows_named_as(&titles, rows, this_year);
    let keys: HashMap<i64, &TmdbKey> = rows.iter().map(|r| (r.id, r.key.as_ref())).collect();
    let mut searches = Vec::new();
    for t in &titles {
        let Some(tmdb_id) = t.tmdb_id else { continue };
        for channel_id in rows_to_search(t, &rows, &ids, this_year) {
            searches.push(Search {
                title_id: t.id,
                tmdb_id,
                saved_at: t.added_at.clone(),
                channel_id,
                key: keys[&channel_id].clone(),
            });
        }
    }
    searches
}

/// The planned search, `None` when it no longer has a purpose: the title or
/// its profile is gone, it proved to be another film, the channel carries
/// another title since a refresh, or the answer is stored already.
fn job_for(conn: &Connection, s: &Search) -> Result<Option<EnrichJob>, AppError> {
    if !watch_later::is_saved(conn, s.title_id, s.tmdb_id)?
        || !needs_search(conn, &s.key, &s.saved_at)?
    {
        return Ok(None);
    }
    let channel = queries::get_channel_by_id(conn, s.channel_id)?;
    Ok(channel
        .and_then(|c| cache_key_for(&c))
        .filter(|(key, _, _)| *key == s.key)
        .map(|(key, query, kind)| EnrichJob {
            key,
            query,
            kind,
            channel_ids: vec![s.channel_id],
            generation: 0,
        }))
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

/// Runs the searches one at a time, `MAX_REQUESTS` at most, until one gets no
/// answer. True when at least one result was stored.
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
    for planned in searches {
        if stored == MAX_REQUESTS {
            break;
        }
        let claim = claim_key(&planned.key);
        if !session.try_claim(&claim) {
            continue;
        }
        // Looked up under the claim, so nobody stores an answer in between
        let result = match with_db(pool, move |conn| job_for(conn, &planned)).await {
            Ok(Some(job)) => search(job).await,
            Ok(None) => {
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
    use crate::commands::watch_later::watch_later_items;
    use crate::db::models::Channel;
    use crate::db::mutations::{
        create_channel, delete_playlist, set_setting, set_tmdb_manual, upsert_tmdb_details,
        upsert_tmdb_search,
    };
    use crate::db::schema::init_schema;
    use crate::db::test_helpers::{create_test_playlist, tmdb_row};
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

    fn waiting(playlist_id: i64, tmdb_id: Option<i64>, title: &str) -> SavedTitle {
        SavedTitle {
            id: 0,
            playlist_id,
            content_type: "vod".into(),
            tmdb_id,
            lib_key: None,
            title: title.into(),
            original_title: None,
            year: None,
            alt_titles: Vec::new(),
            poster_path: None,
            four_k: false,
            state: SavedState::Waiting,
            added_at: SAVED.into(),
        }
    }

    fn insert(pool: &TestPool, t: &SavedTitle) -> i64 {
        watch_later::insert(&pool.get().unwrap(), t).unwrap()
    }

    /// Saved, with its translations fetched.
    fn save(pool: &TestPool, playlist_id: i64, tmdb_id: Option<i64>, title: &str) {
        let t = SavedTitle {
            alt_titles: vec![title.into()],
            ..waiting(playlist_id, tmdb_id, title)
        };
        insert(pool, &t);
    }

    fn key(title: &str) -> TmdbKey {
        TmdbKey {
            title: title.into(),
            year: 0,
            content_type: "vod".into(),
        }
    }

    async fn no_translations(_: Kind, id: i64) -> Result<Option<Vec<String>>, AppError> {
        panic!("asked for the translations of {id}")
    }

    async fn store_miss(pool: TestPool, job: EnrichJob) -> Result<Option<TmdbRow>, AppError> {
        let miss = tmdb_row(&job.key, None, &Utc::now().to_rfc3339());
        let conn = pool.get()?;
        upsert_tmdb_search(&conn, &miss)?;
        Ok(Some(miss))
    }

    /// One run in which TMDB knows none of the names: the titles searched,
    /// and whether anything was stored. `None` answers after `answers` searches.
    async fn run(pool: &TestPool, playlist_id: i64, answers: usize) -> (Vec<String>, bool) {
        let session = Arc::new(TmdbSession::default());
        let asked = RefCell::new(Vec::new());
        let stored = match_titles(pool, &session, playlist_id, no_translations, |job| {
            asked.borrow_mut().push(job.key.title.clone());
            let answered = asked.borrow().len() <= answers;
            let pool = pool.clone();
            async move {
                if answered {
                    store_miss(pool, job).await
                } else {
                    Ok(None)
                }
            }
        })
        .await
        .unwrap();
        assert!(asked
            .borrow()
            .iter()
            .all(|title| session.try_claim(&claim_key(&key(title)))));
        (asked.into_inner(), stored)
    }

    /// The titles searched when `change` happens during the first search.
    /// "Ronin" is saved last and searched first, then "Heat".
    async fn searched_with(change: fn(&Connection, i64)) -> Vec<String> {
        let (pool, playlist_id) = pool();
        for (id, title) in [(949, "Heat"), (8195, "Ronin")] {
            add_film(&pool, playlist_id, title);
            save(&pool, playlist_id, Some(id), title);
        }
        let asked = RefCell::new(Vec::new());
        let session = Arc::new(TmdbSession::default());
        match_titles(&pool, &session, playlist_id, no_translations, |job| {
            if asked.borrow().is_empty() {
                change(&pool.get().unwrap(), playlist_id);
            }
            asked.borrow_mut().push(job.key.title.clone());
            store_miss(pool.clone(), job)
        })
        .await
        .unwrap();
        asked.into_inner()
    }

    #[tokio::test]
    async fn a_search_whose_purpose_is_gone_is_skipped() {
        assert_eq!(searched_with(|_, _| {}).await, ["ronin", "heat"]);

        let refreshed = searched_with(|conn, _| {
            conn.execute(
                "UPDATE channels SET name = 'Casino' WHERE name = 'Heat'",
                [],
            )
            .unwrap();
        });
        assert_eq!(refreshed.await, ["ronin"], "the row has another title now");

        let removed = searched_with(|conn, _| {
            conn.execute("DELETE FROM watch_later WHERE title = 'Heat'", [])
                .unwrap();
        });
        assert_eq!(removed.await, ["ronin"]);

        let deleted = searched_with(|conn, playlist_id| {
            delete_playlist(conn, playlist_id).unwrap();
        });
        assert_eq!(deleted.await, ["ronin"]);
    }

    #[tokio::test]
    async fn translations_of_a_title_removed_meanwhile_are_not_fetched() {
        let (pool, playlist_id) = pool();
        let heat = insert(&pool, &waiting(playlist_id, Some(949), "Heat"));
        insert(&pool, &waiting(playlist_id, Some(8195), "Ronin"));
        let asked = RefCell::new(Vec::new());
        let session = Arc::new(TmdbSession::default());
        match_titles(
            &pool,
            &session,
            playlist_id,
            |_, id| {
                asked.borrow_mut().push(id);
                watch_later::delete(&pool.get().unwrap(), heat).unwrap();
                async { Ok(Some(Vec::new())) }
            },
            |job| async move { panic!("searched {job:?}") },
        )
        .await
        .unwrap();
        assert_eq!(asked.into_inner(), [8195]);
    }

    #[tokio::test]
    async fn runs_that_overlap_fetch_translations_once() {
        let (pool, playlist_id) = pool();
        insert(&pool, &waiting(playlist_id, Some(949), "Heat"));
        add_film(&pool, playlist_id, "Hetta");
        let (fetched, searched) = (RefCell::new(0), RefCell::new(0));
        let session = Arc::new(TmdbSession::default());
        let run = || {
            match_titles(
                &pool,
                &session,
                playlist_id,
                |_, _| {
                    *fetched.borrow_mut() += 1;
                    async {
                        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                        Ok(Some(vec!["Hetta".to_string()]))
                    }
                },
                |job| {
                    *searched.borrow_mut() += 1;
                    store_miss(pool.clone(), job)
                },
            )
        };
        let (first, second) = tokio::join!(run(), run());
        assert_eq!((first.unwrap(), second.unwrap()), (true, false));
        assert_eq!((fetched.into_inner(), searched.into_inner()), (1, 1));
    }

    /// The correction is only known from the cache when the run starts.
    #[tokio::test]
    async fn a_corrected_title_without_rows_gets_its_translations_once() {
        let (pool, playlist_id) = pool();
        let t = SavedTitle {
            lib_key: Some(key("heat")),
            alt_titles: vec!["Fel film".into()],
            ..waiting(playlist_id, Some(1), "The wrong Heat")
        };
        insert(&pool, &t);
        set_tmdb_manual(&pool.get().unwrap(), &key("heat"), Some(949), SAVED).unwrap();
        let asked = RefCell::new(Vec::new());
        let session = Arc::new(TmdbSession::default());
        for _ in 0..2 {
            match_titles(
                &pool,
                &session,
                playlist_id,
                |_, id| {
                    asked.borrow_mut().push(id);
                    async { Ok(Some(vec!["Hetta".to_string()])) }
                },
                |job| async move { panic!("searched {job:?}") },
            )
            .await
            .unwrap();
        }
        assert_eq!(asked.into_inner(), [949]);
        let stored = watch_later::list(&pool.get().unwrap(), playlist_id).unwrap();
        assert_eq!(stored[0].tmdb_id, Some(949));
        assert_eq!(stored[0].alt_titles, ["Hetta"]);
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
    async fn a_run_asks_for_ten_translations_and_the_next_goes_on() {
        let (pool, playlist_id) = pool();
        for id in 1..=12 {
            insert(
                &pool,
                &waiting(playlist_id, Some(id), &format!("Film {id}")),
            );
        }
        let session = Arc::new(TmdbSession::default());
        let mut asked_per_run = Vec::new();
        for _ in 0..3 {
            let asked = RefCell::new(0);
            match_titles(
                &pool,
                &session,
                playlist_id,
                |_, _| {
                    *asked.borrow_mut() += 1;
                    async { Ok(Some(Vec::new())) }
                },
                |job| async move { panic!("searched {job:?}") },
            )
            .await
            .unwrap();
            asked_per_run.push(asked.into_inner());
        }
        assert_eq!(asked_per_run, [10, 2, 0]);
    }

    #[tokio::test]
    async fn a_title_being_searched_elsewhere_is_left_to_that_search() {
        let (pool, playlist_id) = pool();
        add_film(&pool, playlist_id, "Heat");
        save(&pool, playlist_id, Some(949), "Heat");
        let session = Arc::new(TmdbSession::default());
        assert!(session.try_claim(&claim_key(&key("heat"))));
        let stored = match_titles(
            &pool,
            &session,
            playlist_id,
            no_translations,
            |job| async move { panic!("searched {job:?}") },
        )
        .await
        .unwrap();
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

        upsert_tmdb_search(&conn, &tmdb_row(&heat, None, &ago(2))).unwrap();
        assert!(needs_search(&conn, &heat, &ago(1)).unwrap());
        assert!(!needs_search(&conn, &heat, &ago(3)).unwrap());

        upsert_tmdb_search(&conn, &tmdb_row(&heat, None, &ago(8))).unwrap();
        assert!(needs_search(&conn, &heat, &ago(9)).unwrap(), "stale");

        upsert_tmdb_search(&conn, &tmdb_row(&heat, Some(1), &ago(2))).unwrap();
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
        let conn = pool.get().unwrap();
        assert!(missing_titles(&conn, &TitleKeys::default(), playlist_id)
            .unwrap()
            .is_none());
    }

    /// The user may leave the list before it was ever read with the film in it.
    #[tokio::test]
    async fn a_run_leaves_the_arrival_for_the_list_to_tell() {
        let (pool, playlist_id) = pool();
        let film = add_film(&pool, playlist_id, "Heat");
        save(&pool, playlist_id, Some(949), "Heat");
        set_tmdb_manual(&pool.get().unwrap(), &key("heat"), Some(949), SAVED).unwrap();

        assert_eq!(run(&pool, playlist_id, 99).await, (vec![], false));
        let conn = pool.get().unwrap();
        watch_later::mark_seen(&conn, playlist_id).unwrap();
        let items = watch_later_items(&conn, &TitleKeys::default(), playlist_id).unwrap();
        assert_eq!(items[0].saved.state, SavedState::New);
        assert_eq!(items[0].channel_ids, [film]);
    }

    /// The title still has the name of the film it was before a correction.
    #[tokio::test]
    async fn a_title_without_translations_is_asked_about_once_and_leaves_no_name() {
        let (pool, playlist_id) = pool();
        let t = SavedTitle {
            lib_key: Some(key("heat")),
            ..waiting(playlist_id, Some(1), "The wrong Heat")
        };
        insert(&pool, &t);
        let conn = pool.get().unwrap();
        set_tmdb_manual(&conn, &key("heat"), Some(949), SAVED).unwrap();
        drop(conn);
        let asked = RefCell::new(Vec::new());
        let session = Arc::new(TmdbSession::default());
        let run = || {
            match_titles(
                &pool,
                &session,
                playlist_id,
                |_, id| {
                    asked.borrow_mut().push(id);
                    async { Ok(Some(Vec::new())) }
                },
                |job| async move { panic!("searched {job:?}") },
            )
        };
        run().await.unwrap();

        // The right film's details arrive, and rows under the old name and none
        let details = TmdbRow {
            title: Some("Heat".into()),
            manual: true,
            ..tmdb_row(&key("heat"), Some(949), SAVED)
        };
        upsert_tmdb_details(&pool.get().unwrap(), &details).unwrap();
        for name in ["The wrong Heat", "???"] {
            add_film(&pool, playlist_id, name);
        }
        run().await.unwrap();
        assert_eq!(asked.into_inner(), [949]);
    }
}
