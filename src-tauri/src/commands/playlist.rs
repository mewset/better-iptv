use crate::commands::with_db;
use crate::db::{models::*, mutations, queries};
use crate::epg::service::EpgService;
use crate::epg::sources::{ensure_xtream_source, sweep_cache_dir};
use crate::error::AppError;
use crate::playlist::{
    fetch_xtream_channels_with_progress, parse_m3u, ExpectedSections, XtreamCredentials,
};
use crate::playlist_domain;
use crate::series_domain::{self, SeriesGroup};
use crate::state::AppState;
use crate::tmdb::enrich::schedule_library_scan;
use crate::tmdb::watch_later_match::schedule_watch_later_match;
use log::{debug, error, info, warn};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::Path;
use tauri::{AppHandle, Emitter, State};

/// The User-Agent the user chose for requests to the provider.
pub(crate) fn get_playlist_user_agent(db: &rusqlite::Connection) -> Result<String, AppError> {
    let settings = queries::get_multiple_settings(
        db,
        &["playlist_user_agent_mode", "playlist_user_agent_custom"],
    )?;

    let mode = settings.get("playlist_user_agent_mode").map(|s| s.as_str());
    let custom = settings
        .get("playlist_user_agent_custom")
        .map(|s| s.as_str());

    Ok(crate::http::resolve_playlist_user_agent(mode, custom))
}

/// A failed read or download of an M3U playlist, as the frontend shows it.
///
/// `details` is the outermost sentence of the chain and nothing below it:
/// every fetch writes that sentence for the viewer (`http::download_error`),
/// while the errors under it are reqwest's own and quote the request
/// address, username and password included. Those go to the log, which
/// masks them.
fn m3u_failure(e: anyhow::Error) -> AppError {
    AppError::Parse(e.to_string())
}

/// A failed Xtream fetch, as the frontend shows it. Same rule as
/// [`m3u_failure`].
fn xtream_failure(e: anyhow::Error) -> AppError {
    AppError::Http(e.to_string())
}

#[tauri::command]
pub async fn import_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    epg: State<'_, EpgService>,
    name: String,
    source: String,
) -> Result<Playlist, AppError> {
    let source = playlist_domain::normalize_playlist_source(&source);
    playlist_domain::validate_playlist_name(&name)?;
    playlist_domain::validate_playlist_source(&source)?;

    info!(
        "M3U import started: {}",
        crate::utils::mask_credentials(&source)
    );

    let playlist_user_agent = with_db(&state.pool, get_playlist_user_agent).await?;

    let channels = parse_m3u(&source, Some(&playlist_user_agent))
        .await
        .map_err(|e| {
            error!("M3U import failed: {:#}", e);
            m3u_failure(e)
        })?;

    // The parser skips lines it does not recognise and needs no #EXTM3U
    // header, so a login page or an expired-subscription notice served under
    // HTTP 200 parses cleanly to nothing. Refuse before the playlist row is
    // created, or the user gets an empty playlist and no idea why.
    playlist_domain::validate_import_not_empty(channels.len())?;

    let grouped = series_domain::group_series(channels);

    let playlist = playlist_domain::build_m3u_playlist(name, source)?;

    let imported = with_db(&state.pool, move |conn| {
        // All-or-nothing: a playlist row with some series present and some
        // missing, or channels without their owning playlist, is worse than
        // no import at all.
        let tx = crate::db::write_transaction(conn)?;

        let playlist_id = mutations::create_playlist(&tx, &playlist)?;

        let channels_with_playlist =
            playlist_domain::assign_playlist_id_to_channels(grouped.plain, playlist_id);

        for batch in playlist_domain::batch_channels(
            channels_with_playlist,
            playlist_domain::DEFAULT_BATCH_SIZE,
        ) {
            mutations::create_channels_batch(&tx, &batch)?;
        }

        let episodes = mutations::insert_series_groups(&tx, playlist_id, &grouped.series)?;
        if !grouped.series.is_empty() {
            info!(
                "M3U import: {} series with {} episodes",
                grouped.series.len(),
                episodes
            );
        }

        // Cosmetic: a failed override recompute must not roll back the import.
        // A failed UPDATE rolls back only itself, never the transaction.
        if let Err(e) = crate::db::logo_fallbacks::apply_after_channel_write(&tx, playlist_id) {
            warn!(
                "Logo overrides for playlist {} not updated: {}",
                playlist_id, e
            );
        }

        tx.commit()?;

        let mut result = playlist;
        result.id = Some(playlist_id);
        Ok(result)
    })
    .await?;
    if let Some(id) = imported.id {
        epg.playlist_written(id).await;
    }
    schedule_library_scan(app);
    Ok(imported)
}

