use anyhow::{Context, Result};
use log::{debug, info, warn};
use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use wait_timeout::ChildExt;

use crate::utils::{mask_credentials, only_servers};

/// Allowed URL schemes for stream playback: the protocols streams are served
/// over, each with its TLS form where it has one, plus SRT
const ALLOWED_SCHEMES: &[&str] = &[
    "http://", "https://", "rtsp://", "rtsps://", "rtmp://", "rtmps://", "rtp://", "udp://",
    "srt://",
];

/// Maximum allowed URL length
const MAX_URL_LENGTH: usize = 4096;

/// Validate a stream URL before passing to MPV
///
/// Checks:
/// - URL scheme is whitelisted (`ALLOWED_SCHEMES`), which also keeps out
///   mpv's own protocols (`edl://`, `av://`, ...) and anything mpv would read
///   as an option
/// - No control characters
/// - Reasonable URL length
///
/// Shell metacharacters such as `&` or `;` are allowed: mpv is started with the
/// URL as a single argument and no shell in between, so they reach mpv as
/// plain text, and a query string like `?token=a&exp=1` needs them.
///
/// Each error is a sentence the viewer is shown as it stands. None of them
/// quotes the address: it carries the provider's username and password.
fn validate_stream_url(url: &str) -> Result<()> {
    // Check URL length
    if url.len() > MAX_URL_LENGTH {
        return Err(anyhow::anyhow!(
            "The stream address is longer than {} characters",
            MAX_URL_LENGTH
        ));
    }

    // Check for allowed scheme
    let has_valid_scheme = ALLOWED_SCHEMES.iter().any(|scheme| url.starts_with(scheme));
    if !has_valid_scheme {
        warn!(
            "Rejected URL with invalid scheme: {}",
            url.chars().take(50).collect::<String>()
        );
        return Err(anyhow::anyhow!(
            "The stream address must start with http, https, rtsp, rtsps, rtmp, rtmps, rtp, udp or srt"
        ));
    }

    if url.chars().any(char::is_control) {
        warn!("Rejected URL containing control characters");
        return Err(anyhow::anyhow!(
            "The stream address contains characters that are not allowed in an address"
        ));
    }

    Ok(())
}

/// Get the path to MPV executable
///
/// On macOS, looks on PATH and then in the Homebrew and MacPorts folders. On Linux, uses PATH.
/// On macOS/Linux, uses system MPV only.
fn get_mpv_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        // Try bundled MPV first (Windows only)
        // Bundled MPV is in resources/mpv/mpv.exe relative to the executable
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                // Check if mpv.exe exists in the bundle
                let bundled_mpv = exe_dir.join("mpv").join("mpv.exe");
                if bundled_mpv.exists() {
                    info!("Using bundled MPV at: {}", bundled_mpv.display());
                    return bundled_mpv;
                }
            }
        }

        // Fallback to system MPV
        info!("Bundled MPV not found, falling back to system MPV");
        PathBuf::from("mpv.exe")
    }

    #[cfg(target_os = "macos")]
    {
        find_mpv_macos(std::env::var_os("PATH").as_deref(), |path| path.is_file())
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        PathBuf::from("mpv")
    }
}

/// Where Homebrew (Apple Silicon, then Intel) and MacPorts put `mpv`.
#[cfg(any(target_os = "macos", test))]
const MACOS_MPV_DIRS: &[&str] = &["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"];

/// The `mpv` to start on macOS: the first one on `path`, else the first one in the package
/// managers' folders, else a bare `mpv`, whose spawn then fails as not installed. An app opened
/// from Finder gets a PATH without the package managers' folders, so a Homebrew mpv is only
/// found on PATH when the app was started from a terminal (#122).
#[cfg(any(target_os = "macos", test))]
fn find_mpv_macos(path: Option<&OsStr>, is_file: impl Fn(&std::path::Path) -> bool) -> PathBuf {
    let on_path = path.into_iter().flat_map(std::env::split_paths);
    let known = MACOS_MPV_DIRS.iter().map(PathBuf::from);
    on_path
        .chain(known)
        .map(|dir| dir.join("mpv"))
        .find(|candidate| is_file(candidate))
        .unwrap_or_else(|| PathBuf::from("mpv"))
}

/// The command that starts MPV. An AppImage's AppRun points `LD_LIBRARY_PATH` and the GTK/GIO
/// variables into the image, and a system mpv that inherits them loads the bundled libraries (an
/// OpenSSL older than the system curl needs) and exits at once (#85). So nothing inside `APPDIR`
/// reaches mpv. Outside an AppImage `APPDIR` is unset and the environment passes unchanged.
fn mpv_command() -> Command {
    let mut cmd = Command::new(get_mpv_path());
    if let Some(appdir) = std::env::var_os("APPDIR") {
        for (key, value) in env_without_appdir(&appdir, std::env::vars_os()) {
            match value {
                Some(value) => cmd.env(key, value),
                None => cmd.env_remove(key),
            };
        }
    }
    cmd
}

