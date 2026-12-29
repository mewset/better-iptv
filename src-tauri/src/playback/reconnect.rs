//! Picks a stream up again when its connection is lost (`reconnect.lua`), which
//! mpv on its own takes for the end of the file. Loaded with every start,
//! whichever player controls are used.

use std::io;
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("reconnect.lua");

/// The script for one start of mpv.
#[derive(Debug, Clone, PartialEq)]
pub struct Reconnect {
    /// The script file (`install`).
    pub script: PathBuf,
    /// Live TV: it has no end of its own, and is picked up where it is now
    /// rather than where it was.
    pub live: bool,
}

/// Write the script into `dir` and return its path.
pub fn install(dir: &Path) -> io::Result<PathBuf> {
    super::install_script(dir, "reconnect.lua", SCRIPT)
}

/// The mpv arguments that load the script.
pub fn args(reconnect: &Reconnect) -> [String; 2] {
    [
        format!("--script={}", reconnect.script.display()),
        format!(
            "--script-opts-append=biptv-reconnect-live={}",
            if reconnect.live { "yes" } else { "no" }
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_is_told_whether_it_is_live_tv() {
        let args_for = |live| {
            args(&Reconnect {
                script: PathBuf::from("/data/reconnect.lua"),
                live,
            })
        };
        assert_eq!(
            args_for(true),
            [
                "--script=/data/reconnect.lua",
                "--script-opts-append=biptv-reconnect-live=yes",
            ]
        );
        assert_eq!(
            args_for(false)[1],
            "--script-opts-append=biptv-reconnect-live=no"
        );
    }

    /// A WAV file: 8,000 samples of one byte a second.
    fn silence(seconds: u32) -> Vec<u8> {
        let rate = 8_000u32;
        let data = rate * seconds;
        let mut wav = Vec::new();
        wav.extend(b"RIFF");
        wav.extend((36 + data).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend([1, 0, 1, 0]); // PCM, one channel
        wav.extend(rate.to_le_bytes());
        wav.extend(rate.to_le_bytes()); // bytes a second
        wav.extend([1, 0, 8, 0]); // bytes and bits a sample
        wav.extend(b"data");
        wav.extend(data.to_le_bytes());
        wav.resize(wav.len() + data as usize, 128);
        wav
    }

    /// What happens when an entry does not open can only be seen in mpv
    /// itself. Where there is none, as on the build servers, this checks
    /// nothing.
    #[test]
    fn next_during_an_outage_waits_for_that_entry_in_a_real_player() {
        let dir = std::env::temp_dir().join(format!("biptv-reconnect-mpv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let test = dir.join("test.lua");
        std::fs::write(&test, include_str!("reconnect_test.lua")).unwrap();
        // A minute of silence: unlike mpv's own test pictures it has a length
        let entry = dir.join("minute.wav");
        std::fs::write(&entry, silence(60)).unwrap();
        let output = std::process::Command::new("mpv")
            .args(["--no-config", "--vo=null", "--ao=null"])
            .args(args(&Reconnect {
                script: install(&dir).unwrap(),
                live: false,
            }))
            .arg(format!("--script={}", test.display()))
            .args([&entry; 5])
            .output();
        std::fs::remove_dir_all(&dir).unwrap();
        let Ok(output) = output else {
            eprintln!("skipped: no mpv here");
            return;
        };
        let said = String::from_utf8_lossy(&output.stdout);
        assert!(said.contains("RESULT opened 0 1 4"), "{said}");
    }
}
