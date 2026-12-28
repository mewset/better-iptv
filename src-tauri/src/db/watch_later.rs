//! Storage for the watch later list: the films and series a user saved, per
//! profile (playlist). All SQL for the feature lives here.

use crate::commands::tmdb::cache_key_for;
use crate::db::models::{Channel, TmdbKey, TmdbRow};
use crate::db::queries;
use crate::watch_later_domain::{is_title, settled};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, Type, ValueRef};
use rusqlite::{params, Connection, OptionalExtension, Result, Row};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// In the order a title goes through them.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum SavedState {
    Waiting,
    New,
    Seen,
}

impl ToSql for SavedState {
    fn to_sql(&self) -> Result<ToSqlOutput<'_>> {
        Ok(match self {
            SavedState::Waiting => "waiting",
            SavedState::New => "new",
            SavedState::Seen => "seen",
        }
        .into())
    }
}

impl FromSql for SavedState {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "waiting" => Ok(SavedState::Waiting),
            "new" => Ok(SavedState::New),
            "seen" => Ok(SavedState::Seen),
            other => Err(FromSqlError::Other(
                format!("unknown watch later state: {other}").into(),
            )),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SavedTitle {
    pub id: i64,
    pub playlist_id: i64,
    pub content_type: String,
    pub tmdb_id: Option<i64>,
    pub lib_key: Option<TmdbKey>,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub alt_titles: Vec<String>,
    pub poster_path: Option<String>,
    pub four_k: bool,
    pub state: SavedState,
    pub added_at: String,
}

/// In the order `map_row` reads them.
const COLUMNS: &str = "id, playlist_id, content_type, tmdb_id, lib_title, lib_year, title, \
    original_title, year, alt_titles, poster_path, four_k, state, added_at";

fn map_row(row: &Row<'_>) -> Result<SavedTitle> {
    let content_type: String = row.get(2)?;
    let lib_title: Option<String> = row.get(4)?;
    let lib_year: Option<i32> = row.get(5)?;
    let alt_titles: String = row.get(9)?;
    Ok(SavedTitle {
        id: row.get(0)?,
        playlist_id: row.get(1)?,
        tmdb_id: row.get(3)?,
        lib_key: lib_title.zip(lib_year).map(|(title, year)| TmdbKey {
            title,
            year,
            content_type: content_type.clone(),
        }),
        content_type,
        title: row.get(6)?,
        original_title: row.get(7)?,
        year: row.get(8)?,
        alt_titles: serde_json::from_str(&alt_titles)
            .map_err(|e| rusqlite::Error::FromSqlConversionFailure(9, Type::Text, Box::new(e)))?,
        poster_path: row.get(10)?,
        four_k: row.get(11)?,
        state: row.get(12)?,
        added_at: row.get(13)?,
    })
}

fn to_json(titles: &[String]) -> Result<String> {
    serde_json::to_string(titles).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

/// The playlist's saved titles, newest first.
pub fn list(conn: &Connection, playlist_id: i64) -> Result<Vec<SavedTitle>> {
    conn.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM watch_later WHERE playlist_id = ?1
         ORDER BY added_at DESC, id DESC"
    ))?
    .query_map(params![playlist_id], map_row)?
    .collect()
}

