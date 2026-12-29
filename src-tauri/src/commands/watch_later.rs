//! Watch later commands: the list, saving to it from the library and from
//! TMDB, and the TMDB search that says what the library has.

use crate::commands::tmdb::{
    cache_key_for, details_from_row, feature_enabled, library_channels, provider_only_details,
    row_with_details, TmdbDetails,
};
use crate::commands::with_db;
use crate::db::models::{LibraryChannel, TmdbKey, TmdbRow};
use crate::db::watch_later::{self, SavedState, SavedTitle};
use crate::db::{queries, write_transaction};
use crate::error::AppError;
use crate::playback::progress::take_back_mark;
use crate::state::AppState;
use crate::tmdb::keys::{handle_unauthorized, read_key_settings, read_language, resolve_key};
use crate::tmdb::title_keys::TitleKeys;
use crate::tmdb::types::SearchHit;
use crate::tmdb::watch_later_match::schedule_watch_later_match;
use crate::tmdb::{Kind, TmdbClient, TmdbError};
use crate::tmdb_domain::{image_url, ImageSize};
use crate::watch_later_domain::{assign_hits, channel_ids, follow_match, is_title};
use chrono::{Datelike, SecondsFormat, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, State};

/// How many titles of each type a TMDB search answers with.
const MAX_HITS: usize = 10;

/// A saved title with what the library has of it.
#[derive(Debug, Serialize)]
pub struct WatchLaterItem {
    #[serde(flatten)]
    pub saved: SavedTitle,
    pub poster_url: Option<String>,
    /// Ascending; empty while the library lacks the title.
    pub channel_ids: Vec<i64>,
}

/// What saving a TMDB title stores.
#[derive(Debug, Deserialize)]
pub struct SaveTitle {
    pub tmdb_id: i64,
    pub content_type: String,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub poster_path: Option<String>,
}

/// A TMDB search result with what the library has of it.
#[derive(Debug, Serialize)]
pub struct TitleHit {
    pub tmdb_id: i64,
    pub content_type: String,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub rating: Option<f64>,
    pub poster_path: Option<String>,
    pub poster_url: Option<String>,
    /// Ascending; empty when the library lacks the title.
    pub channel_ids: Vec<i64>,
}

#[derive(Debug, Serialize)]
pub struct TitleSearch {
    /// False while TMDB is off; nothing was searched then.
    pub enabled: bool,
    pub movies: Vec<TitleHit>,
    pub series: Vec<TitleHit>,
}

/// Fixed width, because the list is sorted on the text.
fn now_stamp() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// The profile's library rows of the types the titles have, and TMDB's matches
/// for those types.
fn library_of(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
    titles: &[SavedTitle],
) -> Result<(Vec<LibraryChannel>, HashMap<TmdbKey, i64>), AppError> {
    let types: HashSet<&str> = titles.iter().map(|t| t.content_type.as_str()).collect();
    let (mut rows, mut ids) = (Vec::new(), HashMap::new());
    for content_type in types {
        rows.extend(library_channels(conn, keys, playlist_id, content_type)?);
        ids.extend(watch_later::tmdb_ids(conn, content_type)?);
    }
    Ok((rows, ids))
}

/// A profile's list and the library it was compared with.
pub(crate) struct CurrentList {
    pub titles: Vec<SavedTitle>,
    /// The library rows of each title, by its `id`.
    pub channels: HashMap<i64, Vec<i64>>,
    pub rows: Vec<LibraryChannel>,
    pub ids: HashMap<TmdbKey, i64>,
}

impl CurrentList {
    fn compare(
        conn: &Connection,
        keys: &TitleKeys,
        playlist_id: i64,
        titles: Vec<SavedTitle>,
    ) -> Result<Self, AppError> {
        let (rows, ids) = library_of(conn, keys, playlist_id, &titles)?;
        Ok(Self {
            channels: channel_ids(&titles, &rows, &ids),
            titles,
            rows,
            ids,
        })
    }

    /// The titles waited for that the library has.
    fn arrived(&self) -> Vec<i64> {
        self.titles
            .iter()
            .filter(|t| t.state == SavedState::Waiting && self.channels.contains_key(&t.id))
            .map(|t| t.id)
            .collect()
    }
}

/// The profile's list for the background search, with titles that proved to be
/// another film or the same one stored as such. It leaves those that arrived
/// as they are: only the list the user sees turns a title new, or leaving it
/// could mark one as seen that was never shown.
pub(crate) fn settled_list(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
) -> Result<CurrentList, AppError> {
    let (stored, mut titles) = watch_later::list_settled(conn, playlist_id)?;
    if titles != stored {
        let tx = write_transaction(conn)?;
        titles = watch_later::settle(&tx, playlist_id)?;
        tx.commit()?;
    }
    CurrentList::compare(conn, keys, playlist_id, titles)
}

