use crate::commands::{progress, with_db};
use crate::db::queries;
use crate::error::AppError;
use crate::playback::mpv::PlayerWindow;
use crate::playback::{self, ipc, PlaybackSettings};
use crate::state::{AppState, CurrentChannel};
use log::info;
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
    })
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
    let (channel, settings) = with_db(&state.pool, move |conn| {
        let channel = queries::get_channel_by_id(conn, channel_id)?
            .ok_or(AppError::ChannelNotFound(channel_id))?;
        let mut settings = build_playback_options(conn, Some(&channel.name))?;
        if channel.content_type == "vod" {
            settings.start_secs = start_secs;
        }
        Ok((channel, settings))
    })
    .await?;

    progress::record_now(&state).await;
    let window =
        playback::play_stream(state.mpv_player.clone(), channel.url.clone(), settings).await?;
    if window == PlayerWindow::Main {
        progress::clear_session(&state);
        if channel.content_type == "vod" {
            progress::begin_session(&state, channel_id, Vec::new());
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
