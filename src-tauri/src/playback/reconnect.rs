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
}