#[tauri::command]
pub async fn import_xtream_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    epg: State<'_, EpgService>,
    name: String,
    server_url: String,
    username: String,
    password: String,
) -> Result<Playlist, AppError> {
    // The fields are taken as typed, minus the spaces a paste brings along.
    // Trimmed here, once, so what is validated is what is stored and sent.
    let server_url = playlist_domain::normalize_xtream_server_url(&server_url);
    let name = name.trim().to_string();
    let username = username.trim().to_string();
    let password = password.trim().to_string();
    playlist_domain::validate_playlist_name(&name)?;
    playlist_domain::validate_xtream_credentials(&server_url, &username)?;

    info!("Xtream import started: server={}", server_url);

    let creds = XtreamCredentials {
        server_url: server_url.clone(),
        username: username.clone(),
        password: password.clone(),
    };

    let playlist_user_agent = with_db(&state.pool, get_playlist_user_agent).await?;

    debug!("Fetching channels from Xtream API: {}", server_url);
    // A new profile has no channels, so no list has to have any
    let channels = fetch_xtream_channels_with_progress(
        &creds,
        Some(&playlist_user_agent),
        ExpectedSections::default(),
        |progress| {
            let _ = app.emit("import-progress", progress);
        },
    )
    .await
    .map_err(|e| {
        error!("Failed to fetch Xtream channels: {:#}", e);
        xtream_failure(e)
    })?;

    info!("Fetched {} channels from Xtream API", channels.len());

    // An account with no active subscription answers every list endpoint with
    // an empty array rather than an error, so the import would otherwise
    // succeed into an empty playlist.
    playlist_domain::validate_import_not_empty(channels.len())?;

    let playlist = playlist_domain::build_xtream_playlist(name, server_url, username, password)?;

    let imported = with_db(&state.pool, move |conn| {
        write_xtream_import(conn, playlist, channels)
    })
    .await?;
    if let Some(id) = imported.id {
        epg.playlist_written(id).await;
    }
    schedule_library_scan(app);
    Ok(imported)
}

/// The database half of an Xtream import, all or nothing: the playlist, its
/// channels and its provider guide source. The source is fetched once the
/// profile is active (`set_active_profile_id` runs the due-check).
pub(crate) fn write_xtream_import(
    conn: &Connection,
    playlist: Playlist,
    channels: Vec<Channel>,
) -> Result<Playlist, AppError> {
    // `create_channels_batch` does not open a transaction of its own, so
    // this one keeps every batch atomic with the rest of the import.
    let tx = crate::db::write_transaction(conn)?;

    let playlist_id = mutations::create_playlist(&tx, &playlist).map_err(|e| {
        error!("Failed to create playlist: {}", e);
        e
    })?;

    debug!("Created playlist with ID: {}", playlist_id);

    let channels_with_playlist =
        playlist_domain::assign_playlist_id_to_channels(channels, playlist_id);
    let total_channels = channels_with_playlist.len();
    debug!(
        "Inserting {} channels in batches of {}...",
        total_channels,
        playlist_domain::DEFAULT_BATCH_SIZE
    );

    let batches = playlist_domain::batch_channels(
        channels_with_playlist,
        playlist_domain::DEFAULT_BATCH_SIZE,
    );
    for (batch_num, batch) in batches.iter().enumerate() {
        mutations::create_channels_batch(&tx, batch).map_err(|e| {
            error!("Failed to insert channel batch: {}", e);
            e
        })?;
        debug!("Inserted batch {}/{}", batch_num + 1, batches.len());
    }

    info!(
        "Xtream import completed: {} channels imported",
        total_channels
    );

    let source_id = ensure_xtream_source(&tx, playlist_id)?;
    debug!("Provider guide source {source_id} for playlist {playlist_id}");

    // Cosmetic: a failed override recompute must not roll back the import.
    // A failed UPDATE rolls back only itself, never the transaction.
    if let Err(e) = crate::db::logo_fallbacks::apply_after_channel_write(&tx, playlist_id) {
        warn!(
            "Logo overrides for playlist {} not updated: {}",
            playlist_id, e
        );
    }

    tx.commit()?;

    let mut result = playlist;
    result.id = Some(playlist_id);
    Ok(result)
}

