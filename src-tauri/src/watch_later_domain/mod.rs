//! Which library rows are a title saved for later, or one found on TMDB.

use crate::db::models::{LibraryChannel, TmdbKey, TmdbRow};
use crate::db::watch_later::SavedTitle;
use crate::tmdb_domain::{fold, normalize_title, pick_match, years_close, Candidate, Normalized};
use std::collections::{HashMap, HashSet};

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

/// Shows a title saved from the library as the film `row`, the TMDB row of its
/// library title, is matched to. It goes by what the row says now, not by
/// whether the id changes: a correction stores the id first and the film's
/// details after a request, and the old name stands until they are there.
/// Returns whether the title's fields are its film's, as far as is known.
///
/// "Not on TMDB" is the user's word too: the title is then no film there, and
/// goes by its name in the library again. A row a search left without a match
/// says nothing, nor does a cleared cache.
pub fn follow_match(t: &mut SavedTitle, row: Option<&TmdbRow>) -> bool {
    let is_no_film = row.is_some_and(|r| r.manual && r.tmdb_id.is_none());
    if let Some(key) = t.lib_key.as_ref().filter(|_| is_no_film) {
        if t.tmdb_id.take().is_some() {
            t.title = capitalized(&key.title);
            t.original_title = None;
            t.year = (key.year != 0).then_some(key.year);
            t.alt_titles.clear();
            t.poster_path = None;
        }
        return true;
    }
    let Some(row) = row.filter(|r| r.tmdb_id.is_some()) else {
        return true;
    };
    if t.tmdb_id != row.tmdb_id {
        t.tmdb_id = row.tmdb_id;
        t.alt_titles.clear();
    }
    let Some(title) = &row.title else {
        return false;
    };
    t.title = title.clone();
    t.original_title = row.original_title.clone();
    // The year in the library title's name, where TMDB has none
    let named_year = t.lib_key.as_ref().map(|key| key.year).filter(|&y| y != 0);
    t.year = row.release_year.or(named_year);
    t.poster_path = row.poster_path.clone();
    true
}

/// A cache key's title, which is in lower case, as a name to show.
fn capitalized(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut starts_word = true;
    for ch in title.chars() {
        if starts_word {
            out.extend(ch.to_uppercase());
        } else {
            out.push(ch);
        }
        starts_word = ch.is_whitespace();
    }
    out
}

/// The list, newest first as `db::watch_later::list` gives it, with every
/// title as the film it stands for now. `matches` holds the TMDB rows of the
/// library titles it was saved from. Two saves that proved to be one title
/// become the older one, which takes over the library row and the 4K choice of
/// a newer one saved from the library. It keeps the state furthest along, so
/// that a merge never announces an arrival.
pub fn settled(titles: Vec<SavedTitle>, matches: &HashMap<TmdbKey, TmdbRow>) -> Vec<SavedTitle> {
    // Each with what `follow_match` returned
    let mut out: Vec<(SavedTitle, bool)> = Vec::with_capacity(titles.len());
    for mut t in titles.into_iter().rev() {
        let row = t.lib_key.as_ref().and_then(|key| matches.get(key));
        let is_described = follow_match(&mut t, row);
        let older = out.iter_mut().find(|(o, _)| {
            t.tmdb_id.is_some() && o.tmdb_id == t.tmdb_id && o.content_type == t.content_type
        });
        let Some((older, older_is_described)) = older else {
            out.push((t, is_described));
            continue;
        };
        // Fields follow the library row, else whichever save knows its film
        if is_described && (t.lib_key.is_some() || !*older_is_described) {
            older.title = t.title;
            older.original_title = t.original_title;
            older.year = t.year;
            older.poster_path = t.poster_path;
            *older_is_described = true;
        }
        if older.alt_titles.is_empty() {
            older.alt_titles = t.alt_titles;
        }
        if t.lib_key.is_some() {
            older.lib_key = t.lib_key;
            older.four_k = t.four_k;
        }
        older.state = older.state.max(t.state);
    }
    out.into_iter().rev().map(|(t, _)| t).collect()
}

