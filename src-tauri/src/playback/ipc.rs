//! MPV's JSON IPC: where playback is, and pause. MPV is started with
//! `--input-ipc-server=<socket_path()>`; each call connects, asks, and gives
//! up quickly, so a busy or exited player never holds anything up. (A
//! Windows pipe read has no timeout; there the callers bound the wait:
//! `commands::progress` and `playback::ask_player`.)

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};

/// Where MPV listens for this app instance: one path per process, so two
/// running copies of the app never talk to each other's player.
pub fn socket_path() -> String {
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\better-iptv-mpv-{}", std::process::id())
    }
    #[cfg(not(windows))]
    {
        std::env::temp_dir()
            .join(format!("better-iptv-mpv-{}.sock", std::process::id()))
            .to_string_lossy()
            .into_owned()
    }
}

/// Where MPV is, as far as it knows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Snapshot {
    /// Seconds into the current file.
    pub position: f64,
    /// The current file's length, when MPV knows it (not for live streams).
    pub duration: Option<f64>,
    /// Which file of the playlist is playing (0 for a single file).
    pub playlist_pos: usize,
}

#[derive(Deserialize)]
struct Reply {
    request_id: Option<u64>,
    error: Option<String>,
    data: Option<Value>,
}

/// Ask MPV where it is. None when no player answers (not started yet,
/// exited, or busy past the timeout) or nothing is loaded.
pub fn snapshot(path: &str) -> Option<Snapshot> {
    let [position, duration, playlist_pos] =
        get_properties(path, ["time-pos", "duration", "playlist-pos"])?;
    Some(Snapshot {
        position: position
            .and_then(|v| v.as_f64())
            .filter(|p| p.is_finite() && *p >= 0.0)?,
        duration: duration
            .and_then(|v| v.as_f64())
            .filter(|d| d.is_finite() && *d > 0.0),
        playlist_pos: entry(playlist_pos),
    })
}

/// What the now-playing dock shows of the player: paused or not, and which
/// file of the playlist plays (the episode, in a queue of them).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct PlayerState {
    pub paused: bool,
    pub playlist_pos: usize,
}

/// Ask MPV whether it is paused and which entry plays; None when no player
/// answers or it is between entries (the connection was lost and it waits to
/// open the same one again), so the dock keeps what it shows.
pub fn player_state(path: &str) -> Option<PlayerState> {
    let [paused, playlist_pos] = get_properties(path, ["pause", "playlist-pos"])?;
    Some(PlayerState {
        paused: paused.and_then(|v| v.as_bool())?,
        playlist_pos: usize::try_from(playlist_pos?.as_i64()?).ok()?,
    })
}

/// Set one property; whether MPV took it.
pub fn set_property(path: &str, property: &str, value: Value) -> bool {
    send(path, &[json!(["set_property", property, value])])
        .is_some_and(|answers| answers[0].is_some())
}

/// A `playlist-pos`: -1 (nothing loaded) and no answer read as the first.
fn entry(value: Option<Value>) -> usize {
    value
        .and_then(|v| v.as_i64())
        .and_then(|p| usize::try_from(p).ok())
        .unwrap_or(0)
}

/// Several properties in one exchange; each None when MPV has no value for it.
fn get_properties<const N: usize>(path: &str, names: [&str; N]) -> Option<[Option<Value>; N]> {
    let commands: Vec<Value> = names.iter().map(|n| json!(["get_property", n])).collect();
    let answers = send(path, &commands)?;
    let values: Vec<Option<Value>> = answers
        .into_iter()
        .map(|a| a.filter(|v| !v.is_null()))
        .collect();
    values.try_into().ok()
}

/// Send commands in one connection and read their answers: per command, its
/// data (null when it has none) if MPV carried it out, None if it refused or
/// never answered. None altogether when no player answers.
fn send(path: &str, commands: &[Value]) -> Option<Vec<Option<Value>>> {
    let stream = connect(path)?;
    let mut writer = stream.try_clone().ok()?;
    let mut reader = BufReader::new(stream);
    for (i, command) in commands.iter().enumerate() {
        let line = json!({ "command": command, "request_id": i + 1 });
        writeln!(writer, "{line}").ok()?;
    }
    writer.flush().ok()?;

    let mut answers = vec![None; commands.len()];
    let mut answered = 0;
    let mut line = String::new();
    // MPV interleaves events with the replies; read until every command answered
    for _ in 0..32 + commands.len() {
        line.clear();
        if reader.read_line(&mut line).ok()? == 0 {
            break;
        }
        let Ok(reply) = serde_json::from_str::<Reply>(&line) else {
            continue;
        };
        let Some(slot) = reply
            .request_id
            .and_then(|id| usize::try_from(id).ok())
            .and_then(|id| id.checked_sub(1))
            .and_then(|i| answers.get_mut(i))
        else {
            continue;
        };
        if reply.error.as_deref() == Some("success") {
            *slot = Some(reply.data.unwrap_or(Value::Null));
        }
        answered += 1;
        if answered == commands.len() {
            break;
        }
    }
    Some(answers)
}