/// Read the subscription expiry an Xtream provider reports for a playlist
///
/// Asks the panel on every call, so a renewal shows up without waiting for a
/// playlist refresh, and caches the answer. `None` covers every case with
/// nothing to show: an M3U playlist, an account with no expiry date, or a
/// provider that could not be reached with no earlier value stored. Failing to
/// reach the provider is not an error here; the line is decoration and must
/// never interrupt someone whose provider happens to be down.
#[tauri::command]
pub async fn get_subscription_expiry(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<Option<String>, AppError> {
    let (playlist, user_agent, cache) = with_db(&state.pool, move |conn| {
        let playlist = queries::get_playlist_by_id(conn, playlist_id)?
            .ok_or(AppError::PlaylistNotFound(playlist_id))?;
        let user_agent = get_playlist_user_agent(conn)?;
        let cache = queries::get_xtream_expiry_cache(conn, playlist_id)?;
        Ok((playlist, user_agent, cache))
    })
    .await?;

    let Ok(creds) = playlist_domain::extract_xtream_credentials(&playlist) else {
        return Ok(None);
    };

    let now = chrono::Utc::now();
    if !playlist_domain::subscription_check_due(
        cache.expires_at.as_deref(),
        cache.checked_at.as_deref(),
        now,
        playlist_domain::SUBSCRIPTION_CHECK_INTERVAL_HOURS,
    ) {
        debug!(
            "Subscription expiry for playlist {playlist_id} is current, not asking the provider"
        );
        return Ok(cache.expires_at);
    }

    let user_info = match crate::playlist::fetch_user_info(&creds, Some(&user_agent)).await {
        Ok(user_info) => user_info,
        Err(e) => {
            debug!("Subscription expiry lookup failed, using last known value: {e}");
            return Ok(cache.expires_at);
        }
    };

    let expiry = playlist_domain::xtream_expiry_for_storage(user_info.exp_date.as_deref());

    let to_store = expiry.clone();
    let checked_at = now.to_rfc3339();
    with_db(&state.pool, move |conn| {
        Ok(mutations::set_xtream_expiry(
            conn,
            playlist_id,
            to_store.as_deref(),
            &checked_at,
        )?)
    })
    .await?;

    Ok(expiry)
}

#[tauri::command]
pub async fn refresh_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    epg: State<'_, EpgService>,
    playlist_id: i64,
) -> Result<MergeResult, AppError> {
    let (playlist, is_xtream, playlist_user_agent, stored_types) =
        with_db(&state.pool, move |conn| {
            let playlist = queries::get_playlist_by_id(conn, playlist_id)?
                .ok_or(AppError::PlaylistNotFound(playlist_id))?;
            let is_xtream = playlist.xtream_username.is_some();
            let ua = get_playlist_user_agent(conn)?;
            let types = queries::get_playlist_content_types(conn, playlist_id)?;
            Ok((playlist, is_xtream, ua, types))
        })
        .await?;

    let (fresh_channels, series_groups): (Vec<Channel>, Vec<SeriesGroup>) = if is_xtream {
        let creds = XtreamCredentials {
            server_url: playlist.url.clone().unwrap_or_default(),
            username: playlist.xtream_username.clone().unwrap_or_default(),
            password: playlist.xtream_password.clone().unwrap_or_default(),
        };

        info!(
            "Refreshing Xtream playlist '{}' (ID {})",
            playlist.name, playlist_id
        );
        // Every kind the profile has must come back with channels: an empty
        // list would otherwise delete them all, favourites included.
        let channels = fetch_xtream_channels_with_progress(
            &creds,
            Some(&playlist_user_agent),
            ExpectedSections::from_content_types(&stored_types),
            |progress| {
                let _ = app.emit("refresh-progress", progress);
            },
        )
        .await
        .map_err(|e| {
            error!("Failed to fetch Xtream channels for refresh: {:#}", e);
            xtream_failure(e)
        })?;
        (channels, Vec::new())
    } else {
        let source = playlist
            .url
            .clone()
            .or(playlist.file_path.clone())
            .ok_or_else(|| {
                AppError::InvalidInput("Playlist has no URL or file path".to_string())
            })?;

        info!(
            "Refreshing M3U playlist '{}' (ID {})",
            playlist.name, playlist_id
        );
        let parsed = parse_m3u(&source, Some(&playlist_user_agent))
            .await
            .map_err(|e| {
                error!("Failed to read M3U for refresh: {:#}", e);
                m3u_failure(e)
            })?;

        let grouped = series_domain::group_series(parsed);
        let mut channels = grouped.plain;
        channels.extend(grouped.series.iter().map(|g| g.channel.clone()));
        (channels, grouped.series)
    };

    // Refuse a refresh that produced nothing before touching the database. A
    // provider answering with an HTML error page under HTTP 200, an expired
    // subscription or a truncated response all parse to an empty list, and
    // merge_channels would then find every stored row unmatched and delete the
    // playlist's entire contents, favourites included, while reporting success.
    playlist_domain::validate_refresh_not_empty(fresh_channels.len())?;

    let playlist_name = playlist.name.clone();
    let result = with_db(&state.pool, move |conn| {
        let result = mutations::merge_channels(conn, playlist_id, &fresh_channels, is_xtream)?;
        if !is_xtream {
            mutations::replace_series_episodes(conn, playlist_id, &series_groups)?;
        }
        // Cosmetic: the merge is already committed, so a failed override
        // recompute must not report the refresh as failed or skip the stamp.
        if let Err(e) = crate::db::logo_fallbacks::apply_after_channel_write(conn, playlist_id) {
            warn!(
                "Logo overrides for playlist {} not updated: {}",
                playlist_id, e
            );
        }
        mutations::update_playlist_last_updated(conn, playlist_id)?;
        Ok(result)
    })
    .await?;
    // After the commit and in its own transaction, so a failure can neither
    // fail the refresh nor leave part of it applied.
    epg.playlist_written(playlist_id).await;

    info!(
        "Playlist '{}' refreshed: {} added, {} updated, {} removed ({} total)",
        playlist_name, result.added, result.updated, result.removed, result.total
    );
    schedule_watch_later_match(app.clone(), Some(playlist_id));
    schedule_library_scan(app);

    Ok(result)
}