/// The profile's list for the user: settled, and with the titles that arrived
/// turned new. Mostly nothing has changed, so the write lock is only taken
/// when there is something to store. What that is, is then decided from a new
/// read under the lock.
fn current_list(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
) -> Result<CurrentList, AppError> {
    let (stored, titles) = watch_later::list_settled(conn, playlist_id)?;
    let list = CurrentList::compare(conn, keys, playlist_id, titles)?;
    if list.titles == stored && list.arrived().is_empty() {
        return Ok(list);
    }
    let tx = write_transaction(conn)?;
    let titles = watch_later::settle(&tx, playlist_id)?;
    let mut list = CurrentList::compare(&tx, keys, playlist_id, titles)?;
    let new = list.arrived();
    watch_later::mark_new(&tx, &new)?;
    tx.commit()?;
    for t in list.titles.iter_mut().filter(|t| new.contains(&t.id)) {
        t.state = SavedState::New;
    }
    Ok(list)
}

/// The database half of `get_watch_later`.
pub fn watch_later_items(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
) -> Result<Vec<WatchLaterItem>, AppError> {
    let CurrentList {
        titles,
        mut channels,
        ..
    } = current_list(conn, keys, playlist_id)?;
    // As for the library's own cards, nothing is loaded from TMDB while it is off
    let shows_pictures = read_key_settings(conn)?.enabled;
    Ok(titles
        .into_iter()
        .map(|saved| WatchLaterItem {
            poster_url: image_url(saved.poster_path.as_deref(), ImageSize::CardPoster)
                .filter(|_| shows_pictures),
            channel_ids: channels.remove(&saved.id).unwrap_or_default(),
            saved,
        })
        .collect())
}

/// Save a movie or series of the library. For one that is saved already, in
/// whatever version, only the 4K choice changes.
pub fn save_channel(
    conn: &Connection,
    channel_id: i64,
    four_k: bool,
    now: &str,
) -> Result<(), AppError> {
    let tx = write_transaction(conn)?;
    let channel = queries::get_channel_by_id(&tx, channel_id)?
        .ok_or(AppError::ChannelNotFound(channel_id))?;
    let Some((key, _, _)) = cache_key_for(&channel) else {
        return Err(AppError::InvalidInput(format!(
            "Channel {channel_id} is not a movie or series"
        )));
    };
    let known: Option<TmdbRow> = queries::get_tmdb_row(&tx, &key)?;
    let tmdb_id = known.as_ref().and_then(|row| row.tmdb_id);
    let titles = watch_later::settle(&tx, channel.playlist_id)?;
    // The titles are settled, so this row's match is the only one that counts
    let ids: HashMap<TmdbKey, i64> = tmdb_id.map(|id| (key.clone(), id)).into_iter().collect();
    if let Some(saved) = titles.iter().find(|t| is_title(t, &key, &ids)) {
        watch_later::set_four_k(&tx, saved.id, four_k)?;
    } else {
        let mut title = SavedTitle {
            id: 0,
            playlist_id: channel.playlist_id,
            content_type: channel.content_type,
            tmdb_id: None,
            title: channel.name,
            original_title: None,
            year: (key.year != 0).then_some(key.year),
            alt_titles: Vec::new(),
            poster_path: None,
            lib_key: Some(key),
            four_k,
            state: SavedState::Seen,
            added_at: now.to_string(),
        };
        follow_match(&mut title, known.as_ref());
        watch_later::insert(&tx, &title)?;
    }
    Ok(tx.commit()?)
}

/// Save a title found on TMDB. False when it is on the list already.
pub fn save_title(
    conn: &Connection,
    playlist_id: i64,
    hit: SaveTitle,
    now: &str,
) -> Result<bool, AppError> {
    if Kind::from_content_type(&hit.content_type).is_none() {
        return Err(AppError::InvalidInput(
            "content_type must be vod or series".into(),
        ));
    }
    let tx = write_transaction(conn)?;
    let titles = watch_later::settle(&tx, playlist_id)?;
    let is_new = !titles
        .iter()
        .any(|t| t.content_type == hit.content_type && t.tmdb_id == Some(hit.tmdb_id));
    if is_new {
        let title = SavedTitle {
            id: 0,
            playlist_id,
            content_type: hit.content_type,
            tmdb_id: Some(hit.tmdb_id),
            lib_key: None,
            title: hit.title,
            original_title: hit.original_title,
            year: hit.year,
            alt_titles: Vec::new(),
            poster_path: hit.poster_path,
            four_k: false,
            state: SavedState::Waiting,
            added_at: now.to_string(),
        };
        watch_later::insert(&tx, &title)?;
    }
    tx.commit()?;
    Ok(is_new)
}

