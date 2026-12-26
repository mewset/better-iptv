//! Remembers which cache key each library title normalises to. Reducing a
//! title to its key takes several regex passes, and Home, its banner and the
//! Movies/Series sorts need the key of every title in the library each time.

use crate::db::models::{LibraryChannel, TmdbKey};
use crate::tmdb::Kind;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

/// The keys of one library's movies or series, by the name they were made
/// from. `None` marks a name with no title in it.
#[derive(Debug, Default)]
struct Known {
    /// A year in a name counts only up to next year, so keys are made for the
    /// year they were made in.
    year: i32,
    keys: HashMap<String, Option<Arc<TmdbKey>>>,
}

impl Known {
    /// The rows with their keys, or `None` when a name is not known yet.
    fn resolve(&self, year: i32, rows: &[(i64, String)]) -> Option<Vec<LibraryChannel>> {
        if self.year != year {
            return None;
        }
        let mut out = Vec::with_capacity(rows.len());
        for (id, name) in rows {
            if let Some(key) = self.keys.get(name)? {
                out.push(LibraryChannel {
                    id: *id,
                    key: key.clone(),
                });
            }
        }
        Some(out)
    }
}

#[derive(Debug, Default)]
struct Slot {
    known: Mutex<Arc<Known>>,
    /// Held while one caller makes the missing keys, so commands that start
    /// together make them once.
    filling: Mutex<()>,
}

/// Keys stay correct for as long as they are kept, because a key follows from
/// the name and the year alone. A library with a new name replaces what was
/// known, so names of refreshed or deleted profiles do not pile up.
#[derive(Debug, Default)]
pub struct TitleKeys {
    movies: Slot,
    series: Slot,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl TitleKeys {
    /// The key of every `(id, name)` row of a library's movies or series;
    /// rows without a title are left out. `make_key` runs once per name that
    /// is not known yet.
    pub fn resolve(
        &self,
        kind: Kind,
        year: i32,
        rows: &[(i64, String)],
        make_key: impl Fn(&str) -> Option<TmdbKey>,
    ) -> Vec<LibraryChannel> {
        let slot = match kind {
            Kind::Movie => &self.movies,
            Kind::Tv => &self.series,
        };
        let known = lock(&slot.known).clone();
        if let Some(channels) = known.resolve(year, rows) {
            return channels;
        }
        let _filling = lock(&slot.filling);
        // Whoever filled while this caller waited may have made them all
        let known = lock(&slot.known).clone();
        if let Some(channels) = known.resolve(year, rows) {
            return channels;
        }
        let mut next = Known {
            year,
            keys: HashMap::with_capacity(rows.len()),
        };
        for (_, name) in rows {
            if next.keys.contains_key(name) {
                continue;
            }
            let key = match known.keys.get(name) {
                Some(key) if known.year == year => key.clone(),
                _ => make_key(name).map(Arc::new),
            };
            next.keys.insert(name.clone(), key);
        }
        let channels = next.resolve(year, rows).unwrap_or_default();
        *lock(&slot.known) = Arc::new(next);
        channels
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Barrier;

    fn rows(names: &[&str]) -> Vec<(i64, String)> {
        (1..).zip(names.iter().map(|n| n.to_string())).collect()
    }

    /// Resolves `names` and returns the keys' titles with how many were made.
    fn resolve(keys: &TitleKeys, kind: Kind, year: i32, names: &[&str]) -> (Vec<String>, usize) {
        let made = AtomicUsize::new(0);
        let got = keys.resolve(kind, year, &rows(names), |name| {
            made.fetch_add(1, Ordering::Relaxed);
            key(name, year)
        });
        let titles = got.iter().map(|c| c.key.title.clone()).collect();
        (titles, made.into_inner())
    }

    fn key(name: &str, year: i32) -> Option<TmdbKey> {
        (!name.is_empty()).then(|| TmdbKey {
            title: name.to_lowercase(),
            year,
            content_type: "vod".into(),
        })
    }

    #[test]
    fn each_name_is_normalised_once() {
        let keys = TitleKeys::default();
        let (titles, made) = resolve(&keys, Kind::Movie, 2026, &["A", "B", "", "A"]);
        assert_eq!(titles, ["a", "b", "a"], "the nameless row is left out");
        assert_eq!(made, 3, "a name on two rows is normalised once");

        let (titles, made) = resolve(&keys, Kind::Movie, 2026, &["B", "", "A"]);
        assert_eq!(titles, ["b", "a"]);
        assert_eq!(made, 0);

        let (titles, made) = resolve(&keys, Kind::Movie, 2026, &["B", "C", "A"]);
        assert_eq!(titles, ["b", "c", "a"]);
        assert_eq!(made, 1, "only the new name");
    }

    #[test]
    fn a_new_library_replaces_the_old_names() {
        let keys = TitleKeys::default();
        resolve(&keys, Kind::Movie, 2026, &["A", "B"]);
        resolve(&keys, Kind::Movie, 2026, &["B", "C"]);
        let known = lock(&keys.movies.known).clone();
        let mut names: Vec<&String> = known.keys.keys().collect();
        names.sort();
        assert_eq!(names, ["B", "C"]);
    }

    #[test]
    fn movies_and_series_are_kept_apart() {
        let keys = TitleKeys::default();
        resolve(&keys, Kind::Movie, 2026, &["A"]);
        assert_eq!(resolve(&keys, Kind::Tv, 2026, &["A"]).1, 1);
        assert_eq!(resolve(&keys, Kind::Movie, 2026, &["A"]).1, 0);
    }

    #[test]
    fn keys_are_made_again_in_a_new_year() {
        let keys = TitleKeys::default();
        resolve(&keys, Kind::Movie, 2026, &["A"]);
        let got = keys.resolve(Kind::Movie, 2027, &rows(&["A"]), |n| key(n, 2027));
        assert_eq!(got[0].key.year, 2027);
    }

    #[test]
    fn callers_that_start_together_share_the_work() {
        let keys = TitleKeys::default();
        let library = rows(&["A", "B", "C", "D"]);
        let (made, start) = (AtomicUsize::new(0), Barrier::new(4));
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    start.wait();
                    let got = keys.resolve(Kind::Movie, 2026, &library, |name| {
                        made.fetch_add(1, Ordering::Relaxed);
                        std::thread::sleep(std::time::Duration::from_millis(2));
                        key(name, 2026)
                    });
                    assert_eq!(got.len(), 4);
                });
            }
        });
        assert_eq!(made.into_inner(), 4);
    }
}