/// Returns the new row's id; `t.id` is ignored.
pub fn insert(conn: &Connection, t: &SavedTitle) -> Result<i64> {
    conn.execute(
        "INSERT INTO watch_later (playlist_id, content_type, tmdb_id, lib_title, lib_year, title,
             original_title, year, alt_titles, poster_path, four_k, state, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            t.playlist_id,
            t.content_type,
            t.tmdb_id,
            t.lib_key.as_ref().map(|k| &k.title),
            t.lib_key.as_ref().map(|k| k.year),
            t.title,
            t.original_title,
            t.year,
            to_json(&t.alt_titles)?,
            t.poster_path,
            t.four_k,
            t.state,
            t.added_at,
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Returns the removed row, `None` if there was none. The row is read before it
/// is deleted, so one that cannot be read stays.
pub fn delete(conn: &Connection, id: i64) -> Result<Option<SavedTitle>> {
    let removed = conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM watch_later WHERE id = ?1"),
            params![id],
            map_row,
        )
        .optional()?;
    conn.execute("DELETE FROM watch_later WHERE id = ?1", params![id])?;
    Ok(removed)
}

/// Takes a watched film off its profile's list and returns it, as the film it
/// stands for now; `None` for a film that is not saved, and for a series, which
/// stays until the user removes it. Call it in a write transaction.
pub fn remove_watched(conn: &Connection, channel_id: i64) -> Result<Option<SavedTitle>> {
    let Some(channel) = queries::get_channel_by_id(conn, channel_id)? else {
        return Ok(None);
    };
    if channel.content_type != "vod" {
        return Ok(None);
    }
    for t in settle(conn, channel.playlist_id)? {
        if is_row_of(conn, &channel, &t)? {
            return delete(conn, t.id);
        }
    }
    Ok(None)
}

/// Whether the library row is the title, which is up to date with its match
/// (`settle`, `follow_match`): the row's own match is then the only one that
/// counts.
pub fn is_row_of(conn: &Connection, channel: &Channel, t: &SavedTitle) -> Result<bool> {
    let Some((key, _, _)) = cache_key_for(channel) else {
        return Ok(false);
    };
    let tmdb_id = queries::get_tmdb_row(conn, &key)?.and_then(|row| row.tmdb_id);
    let ids: HashMap<TmdbKey, i64> = tmdb_id.map(|id| (key.clone(), id)).into_iter().collect();
    Ok(channel.playlist_id == t.playlist_id && is_title(t, &key, &ids))
}

pub fn set_four_k(conn: &Connection, id: i64, four_k: bool) -> Result<()> {
    conn.execute(
        "UPDATE watch_later SET four_k = ?2 WHERE id = ?1",
        params![id, four_k],
    )?;
    Ok(())
}

/// Stores the names of the film `tmdb_id`, unless the title was found to be
/// another film while they were fetched.
pub fn set_alt_titles(conn: &Connection, id: i64, tmdb_id: i64, titles: &[String]) -> Result<()> {
    conn.execute(
        "UPDATE watch_later SET alt_titles = ?3 WHERE id = ?1 AND tmdb_id = ?2",
        params![id, tmdb_id, to_json(titles)?],
    )?;
    Ok(())
}

/// Whether the title is still on a list, as the film `tmdb_id`.
pub fn is_saved(conn: &Connection, id: i64, tmdb_id: i64) -> Result<bool> {
    conn.prepare_cached("SELECT 1 FROM watch_later WHERE id = ?1 AND tmdb_id = ?2")?
        .exists(params![id, tmdb_id])
}

/// A title that was waiting is now in the library. One already `new` or `seen`
/// keeps its state.
pub fn mark_new(conn: &Connection, ids: &[i64]) -> Result<()> {
    let mut stmt = conn.prepare_cached(
        "UPDATE watch_later SET state = 'new' WHERE id = ?1 AND state = 'waiting'",
    )?;
    for id in ids {
        stmt.execute(params![id])?;
    }
    Ok(())
}

pub fn mark_seen(conn: &Connection, playlist_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE watch_later SET state = 'seen' WHERE playlist_id = ?1 AND state = 'new'",
        params![playlist_id],
    )?;
    Ok(())
}

/// The list as stored, and as `watch_later_domain::settled` has it.
pub fn list_settled(
    conn: &Connection,
    playlist_id: i64,
) -> Result<(Vec<SavedTitle>, Vec<SavedTitle>)> {
    let stored = list(conn, playlist_id)?;
    let mut matches: HashMap<TmdbKey, TmdbRow> = HashMap::new();
    for key in stored.iter().filter_map(|t| t.lib_key.as_ref()) {
        if let Some(row) = queries::get_tmdb_row(conn, key)? {
            matches.insert(key.clone(), row);
        }
    }
    let titles = settled(stored.clone(), &matches);
    Ok((stored, titles))
}