/// Put a removed title back where it was. Does nothing when it is back already.
/// `marked` is the row whose mark by hand took it off: the mark goes with it.
pub fn restore(
    conn: &Connection,
    mut saved: SavedTitle,
    marked: Option<i64>,
) -> Result<(), AppError> {
    let tx = write_transaction(conn)?;
    if let Some(key) = &saved.lib_key {
        let row = queries::get_tmdb_row(&tx, key)?;
        follow_match(&mut saved, row.as_ref());
    }
    // One the library had is no news a second time
    if saved.state == SavedState::New {
        saved.state = SavedState::Seen;
    }
    let titles = watch_later::settle(&tx, saved.playlist_id)?;
    let is_back = titles.iter().any(|t| {
        t.content_type == saved.content_type
            && ((t.tmdb_id.is_some() && t.tmdb_id == saved.tmdb_id)
                || (t.lib_key.is_some() && t.lib_key == saved.lib_key))
    });
    if !is_back {
        watch_later::insert(&tx, &saved)?;
    }
    if let Some(channel_id) = marked {
        // A refresh since can have given the row to another title
        if let Some(channel) = queries::get_channel_by_id(&tx, channel_id)? {
            if watch_later::is_row_of(&tx, &channel, &saved)? {
                take_back_mark(&tx, channel_id)?;
            }
        }
    }
    Ok(tx.commit()?)
}

/// The database half of `search_tmdb_titles`, for the hits of one type. The
/// library is compared with all of them, not only with those shown.
pub fn title_hits(
    conn: &Connection,
    keys: &TitleKeys,
    playlist_id: i64,
    content_type: &str,
    hits: Vec<SearchHit>,
) -> Result<Vec<TitleHit>, AppError> {
    if hits.is_empty() {
        return Ok(Vec::new());
    }
    let rows = library_channels(conn, keys, playlist_id, content_type)?;
    let ids = watch_later::tmdb_ids(conn, content_type)?;
    let candidates: Vec<_> = hits.iter().map(SearchHit::to_candidate).collect();
    let mut channels = assign_hits(&rows, &ids, &candidates, Utc::now().year());
    Ok(hits
        .into_iter()
        .take(MAX_HITS)
        .map(|h| TitleHit {
            channel_ids: channels.remove(&h.id).unwrap_or_default(),
            tmdb_id: h.id,
            content_type: content_type.to_string(),
            title: h.title,
            original_title: Some(h.original_title).filter(|t| !t.is_empty()),
            year: h.year,
            rating: h.rating,
            poster_url: image_url(h.poster_path.as_deref(), ImageSize::CardPoster),
            poster_path: h.poster_path,
        })
        .collect())
}