/// The library rows of each settled title, by its `id`, in the rows' order; a
/// title without any is left out. `is_title` for a whole list in one pass.
pub fn channel_ids(
    titles: &[SavedTitle],
    rows: &[LibraryChannel],
    ids: &HashMap<TmdbKey, i64>,
) -> HashMap<i64, Vec<i64>> {
    let by_tmdb_id: HashMap<(&str, i64), i64> = titles
        .iter()
        .filter_map(|t| Some(((t.content_type.as_str(), t.tmdb_id?), t.id)))
        .collect();
    let by_key: HashMap<&TmdbKey, i64> = titles
        .iter()
        .filter_map(|t| Some((t.lib_key.as_ref()?, t.id)))
        .collect();
    let mut found: HashMap<i64, Vec<i64>> = HashMap::new();
    for row in rows {
        let key = row.key.as_ref();
        let title = match ids.get(key) {
            Some(&id) => by_tmdb_id.get(&(key.content_type.as_str(), id)),
            None => by_key.get(key),
        };
        if let Some(&title) = title {
            found.entry(title).or_default().push(row.id);
        }
    }
    found
}

/// Every name the title goes by, folded, as a library row would carry it.
fn names(t: &SavedTitle, this_year: i32) -> HashSet<String> {
    std::iter::once(&t.title)
        .chain(&t.original_title)
        .chain(&t.alt_titles)
        .map(|name| fold(&normalize_title(name, this_year).title))
        .filter(|name| !name.is_empty())
        .collect()
}

/// The rows that carry a name of any of the titles. Folds a large library
/// once, so that `rows_to_search` has only a few rows to go through per title.
pub fn rows_named_as(
    titles: &[SavedTitle],
    mut rows: Vec<LibraryChannel>,
    this_year: i32,
) -> Vec<LibraryChannel> {
    let wanted: HashSet<String> = titles.iter().flat_map(|t| names(t, this_year)).collect();
    rows.retain(|row| wanted.contains(&fold(&row.key.title)));
    rows
}

/// The rows worth a TMDB search because they may be the title: unmatched,
/// under one of its names and from a year that fits. One channel id per key,
/// as a search answers for every row with that key. A title saved without a
/// year fits every year: its name is all there is to go by, and the search
/// decides.
pub fn rows_to_search(
    t: &SavedTitle,
    rows: &[LibraryChannel],
    ids: &HashMap<TmdbKey, i64>,
    this_year: i32,
) -> Vec<i64> {
    let names = names(t, this_year);
    let mut seen: HashSet<&TmdbKey> = HashSet::new();
    rows.iter()
        .filter(|row| {
            let key = row.key.as_ref();
            key.content_type == t.content_type
                && (key.year == 0 || t.year.is_none_or(|year| years_close(key.year, year)))
                && names.contains(&fold(&key.title))
                && !ids.contains_key(key)
                && seen.insert(key)
        })
        .map(|row| row.id)
        .collect()
}

