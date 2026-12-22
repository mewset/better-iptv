//! The app's own player controls (`controls.lua`), drawn by mpv over the video
//! unless the viewer turns them off in Settings → Playback.
//!
//! The script turns mpv's own controls off itself once it runs, so an mpv
//! that cannot load it keeps those; where they are off already (`osc=no` in
//! mpv.conf) the viewer has controls of their own and it does nothing. It is told what plays by script options;
//! stream addresses, which carry the login, are never among them.

use std::io;
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("controls.lua");

/// The controls for one start of mpv.
#[derive(Debug, Clone, PartialEq)]
pub struct PlayerControls {
    /// The script file (`install`).
    pub script: PathBuf,
    /// Live TV: a badge in place of the timeline.
    pub live: bool,
    /// The series the queued episodes belong to, for the pause screen.
    pub series: Option<String>,
}

/// Write the script into `dir` and return its path. Left alone when it is
/// already there as it should be, so a player starting beside another never
/// reads a half-written file.
pub fn install(dir: &Path) -> io::Result<PathBuf> {
    let path = dir.join("player-controls.lua");
    if !std::fs::read(&path).is_ok_and(|current| current == SCRIPT.as_bytes()) {
        std::fs::write(&path, SCRIPT)?;
    }
    Ok(path)
}

/// The mpv arguments that load the controls. `titles` are the queued
/// episodes', in playlist order; empty for a film or a channel.
pub fn args(controls: &PlayerControls, titles: &[String]) -> Vec<String> {
    // `-append` takes one key=value with the value as it stands, so commas
    // and quotes in a title are safe
    let option =
        |key: &str, value: &str| format!("--script-opts-append=biptv-player-{key}={value}");
    let mut args = vec![
        format!("--script={}", controls.script.display()),
        option("live", if controls.live { "yes" } else { "no" }),
    ];
    if let Some(series) = controls.series.as_deref().filter(|s| !s.trim().is_empty()) {
        args.push(option("series", series.trim()));
    }
    if !titles.is_empty() {
        args.push(option("episodes", &serde_json::json!(titles).to_string()));
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    fn controls(live: bool, series: Option<&str>) -> PlayerControls {
        PlayerControls {
            script: PathBuf::from("/data/player-controls.lua"),
            live,
            series: series.map(str::to_string),
        }
    }

    #[test]
    fn a_channel_gets_the_script_and_the_live_flag() {
        assert_eq!(
            args(&controls(true, None), &[]),
            [
                "--script=/data/player-controls.lua",
                "--script-opts-append=biptv-player-live=yes",
            ]
        );
    }

    #[test]
    fn episodes_get_their_series_and_every_title() {
        let titles = [
            "S1 E1 · \"Pilot\", part 1".to_string(),
            "S1 E2 · Two".to_string(),
        ];
        assert_eq!(
            args(&controls(false, Some("The Expanse")), &titles),
            [
                "--script=/data/player-controls.lua",
                "--script-opts-append=biptv-player-live=no",
                "--script-opts-append=biptv-player-series=The Expanse",
                r#"--script-opts-append=biptv-player-episodes=["S1 E1 · \"Pilot\", part 1","S1 E2 · Two"]"#,
            ]
        );
    }

    #[test]
    fn install_writes_the_script_and_repairs_a_changed_one() {
        let dir = std::env::temp_dir().join(format!("biptv-controls-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = install(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), SCRIPT);
        std::fs::write(&path, "an older version").unwrap();
        install(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), SCRIPT);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
