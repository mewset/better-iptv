mod channel_domain;
mod commands;
mod db;
mod epg;
mod epg_domain;
pub mod error;
mod http;
mod logo_domain;
mod logo_fallback;
mod parental_domain;
mod playback;
mod playlist;
mod playlist_domain;
mod series_domain;
mod state;
mod tmdb;
mod tmdb_domain;
mod update_domain;
mod utils;
mod watch_later_domain;

pub use error::{AppError, AppResult};

use commands::*;
use db::schema::{ensure_active_profile, init_schema};
use log::info;
use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use state::AppState;
use tauri::Manager;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

/// PRAGMA initializer for each new connection in the pool
#[derive(Debug)]
struct PragmaCustomizer;

impl r2d2::CustomizeConnection<rusqlite::Connection, rusqlite::Error> for PragmaCustomizer {
    fn on_acquire(&self, conn: &mut rusqlite::Connection) -> Result<(), rusqlite::Error> {
        // Negative cache_size is in KiB, independent of the DB page size.
        // Each pooled connection has its own page cache.
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA cache_size = -8192;
             PRAGMA temp_store = memory;",
        )?;
        Ok(())
    }

    // r2d2 calls this when retiring a connection, not on each check-in.
    // glibc can otherwise retain the freed SQLite pages in its arenas.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn on_release(&self, conn: rusqlite::Connection) {
        unsafe extern "C" {
            fn malloc_trim(pad: usize) -> std::os::raw::c_int;
        }

        drop(conn);
        // SAFETY: glibc's thread-safe malloc_trim accepts any size_t pad
        // and releases only unused pages. No application pointers are passed.
        unsafe { malloc_trim(0) };
    }
}

fn database_pool(
    path: &std::path::Path,
    max_size: u32,
) -> Result<Pool<SqliteConnectionManager>, r2d2::Error> {
    // Open on demand. r2d2 otherwise replenishes every expired connection,
    // even when the app is idle. Checked-out connections are never reaped.
    Pool::builder()
        .max_size(max_size)
        .min_idle(Some(0))
        .idle_timeout(Some(std::time::Duration::from_secs(90)))
        .connection_customizer(Box::new(PragmaCustomizer))
        .build(SqliteConnectionManager::file(path))
}