#[tauri::command]
pub async fn get_stale_playlist_ids(state: State<'_, AppState>) -> Result<Vec<i64>, AppError> {
    let stale = with_db(&state.pool, |conn| {
        Ok(queries::get_stale_playlists(conn, 7)?)
    })
    .await?;
    Ok(stale.iter().filter_map(|p| p.id).collect())
}

#[tauri::command]
pub async fn get_playlists(state: State<'_, AppState>) -> Result<Vec<Playlist>, AppError> {
    with_db(&state.pool, |conn| Ok(queries::get_playlists(conn)?)).await
}

#[tauri::command]
pub async fn delete_playlist(
    state: State<'_, AppState>,
    epg: State<'_, EpgService>,
    id: i64,
) -> Result<(), AppError> {
    let cache_dir = state.epg_cache_dir.clone();
    let had_sources = with_db(&state.pool, move |conn| {
        delete_playlist_and_guide(conn, &cache_dir, id)
    })
    .await?;
    if had_sources {
        epg.sources_removed().await;
    }
    Ok(())
}

/// Delete a playlist. Its guide sources, channels and programmes go with it
/// through the cascade; their cache files, which the cascade cannot reach,
/// are swept after the commit. Returns whether it had guide sources.
pub(crate) fn delete_playlist_and_guide(
    conn: &Connection,
    cache_dir: &Path,
    id: i64,
) -> Result<bool, AppError> {
    let had_sources: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM epg_source WHERE playlist_id = ?1)",
        [id],
        |r| r.get(0),
    )?;
    mutations::delete_playlist(conn, id)?;
    // The playlist is gone either way; a file left behind goes at the next
    // sweep.
    if let Err(e) = sweep_cache_dir(conn, cache_dir, false) {
        warn!("EPG cache not swept after deleting playlist {id}: {e}");
    }
    Ok(had_sources)
}