/// The changes that keep `appdir` out of an environment: a `:`-separated value loses its entries
/// inside `appdir`, and a variable left with none is removed (`None`). Unaffected variables are
/// not listed.
fn env_without_appdir(
    appdir: &OsStr,
    vars: impl Iterator<Item = (OsString, OsString)>,
) -> Vec<(OsString, Option<OsString>)> {
    let appdir = appdir.to_string_lossy();
    let appdir = appdir.trim_end_matches('/');
    if appdir.is_empty() {
        return Vec::new();
    }
    let inside = |entry: &str| {
        entry
            .strip_prefix(appdir)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    vars.filter_map(|(key, value)| {
        let value = value.to_string_lossy();
        if !value.split(':').any(inside) {
            return None;
        }
        let kept: Vec<&str> = value
            .split(':')
            .filter(|entry| !entry.is_empty() && !inside(entry))
            .collect();
        Some((
            key,
            (!kept.is_empty()).then(|| OsString::from(kept.join(":"))),
        ))
    })
    .collect()
}

/// The window title of a queue: mpv fills in the playing file's own title.
const QUEUE_WINDOW_TITLE: &str = "${media-title}";

/// MPV player controller using external process approach
pub struct MpvPlayer {
    /// The window the app follows: the now-playing bar, the status poll and
    /// Stop are all about this one.
    process: Option<Child>,
    /// Windows opened beside `process` while multiple windows are allowed.
    /// The app does not follow them: it only reaps the ones the viewer has
    /// closed and ends the rest when it exits.
    extra: Vec<Child>,
    /// Set when the last process exited with a failure code, until `status()` reports it.
    last_exit_failure: Option<PlaybackFailure>,
}

/// MPV playback options
#[derive(Clone, Copy)]
pub struct MpvPlaybackOptions<'a> {
    pub title: Option<&'a str>,
    pub audio_lang: Option<&'a str>,
    pub subtitle_lang: Option<&'a str>,
    pub hwdec: bool,
    pub video_output: Option<&'a str>,
    pub deinterlace: Option<&'a str>,
    pub start_fullscreen: bool,
    pub cache_secs: Option<u32>,
    pub start_volume: Option<u32>,
    /// User-Agent for the stream request, the same one the playlist and EPG
    /// downloads use, so providers that allow-list players see one identity.
    pub user_agent: Option<&'a str>,
    /// Seconds into the first file to start at (resuming).
    pub start_secs: Option<f64>,
    /// The app's own controls in place of mpv's.
    pub controls: Option<&'a super::controls::PlayerControls>,
    /// Opens a stream again when its connection is lost.
    pub reconnect: Option<&'a super::reconnect::Reconnect>,
    /// Names the episodes of a queue and resumes the first (`queue`).
    pub queue_script: Option<&'a std::path::Path>,
}

impl MpvPlayer {
    /// Create a new MPV player instance
    pub fn new() -> Self {
        Self {
            process: None,
            extra: Vec::new(),
            last_exit_failure: None,
        }
    }

    /// Check if MPV is installed on the system: `mpv --version` runs and
    /// succeeds. An mpv that starts but exits with an error (a broken
    /// install, a library it cannot load) cannot play anything either.
    pub fn check_installed() -> bool {
        command_succeeds(mpv_command().arg("--version"))
    }

    /// Apply MPV arguments from playback options
    fn apply_args(cmd: &mut Command, options: &MpvPlaybackOptions) {
        // Hardware acceleration
        if options.hwdec {
            cmd.arg("--hwdec=auto");
        } else {
            cmd.arg("--hwdec=no");
        }

        // Video output. Auto (also when unset) passes no --vo, so the viewer's mpv.conf applies
        // and mpv probes its own list. On macOS an mpv built without Vulkan can only show video
        // through its libmpv output, which a forced gpu-next or gpu shuts out (#122).
        match options.video_output {
            None | Some("auto") => {}
            Some(vo) => {
                cmd.arg(format!("--vo={}", vo));
            }
        }

        // mpv's high-quality profile, which only sets scaling options: the software output ignores
        // them. By its older name, as mpv 0.35 and older know no other and would not start.
        if options.video_output != Some("x11") {
            cmd.arg("--profile=gpu-hq");
        }

        // Deinterlacing
        if let Some(deinterlace) = options.deinterlace {
            match deinterlace {
                "yes" => {
                    cmd.arg("--deinterlace=yes");
                }
                "no" => {
                    cmd.arg("--deinterlace=no");
                }
                // mpv 0.37 and older have no "auto", and do not start with an option they
                // cannot read. In a config, here one given in place, they skip it.
                _ => {
                    cmd.arg("--include=memory://deinterlace=auto");
                }
            }
        }

        // Where playback starts is the app's to say (`--start` when resuming).
        // A position saved by the viewer's own mpv.conf (save-position-on-quit)
        // would otherwise start a live channel at an old point and leave it
        // waiting, with sound and no picture, for the stream to reach it (#122).
        cmd.arg("--resume-playback=no");

        // The window opens at once rather than with the first picture, so a
        // stream that is slow to start, or has sound only, can be seen and closed.
        cmd.arg("--force-window=yes");

        // Fullscreen
        if options.start_fullscreen {
            cmd.arg("--fullscreen");
        }

        // Volume
        if let Some(vol) = options.start_volume {
            cmd.arg(format!("--volume={}", vol.min(100)));
        }

        // Cache
        let cache_secs = options.cache_secs.unwrap_or(30);
        cmd.arg("--cache=yes")
            .arg(format!("--cache-secs={}", cache_secs))
            .arg("--demuxer-max-bytes=100M");

        // Picking the stream up again when its connection is lost
        if let Some(reconnect) = options.reconnect {
            cmd.args(super::reconnect::args(reconnect));
        }

        // Logging
        cmd.arg("--msg-level=all=error");

        // Title
        if let Some(title_str) = options.title {
            cmd.arg(format!("--title={}", title_str));
        }

        // Audio language preference
        if let Some(lang) = options.audio_lang {
            if !lang.is_empty() {
                cmd.arg(format!("--alang={}", lang));
            }
        }

        // Subtitle language preference
        if let Some(lang) = options.subtitle_lang {
            if !lang.is_empty() {
                cmd.arg(format!("--slang={}", lang));
            }
        }

        // User-Agent for the stream request
        if let Some(ua) = options.user_agent {
            if !ua.is_empty() {
                cmd.arg(format!("--user-agent={}", ua));
            }
        }
    }