/// Whether the web view draws `backdrop-filter`. WebKitGTK does not while its
/// DMA-BUF renderer is off, which `run` makes the default on Linux: seen in
/// screen captures on WebKitGTK 2.54 (sharp text behind a blurred scrim with
/// `WEBKIT_DISABLE_DMABUF_RENDERER=1`, blurred with `0`). Anything but "1"
/// leaves the renderer on.
fn backdrop_filter_drawn(linux: bool, disable_dmabuf_renderer: Option<&str>) -> bool {
    !(linux && disable_dmabuf_renderer == Some("1"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Workaround for WebKitGTK 2.50+ EGL display bug on Wayland
    // See: https://github.com/tauri-apps/tauri/issues/11988
    // See: https://bugs.webkit.org/show_bug.cgi?id=280239
    #[cfg(target_os = "linux")]
    {
        // Respect a value the user already set (e.g. "0" to keep the faster
        // DMA-BUF renderer on GPUs that are not affected by the bug).
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }

    // Tell the page before it loads when the web view will draw no backdrop
    // filter, so glass surfaces are opaque from the first paint (`lib/glass`).
    let page_flags = if backdrop_filter_drawn(
        cfg!(target_os = "linux"),
        std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER")
            .ok()
            .as_deref(),
    ) {
        ""
    } else {
        "window.__BETTER_IPTV_NO_BACKDROP_FILTER__ = true;"
    };

    tauri::Builder::default()
        .append_invoke_initialization_script(page_flags)
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::Webview),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("better-ip-tv".to_string()),
                    }),
                ])
                .max_file_size(10_000_000) // 10 MB
                .rotation_strategy(RotationStrategy::KeepOne)
                // Same line layout as the plugin default (local time), plus a last line of defence: mask playlist/EPG credentials in every record, from Rust
                // and from the frontend alike, before it reaches the log file or the console
                .format(|out, message, record| {
                    out.finish(format_args!(
                        "{}[{}][{}] {}",
                        chrono::Local::now().format("[%Y-%m-%d][%H:%M:%S]"),
                        record.level(),
                        record.target(),
                        crate::utils::mask_credentials(&message.to_string())
                    ))
                })
                .build(),
        )
        .setup(|app| {
            // Get app data directory
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to get app data directory");

            // Create directory if it doesn't exist
            std::fs::create_dir_all(&app_data_dir).expect("Failed to create app data directory");

            // Guide feed cache. Not fatal: without it the guide cannot be
            // downloaded, everything else works.
            let epg_cache_dir = epg::sources::cache_dir(&app_data_dir);
            if let Err(e) = std::fs::create_dir_all(&epg_cache_dir) {
                log::warn!(
                    "Could not create EPG cache directory {}: {}",
                    epg_cache_dir.display(),
                    e
                );
            }

            // Database path
            let db_path = app_data_dir.join("better-ip-tv.db");

            // Build connection pool
            let pool = database_pool(&db_path, 4).expect("Failed to create connection pool");

            // Startup logging
            info!("Better-IP-TV v{} starting", env!("CARGO_PKG_VERSION"));
            info!("Database: {}", db_path.display());
            info!("Connection pool: {} connections", pool.max_size());

            // Initialize schema using a connection from the pool
            {
                let conn = pool
                    .get()
                    .expect("Failed to get connection for schema init");

                init_schema(&conn).expect("Failed to initialize database schema");

                // Run migration for active profile setting
                ensure_active_profile(&conn).expect("Failed to ensure active profile setting");
            }

            // Create and manage app state
            let state = AppState::new(app.handle().clone(), pool, db_path.clone(), epg_cache_dir);
            let logo_pool = state.pool.clone();
            let logo_lock = state.logo_fallback_lock.clone();
            let epg_service =
                epg::service::EpgService::new(epg::service::ServiceParts::from_state(
                    &state,
                    std::sync::Arc::new(app.handle().clone()),
                ));
            let (cleanup_pool, cleanup_dir, cleanup_lock) = (
                state.pool.clone(),
                state.epg_cache_dir.clone(),
                state.epg_refresh_lock.clone(),
            );
            let recorder_state = state.clone();
            app.manage(state);
            app.manage(epg_service.clone());

            // Off the boot path: drop the 3.1.x guide tables and delete
            // cache files of sources that no longer exist. Every start, so a
            // database a 3.1.x binary ran on in between is cleaned again.
            tauri::async_runtime::spawn_blocking(move || {
                let result = cleanup_pool.get().map_err(AppError::from).and_then(|conn| {
                    epg::sources::boot_cleanup(&conn, &cleanup_dir, &cleanup_lock)
                });
                if let Err(e) = result {
                    log::warn!("EPG clean-up at startup failed: {}", e);
                }
            });

            // TMDB enrichment: one search per visible title, plus the opt-in
            // library scan and the search for waiting watch later titles once
            // the first channel load is out of the way.
            tmdb::enrich::spawn_worker(app.handle().clone());
            let scan_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(tmdb::enrich::BACKGROUND_SCAN_START_DELAY).await;
                tmdb::watch_later_match::schedule_watch_later_match(scan_handle.clone(), None);
                tmdb::enrich::schedule_library_scan(scan_handle);
            });

            // Background guide refresh: every source due for the active
            // profile, one at a time. Parsing and storing run on the
            // blocking pool inside the ingest. Before its first check it
            // matches the channels to a guide stored before channel matching
            // existed, once per database.
            tauri::async_runtime::spawn(epg_service.run_background());

            // Watch progress: where MPV is in a film or episode, every few seconds.
            tauri::async_runtime::spawn(commands::progress::run_recorder(recorder_state));

            // iptv-org logo fallbacks: expire dead marks and refresh the list
            // weekly, well after startup.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(logo_fallback::LOGO_FALLBACK_START_DELAY).await;
                logo_fallback::run_maintenance(logo_pool, logo_lock, false).await;
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // MPV commands
            check_mpv_installed,
            play_channel,
            stop_playback,
            commands::playback::player_state,
            commands::playback::player_set_paused,
            commands::progress::get_watch_progress,
            commands::progress::set_watched,
            playback_status,
            // Playlist commands
            import_playlist,
            import_xtream_playlist,
            get_playlists,
            delete_playlist,
            refresh_playlist,
            get_subscription_expiry,
            get_stale_playlist_ids,
            get_playlist_channel_counts,
            // Channel commands
            get_channels,
            get_channel_groups,
            set_category_pinned,
            toggle_favorite,
            // Series commands
            get_series_info,
            get_xtream_series_id,
            play_episode_with_season,
            get_local_series_info,
            play_series_episodes,
            // Settings commands
            get_setting,
            set_setting,
            // Logo fallback
            report_dead_logos,
            // Profile management commands
            get_active_profile_id,
            set_active_profile_id,
            rename_playlist,
            // EPG commands
            get_epg_now_next,
            get_epg_guide,
            get_epg_guide_keys,
            add_epg_source,
            update_epg_source,
            remove_epg_source,
            refresh_epg,
            set_epg_time_policy,
            get_epg_status,
            get_channel_epg_keys,
            set_channel_epg_match,
            search_epg_channels,
            get_channel_match_details,
            // Parental controls commands
            set_parental_pin,
            verify_parental_pin,
            reset_parental_pin,
            set_blocked_channels,
            get_parental_settings,
            // Update check
            check_for_update,
            // TMDB
            get_tmdb_cards,
            get_title_ratings,
            get_featured_titles,
            get_tmdb_status,
            check_tmdb_key,
            get_tmdb_details,
            get_tmdb_season,
            search_tmdb,
            set_tmdb_match,
            delete_tmdb_cache,
            get_home_rows,
            get_home_pick,
            // Watch later
            get_watch_later,
            save_channel_for_later,
            save_title_for_later,
            remove_from_watch_later,
            restore_to_watch_later,
            mark_watch_later_seen,
            search_tmdb_titles,
            get_tmdb_title,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                stop_player_on_exit(app);
            }
        });
}