#[cfg(not(windows))]
mod platform {
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    const TIMEOUT: Duration = Duration::from_millis(800);

    pub type Conn = UnixStream;

    pub fn connect(path: &str) -> Option<Conn> {
        let stream = UnixStream::connect(path).ok()?;
        stream.set_read_timeout(Some(TIMEOUT)).ok()?;
        stream.set_write_timeout(Some(TIMEOUT)).ok()?;
        Some(stream)
    }
}

#[cfg(windows)]
mod platform {
    use std::fs::{File, OpenOptions};

    // A named pipe opens like a file. Its reads have no timeout, so a player
    // that stops answering is bounded by the caller (`commands::progress`).
    pub type Conn = File;

    pub fn connect(path: &str) -> Option<Conn> {
        OpenOptions::new().read(true).write(true).open(path).ok()
    }
}

use platform::connect;

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixListener;

    /// A stand-in MPV: answers `lines` commands with `answer` (None: refused;
    /// a null value: done, without data), with an event line before each
    /// reply as the real one sends.
    fn fake(
        path: &std::path::Path,
        lines: usize,
        answer: impl Fn(&Value) -> Option<Value> + Send + 'static,
    ) {
        let listener = UnixListener::bind(path).unwrap();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut out = stream.try_clone().unwrap();
            let reader = BufReader::new(stream);
            for line in reader.lines().take(lines) {
                let req: Value = serde_json::from_str(&line.unwrap()).unwrap();
                let id = req["request_id"].as_u64().unwrap();
                writeln!(out, "{}", json!({"event": "property-change"})).unwrap();
                let reply = match answer(&req["command"]) {
                    None => json!({"request_id": id, "error": "property unavailable"}),
                    Some(Value::Null) => json!({"request_id": id, "error": "success"}),
                    Some(data) => json!({"request_id": id, "error": "success", "data": data}),
                };
                writeln!(out, "{reply}").unwrap();
            }
        });
    }

    /// Answers get_property for the position, the length and the entry; a
    /// null value is one MPV does not have.
    fn fake_mpv(path: &std::path::Path, position: Value, duration: Value, pos: Value) {
        fake(path, 3, move |command| {
            let data = match command[1].as_str().unwrap() {
                "time-pos" => position.clone(),
                "duration" => duration.clone(),
                _ => pos.clone(),
            };
            (!data.is_null()).then_some(data)
        });
    }

    fn socket(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("bip-ipc-test-{}-{name}.sock", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn reads_position_duration_and_playlist_entry() {
        let path = socket("full");
        fake_mpv(&path, json!(1234.5), json!(6000.0), json!(2));
        let snap = snapshot(path.to_str().unwrap()).unwrap();
        assert_eq!(
            snap,
            Snapshot {
                position: 1234.5,
                duration: Some(6000.0),
                playlist_pos: 2
            }
        );
    }

    #[test]
    fn a_live_stream_has_no_duration_and_nothing_loaded_is_none() {
        let path = socket("live");
        fake_mpv(&path, json!(42.0), Value::Null, json!(0));
        let snap = snapshot(path.to_str().unwrap()).unwrap();
        assert_eq!(snap.duration, None);

        let path = socket("idle");
        fake_mpv(&path, Value::Null, Value::Null, json!(-1));
        assert_eq!(snapshot(path.to_str().unwrap()), None);
    }

    #[test]
    fn no_player_is_none() {
        assert_eq!(snapshot(socket("absent").to_str().unwrap()), None);
    }

    #[test]
    fn reads_pause_and_the_entry_playing() {
        let path = socket("state");
        fake(&path, 2, |command| match command[1].as_str().unwrap() {
            "pause" => Some(json!(true)),
            _ => Some(json!(3)),
        });
        assert_eq!(
            player_state(path.to_str().unwrap()),
            Some(PlayerState {
                paused: true,
                playlist_pos: 3
            })
        );
    }

    #[test]
    fn player_state_has_no_answer_between_entries() {
        let path = socket("between");
        fake(&path, 2, |command| match command[1].as_str().unwrap() {
            "pause" => Some(json!(false)),
            _ => Some(json!(-1)),
        });
        assert_eq!(player_state(path.to_str().unwrap()), None);
    }

    #[test]
    fn set_property_says_whether_the_player_took_it() {
        let path = socket("set");
        fake(&path, 1, |command| {
            assert_eq!(command, &json!(["set_property", "pause", true]));
            Some(Value::Null)
        });
        assert!(set_property(path.to_str().unwrap(), "pause", json!(true)));

        let path = socket("refused");
        fake(&path, 1, |_| None);
        assert!(!set_property(path.to_str().unwrap(), "pause", json!(true)));

        assert!(!set_property(
            socket("nobody").to_str().unwrap(),
            "pause",
            json!(true)
        ));
    }
}