    /// Log MPV command with masked credentials
    fn log_command(cmd: &Command, episode_count: Option<usize>) {
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        let safe_args = args
            .iter()
            .map(|arg| mask_credentials(arg))
            .collect::<Vec<_>>();

        if let Some(count) = episode_count {
            info!("MPV playlist command: {} episodes", count);
        }
        debug!("MPV command: mpv {}", safe_args.join(" "));
    }

    /// Start `cmd`: beside the followed window when multiple windows are
    /// allowed and it is still playing, otherwise in place of it.
    fn launch(&mut self, cmd: &mut Command, multiple_windows: bool) -> Result<PlayerWindow> {
        self.reap_extra();

        if multiple_windows && self.is_playing() {
            self.extra.push(spawn_child(cmd)?);
            return Ok(PlayerWindow::Extra);
        }

        self.stop()?;
        // Only the main player may bind the app's progress and control socket.
        cmd.arg(format!("--input-ipc-server={}", super::ipc::socket_path()));
        self.process = Some(spawn_child(cmd)?);
        self.last_exit_failure = None;
        Ok(PlayerWindow::Main)
    }

    /// Whether the followed window is still open.
    fn is_playing(&mut self) -> bool {
        self.process
            .as_mut()
            .is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }

    /// Forget the extra windows the viewer has closed, which also reaps them.
    fn reap_extra(&mut self) {
        self.extra
            .retain_mut(|child| !matches!(child.try_wait(), Ok(Some(_))));
    }

    /// Play a stream URL with playback options
    pub fn play_stream(
        &mut self,
        url: &str,
        options: &MpvPlaybackOptions,
        multiple_windows: bool,
    ) -> Result<PlayerWindow> {
        // Validate URL before passing to MPV
        validate_stream_url(url)?;

        // Build MPV command
        let mut cmd = mpv_command();
        Self::apply_args(&mut cmd, options);
        if let Some(controls) = options.controls {
            cmd.args(super::controls::args(controls));
        }
        cmd.args(Self::stream_args(url, options));

        // Log and spawn
        Self::log_command(&cmd, None);
        self.launch(&mut cmd, multiple_windows)
    }

    /// One stream, in a per-file option group (`--{ ... --}`) when it has
    /// options of its own: its channel's or film's name, as MPV's own controls
    /// show the media title, which is otherwise the stream's file name
    /// ("916783.m3u8"), and where to start (resuming).
    fn stream_args(url: &str, options: &MpvPlaybackOptions) -> Vec<String> {
        let mut own = Vec::new();
        if let Some(title) = options.title.map(str::trim).filter(|t| !t.is_empty()) {
            own.push(format!("--force-media-title={title}"));
        }
        if let Some(start) = options.start_secs.filter(|s| s.is_finite() && *s > 0.0) {
            own.push(format!("--start={start:.0}"));
        }
        if own.is_empty() {
            return vec![url.to_string()];
        }
        own.insert(0, "--{".to_string());
        own.push(url.to_string());
        own.push("--}".to_string());
        own
    }

    /// Play a playlist of URLs (for series episodes). `titles` are the
    /// episodes' names, in the order of `urls`: the window shows the one that
    /// is playing. One `--title` for the whole queue kept the first episode's
    /// name on the window while the later ones played.
    pub fn play_playlist(
        &mut self,
        urls: &[String],
        titles: &[String],
        options: &MpvPlaybackOptions,
        multiple_windows: bool,
    ) -> Result<PlayerWindow> {
        if urls.is_empty() {
            return Err(anyhow::anyhow!("There are no episodes to play"));
        }

        // Validate all URLs before passing to MPV
        for (i, url) in urls.iter().enumerate() {
            validate_stream_url(url)
                .with_context(|| format!("Queued episode {} cannot be played", i + 1))?;
        }

        let mut cmd = Self::queue_command(options);

        // Log and spawn
        Self::log_command(&cmd, Some(urls.len()));
        let window = self.launch(&mut cmd, multiple_windows)?;
        let player = match window {
            PlayerWindow::Main => self.process.as_mut(),
            PlayerWindow::Extra => self.extra.last_mut(),
        };
        if let Some(stdin) = player.and_then(|child| child.stdin.take()) {
            send_queue(stdin, super::queue::playlist(urls, titles));
        }
        Ok(window)
    }