/// Stop mpv when the app exits, every window of it. The process ends without
/// dropping the managed state, so `Drop for MpvPlayer` never runs, and mpv is
/// a process of its own: without this it plays on after the window is gone.
fn stop_player_on_exit(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Ok(mut player) = state.mpv_player.lock() else {
        return;
    };
    if let Err(e) = player.stop_all() {
        log::warn!("mpv was not stopped on exit: {e:#}");
    }
}

#[cfg(test)]
mod desktop_entry_tests {
    const TEMPLATE: &str = include_str!("../templates/better-iptv.desktop");
    const CONFIG: &str = include_str!("../tauri.conf.json");
    const CAPABILITY: &str = include_str!("../capabilities/default.json");

    /// Without a `log:` permission every `plugin:log|log` call from
    /// `src/lib/logger.ts` is denied and the frontend never reaches the log file.
    #[test]
    fn default_capability_allows_frontend_logging() {
        let capability: serde_json::Value =
            serde_json::from_str(CAPABILITY).expect("capability must be valid JSON");
        let permissions = capability["permissions"]
            .as_array()
            .expect("capability must list permissions");

        assert!(
            permissions.iter().any(|p| p == "log:default"),
            "the main window needs log:default for frontend log records"
        );
    }

    /// "Open logs folder" in Settings > About calls the opener plugin's
    /// `open_path`. The permission alone only enables the command: without a
    /// path in its scope every path is refused ("Not allowed to open path"),
    /// and the button did nothing.
    #[test]
    fn default_capability_lets_the_logs_folder_be_opened() {
        let capability: serde_json::Value =
            serde_json::from_str(CAPABILITY).expect("capability must be valid JSON");
        let open_path = capability["permissions"]
            .as_array()
            .expect("capability must list permissions")
            .iter()
            .find(|p| p["identifier"] == "opener:allow-open-path")
            .expect("opener:allow-open-path must be granted with a scope, not as a bare name");

        assert_eq!(
            open_path["allow"],
            serde_json::json!([{ "path": "$APPLOG" }]),
            "only the logs folder, and the folder itself: that is all the app opens"
        );
    }

    /// The Linux desktop entry must announce the same string the window
    /// reports as its class, or KDE's taskbar and GNOME Shell fall back to a
    /// generic icon. The window class is the main binary name, which the
    /// bundler exposes as `{{{exec}}}`. `{{{name}}}` is the product name
    /// ("Better IPTV") and was the original bug.
    #[test]
    fn startup_wm_class_uses_the_exec_variable() {
        let line = TEMPLATE
            .lines()
            .find(|l| l.starts_with("StartupWMClass="))
            .expect("template must declare StartupWMClass");

        assert_eq!(
            line, "StartupWMClass={{{exec}}}",
            "StartupWMClass must render from the binary name, not the product name"
        );
    }

    /// The template above only matters while the bundler renders it. Both
    /// Linux bundles that carry a desktop entry must still point at it.
    #[test]
    fn deb_and_rpm_bundles_render_this_template() {
        let config: serde_json::Value =
            serde_json::from_str(CONFIG).expect("tauri.conf.json must be valid JSON");

        for bundle in ["deb", "rpm"] {
            assert_eq!(
                config["bundle"]["linux"][bundle]["desktopTemplate"],
                "templates/better-iptv.desktop",
                "bundle.linux.{bundle}.desktopTemplate no longer points at the tested template"
            );
        }
    }
}

#[cfg(test)]
mod backdrop_tests {
    use super::backdrop_filter_drawn;

    #[test]
    fn no_backdrop_filter_on_linux_while_the_dmabuf_renderer_is_off() {
        assert!(!backdrop_filter_drawn(true, Some("1")));
    }

    #[test]
    fn the_filter_is_drawn_with_the_renderer_on_and_on_the_other_systems() {
        // The user's opt-out, and a value that does not turn the renderer off
        assert!(backdrop_filter_drawn(true, Some("0")));
        assert!(backdrop_filter_drawn(true, Some("")));
        assert!(backdrop_filter_drawn(true, None));
        // Windows and macOS do not read the variable at all
        assert!(backdrop_filter_drawn(false, Some("1")));
        assert!(backdrop_filter_drawn(false, None));
    }
}
