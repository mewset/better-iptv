pub mod controls;
pub mod ipc;
pub mod mpv;
pub mod progress;
pub mod queue;
pub mod reconnect;

use crate::error::AppError;
use mpv::{MpvPlaybackOptions, MpvPlayer, PlaybackStatus, PlayerWindow};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

/// Write one of the app's mpv scripts into `dir` and return its path. Left
/// alone when it is already there as it should be, so a player starting
/// beside another never reads a half-written file.
fn install_script(dir: &Path, name: &str, script: &str) -> io::Result<PathBuf> {
    let path = dir.join(name);
    if !std::fs::read(&path).is_ok_and(|current| current == script.as_bytes()) {
        std::fs::write(&path, script)?;
    }
    Ok(path)
}

/// The MPV controller shared between commands.
pub type SharedPlayer = Arc<Mutex<MpvPlayer>>;

/// Owned MPV settings, read from the database and converted to borrowed
/// `MpvPlaybackOptions` right before spawning.
pub struct PlaybackSettings {
    pub title: Option<String>,
    pub audio_lang: Option<String>,
    pub subtitle_lang: Option<String>,
    pub hwdec: bool,
    pub video_output: Option<String>,
    pub deinterlace: Option<String>,
    pub start_fullscreen: bool,
    pub cache_secs: Option<u32>,
    pub start_volume: Option<u32>,
    pub user_agent: Option<String>,
    /// Seconds into the first file to start at (resuming).
    pub start_secs: Option<f64>,
    /// Not an mpv option: whether a start may open a window beside the one
    /// playing instead of replacing it (Settings → Playback).
    pub multiple_windows: bool,
    /// The app's own controls in place of mpv's, unless the viewer turned them off.
    pub controls: Option<controls::PlayerControls>,
    /// Opens a stream again when its connection is lost.
    pub reconnect: Option<reconnect::Reconnect>,
    /// Names the episodes of a queue and resumes the first.
    pub queue_script: Option<PathBuf>,
}

impl PlaybackSettings {
    pub fn as_options(&self) -> MpvPlaybackOptions<'_> {
        MpvPlaybackOptions {
            title: self.title.as_deref(),
            audio_lang: self.audio_lang.as_deref(),
            subtitle_lang: self.subtitle_lang.as_deref(),
            hwdec: self.hwdec,
            video_output: self.video_output.as_deref(),
            deinterlace: self.deinterlace.as_deref(),
            start_fullscreen: self.start_fullscreen,
            cache_secs: self.cache_secs,
            start_volume: self.start_volume,
            user_agent: self.user_agent.as_deref(),
            start_secs: self.start_secs,
            controls: self.controls.as_ref(),
            reconnect: self.reconnect.as_ref(),
            queue_script: self.queue_script.as_deref(),
        }
    }
}

/// A failed MPV operation as the frontend shows it: the whole chain, the
/// reason included ("Queued episode 2 cannot be played: The stream address ...").
/// Nothing in these chains quotes a stream address, which carries the login.
fn mpv_failure(e: anyhow::Error) -> AppError {
    AppError::Mpv(format!("{e:#}"))
}

fn lock_player(player: &SharedPlayer) -> Result<MutexGuard<'_, MpvPlayer>, AppError> {
    player
        .lock()
        .map_err(|_| AppError::Mpv("MPV player lock poisoned".to_string()))
}

/// Spawn MPV for a single stream. Stopping a previous instance can block for
/// up to five seconds, so the whole operation runs on the blocking pool.
pub async fn play_stream(
    player: SharedPlayer,
    url: String,
    settings: PlaybackSettings,
) -> Result<PlayerWindow, AppError> {
    tokio::task::spawn_blocking(move || {
        let mut mpv = lock_player(&player)?;
        mpv.play_stream(&url, &settings.as_options(), settings.multiple_windows)
            .map_err(mpv_failure)
    })
    .await?
}

/// Spawn MPV with a queue of URLs (series episodes) and the title of each.
pub async fn play_playlist(
    player: SharedPlayer,
    urls: Vec<String>,
    titles: Vec<String>,
    settings: PlaybackSettings,
) -> Result<PlayerWindow, AppError> {
    tokio::task::spawn_blocking(move || {
        let mut mpv = lock_player(&player)?;
        mpv.play_playlist(
            &urls,
            &titles,
            &settings.as_options(),
            settings.multiple_windows,
        )
        .map_err(mpv_failure)
    })
    .await?
}