/// Channel count per playlist, for the profile cards. A playlist with no
/// channels is absent from the map rather than mapped to 0.
#[tauri::command]
pub async fn get_playlist_channel_counts(
    state: State<'_, AppState>,
) -> Result<HashMap<i64, i64>, AppError> {
    with_db(&state.pool, |conn| {
        Ok(queries::get_playlist_channel_counts(conn)?)
    })
    .await
}

#[tauri::command]
pub async fn rename_playlist(
    state: State<'_, AppState>,
    playlist_id: i64,
    new_name: String,
) -> Result<(), AppError> {
    playlist_domain::validate_playlist_name(&new_name)?;

    let name_for_log = new_name.clone();
    with_db(&state.pool, move |conn| {
        Ok(mutations::rename_playlist(conn, playlist_id, &new_name)?)
    })
    .await?;

    info!("Playlist ID {} renamed to: {}", playlist_id, name_for_log);

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_helpers::{create_test_playlist, setup_test_db};
    use crate::epg::sources::{feed_path, list_sources};
    use crate::epg::test_support::{add_manual, TestDir};
    use crate::epg_domain::source::SourceOrigin;
    use rusqlite::params;

    fn channel(name: &str, epg_id: Option<&str>) -> Channel {
        Channel {
            id: None,
            playlist_id: 0,
            name: name.to_string(),
            url: format!("http://provider.example/{name}"),
            logo: None,
            group_name: Some("News".to_string()),
            epg_id: epg_id.map(str::to_string),
            tvg_name: None,
            content_type: "live".to_string(),
            is_favorite: false,
            sort_order: 0,
            category_order: 0,
            created_at: None,
            rating: None,
        }
    }

    fn import(conn: &Connection) -> i64 {
        let playlist = playlist_domain::build_xtream_playlist(
            "Provider".to_string(),
            "http://provider.example:8080".to_string(),
            "john".to_string(),
            "secret".to_string(),
        )
        .unwrap();
        let channels = vec![channel("SVT1", Some("svt1.se")), channel("TV4", None)];
        write_xtream_import(conn, playlist, channels)
            .unwrap()
            .id
            .unwrap()
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    /// What the frontend receives for an error: the serialized `AppError`.
    fn sent_to_frontend(err: &AppError) -> String {
        serde_json::to_string(err).unwrap()
    }

    fn closed_port() -> u16 {
        // Bound and released again: nothing listens there, so the connection
        // is refused at once
        std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    #[tokio::test]
    async fn a_failed_m3u_download_never_shows_the_login_in_the_address() {
        let source = format!(
            "http://john:secret@127.0.0.1:{}/get.php?username=john&password=secret",
            closed_port()
        );
        let err = parse_m3u(&source, None).await.unwrap_err();
        assert!(
            format!("{err:#}").contains("secret"),
            "precondition: the chain below the sentence carries the address"
        );

        let sent = sent_to_frontend(&m3u_failure(err));

        assert_eq!(
            sent,
            r#"{"code":"Parse","details":"Could not connect to the playlist server"}"#
        );
    }

    #[tokio::test]
    async fn an_empty_section_on_refresh_reaches_the_viewer_as_a_sentence() {
        use crate::http::test_server::{respond, serve};
        let server = serve(vec![respond("200 OK", b"[]")]).await;
        let creds = XtreamCredentials {
            server_url: server.base.clone(),
            username: "u".to_string(),
            password: "p".to_string(),
        };
        let expected = ExpectedSections::from_content_types(&["series".to_string()]);
        let err = fetch_xtream_channels_with_progress(&creds, None, expected, |_| {})
            .await
            .unwrap_err();

        let sent = sent_to_frontend(&xtream_failure(err));

        assert_eq!(
            sent,
            r#"{"code":"Http","details":"The provider sent no series, though this profile has some. Nothing was changed. Try refreshing again later."}"#
        );
    }

    #[tokio::test]
    async fn a_failed_xtream_fetch_never_shows_the_login() {
        use crate::http::test_server::{respond, serve};
        let server = serve(vec![respond("404 Not Found", b"")]).await;
        let creds = XtreamCredentials {
            server_url: server.base.replace("http://", "http://john:secret@"),
            username: "john".to_string(),
            password: "secret".to_string(),
        };
        let err =
            fetch_xtream_channels_with_progress(&creds, None, ExpectedSections::default(), |_| {})
                .await
                .unwrap_err();

        let sent = sent_to_frontend(&xtream_failure(err));

        assert_eq!(
            sent,
            r#"{"code":"Http","details":"Could not load the live categories from the provider: The provider answered 404 Not Found"}"#
        );
    }

    #[tokio::test]
    async fn an_xtream_address_that_is_no_web_address_never_shows_the_login() {
        // The request is never sent, and reqwest's own text for that quotes
        // the whole address.
        let creds = XtreamCredentials {
            server_url: "john:secret@host:8080".to_string(),
            username: "john".to_string(),
            password: "secret".to_string(),
        };
        let err =
            fetch_xtream_channels_with_progress(&creds, None, ExpectedSections::default(), |_| {})
                .await
                .unwrap_err();
        assert!(
            format!("{err:#}").contains("secret"),
            "precondition: the chain below the sentence carries the address"
        );

        let sent = sent_to_frontend(&xtream_failure(err));

        assert_eq!(
            sent,
            r#"{"code":"Http","details":"Could not load the live categories from the provider: The address of the provider is not a web address"}"#
        );
    }

    #[test]
    fn an_xtream_import_into_an_empty_database_creates_its_guide_source() {
        let conn = setup_test_db();

        let playlist_id = import(&conn);

        let sources = list_sources(&conn).unwrap();
        assert_eq!(sources.len(), 1);
        let source = &sources[0];
        assert_eq!(source.origin, SourceOrigin::Xtream);
        assert_eq!(source.playlist_id, Some(playlist_id));
        assert_eq!(source.url, None, "built from the login when fetched");
        assert!(source.enabled);
        assert_eq!(source.priority, 30);
        assert_eq!(count(&conn, "channels"), 2);
        assert_eq!(
            queries::get_setting(&conn, "epg_url").unwrap(),
            None,
            "the single-URL setting is not written any more"
        );
    }

    #[test]
    fn deleting_a_playlist_removes_its_guide_and_sweeps_its_cache_files() {
        let conn = setup_test_db();
        let dir = TestDir::new("delete-playlist");
        let playlist_id = import(&conn);
        let provider = list_sources(&conn).unwrap()[0].id;
        let manual = add_manual(&conn, "http://epg.example/epg.xml");
        for source in [provider, manual] {
            conn.execute(
                "INSERT INTO epg_channel (source_id, key, first_start, last_stop, programme_count)
                 VALUES (?1, 'svt1.se', 100, 200, 1)",
                params![source],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO epg_programme (channel_id, start, stop, title)
                 VALUES (?1, 100, 200, 'News')",
                params![conn.last_insert_rowid()],
            )
            .unwrap();
            std::fs::write(feed_path(&dir.0, source), b"feed").unwrap();
        }

        assert!(delete_playlist_and_guide(&conn, &dir.0, playlist_id).unwrap());

        let left: Vec<i64> = list_sources(&conn).unwrap().iter().map(|s| s.id).collect();
        assert_eq!(left, [manual]);
        assert_eq!(count(&conn, "epg_channel"), 1);
        assert_eq!(count(&conn, "epg_programme"), 1);
        assert_eq!(count(&conn, "channels"), 0);
        assert!(!feed_path(&dir.0, provider).exists());
        assert!(feed_path(&dir.0, manual).exists());

        let m3u = create_test_playlist(&conn, "M3U");
        assert!(!delete_playlist_and_guide(&conn, &dir.0, m3u).unwrap());
    }
}