/// The profile's list, newest first. Titles that turned up in the library
/// since the last call come back as `new`.
#[tauri::command]
pub async fn get_watch_later(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<Vec<WatchLaterItem>, AppError> {
    let tmdb = state.tmdb.clone();
    with_db(&state.pool, move |conn| {
        watch_later_items(conn, &tmdb.title_keys, playlist_id)
    })
    .await
}

#[tauri::command]
pub async fn save_channel_for_later(
    state: State<'_, AppState>,
    channel_id: i64,
    four_k: bool,
) -> Result<(), AppError> {
    with_db(&state.pool, move |conn| {
        save_channel(conn, channel_id, four_k, &now_stamp())
    })
    .await
}

#[tauri::command]
pub async fn save_title_for_later(
    app: AppHandle,
    state: State<'_, AppState>,
    playlist_id: i64,
    hit: SaveTitle,
) -> Result<(), AppError> {
    let is_new = with_db(&state.pool, move |conn| {
        save_title(conn, playlist_id, hit, &now_stamp())
    })
    .await?;
    if is_new {
        schedule_watch_later_match(app, Some(playlist_id));
    }
    Ok(())
}

#[tauri::command]
pub async fn remove_from_watch_later(state: State<'_, AppState>, id: i64) -> Result<(), AppError> {
    with_db(&state.pool, move |conn| {
        watch_later::delete(conn, id)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn restore_to_watch_later(
    state: State<'_, AppState>,
    saved: SavedTitle,
    marked: Option<i64>,
) -> Result<(), AppError> {
    with_db(&state.pool, move |conn| restore(conn, saved, marked)).await
}

/// The user left the list: its new titles are no longer new.
#[tauri::command]
pub async fn mark_watch_later_seen(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<(), AppError> {
    with_db(&state.pool, move |conn| {
        Ok(watch_later::mark_seen(conn, playlist_id)?)
    })
    .await
}

/// Movies and series on TMDB, each with the library's rows of it. Not being
/// able to ask is an error, never an empty answer: the two look alike to the
/// user otherwise.
#[tauri::command]
pub async fn search_tmdb_titles(
    state: State<'_, AppState>,
    playlist_id: i64,
    query: String,
) -> Result<TitleSearch, AppError> {
    let enabled = feature_enabled(&state).await?;
    let q = query.trim();
    if !enabled || q.is_empty() {
        return Ok(TitleSearch {
            enabled,
            movies: Vec::new(),
            series: Vec::new(),
        });
    }
    let Some(resolved) = resolve_key(&state.pool, &state.tmdb).await? else {
        return Err(AppError::Http("No usable TMDB API key".into()));
    };
    let lang = with_db(&state.pool, |conn| Ok(read_language(conn)?)).await?;
    let client = TmdbClient::new(&resolved.key);
    let found = tokio::try_join!(
        client.search(Kind::Movie, q, None, &lang),
        client.search(Kind::Tv, q, None, &lang),
    );
    let (movies, series) = match found {
        Ok(hits) => hits,
        Err(e) => {
            if e == TmdbError::Unauthorized {
                handle_unauthorized(&state.pool, &state.tmdb, &resolved).await?;
            }
            return Err(AppError::Http(e.to_string()));
        }
    };
    let tmdb = state.tmdb.clone();
    with_db(&state.pool, move |conn| {
        let keys = &tmdb.title_keys;
        Ok(TitleSearch {
            enabled: true,
            movies: title_hits(conn, keys, playlist_id, "vod", movies)?,
            series: title_hits(conn, keys, playlist_id, "series", series)?,
        })
    })
    .await
}

/// Details of a title the library may lack, straight from TMDB. Nothing is
/// stored: the cache is keyed by library titles.
#[tauri::command]
pub async fn get_tmdb_title(
    state: State<'_, AppState>,
    content_type: String,
    tmdb_id: i64,
) -> Result<TmdbDetails, AppError> {
    let Some(kind) = Kind::from_content_type(&content_type) else {
        return Err(AppError::InvalidInput(
            "content_type must be vod or series".into(),
        ));
    };
    // `None` while TMDB is off, too
    let Some(resolved) = resolve_key(&state.pool, &state.tmdb).await? else {
        return Ok(provider_only_details(false, false));
    };
    let lang = with_db(&state.pool, |conn| Ok(read_language(conn)?)).await?;
    let client = TmdbClient::new(&resolved.key);
    let details = match client.details(kind, tmdb_id, &lang).await {
        Ok(details) => details,
        Err(e) => {
            if e == TmdbError::Unauthorized {
                handle_unauthorized(&state.pool, &state.tmdb, &resolved).await?;
            }
            return Err(AppError::Http(e.to_string()));
        }
    };
    let key = TmdbKey {
        title: details.title.clone(),
        year: details.year.unwrap_or(0),
        content_type,
    };
    let row = row_with_details(&key, false, &details, now_stamp());
    Ok(details_from_row(true, &row))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::Channel;
    use crate::db::mutations::{
        create_channel, delete_tmdb_cache, set_setting, set_tmdb_manual, upsert_tmdb_details,
        upsert_tmdb_search,
    };
    use crate::db::test_helpers::{create_test_playlist, setup_test_db, tmdb_row};
    use crate::db::watch_later::SavedState;
    use crate::epg::test_support::{pool_in, TestDir};
    use crate::tmdb::keys::TMDB_ENABLED_KEY;
    use rusqlite::hooks::{AuthAction, AuthContext, Authorization, TransactionOperation};

    const NOW: &str = "2026-12-28T10:00:00.000Z";
    const LATER: &str = "2026-12-28T11:00:00.000Z";

    struct Db {
        conn: Connection,
        keys: TitleKeys,
        playlist_id: i64,
    }

    impl Db {
        fn new() -> Self {
            let conn = setup_test_db();
            let playlist_id = create_test_playlist(&conn, "Test");
            Self {
                conn,
                keys: TitleKeys::default(),
                playlist_id,
            }
        }

        fn channel(&self, name: &str, content_type: &str) -> i64 {
            let channel = Channel {
                id: None,
                playlist_id: self.playlist_id,
                name: name.into(),
                url: "http://x".into(),
                logo: None,
                group_name: None,
                epg_id: None,
                tvg_name: None,
                content_type: content_type.into(),
                is_favorite: false,
                sort_order: 0,
                category_order: 0,
                created_at: None,
                rating: None,
            };
            create_channel(&self.conn, &channel).unwrap()
        }

        fn delete_channel(&self, id: i64) {
            self.conn
                .execute("DELETE FROM channels WHERE id = ?1", [id])
                .unwrap();
        }

        /// The user's own choice in "Wrong title?".
        fn correct(&self, channel_id: i64, tmdb_id: i64) {
            let channel = queries::get_channel_by_id(&self.conn, channel_id)
                .unwrap()
                .unwrap();
            let (key, _, _) = cache_key_for(&channel).unwrap();
            set_tmdb_manual(&self.conn, &key, Some(tmdb_id), NOW).unwrap();
        }

        /// `correct`, once the film's details are stored too.
        fn match_to(&self, channel_id: i64, tmdb_id: i64, film: &str, year: Option<i32>) {
            let channel = queries::get_channel_by_id(&self.conn, channel_id)
                .unwrap()
                .unwrap();
            let (key, _, _) = cache_key_for(&channel).unwrap();
            let row = TmdbRow {
                title: Some(film.into()),
                original_title: Some(format!("{film} (original)")),
                release_year: year,
                poster_path: Some(format!("/{tmdb_id}.jpg")),
                manual: true,
                ..tmdb_row(&key, Some(tmdb_id), NOW)
            };
            upsert_tmdb_details(&self.conn, &row).unwrap();
        }

        /// Checks the only item, as answered and as read again.
        fn assert_item_is(&self, tmdb_id: i64, film: &str, year: Option<i32>) {
            let item = self.item();
            assert_eq!(item.saved.tmdb_id, Some(tmdb_id));
            assert_eq!(item.saved.title, film);
            assert_eq!(
                item.saved.original_title,
                Some(format!("{film} (original)"))
            );
            assert_eq!(item.saved.year, year);
            assert_eq!(item.saved.poster_path, Some(format!("/{tmdb_id}.jpg")));
            assert!(item
                .poster_url
                .unwrap()
                .ends_with(&format!("/{tmdb_id}.jpg")));
            assert!(item.saved.alt_titles.is_empty());
            assert_eq!(
                watch_later::list(&self.conn, self.playlist_id).unwrap(),
                [item.saved]
            );
        }

        fn save_title(&self, tmdb_id: i64, title: &str) -> bool {
            save_title(&self.conn, self.playlist_id, hit(tmdb_id, title), NOW).unwrap()
        }

        fn items(&self) -> Vec<WatchLaterItem> {
            watch_later_items(&self.conn, &self.keys, self.playlist_id).unwrap()
        }

        /// The only item of the list.
        fn item(&self) -> WatchLaterItem {
            let mut items = self.items();
            assert_eq!(items.len(), 1, "{items:?}");
            items.remove(0)
        }
    }

    fn hit(tmdb_id: i64, title: &str) -> SaveTitle {
        SaveTitle {
            tmdb_id,
            content_type: "vod".into(),
            title: title.into(),
            original_title: None,
            year: None,
            poster_path: Some("/p.jpg".into()),
        }
    }

    fn search_hit(id: i64, title: &str, year: i32) -> SearchHit {
        SearchHit {
            id,
            title: title.into(),
            original_title: title.into(),
            year: Some(year),
            rating: Some(7.0),
            poster_path: Some("/p.jpg".into()),
            backdrop_path: None,
            overview: None,
            genre_ids: Vec::new(),
            vote_count: 10,
        }
    }

    #[test]
    fn nothing_saved_answers_without_reading_the_library() {
        let db = Db::new();
        db.channel("Heat", "vod");
        db.conn.execute("DROP TABLE tmdb_metadata", []).unwrap();
        assert!(db.items().is_empty());
    }

    #[test]
    fn a_title_turns_new_once_and_stays_seen() {
        let db = Db::new();
        assert!(db.save_title(949, "Heat"));
        let waiting = db.item();
        assert_eq!(waiting.saved.state, SavedState::Waiting);
        assert!(waiting.channel_ids.is_empty());

        let row = db.channel("Heat (1995)", "vod");
        db.correct(row, 949);
        let arrived = db.item();
        assert_eq!(arrived.saved.state, SavedState::New);
        assert_eq!(arrived.channel_ids, [row]);
        assert_eq!(db.item().saved.state, SavedState::New, "it was stored");

        watch_later::mark_seen(&db.conn, db.playlist_id).unwrap();
        db.delete_channel(row);
        let gone = db.item();
        assert_eq!(gone.saved.state, SavedState::Seen);
        assert!(gone.channel_ids.is_empty());
        let back = db.channel("Heat (1995)", "vod");
        let again = db.item();
        assert_eq!(again.saved.state, SavedState::Seen);
        assert_eq!(again.channel_ids, [back]);
    }

    #[test]
    fn saving_the_4k_row_of_a_saved_title_only_changes_the_choice() {
        let db = Db::new();
        let hd = db.channel("Heat (1995)", "vod");
        let uhd = db.channel("Hetta 4K", "vod");
        db.correct(hd, 949);
        db.correct(uhd, 949);

        save_channel(&db.conn, hd, false, NOW).unwrap();
        assert!(!db.item().saved.four_k);
        save_channel(&db.conn, uhd, true, LATER).unwrap();
        let item = db.item();
        assert!(item.saved.four_k);
        assert_eq!(item.saved.added_at, NOW);
        assert_eq!(item.channel_ids, [hd, uhd]);
    }

    #[test]
    fn an_unmatched_row_is_saved_under_its_channel_name() {
        let db = Db::new();
        let row = db.channel("SE| Hetta (1995)", "vod");
        save_channel(&db.conn, row, false, NOW).unwrap();
        let item = db.item();
        assert_eq!(item.saved.title, "SE| Hetta (1995)");
        assert_eq!(item.saved.year, Some(1995));
        assert_eq!(item.saved.tmdb_id, None);
        assert_eq!(item.saved.state, SavedState::Seen);
        assert_eq!(item.channel_ids, [row]);
    }

    #[test]
    fn a_matched_row_is_saved_with_what_tmdb_calls_it() {
        let db = Db::new();
        let row = db.channel("Hetta", "vod");
        let channel = queries::get_channel_by_id(&db.conn, row).unwrap().unwrap();
        let (key, _, _) = cache_key_for(&channel).unwrap();
        upsert_tmdb_search(
            &db.conn,
            &TmdbRow {
                title: Some("Heat".into()),
                original_title: Some("Heat".into()),
                release_year: Some(1995),
                poster_path: Some("/heat.jpg".into()),
                ..tmdb_row(&key, Some(949), NOW)
            },
        )
        .unwrap();
        save_channel(&db.conn, row, true, NOW).unwrap();
        let item = db.item();
        assert_eq!(item.saved.title, "Heat");
        assert_eq!(item.saved.year, Some(1995));
        assert_eq!(item.saved.tmdb_id, Some(949));
        assert_eq!(item.saved.lib_key, Some(key));
        assert!(item.saved.four_k);
        assert!(item.poster_url.unwrap().ends_with("/heat.jpg"));
    }

    #[test]
    fn two_entries_that_prove_to_be_one_title_leave_the_older() {
        let db = Db::new();
        db.save_title(949, "Heat");
        let row = db.channel("Hetta 4K", "vod");
        save_channel(&db.conn, row, true, LATER).unwrap();
        assert_eq!(db.items().len(), 2);

        db.correct(row, 949);
        let item = db.item();
        assert_eq!(item.saved.title, "Heat");
        assert_eq!(item.saved.added_at, NOW);
        assert!(item.saved.four_k);
        assert_eq!(item.saved.state, SavedState::Seen, "nothing arrived");
        assert_eq!(item.channel_ids, [row]);
        assert_eq!(
            watch_later::list(&db.conn, db.playlist_id).unwrap(),
            [item.saved]
        );
    }

    #[test]
    fn after_a_correction_the_wrong_title_can_be_saved_on_its_own() {
        let db = Db::new();
        let row = db.channel("Heat", "vod");
        db.correct(row, 1);
        save_channel(&db.conn, row, false, NOW).unwrap();
        db.correct(row, 2);

        // Before any read of the list has stored the correction
        assert!(db.save_title(1, "The other Heat"));
        let ids: Vec<_> = db.items().iter().map(|i| i.saved.tmdb_id).collect();
        assert_eq!(ids, [Some(1), Some(2)]);
        assert!(!db.save_title(2, "Heat"), "saved from the library already");
    }

    #[test]
    fn a_corrected_title_is_answered_with_its_right_id() {
        let db = Db::new();
        let row = db.channel("Heat", "vod");
        db.correct(row, 1);
        save_channel(&db.conn, row, false, NOW).unwrap();
        db.correct(row, 2);
        assert_eq!(db.item().saved.tmdb_id, Some(2));
    }

    #[test]
    fn a_tmdb_title_is_saved_once() {
        let db = Db::new();
        assert!(db.save_title(949, "Heat"));
        assert!(!db.save_title(949, "Heat"));
        assert_eq!(db.items().len(), 1);

        // The same number is another title among the series
        let series = SaveTitle {
            content_type: "series".into(),
            ..hit(949, "Heat")
        };
        assert!(save_title(&db.conn, db.playlist_id, series, NOW).unwrap());
    }

    #[test]
    fn a_live_channel_is_refused() {
        let db = Db::new();
        let live = db.channel("SVT1", "live");
        assert!(matches!(
            save_channel(&db.conn, live, false, NOW),
            Err(AppError::InvalidInput(_))
        ));
        let live = SaveTitle {
            content_type: "live".into(),
            ..hit(1, "SVT1")
        };
        assert!(matches!(
            save_title(&db.conn, db.playlist_id, live, NOW),
            Err(AppError::InvalidInput(_))
        ));
        assert!(db.items().is_empty());
    }

    /// Takes the only item off the list and returns it.
    fn take_off(db: &Db) -> SavedTitle {
        watch_later::delete(&db.conn, db.item().saved.id)
            .unwrap()
            .unwrap()
    }

    #[test]
    fn a_waiting_title_waits_on_when_it_is_put_back() {
        let db = Db::new();
        db.save_title(949, "Heat");
        let removed = take_off(&db);
        restore(&db.conn, removed.clone(), None).unwrap();
        let item = db.item();
        assert_eq!(item.saved.added_at, NOW);
        assert_eq!(item.saved.state, SavedState::Waiting);
        restore(&db.conn, removed, None).unwrap();
        assert_eq!(db.items().len(), 1, "already back");

        let row = db.channel("Heat", "vod");
        db.correct(row, 949);
        assert_eq!(db.item().saved.state, SavedState::New, "still announced");
    }

    #[test]
    fn a_title_the_library_had_is_seen_when_it_is_put_back() {
        let db = Db::new();
        db.save_title(949, "Heat");
        let row = db.channel("Heat", "vod");
        db.correct(row, 949);
        assert_eq!(db.item().saved.state, SavedState::New);
        for _ in 0..2 {
            restore(&db.conn, take_off(&db), None).unwrap();
            let item = db.item();
            assert_eq!(item.saved.added_at, NOW);
            assert_eq!(item.saved.state, SavedState::Seen);
        }
    }

    #[test]
    fn a_list_has_no_pictures_while_tmdb_is_off() {
        let db = Db::new();
        db.save_title(949, "Heat");
        let shows_picture = || db.item().poster_url.is_some();
        assert!(shows_picture());
        set_setting(&db.conn, TMDB_ENABLED_KEY, "0").unwrap();
        assert!(!shows_picture());
        set_setting(&db.conn, TMDB_ENABLED_KEY, "1").unwrap();
        assert!(shows_picture());
    }

    #[test]
    fn restoring_an_unmatched_title_twice_keeps_one() {
        let db = Db::new();
        let row = db.channel("Heat", "vod");
        save_channel(&db.conn, row, true, NOW).unwrap();
        let removed = watch_later::delete(&db.conn, db.item().saved.id)
            .unwrap()
            .unwrap();
        restore(&db.conn, removed.clone(), None).unwrap();
        restore(&db.conn, removed, None).unwrap();
        assert!(db.item().saved.four_k);
    }

    #[test]
    fn a_search_says_which_hits_the_library_has() {
        let db = Db::new();
        let row = db.channel("Masters of the Universe", "vod");
        let hits = vec![
            search_hit(2026, "Masters of the Universe", 2026),
            search_hit(1987, "Masters of the Universe", 1987),
        ];
        let found = title_hits(&db.conn, &db.keys, db.playlist_id, "vod", hits).unwrap();
        let rows: Vec<_> = found
            .iter()
            .map(|h| (h.tmdb_id, h.channel_ids.clone()))
            .collect();
        assert_eq!(rows, [(2026, vec![row]), (1987, vec![])]);
        assert_eq!(found[0].content_type, "vod");
        assert!(found[0].poster_url.is_some());
        assert_eq!(
            queries::get_tmdb_ratings(&db.conn, "vod").unwrap().len(),
            0,
            "nothing is stored"
        );
    }

    #[test]
    fn a_search_answers_with_ten_titles_at_most() {
        let db = Db::new();
        let hits = (1..=20)
            .map(|i| search_hit(i, &format!("Film {i}"), 2000))
            .collect();
        let found = title_hits(&db.conn, &db.keys, db.playlist_id, "vod", hits).unwrap();
        assert_eq!(found.len(), 10);
    }

    #[test]
    fn an_item_is_one_flat_object() {
        let db = Db::new();
        db.save_title(949, "Heat");
        let json = serde_json::to_value(db.item()).unwrap();
        assert_eq!(json["tmdb_id"], 949);
        assert_eq!(json["state"], "waiting");
        assert_eq!(json["channel_ids"], serde_json::json!([]));
    }

    #[test]
    fn a_corrected_title_becomes_the_right_film() {
        let db = Db::new();
        let row = db.channel("Heat", "vod");
        db.match_to(row, 1, "The wrong Heat", Some(1986));
        save_channel(&db.conn, row, true, NOW).unwrap();
        let id = db.item().saved.id;
        watch_later::set_alt_titles(&db.conn, id, 1, &["Fel hetta".into()]).unwrap();

        // The right film has no year on TMDB: the wrong one's must not stay
        db.match_to(row, 2, "Heat", None);
        db.assert_item_is(2, "Heat", None);
        let item = db.item();
        assert_eq!((item.saved.id, item.saved.four_k), (id, true));
        assert_eq!(item.saved.added_at, NOW);
    }

    #[test]
    fn an_unmatched_save_becomes_the_film_once_it_is_matched() {
        let db = Db::new();
        let row = db.channel("SE| Hetta (1995)", "vod");
        save_channel(&db.conn, row, false, NOW).unwrap();
        // The year in the name was this film's all along
        db.match_to(row, 949, "Heat", None);
        db.assert_item_is(949, "Heat", Some(1995));
    }

    #[test]
    fn a_title_corrected_while_it_was_off_the_list_comes_back_as_the_right_film() {
        let db = Db::new();
        let row = db.channel("Heat", "vod");
        db.match_to(row, 1, "The wrong Heat", Some(1986));
        save_channel(&db.conn, row, false, NOW).unwrap();
        let removed = watch_later::delete(&db.conn, db.item().saved.id)
            .unwrap()
            .unwrap();
        db.match_to(row, 2, "Heat", Some(1995));
        restore(&db.conn, removed, None).unwrap();
        db.assert_item_is(2, "Heat", Some(1995));
    }

    /// `set_tmdb_match` stores the id first and the film's details after a
    /// request, and the list may be read in between.
    #[test]
    fn a_correction_read_before_its_details_heals() {
        let db = Db::new();
        let row = db.channel("Heat", "vod");
        db.match_to(row, 1, "The wrong Heat", Some(1986));
        save_channel(&db.conn, row, false, NOW).unwrap();

        db.correct(row, 2);
        let between = db.item().saved;
        assert_eq!(between.tmdb_id, Some(2));
        assert_eq!(between.title, "The wrong Heat");

        db.match_to(row, 2, "Heat", None);
        db.assert_item_is(2, "Heat", None);
    }

    /// A film matched to another one, which the library has too.
    #[test]
    fn a_film_not_on_tmdb_has_nothing_to_do_with_the_one_it_was_taken_for() {
        let db = Db::new();
        let row = db.channel("Heat Wave", "vod");
        let taken_for = db.channel("Heat", "vod");
        db.match_to(row, 949, "Heat", Some(1995));
        save_channel(&db.conn, row, false, NOW).unwrap();
        db.match_to(taken_for, 949, "Heat", Some(1995));

        let key = |id| {
            let channel = queries::get_channel_by_id(&db.conn, id).unwrap().unwrap();
            cache_key_for(&channel).unwrap().0
        };
        set_tmdb_manual(&db.conn, &key(row), None, NOW).unwrap();

        assert_eq!(
            watch_later::remove_watched(&db.conn, taken_for).unwrap(),
            None
        );
        let item = db.item();
        assert_eq!(item.channel_ids, [row]);
        assert_eq!(item.saved.tmdb_id, None);
        assert_eq!(item.saved.title, "Heat Wave");
        assert!(watch_later::remove_watched(&db.conn, row)
            .unwrap()
            .is_some());
    }

    /// Another connection clears the cache and saves a title right before the
    /// list opens its write transaction.
    #[test]
    fn nothing_turns_new_from_a_match_that_is_gone() {
        let dir = TestDir::new("watch-later");
        let pool = pool_in(&dir, 2);
        let conn = pool.get().unwrap();
        let playlist_id = create_test_playlist(&conn, "Test");
        let db = Db {
            conn: Connection::open(dir.0.join("app.db")).unwrap(),
            keys: TitleKeys::default(),
            playlist_id,
        };
        db.save_title(949, "Heat");
        for (id, name) in [(949, "Heat"), (8195, "Ronin")] {
            let row = db.channel(name, "vod");
            db.correct(row, id);
        }

        let mut other = Some(conn);
        db.conn.authorizer(Some(move |ctx: AuthContext<'_>| {
            let begins = matches!(
                ctx.action,
                AuthAction::Transaction {
                    operation: TransactionOperation::Begin
                }
            );
            if let Some(other) = other.take_if(|_| begins) {
                delete_tmdb_cache(&other).unwrap();
                save_title(&other, playlist_id, hit(8195, "Ronin"), LATER).unwrap();
            }
            Authorization::Allow
        }));
        let items = db.items();
        db.conn
            .authorizer(None::<fn(AuthContext<'_>) -> Authorization>);

        assert_eq!(items.len(), 2, "the other save came in between");
        for item in &items {
            assert_eq!(item.saved.state, SavedState::Waiting);
            assert!(item.channel_ids.is_empty());
        }
    }
}