    /// The command for a queue. The window follows the title of the file that
    /// is playing. The episodes themselves are not in it: mpv reads them from
    /// its standard input (`queue`).
    fn queue_command(options: &MpvPlaybackOptions) -> Command {
        let mut cmd = mpv_command();
        let queue_options = MpvPlaybackOptions {
            title: Some(QUEUE_WINDOW_TITLE),
            ..*options
        };
        Self::apply_args(&mut cmd, &queue_options);

        if let Some(controls) = options.controls {
            cmd.args(super::controls::args(controls));
        }

        cmd.args(super::queue::args(options.queue_script, options.start_secs));
        cmd.stdin(Stdio::piped());
        cmd
    }

    /// Stop the followed window. Extra windows play on: the viewer closes
    /// those in mpv.
    pub fn stop(&mut self) -> Result<()> {
        match self.process.take() {
            Some(child) => end_process(child),
            None => Ok(()),
        }
    }

    /// Stop every window, the extra ones too. What the app does when it exits.
    pub fn stop_all(&mut self) -> Result<()> {
        let mut result = self.stop();
        for child in self.extra.drain(..) {
            if let Err(e) = end_process(child) {
                result = result.and(Err(e));
            }
        }
        result
    }

    /// Poll the process and report whether it is still playing and, if it has
    /// exited, whether it exited on a failure and whose. A failure is
    /// reported once: the next call after it reads `failure: None`.
    pub fn status(&mut self) -> PlaybackStatus {
        self.reap_extra();
        if let Some(child) = &mut self.process {
            match child.try_wait() {
                Ok(None) => {
                    return PlaybackStatus {
                        playing: true,
                        failure: None,
                    }
                }
                Ok(Some(exit)) => {
                    self.last_exit_failure = exit_failure(exit.code());
                    self.process = None;
                }
                Err(_) => self.process = None,
            }
        }
        PlaybackStatus {
            playing: false,
            failure: self.last_exit_failure.take(),
        }
    }
}

/// Spawn mpv, with an error that tells a missing mpv apart. What mpv prints
/// goes through the app: its errors name the stream's address, login included.
fn spawn_child(cmd: &mut Command) -> Result<Child> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            anyhow::anyhow!("mpv could not be started because it was not found. Is mpv installed?")
        }
        _ => anyhow::Error::new(e).context("mpv could not be started"),
    })?;
    if let Some(out) = child.stdout.take() {
        std::thread::spawn(move || relay_output(out, std::io::stdout()));
    }
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || relay_output(err, std::io::stderr()));
    }
    Ok(child)
}

/// Hand mpv its queue. On a thread of its own, as a pipe takes only so much
/// before mpv reads it, which it does once it has started.
fn send_queue(mut to: impl Write + Send + 'static, playlist: String) {
    std::thread::spawn(move || {
        if let Err(e) = to.write_all(playlist.as_bytes()) {
            warn!("mpv did not take the whole queue: {e}");
        }
    });
}

/// Pass mpv's lines on without the addresses in them. Reads until mpv closes
/// its end, also when nothing can be written: a full pipe would stop mpv.
fn relay_output(from: impl Read, mut to: impl Write) {
    for line in BufReader::new(from).split(b'\n').map_while(Result::ok) {
        let _ = writeln!(to, "{}", only_servers(&String::from_utf8_lossy(&line)));
    }
}

/// Kill an mpv process and reap it, waiting at most a few seconds.
fn end_process(mut child: Child) -> Result<()> {
    // Send kill signal
    let _ = child.kill();

    // Wait with timeout (5 seconds) to prevent indefinite blocking
    if child
        .wait_timeout(Duration::from_secs(5))
        .context("The running mpv could not be stopped")?
        .is_none()
    {
        // Process didn't respond within timeout, force kill
        warn!("MPV process did not respond to kill signal, forcing termination");
        let _ = child.kill();
        // Try waiting again briefly
        let _ = child.wait_timeout(Duration::from_secs(1));
    }
    Ok(())
}

/// Whether a command runs and exits successfully.
fn command_succeeds(cmd: &mut Command) -> bool {
    cmd.output().is_ok_and(|output| output.status.success())
}

/// Which window a start opened: the one the app follows, or an extra one
/// beside it that the viewer handles in mpv alone. Serialized as `"main"` or
/// `"extra"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlayerWindow {
    Main,
    Extra,
}

/// What the frontend's playback poll learns about MPV. Serialized as
/// `{"playing":false,"failure":"player"}`, with `null` for no failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct PlaybackStatus {
    pub playing: bool,
    /// Why MPV exited on its own, when it did so on a failure.
    pub failure: Option<PlaybackFailure>,
}

/// Who a failed exit of MPV is down to. The viewer is told different things:
/// a stream that cannot be played is the provider's, an mpv that cannot
/// start is this machine's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackFailure {
    /// mpv could not start (exit code 1).
    Player,
    /// The stream could not be played (exit code 2 or 3).
    Stream,
}

/// The failure an MPV exit code stands for, if any.
///
/// mpv exits 1 when it fails to initialise, which includes an option or a
/// profile it does not know, 2 when the file could not be played (a provider
/// answering 503, a dead link), and 3 when only some files of a playlist
/// played. Closing the window exits 0, and `stop()` kills the process with a
/// signal, which has no exit code at all; neither is a failure.
pub fn exit_failure(code: Option<i32>) -> Option<PlaybackFailure> {
    match code {
        Some(1) => Some(PlaybackFailure::Player),
        Some(2) | Some(3) => Some(PlaybackFailure::Stream),
        _ => None,
    }
}

