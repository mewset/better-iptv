use crate::commands::{progress, with_db};
use crate::db::queries;
use crate::error::AppError;
use crate::playback::controls::{self, PlayerControls};
use crate::playback::mpv::PlayerWindow;
use crate::playback::reconnect::{self, Reconnect};
use crate::playback::{self, ipc, queue, PlaybackSettings};
use crate::state::{AppState, CurrentChannel};
use log::{info, warn};
use std::path::{Path, PathBuf};
use tauri::State;

const MPV_SETTING_KEYS: &[&str] = &[
    "audio_language",
    "subtitle_language",
    "mpv_hardware_acceleration",
    "mpv_video_output",
    "mpv_deinterlace",
    "mpv_start_fullscreen",
    "mpv_cache_secs",
    "mpv_start_volume",
    "playlist_user_agent_mode",
    "playlist_user_agent_custom",
    "mpv_multiple_windows",
];

/// Build playback settings from database settings
pub fn build_playback_options(
    db: &rusqlite::Connection,
    title: Option<&str>,
) -> Result<PlaybackSettings, AppError> {
    let settings = queries::get_multiple_settings(db, MPV_SETTING_KEYS)?;

    let audio_lang = settings
        .get("audio_language")
        .filter(|s| !s.is_empty())
        .cloned();
    let subtitle_lang = settings
        .get("subtitle_language")
        .filter(|s| !s.is_empty())
        .cloned();
    let hwdec = settings
        .get("mpv_hardware_acceleration")
        .map(|s| s != "false")
        .unwrap_or(true);
    let video_output = settings.get("mpv_video_output").cloned();
    let deinterlace = settings.get("mpv_deinterlace").cloned();
    let start_fullscreen = settings
        .get("mpv_start_fullscreen")
        .map(|s| s == "true")
        .unwrap_or(false);
    let cache_secs = settings
        .get("mpv_cache_secs")
        .and_then(|s| s.parse::<u32>().ok());
    let multiple_windows = settings
        .get("mpv_multiple_windows")
        .is_some_and(|s| s == "true");
    let start_volume = settings
        .get("mpv_start_volume")
        .and_then(|s| s.parse::<u32>().ok());
    // The stream carries the same User-Agent as the playlist and EPG requests.
    let user_agent = crate::http::resolve_playlist_user_agent(
        settings.get("playlist_user_agent_mode").map(|s| s.as_str()),
        settings
            .get("playlist_user_agent_custom")
            .map(|s| s.as_str()),
    );

    Ok(PlaybackSettings {
        title: title.map(|s| s.to_string()),
        audio_lang,
        subtitle_lang,
        hwdec,
        video_output,
        deinterlace,
        start_fullscreen,
        cache_secs,
        start_volume,
        user_agent: Some(user_agent),
        start_secs: None,
        multiple_windows,
        controls: None,
        reconnect: None,
        queue_script: None,
    })
}

/// The app's own player controls for what is about to play, unless they are
/// turned off. A script that cannot be written leaves mpv's own.
pub fn player_controls(
    db: &rusqlite::Connection,
    data_dir: Option<&Path>,
    live: bool,
    series: Option<String>,
) -> Result<Option<PlayerControls>, AppError> {
    if queries::get_setting(db, "mpv_app_controls")?.as_deref() == Some("false") {
        return Ok(None);
    }
    let Some(dir) = data_dir else {
        return Ok(None);
    };
    match controls::install(dir) {
        Ok(script) => Ok(Some(PlayerControls {
            script,
            live,
            series,
        })),
        Err(e) => {
            warn!("Could not write the player controls, mpv's own are used: {e}");
            Ok(None)
        }
    }
}

/// The script that opens a stream again when its connection is lost. Without
/// it (it cannot be written) the stream still plays.
pub fn reconnect_script(data_dir: Option<&Path>, live: bool) -> Option<Reconnect> {
    match reconnect::install(data_dir?) {
        Ok(script) => Some(Reconnect { script, live }),
        Err(e) => {
            warn!("Could not write the reconnect script, a lost stream will end: {e}");
            None
        }
    }
}