/// Brings the stored list in line with what its titles stand for now and
/// returns it. Call it in a write transaction.
pub fn settle(conn: &Connection, playlist_id: i64) -> Result<Vec<SavedTitle>> {
    let (stored, titles) = list_settled(conn, playlist_id)?;
    for t in &stored {
        if !titles.iter().any(|kept| kept.id == t.id) {
            conn.execute("DELETE FROM watch_later WHERE id = ?1", params![t.id])?;
        }
    }
    let changed: Vec<&SavedTitle> = titles.iter().filter(|t| !stored.contains(t)).collect();
    // Every old id goes first: two titles may have swapped theirs
    for t in &changed {
        conn.execute(
            "UPDATE watch_later SET tmdb_id = NULL WHERE id = ?1",
            params![t.id],
        )?;
    }
    for t in &changed {
        conn.execute(
            "UPDATE watch_later SET tmdb_id = ?2, lib_title = ?3, lib_year = ?4, four_k = ?5,
                 state = ?6, title = ?7, original_title = ?8, year = ?9, alt_titles = ?10,
                 poster_path = ?11 WHERE id = ?1",
            params![
                t.id,
                t.tmdb_id,
                t.lib_key.as_ref().map(|k| &k.title),
                t.lib_key.as_ref().map(|k| k.year),
                t.four_k,
                t.state,
                t.title,
                t.original_title,
                t.year,
                to_json(&t.alt_titles)?,
                t.poster_path,
            ],
        )?;
    }
    Ok(titles)
}