/// Kill the followed MPV process, if any. Extra windows play on.
pub async fn stop(player: SharedPlayer) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let mut mpv = lock_player(&player)?;
        mpv.stop().map_err(mpv_failure)
    })
    .await?
}

/// Poll the MPV process: still playing, or exited, and if on a failure, whose.
pub async fn status(player: SharedPlayer) -> Result<PlaybackStatus, AppError> {
    tokio::task::spawn_blocking(move || {
        let mut mpv = lock_player(&player)?;
        Ok(mpv.status())
    })
    .await?
}

/// The longest the now-playing dock waits on the player. A player that is
/// alive but does not answer (a Windows pipe read has no timeout of its own)
/// must not hold anything up.
const ASK_DEADLINE: Duration = Duration::from_secs(2);

/// Clears a busy flag when the call it guards ends, also on a panic.
struct ClearOnDrop(&'static AtomicBool);

impl Drop for ClearOnDrop {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Ask the player something, waiting at most `ASK_DEADLINE`. While the last
/// ask of the same kind still waits on the player, this one is skipped
/// (None), so a player that stops answering never piles up waiting threads.
async fn ask_player<T: Send + 'static>(
    busy: &'static AtomicBool,
    ask: impl FnOnce() -> Option<T> + Send + 'static,
) -> Option<T> {
    if busy.swap(true, Ordering::AcqRel) {
        return None;
    }
    let task = tokio::task::spawn_blocking(move || {
        let _clear = ClearOnDrop(busy);
        ask()
    });
    match tokio::time::timeout(ASK_DEADLINE, task).await {
        Ok(answer) => answer.ok().flatten(),
        Err(_) => {
            log::debug!("The player did not answer in time");
            None
        }
    }
}

/// Whether the player is paused and which playlist entry plays, for the
/// now-playing dock; None without a player that answers.
pub async fn player_state() -> Option<ipc::PlayerState> {
    static BUSY: AtomicBool = AtomicBool::new(false);
    ask_player(&BUSY, || ipc::player_state(&ipc::socket_path())).await
}

/// Pause or resume the player; whether it took it.
pub async fn set_paused(paused: bool) -> bool {
    static BUSY: AtomicBool = AtomicBool::new(false);
    ask_player(&BUSY, move || {
        ipc::set_property(&ipc::socket_path(), "pause", serde_json::json!(paused)).then_some(())
    })
    .await
    .is_some()
}

/// Check if MPV is installed on the system (runs `mpv --version`).
pub async fn check_mpv_installed() -> Result<bool, AppError> {
    Ok(tokio::task::spawn_blocking(MpvPlayer::check_installed).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    // No test here starts mpv: an address is refused before anything is spawned.

    fn player() -> SharedPlayer {
        Arc::new(Mutex::new(MpvPlayer::new()))
    }

    fn settings() -> PlaybackSettings {
        PlaybackSettings {
            title: None,
            audio_lang: None,
            subtitle_lang: None,
            hwdec: true,
            video_output: None,
            deinterlace: None,
            start_fullscreen: false,
            cache_secs: None,
            start_volume: None,
            user_agent: None,
            start_secs: None,
            multiple_windows: false,
            controls: None,
            reconnect: None,
            queue_script: None,
        }
    }

    fn details(err: AppError) -> String {
        match err {
            AppError::Mpv(details) => details,
            other => panic!("expected an MPV error, got {other:?}"),
        }
    }

    const NOT_A_STREAM: &str = "ftp://john:secret@host/get.php?username=john&password=secret";

    #[tokio::test]
    async fn a_refused_stream_address_gives_the_reason_and_not_the_address() {
        let err = play_stream(player(), NOT_A_STREAM.to_string(), settings())
            .await
            .unwrap_err();

        assert_eq!(
            details(err),
            "The stream address must start with http, https, rtsp, rtsps, rtmp, rtmps, rtp, udp or srt"
        );
    }

    #[tokio::test]
    async fn a_refused_episode_address_names_the_episode_and_the_reason() {
        let urls = vec![
            "http://host/series/john/secret/1.mp4".to_string(),
            NOT_A_STREAM.to_string(),
        ];

        let err = play_playlist(player(), urls, Vec::new(), settings())
            .await
            .unwrap_err();

        assert_eq!(
            details(err),
            "Queued episode 2 cannot be played: The stream address must start with http, https, rtsp, rtsps, rtmp, rtmps, rtp, udp or srt"
        );
    }
}