/// The library rows of each search hit, by TMDB id, in the rows' order; a hit
/// without any is left out. A matched row belongs to its match, whether that
/// is a hit or not. An unmatched one that carries a hit's name goes to the hit
/// the app's own matching picks, so it never answers for two remakes.
pub fn assign_hits(
    rows: &[LibraryChannel],
    ids: &HashMap<TmdbKey, i64>,
    hits: &[Candidate],
    this_year: i32,
) -> HashMap<i64, Vec<i64>> {
    let hit_ids: HashSet<i64> = hits.iter().map(|h| h.id).collect();
    let names: HashSet<String> = hits
        .iter()
        .flat_map(|h| [fold(&h.title), fold(&h.original_title)])
        .filter(|name| !name.is_empty())
        .collect();
    let mut found: HashMap<i64, Vec<i64>> = HashMap::new();
    for row in rows {
        let key = row.key.as_ref();
        let id = match ids.get(key) {
            Some(id) => hit_ids.get(id).copied(),
            None if names.contains(&fold(&key.title)) => {
                let query = Normalized {
                    title: key.title.clone(),
                    year: (key.year != 0).then_some(key.year),
                };
                pick_match(&query, hits, this_year).map(|hit| hit.id)
            }
            None => None,
        };
        if let Some(id) = id {
            found.entry(id).or_default().push(row.id);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_helpers::tmdb_row;
    use crate::db::watch_later::SavedState;
    use std::sync::Arc;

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

    fn rows(names: &[(&str, i32)]) -> Vec<LibraryChannel> {
        (1..)
            .zip(names)
            .map(|(id, (title, year))| LibraryChannel {
                id,
                key: Arc::new(key(title, *year)),
            })
            .collect()
    }

    /// The match of one library row; `title` as TMDB has it, if stored.
    fn matched(key: &TmdbKey, id: i64, title: Option<&str>) -> HashMap<TmdbKey, TmdbRow> {
        let row = TmdbRow {
            title: title.map(String::from),
            ..tmdb_row(key, Some(id), "2026-12-28T10:00:00Z")
        };
        HashMap::from([(key.clone(), row)])
    }

    fn hit(id: i64, title: &str, year: i32) -> Candidate {
        Candidate {
            id,
            title: title.to_string(),
            original_title: title.to_string(),
            year: Some(year),
        }
    }

    fn named(title: &str, year: Option<i32>) -> SavedTitle {
        SavedTitle {
            title: title.to_string(),
            year,
            ..saved(Some(1), None)
        }
    }

    fn remakes() -> [Candidate; 2] {
        [
            hit(2026, "Masters of the Universe", 2026),
            hit(1987, "Masters of the Universe", 1987),
        ]
    }

    #[test]
    fn one_yearless_row_answers_for_one_of_two_remakes() {
        let library = rows(&[("masters of the universe", 0)]);
        assert_eq!(
            assign_hits(&library, &HashMap::new(), &remakes(), 2026),
            HashMap::from([(2026, vec![1])])
        );
    }

    #[test]
    fn a_row_with_a_year_picks_that_film() {
        let library = rows(&[("masters of the universe", 1987)]);
        assert_eq!(
            assign_hits(&library, &HashMap::new(), &remakes(), 2026),
            HashMap::from([(1987, vec![1])])
        );
    }

    #[test]
    fn a_stored_match_beats_the_name() {
        let library = rows(&[
            ("masters of the universe", 0),
            ("he-man", 0),
            ("masters of the universe", 1988),
        ]);
        let ids = HashMap::from([
            (library[0].key.as_ref().clone(), 1987),
            (library[1].key.as_ref().clone(), 1987),
            // A film the search did not find
            (library[2].key.as_ref().clone(), 5),
        ]);
        assert_eq!(
            assign_hits(&library, &ids, &remakes(), 2026),
            HashMap::from([(1987, vec![1, 2])])
        );
    }

    #[test]
    fn a_hit_is_known_by_its_original_title_too() {
        let mut spirited = hit(129, "Spirited Away", 2001);
        spirited.original_title = "Sen to Chihiro no Kamikakushi".to_string();
        let library = rows(&[("sen to chihiro no kamikakushi", 0), ("other", 0)]);
        assert_eq!(
            assign_hits(&library, &HashMap::new(), &[spirited], 2026),
            HashMap::from([(129, vec![1])])
        );
    }

    #[test]
    fn punctuation_does_not_hide_a_title() {
        let library = rows(&[("mr & mrs smith", 2005)]);
        let t = named("Mr. & Mrs. Smith", Some(2005));
        assert_eq!(rows_to_search(&t, &library, &HashMap::new(), 2026), [1]);
    }

    #[test]
    fn a_translated_name_is_found() {
        let library = rows(&[("sagan om ringen", 0)]);
        let mut t = named("The Lord of the Rings", Some(2001));
        assert!(rows_to_search(&t, &library, &HashMap::new(), 2026).is_empty());
        t.alt_titles = vec!["Sagan om ringen".to_string()];
        assert_eq!(rows_to_search(&t, &library, &HashMap::new(), 2026), [1]);
    }

    #[test]
    fn a_sequel_is_not_searched() {
        let library = rows(&[("shrek 4", 0)]);
        let t = named("Shrek 5", Some(2027));
        assert!(rows_to_search(&t, &library, &HashMap::new(), 2026).is_empty());
    }

    #[test]
    fn only_a_compatible_year_is_searched_and_each_key_once() {
        let library = rows(&[
            ("heat", 1995),
            ("heat", 1995),
            ("heat", 1996),
            ("heat", 1986),
            ("heat", 0),
        ]);
        let t = named("Heat", Some(1995));
        assert_eq!(
            rows_to_search(&t, &library, &HashMap::new(), 2026),
            [1, 3, 5]
        );
    }

    #[test]
    fn a_matched_row_or_one_of_the_other_type_is_not_searched() {
        let mut library = rows(&[("heat", 0), ("heat", 1995)]);
        library[1].key = Arc::new(TmdbKey {
            content_type: "series".to_string(),
            ..key("heat", 1995)
        });
        let ids = HashMap::from([(key("heat", 0), 7)]);
        assert!(rows_to_search(&named("Heat", Some(1995)), &library, &ids, 2026).is_empty());
    }

    #[test]
    fn rows_named_as_keeps_what_rows_to_search_needs() {
        let library = rows(&[("heat", 0), ("ronin", 1998), ("collateral", 0)]);
        let titles = [named("Ronin", Some(1998)), named("Heat", Some(1995))];
        let kept: Vec<i64> = rows_named_as(&titles, library, 2026)
            .iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(kept, [1, 2]);
    }

    #[test]
    fn channel_ids_follows_is_title() {
        let library = rows(&[("heat", 1995), ("heat", 0), ("hetta", 0), ("ronin", 0)]);
        let ids = HashMap::from([(key("heat", 1995), 1), (key("hetta", 0), 1)]);
        let mut ronin = saved(None, Some(key("ronin", 0)));
        ronin.id = 2;
        let titles = [saved(Some(1), None), ronin];
        let found = channel_ids(&titles, &library, &ids);
        assert_eq!(found, HashMap::from([(1, vec![1, 3]), (2, vec![4])]));
        for t in &titles {
            for row in &library {
                assert_eq!(found[&t.id].contains(&row.id), is_title(t, &row.key, &ids));
            }
        }
    }

    #[test]
    fn two_saves_of_one_title_become_the_older_with_the_library_choice() {
        let from_library = SavedTitle {
            id: 2,
            four_k: true,
            state: SavedState::Seen,
            ..saved(None, Some(key("heat", 0)))
        };
        let from_tmdb = saved(Some(1), None);
        let matches = matched(&key("heat", 0), 1, Some("Heat"));
        // Newest first, as `list` answers
        let merged = settled(vec![from_library, from_tmdb.clone()], &matches);
        assert_eq!(
            merged,
            [SavedTitle {
                lib_key: Some(key("heat", 0)),
                four_k: true,
                state: SavedState::Seen,
                year: None,
                ..from_tmdb
            }],
            "described by the library row's match, which has no year"
        );
        assert_eq!(settled(merged.clone(), &matches), merged, "all in one go");
    }

    #[test]
    fn a_newer_tmdb_save_leaves_the_older_choice_alone() {
        let older = SavedTitle {
            four_k: true,
            state: SavedState::New,
            ..saved(Some(1), Some(key("heat", 0)))
        };
        let newer = SavedTitle {
            id: 2,
            ..saved(Some(3), None)
        };
        let matches = matched(&key("heat", 0), 3, Some("Heat"));
        let merged = settled(vec![newer, older.clone()], &matches);
        assert_eq!(
            merged,
            [SavedTitle {
                tmdb_id: Some(3),
                year: None,
                ..older
            }],
            "the year was the other film's, and the match has none"
        );
    }

    #[test]
    fn titles_without_an_id_are_never_merged() {
        let mut other = saved(None, Some(key("ronin", 0)));
        other.id = 2;
        let titles = vec![other, saved(None, Some(key("heat", 0)))];
        assert_eq!(settled(titles.clone(), &HashMap::new()), titles);
    }

    #[test]
    fn a_match_without_a_title_moves_only_the_id() {
        let k = key("heat", 0);
        let t = SavedTitle {
            alt_titles: vec!["Hetta".to_string()],
            ..saved(Some(1), Some(k.clone()))
        };
        assert_eq!(
            settled(vec![t.clone()], &matched(&k, 2, None)),
            [SavedTitle {
                tmdb_id: Some(2),
                alt_titles: Vec::new(),
                ..t
            }]
        );
    }

    #[test]
    fn a_merge_ends_up_with_the_right_films_fields() {
        let k = key("heat", 0);
        let wrong = saved(Some(1), Some(k.clone()));
        let right = SavedTitle {
            id: 2,
            title: "Ronin".to_string(),
            original_title: Some("Ronin".to_string()),
            year: Some(1998),
            poster_path: Some("/ronin.jpg".to_string()),
            alt_titles: vec!["Ronin".to_string()],
            ..saved(Some(2), None)
        };
        // The corrected match has no title yet, so the other save knows more
        let merged = settled(vec![right.clone(), wrong], &matched(&k, 2, None));
        assert_eq!(
            merged,
            [SavedTitle {
                id: 1,
                lib_key: Some(k),
                ..right
            }]
        );
    }

    #[test]
    fn a_title_the_user_found_not_on_tmdb_is_no_film_there() {
        let k = key("heat wave", 1995);
        let t = SavedTitle {
            title: "Ronin".to_string(),
            original_title: Some("Ronin".to_string()),
            year: Some(1998),
            poster_path: Some("/ronin.jpg".to_string()),
            alt_titles: vec!["Ronin".to_string()],
            ..saved(Some(1), Some(k.clone()))
        };
        let row = TmdbRow {
            manual: true,
            ..tmdb_row(&k, None, "2026-12-28T10:00:00Z")
        };
        assert_eq!(
            settled(vec![t.clone()], &HashMap::from([(k.clone(), row)])),
            [SavedTitle {
                title: "Heat Wave".to_string(),
                ..saved(None, Some(k.clone()))
            }]
        );
        // A search that found nothing is not the user's word
        let row = tmdb_row(&k, None, "2026-12-28T10:00:00Z");
        assert_eq!(settled(vec![t.clone()], &HashMap::from([(k, row)])), [t]);
    }

    #[test]
    fn a_title_never_matched_keeps_its_name() {
        let k = key("heat", 1995);
        let t = SavedTitle {
            title: "EN - Heat (1995)".to_string(),
            ..saved(None, Some(k.clone()))
        };
        let row = TmdbRow {
            manual: true,
            ..tmdb_row(&k, None, "2026-12-28T10:00:00Z")
        };
        assert_eq!(settled(vec![t.clone()], &HashMap::from([(k, row)])), [t]);
    }

    #[test]
    fn a_title_saved_from_tmdb_is_never_touched() {
        let t = saved(Some(1), None);
        let matches = matched(&key("heat", 1995), 2, Some("Another film"));
        assert_eq!(settled(vec![t.clone()], &matches), [t]);
    }

    #[test]
    fn a_title_without_a_year_is_searched_under_every_year() {
        let library = rows(&[("heat", 1995), ("heat", 1986), ("heat", 0)]);
        assert_eq!(
            rows_to_search(&named("Heat", None), &library, &HashMap::new(), 2026),
            [1, 2, 3]
        );
    }
}