/// The TMDB id of every matched title of a content type, by cache key. The `+`
/// is there for the reason given at `queries::get_tmdb_ratings`.
pub fn tmdb_ids(conn: &Connection, content_type: &str) -> Result<HashMap<TmdbKey, i64>> {
    conn.prepare_cached(
        "SELECT normalized_title, year, content_type, tmdb_id
         FROM tmdb_metadata WHERE +content_type = ?1 AND tmdb_id IS NOT NULL",
    )?
    .query_map(params![content_type], |row| {
        Ok((
            TmdbKey {
                title: row.get(0)?,
                year: row.get(1)?,
                content_type: row.get(2)?,
            },
            row.get(3)?,
        ))
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::TmdbKey;
    use crate::db::mutations;
    use crate::db::schema::init_schema;
    use crate::db::test_helpers::{
        create_test_channel, create_test_playlist, setup_test_db, tmdb_row,
    };
    use rusqlite::Connection;

    fn setup() -> (Connection, i64) {
        let conn = setup_test_db();
        let id = create_test_playlist(&conn, "Test");
        (conn, id)
    }

    fn saved(playlist_id: i64, title: &str) -> SavedTitle {
        SavedTitle {
            id: 0,
            playlist_id,
            content_type: "vod".to_string(),
            tmdb_id: None,
            lib_key: None,
            title: title.to_string(),
            original_title: None,
            year: None,
            alt_titles: Vec::new(),
            poster_path: None,
            four_k: false,
            state: SavedState::Waiting,
            added_at: "2026-12-28T10:00:00Z".to_string(),
        }
    }

    fn titles(conn: &Connection, playlist_id: i64) -> Vec<String> {
        list(conn, playlist_id)
            .unwrap()
            .into_iter()
            .map(|t| t.title)
            .collect()
    }

    /// Three saves in the states waiting, new and seen; returns their ids.
    fn one_of_each(conn: &Connection, playlist_id: i64) -> Vec<i64> {
        [SavedState::Waiting, SavedState::New, SavedState::Seen]
            .into_iter()
            .map(|state| {
                let mut t = saved(playlist_id, "Title");
                t.state = state;
                insert(conn, &t).unwrap()
            })
            .collect()
    }

    /// States in the order the rows were inserted.
    fn states(conn: &Connection, playlist_id: i64) -> Vec<SavedState> {
        let mut rows = list(conn, playlist_id).unwrap();
        rows.sort_by_key(|t| t.id);
        rows.into_iter().map(|t| t.state).collect()
    }

    #[test]
    fn every_field_round_trips() {
        let (conn, playlist_id) = setup();
        let mut t = SavedTitle {
            id: 0,
            playlist_id,
            content_type: "series".to_string(),
            tmdb_id: Some(1396),
            lib_key: Some(TmdbKey {
                title: "breaking bad".to_string(),
                year: 2008,
                content_type: "series".to_string(),
            }),
            title: "Breaking Bad".to_string(),
            original_title: Some("Breaking Bad".to_string()),
            year: Some(2008),
            alt_titles: vec!["Totál szívás".to_string(), "A \"quoted\" one".to_string()],
            poster_path: Some("/poster.jpg".to_string()),
            four_k: true,
            state: SavedState::New,
            added_at: "2026-12-28T10:00:00Z".to_string(),
        };
        t.id = insert(&conn, &t).unwrap();
        assert_eq!(list(&conn, playlist_id).unwrap(), [t]);
    }

    #[test]
    fn a_title_without_the_optional_fields_round_trips() {
        let (conn, playlist_id) = setup();
        let mut t = saved(playlist_id, "Heat");
        t.id = insert(&conn, &t).unwrap();
        assert_eq!(list(&conn, playlist_id).unwrap(), [t]);
    }

    #[test]
    fn the_newest_save_comes_first() {
        let (conn, playlist_id) = setup();
        for (title, added_at) in [
            ("middle", "2026-12-27T10:00:00Z"),
            ("oldest", "2026-12-26T10:00:00Z"),
            ("newest", "2026-12-28T10:00:00Z"),
            ("newest, saved later", "2026-12-28T10:00:00Z"),
        ] {
            let mut t = saved(playlist_id, title);
            t.added_at = added_at.to_string();
            insert(&conn, &t).unwrap();
        }
        assert_eq!(
            titles(&conn, playlist_id),
            ["newest, saved later", "newest", "middle", "oldest"]
        );
    }

    #[test]
    fn each_playlist_has_its_own_list() {
        let (conn, first) = setup();
        let second = create_test_playlist(&conn, "Second");
        insert(&conn, &saved(first, "Heat")).unwrap();
        assert!(titles(&conn, second).is_empty());
    }

    #[test]
    fn delete_returns_what_was_removed() {
        let (conn, playlist_id) = setup();
        let mut t = saved(playlist_id, "Heat");
        t.id = insert(&conn, &t).unwrap();
        assert_eq!(delete(&conn, t.id).unwrap(), Some(t.clone()));
        assert!(titles(&conn, playlist_id).is_empty());
        assert_eq!(delete(&conn, t.id).unwrap(), None);
    }

    #[test]
    fn a_row_that_cannot_be_read_is_not_deleted() {
        let (conn, playlist_id) = setup();
        let id = insert(&conn, &saved(playlist_id, "Heat")).unwrap();
        conn.execute("UPDATE watch_later SET alt_titles = '[\"Hetta\"'", [])
            .unwrap();

        assert!(delete(&conn, id).is_err());
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM watch_later", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 1);
        assert_eq!(delete(&conn, id + 1).unwrap(), None);
    }

    #[test]
    fn four_k_and_alt_titles_are_set_on_one_row() {
        let (conn, playlist_id) = setup();
        let mut heat = saved(playlist_id, "Heat");
        heat.tmdb_id = Some(949);
        let id = insert(&conn, &heat).unwrap();
        insert(&conn, &saved(playlist_id, "Ronin")).unwrap();

        set_four_k(&conn, id, true).unwrap();
        set_alt_titles(&conn, id, 949, &["Hetta".to_string()]).unwrap();
        // Fetched for the film it was before a correction
        set_alt_titles(&conn, id, 1, &["Wrong".to_string()]).unwrap();

        let rows = list(&conn, playlist_id).unwrap();
        let (ronin, heat) = (&rows[0], &rows[1]);
        assert!(heat.four_k && !ronin.four_k);
        assert_eq!(heat.alt_titles, ["Hetta"]);
        assert!(ronin.alt_titles.is_empty());

        set_four_k(&conn, id, false).unwrap();
        assert!(!list(&conn, playlist_id).unwrap()[1].four_k);
    }

    #[test]
    fn mark_new_leaves_new_and_seen_alone() {
        let (conn, playlist_id) = setup();
        let ids = one_of_each(&conn, playlist_id);
        mark_new(&conn, &ids).unwrap();
        assert_eq!(
            states(&conn, playlist_id),
            [SavedState::New, SavedState::New, SavedState::Seen]
        );
    }

    #[test]
    fn mark_new_touches_only_the_given_rows() {
        let (conn, playlist_id) = setup();
        let first = insert(&conn, &saved(playlist_id, "Heat")).unwrap();
        insert(&conn, &saved(playlist_id, "Ronin")).unwrap();
        mark_new(&conn, &[first]).unwrap();
        assert_eq!(
            states(&conn, playlist_id),
            [SavedState::New, SavedState::Waiting]
        );
    }

    #[test]
    fn unreadable_alt_titles_are_an_error() {
        let (conn, playlist_id) = setup();
        insert(&conn, &saved(playlist_id, "Heat")).unwrap();
        conn.execute("UPDATE watch_later SET alt_titles = '[\"Hetta\"'", [])
            .unwrap();
        assert!(matches!(
            list(&conn, playlist_id),
            Err(rusqlite::Error::FromSqlConversionFailure(9, Type::Text, _))
        ));
    }

    #[test]
    fn mark_seen_leaves_waiting_and_other_playlists_alone() {
        let (conn, first) = setup();
        let second = create_test_playlist(&conn, "Second");
        one_of_each(&conn, first);
        one_of_each(&conn, second);
        mark_seen(&conn, first).unwrap();
        assert_eq!(
            states(&conn, first),
            [SavedState::Waiting, SavedState::Seen, SavedState::Seen]
        );
        assert_eq!(states(&conn, second)[1], SavedState::New);
    }

    #[test]
    fn deleting_the_playlist_empties_the_list() {
        let (conn, playlist_id) = setup();
        insert(&conn, &saved(playlist_id, "Heat")).unwrap();
        mutations::delete_playlist(&conn, playlist_id).unwrap();
        assert!(titles(&conn, playlist_id).is_empty());
    }

    #[test]
    fn a_tmdb_id_is_saved_once_per_playlist() {
        let (conn, first) = setup();
        let second = create_test_playlist(&conn, "Second");
        let mut t = saved(first, "Heat");
        t.tmdb_id = Some(949);
        insert(&conn, &t).unwrap();
        assert!(insert(&conn, &t).is_err());

        t.playlist_id = second;
        insert(&conn, &t).unwrap();
    }

    #[test]
    fn a_library_title_is_saved_once_per_playlist() {
        let (conn, playlist_id) = setup();
        let mut t = saved(playlist_id, "Heat");
        t.lib_key = Some(TmdbKey {
            title: "heat".to_string(),
            year: 0,
            content_type: "vod".to_string(),
        });
        insert(&conn, &t).unwrap();
        assert!(insert(&conn, &t).is_err());
    }

    #[test]
    fn only_movies_and_series_can_be_saved() {
        let (conn, playlist_id) = setup();
        let mut t = saved(playlist_id, "News");
        t.content_type = "live".to_string();
        assert!(insert(&conn, &t).is_err());
    }

    #[test]
    fn initialising_again_keeps_the_rows() {
        let (conn, playlist_id) = setup();
        insert(&conn, &saved(playlist_id, "Heat")).unwrap();
        init_schema(&conn).unwrap();
        assert_eq!(titles(&conn, playlist_id), ["Heat"]);
    }

    #[test]
    fn tmdb_ids_are_the_matched_rows_of_one_type() {
        let (conn, _) = setup();
        let key = |title: &str, content_type: &str| TmdbKey {
            title: title.to_string(),
            year: 0,
            content_type: content_type.to_string(),
        };
        for (title, content_type, tmdb_id) in [
            ("heat", "vod", Some(949)),
            ("no match", "vod", None),
            ("dark", "series", Some(70523)),
        ] {
            let k = key(title, content_type);
            mutations::set_tmdb_manual(&conn, &k, tmdb_id, "2026-12-28T10:00:00Z").unwrap();
        }
        assert_eq!(
            tmdb_ids(&conn, "vod").unwrap(),
            HashMap::from([(key("heat", "vod"), 949)])
        );
    }

    fn key(title: &str) -> TmdbKey {
        TmdbKey {
            title: title.to_string(),
            year: 0,
            content_type: "vod".to_string(),
        }
    }

    fn match_row(conn: &Connection, title: &str, tmdb_id: i64, film: &str) {
        let row = TmdbRow {
            title: Some(film.to_string()),
            ..tmdb_row(&key(title), Some(tmdb_id), "2026-12-28T10:00:00Z")
        };
        mutations::upsert_tmdb_search(conn, &row).unwrap();
    }

    #[test]
    fn settling_can_swap_the_ids_of_two_titles() {
        let (conn, playlist_id) = setup();
        for (title, id) in [("heat", 1), ("ronin", 2)] {
            let mut t = saved(playlist_id, title);
            t.tmdb_id = Some(id);
            t.lib_key = Some(key(title));
            insert(&conn, &t).unwrap();
        }
        match_row(&conn, "heat", 2, "Ronin");
        match_row(&conn, "ronin", 1, "Heat");
        let titles = settle(&conn, playlist_id).unwrap();
        assert_eq!(
            titles
                .iter()
                .map(|t| (t.tmdb_id, t.title.as_str()))
                .collect::<Vec<_>>(),
            [(Some(1), "Heat"), (Some(2), "Ronin")],
            "the one saved last comes first"
        );
        assert_eq!(list(&conn, playlist_id).unwrap(), titles);
    }

    #[test]
    fn settling_stores_a_merge_and_leaves_other_playlists_alone() {
        let (conn, playlist_id) = setup();
        let second = create_test_playlist(&conn, "Second");
        for playlist_id in [playlist_id, second] {
            let mut older = saved(playlist_id, "Heat");
            older.tmdb_id = Some(949);
            insert(&conn, &older).unwrap();
            let mut newer = saved(playlist_id, "Heat 4K");
            newer.lib_key = Some(key("heat"));
            newer.four_k = true;
            newer.state = SavedState::Seen;
            newer.added_at = "2026-12-28T11:00:00Z".to_string();
            insert(&conn, &newer).unwrap();
        }
        match_row(&conn, "heat", 949, "Heat");
        let titles = settle(&conn, playlist_id).unwrap();
        assert_eq!(titles.len(), 1);
        assert_eq!(titles[0].title, "Heat");
        assert_eq!(titles[0].lib_key, Some(key("heat")));
        assert!(titles[0].four_k);
        assert_eq!(titles[0].state, SavedState::Seen);
        assert_eq!(list(&conn, playlist_id).unwrap(), titles);
        assert_eq!(list(&conn, second).unwrap().len(), 2);
    }

    #[test]
    fn settling_an_unchanged_title_writes_nothing() {
        let (conn, playlist_id) = setup();
        let mut t = saved(playlist_id, "Heat");
        t.tmdb_id = Some(949);
        t.lib_key = Some(key("heat"));
        t.alt_titles = vec!["Hetta".to_string()];
        t.id = insert(&conn, &t).unwrap();
        match_row(&conn, "heat", 949, "Heat");
        let writes = conn.total_changes();
        assert_eq!(settle(&conn, playlist_id).unwrap(), [t]);
        assert_eq!(conn.total_changes(), writes);
    }

    /// A library row of the type; returns its id.
    fn channel(conn: &Connection, playlist_id: i64, name: &str, content_type: &str) -> i64 {
        let id = create_test_channel(conn, playlist_id, name);
        conn.execute(
            "UPDATE channels SET content_type = ?2 WHERE id = ?1",
            params![id, content_type],
        )
        .unwrap();
        id
    }

    #[test]
    fn a_watched_version_under_another_name_removes_its_film() {
        let (conn, playlist_id) = setup();
        let second = create_test_playlist(&conn, "Second");
        for playlist_id in [playlist_id, second] {
            let mut t = saved(playlist_id, "Heat");
            t.tmdb_id = Some(949);
            insert(&conn, &t).unwrap();
        }
        let hetta = channel(&conn, playlist_id, "Hetta", "vod");
        assert_eq!(remove_watched(&conn, hetta).unwrap(), None, "unmatched");
        match_row(&conn, "hetta", 949, "Heat");
        let removed = remove_watched(&conn, hetta).unwrap().unwrap();
        assert_eq!(
            (removed.tmdb_id, removed.title.as_str()),
            (Some(949), "Heat")
        );
        assert!(titles(&conn, playlist_id).is_empty());
        assert_eq!(titles(&conn, second), ["Heat"], "another profile's list");
    }

    #[test]
    fn a_watched_title_is_returned_as_the_film_it_is_matched_to_now() {
        let (conn, playlist_id) = setup();
        let heat = channel(&conn, playlist_id, "Heat", "vod");
        let mut t = saved(playlist_id, "Wrong");
        t.tmdb_id = Some(1);
        t.lib_key = Some(key("heat"));
        insert(&conn, &t).unwrap();
        match_row(&conn, "heat", 949, "Heat");
        let removed = remove_watched(&conn, heat).unwrap().unwrap();
        assert_eq!(
            (removed.tmdb_id, removed.title.as_str()),
            (Some(949), "Heat")
        );
    }

    #[test]
    fn two_saves_that_proved_to_be_the_watched_film_both_leave() {
        let (conn, playlist_id) = setup();
        let heat = channel(&conn, playlist_id, "Heat", "vod");
        let mut from_tmdb = saved(playlist_id, "Heat");
        from_tmdb.tmdb_id = Some(949);
        insert(&conn, &from_tmdb).unwrap();
        let mut from_library = saved(playlist_id, "Heat");
        from_library.lib_key = Some(key("heat"));
        insert(&conn, &from_library).unwrap();
        match_row(&conn, "heat", 949, "Heat");
        let removed = remove_watched(&conn, heat).unwrap().unwrap();
        assert_eq!(removed.lib_key, Some(key("heat")));
        assert!(titles(&conn, playlist_id).is_empty());
    }

    #[test]
    fn only_a_film_is_removed_as_watched() {
        let (conn, playlist_id) = setup();
        let dark = channel(&conn, playlist_id, "Dark", "series");
        let mut t = saved(playlist_id, "Dark");
        t.content_type = "series".to_string();
        t.lib_key = Some(TmdbKey {
            content_type: "series".to_string(),
            ..key("dark")
        });
        insert(&conn, &t).unwrap();
        assert_eq!(remove_watched(&conn, dark).unwrap(), None);
        assert_eq!(remove_watched(&conn, dark + 1).unwrap(), None);
        assert_eq!(titles(&conn, playlist_id), ["Dark"]);
    }
}