impl Drop for MpvPlayer {
    fn drop(&mut self) {
        let _ = self.stop_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mpv_found_with(path: Option<&str>, files: &[&str]) -> PathBuf {
        find_mpv_macos(path.map(OsStr::new), |p| {
            files.iter().any(|f| p == std::path::Path::new(f))
        })
    }

    #[test]
    fn what_mpv_prints_is_passed_on_without_the_login() {
        let mut shown = Vec::new();
        relay_output(
            &b"[curl] error\nFailed to open http://h.tv/live/me/secret/1.m3u8.\n\xff last"[..],
            &mut shown,
        );
        assert_eq!(
            String::from_utf8(shown).unwrap(),
            "[curl] error\nFailed to open http://h.tv/…\n\u{fffd} last\n"
        );
    }

    #[test]
    fn macos_mpv_on_path_wins() {
        let found = mpv_found_with(
            Some("/usr/bin:/custom/bin"),
            &["/custom/bin/mpv", "/opt/homebrew/bin/mpv"],
        );
        assert_eq!(found, PathBuf::from("/custom/bin/mpv"));
    }

    #[test]
    fn macos_finder_path_falls_back_to_homebrew() {
        // the PATH an app opened from Finder gets
        let finder = Some("/usr/bin:/bin:/usr/sbin:/sbin");
        assert_eq!(
            mpv_found_with(finder, &["/opt/homebrew/bin/mpv"]),
            PathBuf::from("/opt/homebrew/bin/mpv")
        );
        assert_eq!(
            mpv_found_with(finder, &["/usr/local/bin/mpv"]),
            PathBuf::from("/usr/local/bin/mpv")
        );
        assert_eq!(
            mpv_found_with(None, &["/opt/local/bin/mpv"]),
            PathBuf::from("/opt/local/bin/mpv")
        );
    }

    #[test]
    fn macos_without_any_mpv_stays_bare() {
        assert_eq!(
            mpv_found_with(Some("/usr/bin:/bin"), &[]),
            PathBuf::from("mpv")
        );
    }

    fn env_changes(appdir: &str, vars: &[(&str, &str)]) -> Vec<(String, Option<String>)> {
        env_without_appdir(
            OsStr::new(appdir),
            vars.iter()
                .map(|(k, v)| (OsString::from(k), OsString::from(v))),
        )
        .into_iter()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.map(|v| v.to_string_lossy().into_owned()),
            )
        })
        .collect()
    }

    #[test]
    fn appimage_entries_are_kept_away_from_mpv() {
        let a = "/tmp/.mount_betterAbc";
        let changes = env_changes(
            a,
            &[
                (
                    "LD_LIBRARY_PATH",
                    &format!("{a}/usr/lib/:{a}/usr/lib/x86_64-linux-gnu/:/opt/lib"),
                ),
                ("GTK_PATH", &format!("{a}//usr/lib/gtk-3.0")),
                (
                    "XDG_DATA_DIRS",
                    &format!("{a}/usr/share:/usr/share:/usr/local/share"),
                ),
                ("APPDIR", a),
                ("APPIMAGE", "/home/u/Better_IPTV.AppImage"),
                ("HOME", "/home/u"),
                ("GDK_BACKEND", "x11"),
            ],
        );
        assert_eq!(
            changes,
            vec![
                ("LD_LIBRARY_PATH".into(), Some("/opt/lib".into())),
                ("GTK_PATH".into(), None),
                (
                    "XDG_DATA_DIRS".into(),
                    Some("/usr/share:/usr/local/share".into())
                ),
                ("APPDIR".into(), None),
            ]
        );
    }

    #[test]
    fn a_path_that_only_shares_the_appdir_prefix_is_kept() {
        let changes = env_changes(
            "/tmp/.mount_abc/",
            &[(
                "PATH",
                "/tmp/.mount_abcdef/bin:/tmp/.mount_abc/usr/bin:/usr/bin",
            )],
        );
        assert_eq!(
            changes,
            vec![(
                "PATH".into(),
                Some("/tmp/.mount_abcdef/bin:/usr/bin".into())
            )]
        );
    }

    #[test]
    fn an_empty_appdir_changes_nothing() {
        assert!(env_changes("", &[("LD_LIBRARY_PATH", "/usr/lib")]).is_empty());
        assert!(env_changes("/", &[("LD_LIBRARY_PATH", "/usr/lib")]).is_empty());
    }

    #[test]
    fn exit_code_1_blames_the_player_and_2_or_3_the_stream() {
        assert_eq!(exit_failure(Some(1)), Some(PlaybackFailure::Player));
        assert_eq!(exit_failure(Some(2)), Some(PlaybackFailure::Stream));
        assert_eq!(exit_failure(Some(3)), Some(PlaybackFailure::Stream));
    }

    #[test]
    fn a_normal_quit_or_a_signal_is_no_failure() {
        assert_eq!(exit_failure(Some(0)), None);
        assert_eq!(exit_failure(Some(4)), None);
        assert_eq!(exit_failure(None), None);
    }

    #[test]
    fn the_status_reaches_the_frontend_as_player_stream_or_null() {
        let json = |failure| {
            serde_json::to_string(&PlaybackStatus {
                playing: false,
                failure,
            })
            .unwrap()
        };
        assert_eq!(
            json(Some(PlaybackFailure::Player)),
            r#"{"playing":false,"failure":"player"}"#
        );
        assert_eq!(
            json(Some(PlaybackFailure::Stream)),
            r#"{"playing":false,"failure":"stream"}"#
        );
        assert_eq!(json(None), r#"{"playing":false,"failure":null}"#);
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_runs_but_exits_with_an_error_is_not_an_installed_mpv() {
        assert!(command_succeeds(Command::new("sh").arg("-c").arg("exit 0")));
        assert!(!command_succeeds(
            Command::new("sh").arg("-c").arg("exit 1")
        ));
        assert!(!command_succeeds(&mut Command::new(
            "/nonexistent/better-iptv-test/mpv"
        )));
    }

    #[cfg(unix)]
    fn exited_player(code: i32) -> MpvPlayer {
        let mut child = Command::new("sh")
            .arg("-c")
            .arg(format!("exit {code}"))
            .spawn()
            .unwrap();
        child.wait().unwrap();
        MpvPlayer {
            process: Some(child),
            extra: Vec::new(),
            last_exit_failure: None,
        }
    }

    #[cfg(unix)]
    #[test]
    fn stop_ends_a_running_process() {
        // A stand-in for mpv: stop() is what Stop in the app calls.
        let child = Command::new("sleep").arg("60").spawn().unwrap();
        #[cfg(target_os = "linux")]
        let proc_entry = std::path::PathBuf::from(format!("/proc/{}", child.id()));
        let mut player = MpvPlayer {
            process: Some(child),
            extra: Vec::new(),
            last_exit_failure: None,
        };

        player.stop().unwrap();

        assert!(player.process.is_none());
        // Killed and reaped: the process is gone, not left as a zombie
        #[cfg(target_os = "linux")]
        assert!(!proc_entry.exists());
        assert_eq!(
            player.status(),
            PlaybackStatus {
                playing: false,
                failure: None
            },
            "a stop is not a failure"
        );
    }

    /// A stand-in for an mpv window that stays open.
    #[cfg(unix)]
    fn open_window() -> Command {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "exec sleep 60"]);
        cmd
    }

    /// A stand-in for an mpv window the viewer closes at once.
    #[cfg(unix)]
    fn closed_window() -> Command {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "exit 0"]);
        cmd
    }

    #[cfg(unix)]
    fn is_running(child: &mut Child) -> bool {
        matches!(child.try_wait(), Ok(None))
    }

    #[cfg(unix)]
    #[test]
    fn with_multiple_windows_a_start_opens_beside_the_playing_window() {
        let mut player = MpvPlayer::new();

        assert_eq!(
            player.launch(&mut open_window(), true).unwrap(),
            PlayerWindow::Main
        );
        let followed = player.process.as_ref().unwrap().id();
        assert_eq!(
            player.launch(&mut open_window(), true).unwrap(),
            PlayerWindow::Extra
        );

        assert_eq!(
            player.process.as_ref().unwrap().id(),
            followed,
            "the first window stays the one the app follows"
        );
        assert!(is_running(player.process.as_mut().unwrap()));
        assert_eq!(player.extra.len(), 1);
        player.stop_all().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn without_multiple_windows_a_start_replaces_the_playing_window() {
        let mut player = MpvPlayer::new();

        player.launch(&mut open_window(), false).unwrap();
        let replaced = player.process.as_ref().unwrap().id();
        assert_eq!(
            player.launch(&mut open_window(), false).unwrap(),
            PlayerWindow::Main
        );

        assert_ne!(player.process.as_ref().unwrap().id(), replaced);
        #[cfg(target_os = "linux")]
        assert!(!std::path::Path::new(&format!("/proc/{replaced}")).exists());
        assert!(player.extra.is_empty());
        player.stop_all().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn once_the_followed_window_is_closed_the_next_start_is_followed() {
        let mut player = MpvPlayer::new();
        player.launch(&mut closed_window(), true).unwrap();
        player.process.as_mut().unwrap().wait().unwrap();

        assert_eq!(
            player.launch(&mut open_window(), true).unwrap(),
            PlayerWindow::Main
        );
        assert!(player.extra.is_empty());
        player.stop_all().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn stop_leaves_the_extra_windows_and_stop_all_ends_them() {
        let mut player = MpvPlayer::new();
        player.launch(&mut open_window(), true).unwrap();
        player.launch(&mut open_window(), true).unwrap();
        #[cfg(target_os = "linux")]
        let extra_entry = format!("/proc/{}", player.extra[0].id());

        player.stop().unwrap();
        assert!(player.process.is_none());
        assert!(
            is_running(&mut player.extra[0]),
            "Stop is about the followed window only"
        );

        player.stop_all().unwrap();
        assert!(player.extra.is_empty());
        // Killed and reaped, not left as a zombie
        #[cfg(target_os = "linux")]
        assert!(!std::path::Path::new(&extra_entry).exists());
    }

    #[cfg(unix)]
    #[test]
    fn the_status_poll_forgets_extra_windows_that_were_closed() {
        let mut player = MpvPlayer::new();
        player.launch(&mut open_window(), true).unwrap();
        assert_eq!(
            player.launch(&mut closed_window(), true).unwrap(),
            PlayerWindow::Extra
        );
        player.extra[0].wait().unwrap();

        assert!(player.status().playing);
        assert!(player.extra.is_empty());
        player.stop_all().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn status_reports_a_failed_exit_once() {
        let mut player = exited_player(2);
        assert_eq!(
            player.status(),
            PlaybackStatus {
                playing: false,
                failure: Some(PlaybackFailure::Stream)
            }
        );
        assert_eq!(
            player.status(),
            PlaybackStatus {
                playing: false,
                failure: None
            }
        );
    }

    #[cfg(unix)]
    #[test]
    fn status_reports_an_mpv_that_could_not_start_as_a_player_failure() {
        let mut player = exited_player(1);
        assert_eq!(player.status().failure, Some(PlaybackFailure::Player));
    }

    fn args_of(options: &MpvPlaybackOptions) -> Vec<String> {
        let mut cmd = Command::new("mpv");
        MpvPlayer::apply_args(&mut cmd, options);
        cmd.get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect()
    }

    fn vo_args(video_output: Option<&str>) -> Vec<String> {
        let options = MpvPlaybackOptions {
            video_output,
            ..bare_options()
        };
        args_of(&options)
            .into_iter()
            .filter(|a| a.starts_with("--vo=") || a.starts_with("--profile="))
            .collect()
    }

    /// Ubuntu 22.04 (0.34), Debian 12 (0.35) and Ubuntu 24.04 (0.37) ship an
    /// mpv that exits at once on `--profile=high-quality` or `--deinterlace=auto`.
    #[test]
    fn older_mpv_can_read_the_arguments() {
        for (setting, arg) in [
            ("auto", "--include=memory://deinterlace=auto"),
            ("yes", "--deinterlace=yes"),
            ("no", "--deinterlace=no"),
        ] {
            let args = args_of(&MpvPlaybackOptions {
                deinterlace: Some(setting),
                ..bare_options()
            });
            assert!(args.contains(&arg.to_string()), "{args:?}");
            assert!(!args.contains(&"--deinterlace=auto".to_string()));
            assert!(!args.contains(&"--profile=high-quality".to_string()));
        }
    }

    #[test]
    fn mpv_never_resumes_on_its_own() {
        // A position the viewer's mpv.conf saved (save-position-on-quit) made
        // a live channel start at an old point and wait for the stream to
        // reach it, with sound and no picture (#122). The app passes where
        // to start; mpv's own resume would compete with it.
        assert!(args_of(&bare_options()).contains(&"--resume-playback=no".to_string()));
    }

    #[test]
    fn the_window_opens_before_the_picture() {
        // mpv opens its window only once it has video: until then a stream
        // that is slow to start, or has sound only, plays with nothing to
        // see or close.
        assert!(args_of(&bare_options()).contains(&"--force-window=yes".to_string()));
    }

    #[test]
    fn auto_video_output_leaves_the_choice_to_mpv() {
        let expected = vec!["--profile=gpu-hq".to_string()];
        assert_eq!(vo_args(None), expected);
        assert_eq!(vo_args(Some("auto")), expected);
    }

    #[test]
    fn a_chosen_video_output_is_passed_on() {
        assert_eq!(
            vo_args(Some("gpu-next")),
            vec!["--vo=gpu-next", "--profile=gpu-hq"]
        );
        assert_eq!(vo_args(Some("gpu")), vec!["--vo=gpu", "--profile=gpu-hq"]);
        assert_eq!(vo_args(Some("x11")), vec!["--vo=x11"]);
    }

    fn bare_options() -> MpvPlaybackOptions<'static> {
        MpvPlaybackOptions {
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
            controls: None,
            reconnect: None,
            queue_script: None,
        }
    }

    #[test]
    fn the_configured_user_agent_is_passed_to_mpv() {
        let options = MpvPlaybackOptions {
            user_agent: Some("VLC/3.0.20 LibVLC/3.0.20"),
            ..bare_options()
        };
        assert!(args_of(&options).contains(&"--user-agent=VLC/3.0.20 LibVLC/3.0.20".to_string()));
    }

    #[test]
    fn a_stream_starts_at_the_resume_point() {
        let args_from = |start_secs, title| {
            MpvPlayer::stream_args(
                "http://a/1",
                &MpvPlaybackOptions {
                    start_secs,
                    title,
                    ..bare_options()
                },
            )
        };
        assert_eq!(
            args_from(Some(1234.4), Some("One")),
            [
                "--{",
                "--force-media-title=One",
                "--start=1234",
                "http://a/1",
                "--}"
            ]
        );
        assert_eq!(
            args_from(Some(90.0), None),
            ["--{", "--start=90", "http://a/1", "--}"]
        );
        assert_eq!(args_from(Some(0.0), None), ["http://a/1"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_long_queue_reaches_the_player_whole() {
        // More than a pipe holds, to a player that is slow to read it
        let queue = "http://a/series/user/password/1.mkv\n".repeat(20_000);
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 0.2; exec wc -c"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        send_queue(child.stdin.take().unwrap(), queue.clone());
        let out = child.wait_with_output().unwrap();
        let read: usize = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
        assert_eq!(read, queue.len());
    }

    #[test]
    fn a_queue_is_read_from_standard_input() {
        // On the command line a series of some 250 episodes did not start on
        // Windows, which takes 32,767 characters for all of it (#125).
        let script = PathBuf::from("/data/queue.lua");
        let cmd = MpvPlayer::queue_command(&MpvPlaybackOptions {
            queue_script: Some(&script),
            start_secs: Some(90.0),
            ..bare_options()
        });
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy()).collect();
        assert!(args.ends_with(&[
            "--playlist=-".into(),
            "--script=/data/queue.lua".into(),
            "--script-opts-append=biptv-queue-start=90".into(),
        ]));
    }

    #[cfg(unix)]
    #[test]
    fn only_the_main_window_binds_the_control_socket() {
        let mut player = MpvPlayer::new();
        let mut main = open_window();
        let mut extra = open_window();
        player.launch(&mut main, true).unwrap();
        player.launch(&mut extra, true).unwrap();
        let binds = |cmd: &Command| {
            cmd.get_args()
                .any(|a| a.to_string_lossy().starts_with("--input-ipc-server="))
        };
        assert!(binds(&main));
        assert!(!binds(&extra));
    }

    #[test]
    fn a_stream_plays_under_its_name() {
        let options = MpvPlaybackOptions {
            title: Some("SVT1"),
            ..bare_options()
        };
        assert_eq!(
            MpvPlayer::stream_args("http://a/916783.m3u8", &options),
            [
                "--{",
                "--force-media-title=SVT1",
                "http://a/916783.m3u8",
                "--}"
            ]
        );
        assert_eq!(
            MpvPlayer::stream_args("http://a/916783.m3u8", &bare_options()),
            ["http://a/916783.m3u8"]
        );
    }

    #[test]
    fn a_queue_shows_the_title_of_the_file_that_is_playing() {
        let queue = MpvPlaybackOptions {
            title: Some(QUEUE_WINDOW_TITLE),
            ..bare_options()
        };
        assert!(args_of(&queue).contains(&"--title=${media-title}".to_string()));
    }

    #[test]
    fn no_user_agent_flag_without_a_configured_user_agent() {
        assert!(!args_of(&bare_options())
            .iter()
            .any(|a| a.starts_with("--user-agent=")));
    }

    #[cfg(unix)]
    #[test]
    fn status_does_not_report_a_normal_quit_as_a_failure() {
        let mut player = exited_player(0);
        assert_eq!(player.status().failure, None);
    }

    #[test]
    fn a_missing_mpv_binary_is_reported_as_not_installed() {
        let mut player = MpvPlayer::new();
        let err = player
            .launch(
                &mut Command::new("/nonexistent/better-iptv-test/mpv"),
                false,
            )
            .unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "mpv could not be started because it was not found. Is mpv installed?"
        );
    }

    #[test]
    fn test_check_installed() {
        // This will pass if MPV is installed on the system
        let installed = MpvPlayer::check_installed();
        debug!("MPV installed: {}", installed);
    }

    #[test]
    fn test_validate_url_valid_schemes() {
        assert!(validate_stream_url("http://example.com/stream.m3u8").is_ok());
        assert!(validate_stream_url("https://example.com/stream.m3u8").is_ok());
        assert!(validate_stream_url("rtsp://example.com/live").is_ok());
        assert!(validate_stream_url("rtsps://example.com/live").is_ok());
        assert!(validate_stream_url("rtmp://example.com/live").is_ok());
        assert!(validate_stream_url("rtmps://example.com/live/key").is_ok());
        assert!(validate_stream_url("srt://example.com:9000?streamid=live/tv1").is_ok());
        assert!(validate_stream_url("rtp://example.com:1234").is_ok());
        assert!(validate_stream_url("udp://239.0.0.1:1234").is_ok());
    }

    #[test]
    fn test_validate_url_invalid_schemes() {
        assert!(validate_stream_url("file:///etc/passwd").is_err());
        assert!(validate_stream_url("ftp://example.com/file").is_err());
        assert!(validate_stream_url("javascript:alert(1)").is_err());
        // mpv's own protocols and option-like strings stay out
        for url in [
            "edl://file.mkv",
            "av://lavfi:testsrc",
            "memory://x",
            "smb://host/share/a.mkv",
            "--script=/tmp/x.lua",
            "srt:/missing-slash",
        ] {
            assert!(validate_stream_url(url).is_err(), "{url}");
        }
        assert!(validate_stream_url("/etc/passwd").is_err());
        assert!(validate_stream_url("./local/file").is_err());
    }

    #[test]
    fn test_validate_url_accepts_query_strings_and_shell_characters() {
        assert!(validate_stream_url("http://example.com/live.m3u8?token=a&exp=1").is_ok());
        assert!(validate_stream_url("http://example.com/live/u/p$s;w|d/1.m3u8").is_ok());
    }

    #[test]
    fn test_validate_url_rejects_control_characters() {
        assert!(validate_stream_url("http://example.com/\nmalicious").is_err());
        assert!(validate_stream_url("http://example.com/a\rb").is_err());
        assert!(validate_stream_url("http://example.com/a\0b").is_err());
        assert!(validate_stream_url("http://example.com/a\tb").is_err());
    }

    #[test]
    fn test_validate_url_length() {
        let long_url = format!("http://example.com/{}", "a".repeat(5000));
        assert!(validate_stream_url(&long_url).is_err());
    }
}
