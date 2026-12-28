//! A queue of episodes, as mpv gets it: a playlist on its standard input.
//!
//! On the command line a long series does not fit: Windows takes 32,767
//! characters for all of it (#125). A playlist file would leave the stream
//! addresses, which carry the login, on the disk.

use std::io;
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("queue.lua");

/// Write the script into `dir` and return its path.
pub fn install(dir: &Path) -> io::Result<PathBuf> {
    super::install_script(dir, "queue.lua", SCRIPT)
}

/// The mpv arguments that play the queue. The script names the episodes and
/// starts the first at `start_secs` (resuming); the rest start at the beginning.
pub fn args(script: Option<&Path>, start_secs: Option<f64>) -> Vec<String> {
    let mut args = vec!["--playlist=-".to_string()];
    if let Some(script) = script {
        args.push(format!("--script={}", script.display()));
        if let Some(start) = start_secs.filter(|s| s.is_finite() && *s > 0.0) {
            args.push(format!("--script-opts-append=biptv-queue-start={start:.0}"));
        }
    }
    args
}

/// The queue as an M3U playlist. `titles` are the episodes' names, in the order
/// of `urls`; one without a name is its address alone.
pub fn playlist(urls: &[String], titles: &[String]) -> String {
    let mut m3u = String::from("#EXTM3U\n");
    for (i, url) in urls.iter().enumerate() {
        // On one line: a line break would make the rest of a name an entry
        let title = titles
            .get(i)
            .map(|t| t.replace(char::is_control, " "))
            .unwrap_or_default();
        if !title.trim().is_empty() {
            m3u.push_str(&format!("#EXTINF:-1,{}\n", title.trim()));
        }
        m3u.push_str(url);
        m3u.push('\n');
    }
    m3u
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn every_episode_carries_its_own_title() {
        let urls = strings(&["http://a/1.mp4", "http://a/2.mp4", "http://a/3.mp4"]);
        assert_eq!(
            playlist(&urls, &strings(&["S1 E1 · \"Pilot\", part 1", "  "])),
            "#EXTM3U\n\
             #EXTINF:-1,S1 E1 · \"Pilot\", part 1\n\
             http://a/1.mp4\n\
             http://a/2.mp4\n\
             http://a/3.mp4\n"
        );
    }

    #[test]
    fn a_title_cannot_add_an_entry() {
        assert_eq!(
            playlist(
                &strings(&["http://a/1.mp4"]),
                &strings(&["One\r\nhttp://b/x"])
            ),
            "#EXTM3U\n#EXTINF:-1,One  http://b/x\nhttp://a/1.mp4\n"
        );
    }

    #[test]
    fn the_script_is_told_where_to_resume() {
        let script = Path::new("/data/queue.lua");
        assert_eq!(
            args(Some(script), Some(1234.4)),
            [
                "--playlist=-",
                "--script=/data/queue.lua",
                "--script-opts-append=biptv-queue-start=1234",
            ]
        );
        for start in [None, Some(0.0), Some(f64::NAN)] {
            assert_eq!(
                args(Some(script), start),
                ["--playlist=-", "--script=/data/queue.lua"]
            );
        }
        assert_eq!(args(None, Some(90.0)), ["--playlist=-"]);
    }
}
