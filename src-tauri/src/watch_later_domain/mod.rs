//! Which library rows are a title saved for later.

// Until the watch later commands use it.
#![allow(dead_code)]

use crate::db::models::TmdbKey;
use crate::db::watch_later::SavedTitle;
use std::collections::HashMap;

/// The TMDB id a saved title stands for. The library row it was saved from
/// decides when it has a match, so that correcting the match there moves the
/// save with it.
pub fn target_id(t: &SavedTitle, ids: &HashMap<TmdbKey, i64>) -> Option<i64> {
    t.lib_key
        .as_ref()
        .and_then(|key| ids.get(key).copied())
        .or(t.tmdb_id)
}

/// Whether the library row is the saved title. A matched row goes by its id
/// alone; an unmatched one has nothing to go by but the key it was saved from.
pub fn is_title(t: &SavedTitle, row: &TmdbKey, ids: &HashMap<TmdbKey, i64>) -> bool {
    if row.content_type != t.content_type {
        return false;
    }
    match ids.get(row) {
        Some(&id) => target_id(t, ids) == Some(id),
        None => t.lib_key.as_ref() == Some(row),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::TmdbKey;
    use crate::db::watch_later::{SavedState, SavedTitle};
    use std::collections::HashMap;

    fn key(title: &str, year: i32) -> TmdbKey {
        TmdbKey {
            title: title.to_string(),
            year,
            content_type: "vod".to_string(),
        }
    }

    fn saved(tmdb_id: Option<i64>, lib_key: Option<TmdbKey>) -> SavedTitle {
        SavedTitle {
            id: 1,
            playlist_id: 1,
            content_type: "vod".to_string(),
            tmdb_id,
            lib_key,
            title: "Heat".to_string(),
            original_title: None,
            year: Some(1995),
            alt_titles: Vec::new(),
            poster_path: None,
            four_k: false,
            state: SavedState::Waiting,
            added_at: "2026-12-28T10:00:00Z".to_string(),
        }
    }

    #[test]
    fn a_row_matched_to_the_saved_id_is_the_title() {
        let ids = HashMap::from([(key("heat", 1995), 1)]);
        assert!(is_title(&saved(Some(1), None), &key("heat", 1995), &ids));
    }

    #[test]
    fn a_row_matched_to_another_id_is_not() {
        // Even the row it was saved from, once that row is matched elsewhere
        let row = key("heat", 1995);
        let ids = HashMap::from([(row.clone(), 2)]);
        assert!(!is_title(&saved(Some(1), None), &row, &ids));
    }

    #[test]
    fn an_unmatched_row_counts_only_as_the_row_it_was_saved_from() {
        let t = saved(Some(1), Some(key("heat", 1995)));
        let ids = HashMap::new();
        assert_eq!(
            (
                is_title(&t, &key("heat", 1995), &ids),
                is_title(&t, &key("heat", 0), &ids),
            ),
            (true, false)
        );
    }

    #[test]
    fn a_corrected_match_follows_the_library_row() {
        let k = key("heat", 1995);
        let t = saved(Some(1), Some(k.clone()));
        let ids = HashMap::from([(k.clone(), 2)]);
        assert_eq!(
            (target_id(&t, &ids), is_title(&t, &k, &ids)),
            (Some(2), true)
        );
    }

    #[test]
    fn a_tmdb_save_without_library_key_keeps_its_own_id() {
        let ids = HashMap::from([(key("heat", 1995), 2)]);
        assert_eq!(target_id(&saved(Some(1), None), &ids), Some(1));
    }

    #[test]
    fn movie_and_series_ids_never_mix() {
        let series = TmdbKey {
            content_type: "series".to_string(),
            ..key("heat", 1995)
        };
        let ids = HashMap::from([(series.clone(), 1)]);
        assert!(!is_title(&saved(Some(1), None), &series, &ids));
    }
}