/// The script that names queued episodes and resumes the first. Without it (it
/// cannot be written) they still play, from the beginning.
pub fn queue_script(data_dir: Option<&Path>) -> Option<PathBuf> {
    match queue::install(data_dir?) {
        Ok(script) => Some(script),
        Err(e) => {
            warn!("Could not write the queue script, episodes will not resume: {e}");
            None
        }
    }
}

#[tauri::command]
pub async fn check_mpv_installed() -> Result<bool, AppError> {
    playback::check_mpv_installed().await
}

#[tauri::command]
/// Plays a channel from the database. The frontend sends only the id: the
/// stream URL never leaves the backend, so the webview cannot hand MPV an
/// address of its own.
///
/// `start_secs` starts a film part-way (resuming); a film's progress is
/// recorded while it plays (`commands::progress`).
pub async fn play_channel(
    state: State<'_, AppState>,
    channel_id: i64,
    start_secs: Option<f64>,
) -> Result<PlayerWindow, AppError> {
    let db_path = state.db_path.clone();
    let (channel, settings) = with_db(&state.pool, move |conn| {
        let channel = queries::get_channel_by_id(conn, channel_id)?
            .ok_or(AppError::ChannelNotFound(channel_id))?;
        let mut settings = build_playback_options(conn, Some(&channel.name))?;
        if channel.content_type == "vod" {
            settings.start_secs = start_secs;
        }
        let live = channel.content_type == "live";
        settings.controls = player_controls(conn, db_path.parent(), live, None)?;
        settings.reconnect = reconnect_script(db_path.parent(), live);
        Ok((channel, settings))
    })
    .await?;

    progress::record_now(&state).await;
    let window =
        playback::play_stream(state.mpv_player.clone(), channel.url.clone(), settings).await?;
    if window == PlayerWindow::Main {
        progress::clear_session(&state);
        if channel.content_type == "vod" {
            progress::begin_session(&state, &channel, Vec::new());
        }
        *state.current_channel.write().await = Some(CurrentChannel::from_channel(&channel));
    }

    info!(
        "Playing channel: {} ({}) in the {:?} window",
        channel.name, channel.content_type, window
    );

    Ok(window)
}

#[tauri::command]
pub async fn stop_playback(state: State<'_, AppState>) -> Result<(), AppError> {
    progress::end_session(&state).await;
    playback::stop(state.mpv_player.clone()).await?;

    *state.current_channel.write().await = None;

    info!("Playback stopped");

    Ok(())
}

/// Whether the player is paused and which playlist entry plays, for the
/// now-playing dock; null without a player.
#[tauri::command]
pub async fn player_state() -> Result<Option<ipc::PlayerState>, AppError> {
    Ok(playback::player_state().await)
}

/// Pause or resume the player from the now-playing dock; whether it took it.
#[tauri::command]
pub async fn player_set_paused(paused: bool) -> Result<bool, AppError> {
    Ok(playback::set_paused(paused).await)
}

/// Whether MPV is still playing, and if it stopped on a failure, whether the
/// player or the stream was at fault.
#[tauri::command]
pub async fn playback_status(
    state: State<'_, AppState>,
) -> Result<playback::mpv::PlaybackStatus, AppError> {
    playback::status(state.mpv_player.clone()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_controls_are_used_unless_turned_off() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::schema::init_schema(&conn).unwrap();
        let dir = std::env::temp_dir().join(format!("biptv-setting-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let on = player_controls(&conn, Some(&dir), true, None)
            .unwrap()
            .unwrap();
        assert!(on.live && on.script.is_file());

        // Nowhere to write the script: mpv's own controls, and it still plays
        let missing = dir.join("missing");
        assert_eq!(
            player_controls(&conn, Some(&missing), true, None).unwrap(),
            None
        );

        crate::db::mutations::set_setting(&conn, "mpv_app_controls", "false").unwrap();
        assert_eq!(
            player_controls(&conn, Some(&dir), true, None).unwrap(),
            None
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_stream_plays_without_the_reconnect_script_when_it_cannot_be_written() {
        let dir = std::env::temp_dir().join(format!("biptv-reconnect-{}", std::process::id()));
        assert_eq!(reconnect_script(Some(&dir), true), None);
        std::fs::create_dir_all(&dir).unwrap();
        let script = reconnect_script(Some(&dir), true).unwrap();
        assert!(script.live && script.script.is_file());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
