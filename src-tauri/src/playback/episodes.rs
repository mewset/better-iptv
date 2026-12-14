//! A series' queued episodes in the player: a private playlist file with a
//! title per episode (uosc lists them by it) and `episodes.lua` for the
//! resume, the next/previous keys and the "Up next" prompt.

use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("episodes.lua");

/// Where the script and playlist files go: a folder of this app process,
/// only readable by the user (the playlist holds stream addresses with the
/// login; the script deletes it as soon as mpv has read it).
pub(crate) fn work_dir() -> Result<PathBuf> {
    let dir = std::env::temp_dir().join(format!("better-iptv-{}", std::process::id()));
    std::fs::create_dir_all(&dir).context("could not create the player's work folder")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}

pub(crate) fn write_private(path: &Path, contents: &str) -> Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(contents.as_bytes())?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, contents)?;
        Ok(())
    }
}

/// An extended M3U of the episodes: `#EXTINF` carries each one's title.
pub fn playlist(entries: &[(String, String)]) -> String {
    let mut out = String::from("#EXTM3U\n");
    for (title, url) in entries {
        // A title is one line; a comma is fine after the duration's
        let title = title.replace(['\r', '\n'], " ");
        out.push_str(&format!("#EXTINF:-1,{title}\n{url}\n"));
    }
    out
}

/// MPV arguments that play `entries` (title, address) in order, the first
/// from `start_secs`. The script deletes the playlist file once read.
/// Watch progress of one queued episode, for the player's episode list
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct GuideEntry {
    /// Watched (to the end, or marked so)
    pub w: bool,
    /// Where it was left, in seconds; 0 when not started
    pub p: f64,
    /// Its length in seconds, when known
    pub d: f64,
    /// "52 min · 1 Nov 2024", when known
    #[serde(skip_serializing_if = "Option::is_none")]
    pub a: Option<String>,
    /// Its plot, when known
    #[serde(skip_serializing_if = "Option::is_none")]
    pub t: Option<String>,
}

/// Provider text for the guide: one line, at most `max` characters
pub fn guide_text(raw: Option<&str>, max: usize) -> Option<String> {
    let text: String = raw?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect();
    (!text.is_empty()).then_some(text)
}

/// MPV arguments for a queue of titled episodes: the playlist (private, it
/// holds the provider login), the entry to start at (`start`, the whole
/// series is queued), the resume point within it, and the episode guide
/// (`guide`, one entry per playlist entry) for the controls' episode list.
pub fn args(
    entries: &[(String, String)],
    start_secs: Option<f64>,
    start: usize,
    guide: &[GuideEntry],
) -> Result<Vec<String>> {
    let dir = work_dir()?;
    let script = dir.join("episodes.lua");
    std::fs::write(&script, SCRIPT).context("could not write the episodes script")?;
    let path = dir.join(format!(
        "episodes-{}.m3u",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    write_private(&path, &playlist(entries))?;
    let resume = start_secs
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(0.0);
    let mut out = vec![
        format!("--script={}", script.display()),
        format!("--script-opts-append=biptv-playlist={}", path.display()),
        format!("--script-opts-append=biptv-start={resume:.0}"),
        format!("--playlist={}", path.display()),
    ];
    if start > 0 && start < entries.len() {
        out.push(format!("--playlist-start={start}"));
    }
    if !guide.is_empty() {
        let guide_path = dir.join(format!(
            "guide-{}.json",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        write_private(&guide_path, &serde_json::to_string(guide)?)?;
        out.push(format!(
            "--script-opts-append=biptv-player-guide={}",
            guide_path.display()
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_playlist_titles_each_episode_on_one_line() {
        let m3u = playlist(&[
            ("S1 E1 · Pilot".into(), "http://p/1.mkv".into()),
            ("S1 E2 · Two\nlines".into(), "http://p/2.mkv".into()),
        ]);
        assert_eq!(
            m3u,
            "#EXTM3U\n#EXTINF:-1,S1 E1 · Pilot\nhttp://p/1.mkv\n#EXTINF:-1,S1 E2 · Two lines\nhttp://p/2.mkv\n"
        );
    }

    #[test]
    fn guide_text_is_one_line_and_capped() {
        assert_eq!(
            guide_text(Some("  Two\nlines  of text "), 100).as_deref(),
            Some("Two lines of text")
        );
        assert_eq!(guide_text(Some("abcdef"), 3).as_deref(), Some("abc"));
        assert_eq!(guide_text(Some("   "), 10), None);
        assert_eq!(guide_text(None, 10), None);
    }

    #[test]
    fn args_start_inside_the_queue_and_hand_over_the_guide() {
        let entries = vec![
            ("S1 E1 · A".to_string(), "http://p/1".to_string()),
            ("S1 E2 · B".to_string(), "http://p/2".to_string()),
        ];
        let guide = vec![
            GuideEntry {
                w: true,
                ..Default::default()
            },
            GuideEntry {
                p: 600.0,
                d: 2400.0,
                a: Some("52 min".into()),
                ..Default::default()
            },
        ];
        let args = args(&entries, None, 1, &guide).unwrap();
        assert!(args.contains(&"--playlist-start=1".to_string()));
        let guide_arg = args
            .iter()
            .find_map(|a| a.strip_prefix("--script-opts-append=biptv-player-guide="))
            .expect("the guide is handed over");
        let json = std::fs::read_to_string(guide_arg).unwrap();
        assert_eq!(
            json,
            r#"[{"w":true,"p":0.0,"d":0.0},{"w":false,"p":600.0,"d":2400.0,"a":"52 min"}]"#
        );
        std::fs::remove_file(guide_arg).unwrap();
        std::fs::remove_file(args[3].strip_prefix("--playlist=").unwrap()).unwrap();
        // Starting at the top needs no start, and no progress no guide
        let plain = super::args(&entries, None, 0, &[]).unwrap();
        assert!(!plain
            .iter()
            .any(|a| a.starts_with("--playlist-start") || a.contains("guide")));
        std::fs::remove_file(plain[3].strip_prefix("--playlist=").unwrap()).unwrap();
    }

    #[test]
    fn args_point_mpv_at_a_private_playlist_and_the_resume_point() {
        let args = args(&[("A".into(), "http://p/1".into())], Some(1234.4), 0, &[]).unwrap();
        let path = args[3].strip_prefix("--playlist=").unwrap();
        assert!(std::fs::read_to_string(path)
            .unwrap()
            .contains("http://p/1"));
        assert_eq!(args[2], "--script-opts-append=biptv-start=1234");
        std::fs::remove_file(path).unwrap();
    }
}
