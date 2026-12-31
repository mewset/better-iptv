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

/// Write the script into `dir` and return its path.
pub fn install(dir: &Path) -> io::Result<PathBuf> {
    super::install_script(dir, "player-controls.lua", SCRIPT)
}

/// The mpv arguments that load the controls.
pub fn args(controls: &PlayerControls) -> Vec<String> {
    // `-append` takes one key=value with the value as it stands, so commas
    // and quotes in a name are safe
    let option =
        |key: &str, value: &str| format!("--script-opts-append=biptv-player-{key}={value}");
    let mut args = vec![
        format!("--script={}", controls.script.display()),
        option("live", if controls.live { "yes" } else { "no" }),
    ];
    if let Some(dir) = controls.script.parent() {
        args.push(option("appearance_dir", &dir.to_string_lossy()));
    }
    if let Some(series) = controls.series.as_deref().filter(|s| !s.trim().is_empty()) {
        args.push(option("series", series.trim()));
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
            args(&controls(true, None)),
            [
                "--script=/data/player-controls.lua",
                "--script-opts-append=biptv-player-live=yes",
                "--script-opts-append=biptv-player-appearance_dir=/data",
            ]
        );
    }

    #[test]
    fn episodes_get_their_series() {
        assert_eq!(
            args(&controls(false, Some("The Expanse"))),
            [
                "--script=/data/player-controls.lua",
                "--script-opts-append=biptv-player-live=no",
                "--script-opts-append=biptv-player-appearance_dir=/data",
                "--script-opts-append=biptv-player-series=The Expanse",
            ]
        );
    }

    /// What the buttons do can only be seen in mpv itself. Where there is none,
    /// as on the build servers, this checks nothing.
    #[test]
    fn next_and_subtitles_off_hold_in_a_real_player() {
        let dir = std::env::temp_dir().join(format!("biptv-controls-mpv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let test = dir.join("test.lua");
        std::fs::write(&test, include_str!("controls_test.lua")).unwrap();
        let subs = dir.join("subs.srt");
        std::fs::write(&subs, "1\n00:00:00,000 --> 00:00:09,000\nHello\n").unwrap();
        let entry = "av://lavfi:color=duration=20:size=64x64:rate=5";
        let script = install(&dir).unwrap();
        let mut command = std::process::Command::new("mpv");
        command
            .args(["--no-config", "--vo=null", "--ao=null", "--length=20"])
            .arg(format!("--script={}", test.display()))
            .arg(format!(
                "--script-opts-append=biptv-player-appearance_dir={}",
                dir.display()
            ))
            .args([entry, entry, entry])
            .env("BIPTV_CONTROLS", script)
            .env("BIPTV_SUBS", &subs);
        for phase in ["save", "restore"] {
            let output = command.env("BIPTV_PHASE", phase).output();
            match output {
                Err(e) if e.kind() == io::ErrorKind::NotFound => break,
                output => {
                    let output = output.unwrap();
                    let said = String::from_utf8_lossy(&output.stdout);
                    assert!(said.contains("RESULT ok"), "{phase}: {said}");
                }
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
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
