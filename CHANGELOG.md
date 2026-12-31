# Changelog

All notable changes to Better IPTV will be documented in this file.
This file is a developer-changelog, aimed towards development changes.

## Unreleased

### Added

- **Subtitle styles, and a size and style the player remembers** (#127) - the subtitle panel in `playback/controls.lua` has a text size from 50 to 200 % in steps of 5 and the styles Outline, Shadow and Boxed; the tracks are in a list that folds out
  - Size and style are saved apart, as `subtitle-size` and `subtitle-style` in the app data folder (script option `appearance_dir`), so two player windows do not overwrite each other's choice. Until one is picked, mpv's own settings apply
  - `sub-scale-signs` is on, so a positioned ASS speaker follows the size like the other one. Authored signs follow it too, and they get the picked style
  - The styles need `sub-border-style` (mpv 0.39). On an older mpv the panel has the size alone: Boxed drew no box there and Shadow a pale one
  - Run in mpv 0.34.1, 0.37.0, 0.40.0 and 0.42.0 on Linux

### Thanks

- **@RyanBeckett** for the subtitle styles (PR: #127)

## [3.6.5] - 2026-12-29

### Added

- **Watch later: a list per profile, also for titles the library lacks** - table `watch_later`, `db/watch_later.rs`, `commands/watch_later.rs`, `watch_later_domain`; `WatchLaterView`, `MissingTitleView` and `watch-later-store.ts` in the frontend
  - A saved title is the TMDB id, or the library title it was saved from, never a channel id: Xtream can give an id to another film. What the library has of it is worked out each time the list is read, so the list survives a refresh and follows "Wrong title?". 4K is a choice on the saved title (`four_k`)
  - Search asks TMDB for movies and series 500 ms after the last key, from two characters, at most ten of each (`search_tmdb_titles`, `useTmdbTitleSearch`). Titles outside the library come below its results. Searches under Live TV and in the guide are not sent
  - A saved title goes `waiting` -> `new` -> `seen`, and only `get_watch_later` makes it `new`. After a title from TMDB is saved and after a refresh, library rows whose name fits a waiting title are matched in the background (`tmdb/watch_later_match.rs`), with at most ten searches and ten translation requests per run; a search that finds no match by name asks for up to two translations more
  - A film leaves the list when playback passes 90 % or it is marked watched, in the same transaction as its progress, with Undo in the notice. A series stays until it is removed
  - Reading the list with 11,131 movies and series in the profile, 11 runs: 0 ms with nothing saved; with 50 saved, 45 of them in the library, median 25 ms and at most 40 ms
  - Known limits: a film that passes 90 % in the last seconds before the app is closed can stay in the list. Not run on macOS
- **The player reconnects when a stream drops** - mpv retries a lost connection within milliseconds and then reports the end of the file, so a provider gone for a few seconds closed a channel or a film, and moved a series on to its next episode. `playback/reconnect.lua`, written to the app data folder and loaded by `playback/reconnect.rs` for every window and queue, opens the same entry again, a film or an episode where it was, and shows "Connection lost. Reconnecting…" meanwhile
  - At most seven attempts, after 0.5, 1, 2, 4, 8, 15 and 30 s, then mpv exits with an error. The attempts are given back once the stream has played for 30 s
  - Left alone: a stream that never opened (a dead channel still fails at once), an end within 10 s of the length, and a live entry with a file size that played to its end (a recording). The window can be closed while it waits
  - An entry picked while the connection is lost, as with Next, is waited for in the same way, with the attempts that are left
  - While it waits mpv is idle with no playlist entry, and `playback::ipc::player_state` answers nothing then, so the dock keeps its episode
  - Run against a local fake provider in mpv 0.34.1 and 0.42.0 (HLS, MPEG-TS, films, queues), by hand against a real one, and in the app on Windows. Not run on macOS
  - Known limits: an HLS recording listed as a live channel, or a recording from a server without range support, starts over after its end. When a stream is cut inside a video frame, mpv 0.42 with `vaapi-copy` decoding can stay on the last picture without ending the file, and then nothing reconnects; seen without the script too, not with plain `vaapi`

### Changed

- **Home, its banner and the TMDB sorts: each library title is normalised once** - `get_home_rows`, `get_home_pick`, `get_featured_titles` and `get_title_ratings` reduced every movie and series title to its TMDB cache key on every call, several regex passes per title, and Home calls the first three each time it is opened. `tmdb/title_keys.rs` now keeps the keys by name for as long as the app runs, one library per type; callers that start together share one fill. `get_title_ratings` reads the matched TMDB rows in one query instead of one lookup per title, and `get_channel_names` replaces `get_library_channels`
  - Backend time until Home's rows are ready, from the second visit on, median: 66 -> 27 ms at 26k channels, 323 -> 66 at 100k, 791 -> 128 at 300k; with the CPU limited to a quarter of a core 795 -> 388 ms at 26k and 2.8 -> 0.6 s at 100k. The first visit after start: 75 -> 45, 277 -> 118 and 889 -> 308 ms. Movie ratings at 26k: 83 -> 12 ms. Same output as before in 65 comparisons on each of five databases
  - The cost: the keys take 1.9 MB of memory at 26k channels and 21 MB at 300k
- **Search: results follow the typing** - the search in `MainScreen` waited 300 ms after the last key, most of the time to results. It now waits 20 ms (`KEY_PAINT_MS`), just over a frame, so the letter is painted before the filtering starts. The guide keeps 300 ms (each new set of rows asks the backend for programmes), and so do lists over 50,000 channels (`LONG_LIST`), where one search can outlast the gap between two keys. Last key to painted results at 26k channels, first search, median of 5: WebKitGTK 351 -> 50 ms, Chromium 338 -> 41 ms, Chromium at 4x CPU throttle 456 -> 110 ms
  - The cost: more logos are requested while typing (Live 9 -> 35 for a six-letter word at 120 ms per key), and at 6x throttle a letter in the first search can be painted up to about 0.2 s late. IPC calls are unchanged
- **Xtream: an unreachable provider is reported after three attempts** - the retries in `playlist/xtream.rs` were limited by time only (60 s), so a refused connection, no network, a failed DNS lookup, a 5xx or a 429 kept an import, a refresh or a series page waiting. `ApiBackoff` adds a limit of two retries, about 0.5 and 1 s apart; what counts as retryable and the 60 s limit are unchanged. Refused connection, median of 9: 56.1 -> 1.6 s, and 3 requests instead of 9-11
  - The cost: an outage with more than about 2 s left when the call starts now fails instead of being waited out. A provider that accepts the connection and never answers still takes 60 s

### Fixed

- **A long series starts on Windows** (#125) - every queued episode was on mpv's command line, its address and its title, and the titles once more for the player controls. Windows takes 32,767 characters for a command line, so mpv failed with "The filename or extension is too long. (os error 206)"; 300 episodes came to 51,000. The queue is now an M3U playlist mpv reads from its standard input (`playback/queue.rs`, `--playlist=-`), and the command line is as long for two episodes as for 3,000. The addresses carry the login, so there is no playlist file, and those of a queue are no longer in mpv's own arguments. One that does not open can still be in those of yt-dlp for a moment, where that is installed, as mpv asks it
  - A playlist can give an entry a title but no options, and mpv puts a title inside the file first. `playback/queue.lua` forces the queue's title on each entry and starts the first one at the resume point. The controls' episode list reads the titles from the playlist instead of the `episodes` option
  - Run with 400 episodes in mpv 0.34.1, 0.35.1, 0.37.0, 0.40.0 and 0.42.0 on Linux without a window, and in the app on Windows with the bundled mpv: 300 episodes, which failed in 3.6.0, start with a command line of 800 characters. Not run on macOS
- **Progress is not written to another title after a refresh** - a playing session knew only its channel id, and a refresh can give an Xtream row to another film while the first plays on, so the position and the watched mark went to the new one. The session now keeps the title it started (`playback/progress.rs`), and a write whose row is another title, or gone, is dropped. Home's rows and banner are read again after a refresh for the same reason
  - Known limit: progress stored before the refresh stays with the row, as in 3.6.0. Whether a new name is another title or the same one renamed ("The 100 (2014)" to "The 100 (2014-2020)") cannot be told from the names, and a wrong guess would delete a whole series' history
- **Playback starts with mpv 0.34, 0.35 and 0.37** (Ubuntu 22.04, Debian 12, Ubuntu 24.04) - mpv exits at once on an option it cannot read. `--profile=high-quality` is unknown to 0.34 and 0.35, so nothing played there; it is now passed by its older name `gpu-hq`, which newer versions map to the same profile. `--deinterlace=auto` is unknown to 0.37 and older, and is saved by any save in Settings; it is now `--include=memory://deinterlace=auto`, as mpv skips a config line it cannot read. On those versions Auto therefore means no deinterlacing
  - The app's arguments, both scripts included, were run in mpv 0.34.1, 0.35.1, 0.37.0, 0.40.0 and 0.42.0 without a window; the resulting settings are unchanged in 0.40 and 0.42. Choosing `gpu-next` on Ubuntu 22.04 still fails, as its mpv has no such output
- **mpv's output no longer shows the stream's address** - mpv inherited the app's stdout and stderr, so "Failed to open http://.../live/USER/PASS/1.m3u8" reached the terminal without passing `mask_credentials`. `spawn_child` in `playback/mpv.rs` now pipes both and passes the lines on, cut off after the server of the first address (`utils::only_servers`): a login can sit anywhere in an M3U address and hold a quote or a space, so the rest of the line goes too, and the address a provider redirects to carries a token of its own. The log file never had these lines. The address is still an argument to mpv, so other programs on the computer can read it in the process list
- **A series is not started under another profile** - Play on a series waits for the provider's episode list. After a switch of profile meanwhile it played, or opened its page, all the same. `playSeries` in `MainScreen` now drops an answer that comes after a switch, or once a refresh has put new rows on screen
- **Subtitles stay off** - the player controls keep a picked subtitle language for the next episode by setting `sid` back to `auto` at each start of a file, and did so after Off too, from the menu or mpv's own key. `sid` is now left alone while it is `no`, and so is `aid`
- **"Not on TMDB" takes the wrong match off the cards** - the page of the title was cleared, but its card kept the poster, year and rating of the title it had been taken for until a profile switch or a restart. A match corrected by hand now drops the cards held in `player-store` and those in view are asked for again, which also covers the other versions of the title, and `useHomeRows` reads Home's rows again
- **A locked poster does not name its title** - the unlock button was labelled "Unlock <title> with PIN" for screen readers, and in blur mode the name was the image's text, or stood unblurred on the placeholder of a title without a poster. The cards of Live TV and Favorites still show the name, to everyone
- **A connect timeout reads "Could not connect"** - `http::download_error` tested `is_timeout` before `is_connect`, and reqwest marks a connect timeout as both, so it was reported as "stopped sending data". Applies to playlist and guide downloads too

## [3.6.0] - 2026-12-25

### Added

- **Watch progress: resume, watched marks and next up** - the app did not know what had been watched (`watch_history` exists but nothing writes it). Now:
  - MPV is started with `--input-ipc-server` (a socket per app process; a named pipe on Windows). While a film or episodes play, a background task asks it every 5 s for `time-pos`, `duration` and `playlist-pos` (`playback::ipc`) and saves the position per film and episode in `watch_progress` (keyed by channel and episode id, '' for a film; rows go with their channel). Before MPV is replaced or stopped from the app the position is saved once more, waiting at most 2 s on the player (`record_now`); a 5 s tick is skipped while the last save still waits, so a player that stops answering does not pile up threads (on Windows the pipe read has no timeout of its own)
  - Less than 30 s in is not kept; past 90 % counts as watched, and so does an episode MPV was seen playing (it knew its length) and then moved on from by exactly one entry: the episode ended, or Next (`progress::step`). A jump from the player's episode list marks nothing, nor does an entry MPV could not open
  - Resume: `play_channel`, `play_episode_with_season` (which also takes the series' channel id) and `play_series_episodes` take `start_secs`, passed to MPV as a per-file option (`--{ --start=N url --}`) so the rest of a queue still starts at the beginning. A film picks up where it was left; the detail page says "Resume from 42:10", with "Start over" and the time left
  - Watched marks: a toggle on a film's page and on each episode row, "Mark season watched", progress bars on posters and episode thumbnails, a mark on watched films (`get_watch_progress`, `set_watched`)
  - A series carries on from the episode played last: the one left part-way ("Resume S2 E4 · 12:30"), else the first unwatched one after it ("Play S2 E5"), else the first unwatched, else the first; the page opens on that season (`lib/watchProgress.ts`). "Played last" is `watch_progress.played_at`, written by playback only, so a mark made by hand never moves where a series carries on
  - M3U episodes are keyed by their `series_episodes` id; `replace_series_episodes` now keeps the ids of the episodes still listed (by series, season and episode), so progress survives a playlist refresh
  - Thanks to @RyanBeckett (#107)
- **Player controls in the app's style** - Settings → Playback → "Better IPTV player controls" (`mpv_app_controls`, on unless `false`) replaces mpv's OSC with an ASS overlay drawn by `playback/controls.lua`: Close, timeline, play/pause, next episode, volume, title (a LIVE badge and no timeline for live TV), an episode list, subtitle track and size, audio track, speed, picture fit, and quality when the stream has several renditions; the series and episode at the left while paused; a "Next Episode" offer for 10 s at the credits (a chapter named for them, else the last 5 % and at least 2.5 minutes)
  - `playback/controls.rs` writes the script to the app data folder and adds `--script` and `--script-opts-append` (live, series name, the queued titles as JSON). No stream address is passed or written. A script that cannot be written, or that mpv cannot load, leaves mpv's own controls: the script turns `osc` off itself once it has run
  - No mpv version check: only options and properties mpv 0.34 has are needed. Clicked through in headless mpv 0.34.1, 0.35.1, 0.37.0 and 0.42.0
  - Does nothing when mpv's OSC is off already (`osc=no` in `mpv.conf`): that viewer has controls of their own, such as uosc
  - The viewer's own scripts still load, and the arrow keys (10 s jumps, volume) are weak bindings, so `input.conf` wins
  - Fixed against the PR: controls that stayed up when the mouse left the window, a double click toggling fullscreen twice on mpv 0.34-0.37, the Next Episode button moving as the mouse reached it, and an episode picked while paused staying paused
  - Not taken from #111: timeline previews with their on-disk cache, the playlist file with stream addresses, `--load-scripts=no`, plots, season tabs and watched marks in the episode list, and the programme on live TV
  - Thanks to @RyanBeckett (#111)

### Changed

- **Play on a series plays it** - a series' Play (posters, the banner and the pick on Home) opened its page. It now plays where the series' page would carry on (`nextUp` above): the episode left part-way, from its position; else the next unwatched; else the first, with the rest of the series queued behind it (`lib/seriesQueue.ts`: into the next seasons, specials only when starting in them, up to 60, each titled "S2 E5 · Name"). Clicking the poster itself still opens the page, and the banner gets **More info** beside Play for that. A series card (Favorites, search, category rows) and Enter on it still open the page (`handleActivateChannel`). If the provider fails to answer, the page opens instead
  - Thanks to @RyanBeckett (#110)
- **Now-playing dock: artwork, progress and play/pause** - the dock had a 52 px logo, the channel name, the programme with its time range and an amber stop button. It now shows a poster for a film or series (TMDB, else the logo) and the logo on a wider tile for live; what plays (the film with year and genre; the series with "S1 E2" and the episode's name; LIVE with the programme and "Next · 19:30 Title" at the line's end, or "No guide for this channel"); a progress bar with the minutes left (the programme for live, watch progress for a film or episode); a play/pause button; and a small ✕ for Stop. A fixed 92 px, solid, no backdrop blur; the guide's programme panel and the toast sit at 128 px above it
  - Pause and the playing entry come from MPV over IPC: `player_state` (`pause`, `playlist-pos`), asked on each 3 s status poll, and `player_set_paused`. Each call is bounded to 2 s and skipped while the last of its kind still waits (`playback::ask_player`), so a player that stops answering (a Windows pipe read has no timeout) piles nothing up. An answer about a start that has since been replaced is dropped
  - The episode shown is the player's playlist entry, indexed into the queue the start gave the dock (`dockQueue`, from the series' info), not the series' latest saved progress
  - `ipc.rs` has one request/answer exchange (`send`) for every call; `snapshot` uses it too
  - Not taken from #112: bringing the player window forward (a Hyprland special case, a no-op on GNOME and KDE under Wayland) and the guide panel drawn as the dock
  - Thanks to @RyanBeckett (#112)
- **mpv's controls name a channel or film** - a single stream played under its file name ("916783.m3u8") in mpv's OSC. `play_stream` now passes `--force-media-title` with the channel's or film's name, in the per-file group (`--{ ... --}`) a queue's episodes already use (`stream_args`)
  - Thanks to @RyanBeckett (#111)
- **4K badge on posters** - a poster wears an amber 4K badge, beside a series' tag, when the title's name or category has 4K, UHD or 2160p as a word of its own (`lib/fourK.ts`; "24K Magic" is not 4K). Not on a blocked card. The 4K filter switch and the genre tabs from the same PR are not taken
  - Thanks to @RyanBeckett (#97)
- **TV guide: days past the guide's data are greyed out** - `get_epg_status` reports `guide_until`, the latest programme end among the profile's enabled sources (`MAX(epg_channel.last_stop)`). A day chip whose 18:00 window starts after it is disabled, titled "No guide data for this day yet"; Today and the day shown always stay pressable. The category sidebar from the same PR is not taken
  - Thanks to @RyanBeckett (#118)
- **Home: a rotating banner and rows** - Home showed a greeting, a paragraph about itself, the day's pick and full-width genre slideshows of one title each, so a screen held one or two titles. Now:
  - The greeting and date sit in the top bar ("Good evening", "Sunday, 15 November"); the paragraph is gone
  - The banner rotates every 6 s through the day's pick, then the movies and series trending today in the library, then popular ones (`get_featured_titles` for both kinds, taking turns; up to ten), with dots, holding still under the pointer or the focus and while the window is hidden. `useHomeRows` loads the pick, the featured lists and their cards (`get_tmdb_cards`) and hands them over in one update, so the banner is whole from its first frame and never re-orders as cards arrive; it reloads with the rows (profile, date, scan finished), not on a timer
  - Below it, rows that scroll sideways (`HomeRail`: ‹ › buttons where there is more, no scrollbar; the vertical wheel stays with the page): **On now** (favourite live channels with the guide's now/next), **Your favourites** (favourite movies and series), at most 24 each since the rows are not virtualised, and the day's genre rows (`plan_home`, unchanged, up to twelve titles each, using the cards they arrive with) under a "Today's genres" heading. Adult titles (`isAdultContent`) and blocked ones are left out of every part
  - `GenreSlideshow` is gone; the test setup's `ResizeObserver` mock is a class (components construct it with `new`)
  - Not taken from #104: the Trending and Recently added rows, and batching `useTmdbCards` past 120 ids
  - Thanks to @RyanBeckett (#104)
- **Database: smaller page caches, idle connections closed** - each pooled connection kept `cache_size = 10000` pages (about 40 MB at 4 KiB) for as long as the app ran. The cache is now `-8192` (8 MiB, independent of page size); the pool opens connections on demand (`min_idle(0)`) and closes one after 90 s unused, and on glibc `malloc_trim(0)` runs when one closes (`database_pool`, `on_release`). The EPG tests build the pool the app does. Measured in the app on a real profile (offline, A/B twice): main-process PSS after 125 s idle 205/226 -> 153/154 MiB, the same right after start and after loading the guide; the guide window took the same time (first 100-133 ms, warm 8-9 ms, first after idle 11-12 ms)
  - Thanks to @RyanBeckett (#121)

- **Dialogs: one frame, in the style of the rest of the app** - the seven dialogs (refresh, confirm, error, PIN, block channels, TMDB match, fix a channel) each had their own copy of the pre-3.0 panel, so 3.0.0 gave them its colours but not its shapes. They now share `modals/ModalFrame.tsx` (backdrop, panel, heading, close button) and `modals/dialogStyles.ts` (buttons with a focus ring, text field)
  - Refresh: shows what is new, what was removed and the total. "Updated" is gone: `merge_channels` counts every row that stayed in the playlist, changed or not. While an Xtream refresh runs, each section is listed as it comes in (one `refresh-progress` event each) with the one being fetched under them
  - Red buttons are kept for actions that delete or discard; an error's OK is neutral. List rows are divided by lines instead of boxed

### Fixed

- **Xtream refresh: a section the provider answers empty is no longer deleted** - `refresh_playlist` only refused a refresh with no channels at all, so a provider answering `[]` for one stream list (live, VOD or series) while the others came back made `merge_channels` delete every stored row of that kind, favourites included, and report success. The refresh now passes `ExpectedSections` (the `content_type`s the profile has, `get_playlist_content_types`) to `fetch_xtream_channels_with_progress`; `fetch_section` asks for an expected list once more when it comes back empty and fails the fetch if it is empty again, before anything is written. The viewer sees "The provider sent no live channels, though this profile has some. Nothing was changed. Try refreshing again later." Imports expect nothing; M3U keeps the whole-list check

- **mpv no longer resumes on its own, and its window opens at once** - a viewer's `mpv.conf` with `save-position-on-quit=yes` saved a position for live addresses too, and the next start of the channel resumed there: on an HLS (`.m3u8`) live stream mpv seeks into the live window and waits for the stream to reach the saved point, so sound played and the window (created with the first video frame) appeared about 25 s later (log in #122: `AO` at 0.4 s, `VO` at 24.6 s, `playback restart complete @ 75.12`). `apply_args` now passes `--resume-playback=no`: where playback starts is the app's to say (`--start` from watch progress). It also passes `--force-window=yes`, so the window is there before the first frame
  - Thanks to @dageekkid (#122)

- **Tab no longer leaves the "Fix a channel" dialog** - `GuideChannelPicker` had its own Escape listener and no focus trap; it uses `useModalDialog` like the other dialogs

## [3.5.1] - 2026-12-18

### Fixed

- **Series: a long-running series shows all its seasons** - the season tabs in `DetailView` were one row that scrolled sideways with its scrollbar hidden, so nothing showed that there were more: 12 of 34 seasons were visible in a 1280 px window. The tabs now wrap onto more rows
- **macOS: a Homebrew mpv is found when the app is opened from Finder** - an app started from Finder gets a PATH without `/opt/homebrew/bin`, so `Command::new("mpv")` failed with "Is mpv installed?" while the same build worked from Terminal. `get_mpv_path` now looks on PATH, then in `/opt/homebrew/bin`, `/usr/local/bin` and `/opt/local/bin` (`find_mpv_macos`). The GPU context error in the same report is fixed by the Auto video output below
  - Thanks to @dageekkid (#122)
- **Auto video output, the new default** - `apply_args` always passed `--vo=gpu-next` (or the saved choice), which overrode the viewer's `mpv.conf` and left mpv no fallback. On macOS `gpu-next` and `gpu` need Vulkan (MoltenVK); an mpv built without it (MacPorts, `-Dvulkan=disabled`) shows video only through `vo=libmpv` (cocoa-cb), so playback failed with "Failed initializing any suitable GPU context". The new `auto` value, and an unset setting, pass no `--vo`, so `mpv.conf` applies and mpv probes its own list. `--profile=high-quality` now applies to every output except `x11`. Settings saved with `gpu-next` keep it
  - Thanks to @dageekkid (#122)

## [3.5.0] - 2026-12-06

### Added

- **Search results by type** - a search spans every content type, but its results used the channel card for everything: movie and series posters shrank into the logo slot, a click played a movie instead of opening it, and the header kept the name of the section the search started in
  - While searching, `SearchTypeTabs` splits the results into Movies / Series / Live TV (types without a result left out, each with its count) and the grid shows one type at a time with its own card: posters for Movies and Series (a click opens the detail view), channel cards for Live TV. One card kind per list keeps `useGridKeyboardNav`, the virtualiser and the ARIA grid unchanged
  - It opens on the section's own type when that has results, else the type with the most; the choice resets when the search is cleared
  - The header reads "Search" and "N results for “query”" (the total across types); on Home it keeps "Home" with the count. The guide keeps its own live-only search
  - Thanks to @RyanBeckett (#101)
- **Search on Home** - Home had no search box (`searchShown` excluded it, and "/" there switched to Live TV before focusing the box). The box now shows on Home too: a search lists its results in Home's place, and emptying it (the ✕, or Escape) brings Home back without changing section
  - `handleSearchUnavailable` and its pending-focus effect are gone; `useKeyboardShortcuts` keeps the optional `onSearchUnavailable` for any view without a box
  - Thanks to @RyanBeckett (#117)
- **Episodes as a list or as tiles** - a series' detail view gets a List / Tiles switch beside the season tabs. Tiles are a grid of 16:9 thumbnails (five a row on a wide window, down to two), with an episode badge and the running time on the image and the title below; a tile plays the episode and continues through the season as a row does
  - The choice is kept per viewer in `localStorage` (`better-iptv:episode-view`), read defensively; List is the default. Nothing fades (#95)
  - Thanks to @RyanBeckett (#99)
- **Settings: hide the cast on detail pages** - Settings › Metadata › Detail page › "Show the cast" (`detail_show_cast`, on by default) turns off the row of TMDB cast photos at the bottom of a movie's or series' page
  - Thanks to @RyanBeckett (#108)
- **Multiple player windows** - Settings › Playback › "Allow multiple player windows" (`mpv_multiple_windows`, off by default). With it on, a start while the followed mpv window still plays opens a new mpv beside it instead of replacing it (`MpvPlayer::launch`)
  - The app follows only the first window: the now-playing bar, the status poll and Stop are about it. `play_channel`, `play_episode_with_season` and `play_series_episodes` return `"main"` or `"extra"`, and an extra start leaves `current_channel` and the dock alone. Once the first window closes, the next start is followed
  - Extra windows are reaped when closed (on each start and status poll) and all end with the app (`stop_all`, on `RunEvent::Exit` and in `Drop`)
  - Thanks to @chromozoom for the request (#119)

### Changed

- **Series: when each episode aired, and quieter season tabs** - an episode shows when it aired (TMDB's `air_date`, else the provider's `releaseDate`; "Airs 3 Dec 2026" for one still to come; `lib/airDate.ts`): under a tile's title, and before the length in the list ("20 Jan 2008 · 58 min")
  - The season tabs are text over an amber underline on a hairline instead of amber pills in a grey bar, and the list/tiles switch beside them has no box
  - Thanks to @RyanBeckett (#99)

### Fixed

- **TMDB: titles named in another language than the search's** - a provider's "Harry Potter à l'école des sorciers (2001)" searched in English brings back the right film under its English title, which the matcher could not recognise, so the copy was stored as no match (no artwork, rating or year)
  - When no candidate's title resembles the name, the first two candidates with a compatible year (only the first, and not one dated past next year, when the name has no year) are checked against their translated titles (`/movie/{id}/translations`, `/tv/{id}/translations`; one request each, only on this path) via `translation_candidates` and `matches_a_translation`
  - On a library with French and German copies, all 16 Harry Potter titles that had no match now match their film. Rows stored as no match are searched again after a week, as before
  - Thanks to @RyanBeckett (#116)

## [3.4.0] - 2026-11-17

### Added

- **Movies and Series banner rotates through featured titles** - the hero showed one title, the newest the provider added (often an old film the provider just uploaded). It now rotates through up to ten every 6 s, with dots to jump between them
  - The titles come from a new `get_featured_titles` command: the section's library titles on TMDB's trending list today (the list Home already fetches once a day, `trending_for_today`), in its order, labelled "Trending today"; then the most-voted matched titles released in the last three years, labelled "Popular" (`build_featured`, `POPULAR_YEARS_BACK`). With TMDB off or nothing matched yet it falls back to the newest additions, labelled "Recently added" as before
  - It holds still while the pointer or the focus is on it and while the window is hidden, and swaps at once with no cross-fade (see the DMA-BUF stale-frame note in #95). Changing section or filter starts again from the first title
  - The artwork's left edge fades into the panel (a CSS mask on the image) instead of starting on a hard line
  - The banner is taller, 340 px instead of 272 (`MoviesHero`, and the virtualiser's first-row estimate in `MainScreen`), on Home too
  - The artwork's box is 55 % of the banner's width, now capped at 816 px (2.4:1 at 340 px). The image fills its box, so on a very wide window only a thin strip of it showed; that was so before the rotation too
  - Tests: `featured_puts_trending_first_then_the_most_voted_recent_titles`, and "caps the width of the artwork" in `MoviesHero.test.tsx`
  - Thanks to @RyanBeckett (#98)
- **Sort Movies and Series** - a menu at the end of the category row: Provider order (the default, as before), Recently added, Highest rated, Name A–Z, Name Z–A, Year newest first
  - The menu is a chip that names the current order and opens a small panel of the options, built like the profile switcher (same panel and rows; Escape or a press outside closes it, arrows/Home/End move, it opens on the current option)
  - **Highest rated** ranks in three steps (`lib/titleSort`): titles TMDB has matched and has votes for, by the vote-weighted rating IMDb's Top 250 uses, `(v / (v + m)) · R + (m / (v + m)) · C` with `m` = 250 votes and a fixed `C` = 6.5; then the rest by the provider's own `rating` (0-10, TMDB scale) from `get_vod_streams` / `get_series`, stored in a new `channels.rating` column (migration in `schema.rs`, `provider_rating` in `xtream.rs`); then the unrated. A provider rating of `0`, empty, out of range or exactly 10 counts as no rating: panels copy TMDB's average without its vote count, so a 10.0 from one or two votes topped the list (72 of them in a 22,800-movie library) while the posters showed TMDB's own, different rating. Without TMDB the provider's rating is the whole order
  - TMDB's rating and vote count per channel come from a new `get_title_ratings` command, through the cards' title key (`group_jobs` → `get_tmdb_row`); empty while TMDB is off. They are loaded only for a section sorted by rating, kept per section so that switching between Movies and Series does not reorder the list, and re-read every minute while the background scan matches more (`useTitleRatings`). Measured at about 110 ms for Movies in a 26,000-row playlist, off the UI thread
  - While sorted by rating a poster shows TMDB's vote count after its stars, "★ 8.7 · 32k votes" (`votesText`)
  - **Year, newest first** takes TMDB's release year, the one the card shows, and the year in the name (`(YYYY)` at its end) without it. The name alone placed 2,519 of 7,820 movies and 12 of 3,129 series in one library, leaving the rest in provider order behind them. `get_title_ratings` carries the year next to the rating (which is left out when nobody has voted) and is loaded for a section sorted by year as for one sorted by rating. Tests: "sorts by TMDB's year" in `titleSort.test.ts`, `useTitleRatings.test.ts`
  - `lib/titleSort` sorts the filtered list in `useChannelFilter`, stable, never in place; names compare with `Intl.Collator` (numeric, base sensitivity, punctuation ignored), the year comes from a trailing `(YYYY)`, and titles a key cannot place go last in list order. A search spans every type, so its results keep the playlist order and the select is hidden
  - The choice is per section, kept in the store and in `localStorage` (`better-iptv:title-sort`), read defensively; changing it starts the list at the top like a new category
  - **Recently added** needs a real date: the Xtream import now stores the provider's `added` (VOD, live) or `last_modified` (series) Unix time as the channel's `created_at`, in `CURRENT_TIMESTAMP` form, instead of the insert time. Before, a row kept the time the app first stored it, so everything from the first import shared one date and `newestTitles` (the Movies/Series hero) was choosing among equal dates; it now gets the provider's order of arrival too. M3U imports keep the insert time
  - A refresh stores both as well (`merge_channels`): a matched row takes the provider's date when the fresh list has one and keeps its own otherwise, and always takes the fresh rating; a new row gets both. So an existing profile has dates and ratings after its next refresh
  - Tests: `provider_rating_reads_numbers_and_strings_and_drops_no_rating`, `provider_added_at_reads_added_or_last_modified`, `create_channels_batch_keeps_the_provider_added_time_or_defaults_to_now`, `refresh_stores_the_provider_added_time_and_rating`, `refresh_keeps_the_stored_time_when_the_provider_sends_none`, `title_ratings_cover_every_copy_of_a_matched_title`, `title_ratings_are_empty_while_tmdb_is_off`, `src/test/lib/titleSort.test.ts`
  - Thanks to @RyanBeckett (#96, #102)
- **Keyboard navigation in the channel grid** - arrow keys move one card, `Home`/`End` to the ends of the row (with `Ctrl` of the list), `Page Up`/`Page Down` one screen, `Enter` does what a click does; Arrow Down in the search box goes to the first result
  - WAI-ARIA grid with `aria-activedescendant` on the scroll container (`useGridKeyboardNav`, pure math in `lib/gridNav`), as in the 2026-09-10 design: the cards keep no `tabIndex` and are untouched, the cells around them carry the semantics and the ring
  - The ring shows only while the keyboard drives; a click makes a card active without one. The row scrolled into view stays above the dock
  - An arrow with nothing focused also enters the grid; an input method that is composing keeps Arrow Down
  - Thanks to @andrezinhovg, whose fork had the spec, the hook and the arrow-key math
- **Accent-insensitive search** - `lib/searchText` folds case, marks on Latin letters (é, å, ö, ñ ...) and stray spaces in both the query and the name or category; letters of their own (ø, æ, ß) and other scripts compare as written. Used by the channel filter and the channel-blocking dialog
  - The folded key is cached per channel object in a `WeakMap`. Measured in the perf harness (26 049 channels, headless Chromium, 7 alternating runs): the first search after load costs about 70 ms more script (longest task 110 -> 156 ms), later searches are unchanged
- **Clear button in the search box** - replaces the `/` hint while there is a query; it sits outside the field's `label`, so the field keeps its name. Escape on it moves the focus into the box before the query is emptied

### Fixed

- **Banner: no vertical bands** - The Movies and Series banner's scrim ran from the page colour (`bg`) to transparent over the panel (`surface-2`): across the empty left half that is a gradient between two shades about a dozen 8-bit steps apart, stretched over the banner's width, so each step showed as a band about 100 px wide. The scrim is now in the panel's own colour, so that half is flat; over the artwork the image's texture hides the steps
  - Thanks to @RyanBeckett (#105)
- **Banner picture ended above the banner's bottom edge** - the image was placed with `inset-y-0` but no height, and an absolutely positioned `<img>` without one keeps its own proportions: its height followed its width, 55 % of the banner at 16:9. Under a banner width of about 1100 px (a window under about 1260 px) that is less than the banner's 340 px, which left an empty strip under the picture in Movies, Series and on Home (seen at 1000 px: a 259 px image in the 340 px banner). 3.3.0 had the same rule with a 272 px banner, where it showed under about 1040 px. The image now has `h-full`
  - Test: "gives the artwork the height of the banner" in `MoviesHero.test.tsx`
- **Parental "Show blurred" did not blur on Linux** - in blur mode `ChannelCard` only laid a `backdrop-filter` over its artwork, and WebKitGTK does not draw backdrop filters with the DMA-BUF renderer off, which is how the app runs on Linux unless the user sets `WEBKIT_DISABLE_DMABUF_RENDERER=0`. The logo or poster of a blocked title was shown sharp, only dimmed 55 %, in Live TV, Favorites and every search result. Seen in screen captures of a normal start; with the variable at 0 the same backdrop is blurred. The artwork now carries a filter of its own (`blur-xl`), as `PosterCard`'s already did; a plain filter is drawn by both renderers
  - The same gap left every glass surface plain see-through; see the next entry
  - Tests: "in blur mode blurs the artwork itself" and "in lock mode and when not blocked nothing is blurred" in `ChannelCard.live.test.tsx`
- **Glass without its blur on Linux** - with no backdrop filter drawn (see above) the glass surfaces were plain see-through: the profile rows showed through the Add profile form, the settings behind Settings' footer through its buttons, scrolled cards through the top bar. They already turn opaque where the property is unknown (`@supports not`), but WebKitGTK accepts it and draws nothing. `lib.rs` now leaves a flag for the page before it loads when the DMA-BUF renderer is off (`backdrop_filter_drawn`, `append_invoke_initialization_script`), `lib/glass` sets `data-backdrop="none"` on `<html>` before the first paint, and a Tailwind variant, `no-backdrop:`, covers both cases
  - It replaces the `supports-[not(backdrop-filter…)]` classes on the top bar, the now-playing bar, toasts and the guide's panel, and is new on the Add profile card and Settings' footer. With `WEBKIT_DISABLE_DMABUF_RENDERER=0`, and on Windows and macOS, nothing changes
  - Tests: `backdrop_tests` in `lib.rs`, `src/test/lib/glass.test.ts`
- **The player window kept the first episode's name** - a season is queued in one mpv with a single `--title`, the first episode's, so the window showed it while the following episodes played. Each queued file now carries its own `--force-media-title` in a per-file option group (`MpvPlayer::queue_args`) and the window title is `${media-title}`; `play_playlist` takes the titles next to the addresses, for Xtream and M3U episodes. Checked against mpv 0.41, the version bundled for Windows. A single film or channel is started as before
  - Tests: `every_queued_episode_carries_its_own_title`, `a_queue_shows_the_title_of_the_file_that_is_playing`
- **A title without a year was matched to a film years ahead** - with no year in the name the first TMDB candidate with exactly that title won, and TMDB lists announced films under the plain title long before they exist: "Lilo & Stitch 2" was matched to a 2028 film instead of the 2005 one. `pick_match` now skips a candidate dated later than next year for such a title, the bound `plausible_year` already sets for a year in the name. It is then stored as unmatched unless another candidate fits; a wrong match already stored is replaced when its search goes stale
  - Tests: `a_title_without_a_year_is_not_matched_to_a_film_that_is_not_out_yet`, `a_close_title_without_a_year_skips_the_unreleased_one_too`
- **"Open logs folder" did nothing** - Settings > About calls the opener plugin's `open_path`, and the capability granted `opener:allow-open-path` as a bare name. That only enables the command: without a path in its scope every path is refused ("Not allowed to open path …"), so the button has never opened anything, and the refusal was only logged. The permission now carries a scope with the one folder the app opens, `$APPLOG`, and a failure is said in a toast
  - Tests: `default_capability_lets_the_logs_folder_be_opened`, `AboutTab.logs.test.tsx`
- **Live cards in one row did not line up** - the card is 208 px: a 124 px logo area and a text block that needs 91.5 px with a programme now and next. As a flex item the logo area gave way for a wide logo (to 114 px for a 360x149 one) and stood firm for a square or tall one, where the text block was cut instead, so names and progress lines in a row sat at different heights. The logo area is `shrink-0` and the text block's bottom padding is what was left of it on most cards anyway (4 px), so it fits the 82 px under it
- **The profile menu was drawn over in the TV Guide** - `TopBar`'s header shared `z-10` with the page's sticky rows, so the guide's time axis, later in the document, crossed the open menu and hid one of its rows. The header is `z-30`: above sticky rows, panels and toasts, below the dialogs (`z-[60]`)
- **Two clear buttons in the search box** - the web view's own cancel button for `type="search"` showed next to the new one: `appearance: none` does not remove it in WebKitGTK, `display: none` does
- **Guide: a half-hour label under the now label** - the now label sits centred on its minute and covered the label of a half hour just passed ("15:0" beside "15:07"). A half-hour label from nine minutes before now to four after is not drawn
- **Poster hover overlay in the light theme** - the overlay took the page colour, so the light theme laid a pale haze over the artwork with dark text on it: 3.0:1 on a dark poster against 16:1 in the dark theme, measured in screenshots. It is dark with light text in both themes now, like the label over the colour bars
- **A profile's name cut to one letter** - under about 1,000 px the four actions took the row in Settings > Profiles ("Q…"). The row wraps and the name keeps at least 12 rem
  - Tests for the six above: "keeps the logo area at its height" in `ChannelCard.live.test.tsx`, "hides the half-hour label" in `GuideView.test.tsx`, "draws the hover overlay dark" in `PosterCard.test.tsx`
- **Xtream series that never opened** - some panels answer `get_series_info` in shapes the series view could not use, so the series showed an error or no episodes at all
  - Seasons without an `id`: `Season.id` was required, so one such season failed the whole response ("The provider sent series info that could not be read", log: ``missing field `id` ``). It is now `#[serde(default)]`, and `SeriesInfo::normalize_seasons` fills an empty id with the season number, the rule `series_domain::build_series_info` already uses for M3U series. The frontend keys the season list on it
  - `"seasons": []` next to a full `episodes` map: the response parsed, but with no season to select the view listed nothing. `normalize_seasons` now adds a `Season N` for every non-empty episode group that no listed season covers, in numeric order; a complete list from the panel keeps its own order
  - Seasons listed with no episodes (a "Season 0" for specials, or a season that has not aired): `DetailView` now opens on the first season that has episodes instead of `seasons[0]`
  - All three shapes came from one real panel; tests `series_info_survives_seasons_without_an_id`, `normalize_seasons_keeps_ids_the_panel_sent`, `normalize_seasons_adds_a_season_for_each_uncovered_episode_group` and `normalize_seasons_leaves_a_complete_list_in_the_panel_order`
- **Space on a focused control** - the play/stop shortcut took every Space outside a text field and cancelled it, so Space pressed no button, link or tab (only Enter did); with something playing, Space on another card's Play button stopped the stream
  - `useKeyboardShortcuts` leaves Space alone when the target is inside `SPACE_CONTROLS` (`button`, `a[href]`, `summary` and the ARIA roles button, tab, menuitem, option, checkbox, switch); playback toggles only when the focus is on nothing that uses the key
  - Trade-off: after a mouse click the button keeps the focus, so Space presses it again instead of stopping; Escape always stops
  - Tests in `src/test/hooks/useKeyboardShortcuts.test.ts`
- **Escape in the search box stopped playback** - with no view open, Escape stopped the stream even with the cursor in the search box, so clearing a search while watching lost the stream
  - `MainScreen.handleEscapeView` undoes one thing per press, innermost first: empties the query, then leaves the box, then closes the open view (the guide); only a press with nothing left to undo falls through to stop
  - Tests in `src/test/components/MainScreen.escapeSearch.test.tsx`
- **M3U playlists that are not UTF-8** - a local file in an older encoding failed to import and a downloaded one showed `�` for every accented letter
  - `playlist/parser.rs` decodes by BOM, then as UTF-8 when the bytes are valid UTF-8, then by the charset the server declared, then as Windows-1252 (`encoding_rs`). A BOM no longer hides the `#EXTM3U` line
- **Stream URL schemes** - `rtmps://`, `rtsps://` and `srt://` were refused with "Invalid URL scheme"; they join the allowlist in `playback/mpv.rs`. `edl://`, `av://`, `memory://`, `file://`, `smb://` and option-like strings are still refused, with tests
- **Local playlist given as an address** - a `file://` address or a quoted path (Windows "Copy as path") gave "Failed to read M3U file"; `playlist_domain` now turns both into the plain path and trims spaces around it
- **Refused commands showed no reason** - a Tauri command rejects with `AppError` as `{ code, details }`, never an `Error`, so `err instanceof Error ? err.message : …` always gave the fallback ("Failed to import playlist"), `${err}` gave "[object Object]" (Settings, profiles, PIN dialog, profile switch) and the refresh dialog showed raw JSON
  - `src/lib/errorText.ts` reads `details` (and names `PlaylistNotFound`/`ChannelNotFound`, whose details are a row id); every place that shows a failed command goes through it. It moved out of `epgSourceView.ts`, where only the EPG settings used it
  - Backend sentences made whole: playback errors carry the chain (`playback::mpv_failure`, `{e:#}`), with the messages in `mpv.rs` rewritten so none quotes a stream address; a playlist file that cannot be read says why (not found, not allowed, the OS error)
  - Import and refresh send only the sentence the fetch wrote (`m3u_failure`, `xtream_failure`), because the errors below it are reqwest's and quote the request address with the login. Tests serialize the error as the frontend gets it, for `user:pass@host` and for `?username=…&password=…`
  - Start failures say why: `Couldn't start X: <reason>`
- **mpv kept playing after the app was closed** - the only clean-up was `Drop for MpvPlayer`, and the process ends without dropping the managed state. `lib.rs` now builds the app and stops the player on `RunEvent::Exit` (`stop_player_on_exit`). The bug was confirmed in 3.3.0 and the fix smoke-tested on Linux
- **Stop left a dead dock** - Stop in the dock and a click on the playing card only cleared `isPlaying`, while the dock shows on `currentChannel`, so it stayed with a name, a programme and a Stop button; Escape, Space and the mpv poll cleared both
  - One stop in the store, `stopPlayback` (stops mpv, then `playbackEnded`: nothing is playing and nothing is current), used by the dock, the card and both keys. The card's stop no longer takes the start guard, which swallowed a stop within 2 s of a start
  - The unreachable resume branch of Space is gone; Space stops, or presses the focused button
- **Xtream episodes never reached the dock** - `DetailView` always passes the rest of the season, and `playEpisode` set what is playing only without one. Every successful start now sets it, with the title the row shows (`Episode 3` when the provider sent none)
- **An mpv that cannot start was blamed on the provider** - `PlaybackStatus.failed: bool` is now `failure: "player" | "stream" | null` (`PlaybackFailure`): exit code 1 is mpv failing to initialise (an unknown option or profile), 2 and 3 a stream that could not be played. The toast has a text for each. `check_installed` requires `mpv --version` to succeed
  - The text for a stream that did not open no longer blames the provider alone: mpv's exit code is the same for a dead address, no network and a refusal, so it reads "The stream could not be opened. Your connection may be down, or the provider refused it, e.g. because your line is already in use."
- **A refresh never renamed an Xtream channel** - `merge_channels` updated every provider field of a matched row except `name`; Xtream rows match on the stream id, so a renamed channel kept its old name for good
- **A refresh merged channels that share a name and group** - the lookup held one row per key, so two such entries matched the last stored row and the other was deleted, with its favourite. Each key now holds a queue of rows and a hit takes the first unmatched one, for the M3U keys and the Xtream stream id; exact keys are paired over the whole list before the name-only fallback
- **Xtream category lists that failed were swallowed** - a refresh in which they failed while the stream lists got through reported success and left every channel without a group (empty category bar, pins and blocked categories without effect until the next refresh), and an address that answers nothing was retried for a minute per call, four calls over. A failed category list now ends the fetch like a failed stream list; an empty list is still a list
- **Xtream login fields** - a server address without a scheme gets `http://` (`normalize_xtream_server_url`); name, username and password are trimmed once in `import_xtream_playlist`; an address no request can be built from is a permanent error (`e.is_builder()`), not retried for 60 s
- **Series info without the chosen User-Agent** - `get_series_info` was the one provider call that did not send it
- **Series info in more shapes** - only an episode's id, season and number are required; every other field is read with `de_decoration` (null, empty or the wrong shape counts as absent) instead of failing the whole answer. `de_episode_groups` also reads the groups as a list, which PHP sends when the season numbers are 0, 1, 2 in order or the series has no episodes (`[]`)
- **Profiles** - every Delete asks first through `ConfirmationModal` (only the last profile did), and a failed switch away from the active profile stops the delete (`switchTo` returns whether it switched). A profile switch resets the category filter, so the new profile no longer opens on an empty list. The "Playlist update available" prompt reloads through `reloadAfterPlaylistRefresh` like the other two refresh hosts, and a late answer about the previous profile is dropped
- **Parental controls**
  - The block list opened empty and Save wrote over the stored blocks: the dialog was always mounted and took its working copy from the empty default. Its content now mounts when it opens
  - One path per write: Set, Change and Reset PIN end with `loadParentalSettings()`; the block list only edits and "Save changes" writes it (its button is "Done"); Save no longer bakes auto-detected channels into the manual list (`shouldBlockChannel` already applies the rule at run time)
  - Enter submits the PIN dialog (it is a form now). The right PIN on a locked series opens it: `handlePinSuccess` dropped the "open the series" answer
- **Settings and Setup**
  - Leaving Settings without Save restores the stored theme; Escape closes Settings from a checkbox, slider or list (only fields one types in keep it)
  - After a failed load the sections with unknown values are inert (`fieldset disabled`): "Set PIN" could otherwise write over the real PIN
  - The User-Agent is validated before the first write; the TMDB key status shows only while the field equals the saved key; a refresh from General also updates the date Profiles shows
  - Setup runs one import at a time (two Enters made two profiles), fetches the channel list only on first run, and says that a file path works. The TMDB key is trimmed at Test, as at Save
  - Every control has a name tied to its text (`ToggleRow`, `htmlFor`/`useId`); a click on a setting's text toggles its box
- **Dialogs** - `useModalDialog` gives the five dialogs in `components/modals` one rule: focus moves in, Tab stays inside, Escape is Cancel unless the dialog is working, focus returns, and the dialog is named by its title. No global shortcut acts behind an `aria-modal` dialog (Space and `/` did)
  - Settings leaves a `defaultPrevented` Escape alone. Its listener is subscribed again whenever `MainScreen` renders (`onClose` is a new function each time), which can put it behind an open dialog's listener; the dialog then cancelled first, React committed in the microtask between the two listeners, the dialog was gone from the page and Settings' `[aria-modal]` check let it close as well. Seen in the running app with the Delete Profile confirmation, two tries out of eight. Test: "leaves an Escape alone that a dialog has already taken" in `Settings.view.test.tsx`
  - "Find the right title" (`TmdbMatchModal`) and both Add profile overlays (Settings > Profiles and the profile menu) follow the same rule through `useModalDialog`. The first left the focus on the page when it closed; the overlays ignored Escape, and only their X closed them. Escape does nothing while a pick is being saved or a playlist imported. Tests in `TmdbMatchModal.test.tsx`, `ProfileManager.addProfile.test.tsx`, `TopBar.test.tsx`
- **Writes that failed in silence** - a refused favourite, category pin or stop is logged and said in the toast; the three store actions never reject
- **Detail view** - its scroll container takes the focus on mount, so the arrows scroll it and the next Tab is Back (the grid that had the focus is unmounted). A series that failed to load offers "Try again" next to "Go back"
  - Closing it hands the focus back to the grid (`useGridKeyboardNav`'s `focus(showRing)`, called by `MainScreen`). It was left on the page: the grid knew its active card, but Enter did nothing until an arrow key was pressed. The ring shows only when the keyboard closed the view (Escape, Enter on Back). Tests: "taking the focus back" in `useGridKeyboardNav.test.tsx`
- **Empty lists** - Favorites says how to add one; a search with a category chosen says `No matches for "x" in <category>` and offers "Search everything"; a search in the TV guide says `No matches for "x"` instead of "No channels in this list"
- **Home** - a slideshow stands still while the focus is in it, as it does under the pointer; Home keeps its scroll position behind a title or Settings
- **TV guide** - choosing a programme moves the focus to the panel's button, and closing the panel hands it back to the programme
- **Empty values from a provider hid the next source in the detail view** - a panel that has no cover, episode picture, plot or duration often sends `""` instead of leaving the field out, and `DetailView` picked its sources with `??`, which takes an empty string as a value. The poster frame then held an `<img>` without an address (React drops an empty `src`, so no error event and no `ColorBars`): an outlined empty box with the title as its alt text. An episode's empty picture, plot or duration kept TMDB's from being used. A title saved with an empty logo had the same frame. The sources are now picked with `||`
  - Tests: "an empty value from the provider counts as missing, so TMDB fills it", "an empty cover address shows the placeholder, not an empty picture frame", "an empty cover address falls back to the picture the list showed" and "a title saved with an empty picture address shows the placeholder" in `DetailView.test.tsx`
- **The Add profile card was cut off in a window lower than it** - the card (about 825 px with the Xtream form and an error line) was centred in a `fixed` overlay that could not scroll, so a lower window cut off its top with the close button and put Import at or below the edge. A tiled window on a 1080p laptop at 125 % is 791 px inside. The overlay in `TopBar` and `ProfileManager` now scrolls and centres the card in a `min-h-full` box
- **The refresh dialog repeated itself and missed a failure** - a finished refresh said "Refresh Complete" in the heading and "Refresh complete" on the line under it, and after a failed refresh the heading still said "Refreshing Playlist" over the error. The heading follows the state ("Refreshing playlist", "Refresh complete", "Refresh failed") and the result line says which playlist is up to date (`RefreshModal`)
  - Tests: "names the outcome in its heading, and says it once" and "says \"Refresh failed\" in the heading when the refresh failed" in `RefreshModal.test.tsx`
- **Four language names without their letters** - the audio and subtitle lists in Playback wrote Francais, Espanol, Portugues and Turkce; they are Français, Español, Português and Türkçe, as in the Metadata list (`settings/constants.ts`)

### Changed

- **Opt-out of the DMA-BUF workaround on Linux** - `run()` always set `WEBKIT_DISABLE_DMABUF_RENDERER=1` (the WebKitGTK 2.50+ EGL workaround), overwriting any value in the environment, and the desktop file's `Exec` forced it again with `env`, so no install could use the DMA-BUF renderer even on GPUs the bug does not affect
  - `run()` now sets `1` only when the variable is unset, and the `env` prefix is gone from `templates/better-iptv.desktop`; the default is unchanged, `WEBKIT_DISABLE_DMABUF_RENDERER=0` opts in
  - Trade-off seen on Intel iGPU + Hyprland: scrolling a bit smoother, but the play button flickers when hovering channel cards. That is why the default stays and the README calls it an opt-in with that caveat
  - Thanks to @RyanBeckett (#94)
- **The PIN opens the whole Parental section** - only turning the controls off and resetting the PIN asked for it; the block list, auto-detect and the visibility mode did not, so anyone who could open Settings could unblock everything. While the controls are on with a PIN, the section shows and changes nothing until the PIN is entered, once per visit to Settings (decided from what was loaded, so ticking Enable does not lock it). The two per-action prompts are gone; Change PIN still asks for the current one
- **IPC over Tauri's custom protocol on Linux and macOS** - the CSP's `connect-src` did not list `ipc:`, so the web view blocked the first `invoke` of every start ("IPC custom protocol failed, Tauri will now use the postMessage interface") and all later calls went through `postMessage`, where an answer over 8 KB comes back as an evaluated script. Windows was not affected: its IPC address is `http://ipc.localhost`, which `http:` already allowed
  - `connect-src` in `tauri.conf.json` now lists `ipc: http://ipc.localhost`, the form Tauri documents
  - Measured on Linux (LTO build, 26 053 channels, `get_channels` repeated on an idle app, n=84 per variant): command end to resolved `invoke` 17.7 -> 13.4 ms per MB, the 2.74 MB live part 47 -> 39 ms; the first call of a start 37-49 -> 19-27 ms. No measurable change in when Live appears: the web view's main thread is the limit during start
- **The app's fonts load before the first screen** - a web font starts loading when the first layout asks for it, so that layout matched fallbacks among the system fonts once per size and weight. Profiled with `perf` on a machine with 2,523 installed fonts: fontconfig took 49 of the first layout's 71 ms
  - `lib/fonts` holds the `@fontsource` imports and the list of their faces; `loadAppFonts()` starts `document.fonts.load` for each at JS start (`main.tsx`), and `checkSetup` in `App.tsx` waits for it next to its first invokes, so `MainScreen` and `Setup` are laid out once, in their own faces. It never rejects: a face that fails stays on the fallback
  - Measured (LTO build, 26,053 channels, 8 alternating starts per variant, ms after JS start): first layout 72 -> 15; first frame with live cards done 346 -> 297 with the database in the page cache, 412 -> 324 without. With the cache the cards themselves are laid out 17 ms later (252 -> 269), because the category bar's 999 elements now commit before them in most starts; without it they are 57 ms earlier (338 -> 280)
  - Tests in `src/test/lib/fonts.test.ts` and `App.boot.test.tsx` ("loads the app fonts before mounting"); `src/test/setup.ts` gives jsdom a `document.fonts`
- **Hover controls appear at once** - the play button and the favourite star on a channel card, the title and controls over a poster, and the arrows of the Home genre slideshow no longer fade in over 150 ms, and a poster no longer zooms to 104 %. The accent border and the shadow still mark the hovered card
  - With `WEBKIT_DISABLE_DMABUF_RENDERER=0` (#94) WebKitGTK now and then presents a stale frame for one refresh. A fade repaints the card about ten times per hover, and each repaint was a chance to show one: that was the flickering play button. @RyanBeckett found it in 60 fps recordings; redrawing the whole window every frame in Hyprland and turning off WebKit's damage propagation both left it in, removing the animation did not
  - The change applies to every renderer, not only DMA-BUF: one behaviour instead of two
  - The play button is centred with `inset-0 m-auto`, the slideshow arrows with `inset-y-0 my-auto`, instead of a translate
  - Thanks to @RyanBeckett (#95)
- **Unused error helpers removed** - `useErrorHandler` and `getErrorMessage`, `getErrorSeverity` and `parseError` in `types/errors.ts`, which only their tests used

- **Test timeouts for loaded machines** - component tests that mount `MainScreen` or `Settings` timed out at random on a busy machine without being broken (a different handful each run, all passing alone)
  - `testTimeout` 5 s -> 30 s in `vitest.config.ts`, Testing Library `asyncUtilTimeout` 1 s -> 5 s in `src/test/setup.ts`. A passing test is no slower; only a test that really hangs takes longer to fail
- **Episode titles without their address** - providers often name an episode "Absentia - S01E01 - Comeback" while the series view already shows the series, the season and the number. `lib/episodeTitle` removes one address and nothing else: an episode code at the start (S01E01, S1 E1, S01E01-E02, S01E01-02, 1x01, Season 1 Episode 1, Episode 1, Ep. 1, E01), with the series name in front of it or not (ignoring case, a trailing year or a `UK:`-style prefix), and a season-and-episode code at the end ("Comeback (S01E01)")
  - The series name only counts with a code after it, and a title without a code is returned as it is, so an episode named after its series or after a number keeps its name ("Chuck Versus the Intersect", "House's Head", "4 Days Out", "Step 2")
  - With nothing left ("Absentia - S01E01", or only the series name) the row falls back to TMDB's episode title, then "Episode N", as before for an empty title
  - Playback keeps the provider's full title, as the rest of the queue already did
  - Tests: `src/test/lib/episodeTitle.test.ts`
  - Thanks to @RyanBeckett (#100)
- **Settings as a page that fits its window** - switching section kept the scroll position of the one before (the new heading out of view), and the section list scrolled away with the content: the view now scrolls to the top on a switch (`selectTab`, click or Ctrl+number) and the list is sticky. On a wide window every field ran the whole width (a 3,400 px select on an ultrawide): the content is capped at 880 px and the footer's buttons end where it does
- **One accent for checkboxes, radio buttons and sliders** - a rule in the base styles sets `accent-color`; the ones without `accent-accent` were the web view's blue (General, Playback) next to amber ones (Metadata, EPG)
- **More columns on an ultrawide window** - the grids stopped adding columns at 1920 (posters, eight) and 2560 (live, seven), so at 3840 px a poster was 447 px wide and a live card over 500. Two more steps, at 3200 and 3840, keep the cards about as wide as at 2560: posters ten and twelve columns, live nine and eleven. `getGridClasses` spells out the classes up to twelve, and a test checks that every width's column count has one (a count without a class fell back to four columns)
- **One way of writing labels** - Settings and the dialogs mixed title case ("Hardware Acceleration", "Start in Fullscreen", "Block All", "Delete Profile?") with sentence case ("Check for new versions", "Add a source"). Everything is sentence case now, about 35 labels; names keep their capitals (PIN, MPV, GPU Next, User-Agent, Live TV)
- **A series that failed to load** shows its reason in the same shape as a channel list that failed (icon, text at most 560 px wide, two buttons) instead of one red line across the whole window; a series without seasons no longer shows an empty season strip; the empty Favorites view has an icon like the other empty states

## [3.3.0] - 2026-11-11

### Added

- **Pinned categories** - a pin on every category chip puts that category first in the bar, right after "All", set apart from the rest by a divider (Issue: #89)
  - New table `pinned_categories (playlist_id, content_type, group_name, position)`, `WITHOUT ROWID`, cascade-deleted with the playlist. Pins are per profile and per section; the TV guide uses the Live TV pins. Matching is on the exact `group_name`; a pin whose category disappears in a refresh is kept and shows again if the name comes back. A new pin goes last (`COALESCE(MAX(position), -1) + 1`); pinning twice is a no-op (`INSERT OR IGNORE`)
  - `get_channel_groups` now takes a required `content_type` and returns `{ pinned, others }` in one answer, so the bar paints once. New command `set_category_pinned(playlist_id, content_type, group_name, pinned)` writes and answers with the fresh groups. `channel_domain::validate_category_name` refuses blank names and names over 1024 bytes
  - Store: `categories` is now the unpinned rest, beside `pinnedCategories`; `setCategoryGroups` replaces `setCategories`; `toggleCategoryPin` drops an answer that arrives after a profile or section switch
  - The bar is no longer a `tablist`: a labelled group of buttons, the name button with `aria-pressed` for the selected category, the pin button (`Pin X` / `Unpin X`) with `aria-pressed` for pinned. Chips are one keyed list, so a pinned chip keeps keyboard focus when it moves; the second click of a double-click is ignored, since the chips have moved under the pointer by then
  - Pin colours are measured by `src/test/styles/categoryPinContrast.test.ts` against the tokens in `index.css`: rest 70 % light (3.31:1) / 55 % dark (3.24:1), the lowest 5 % step that clears 3:1; pinned `accent-text` (5.13 / 9.3:1). New token `--color-accent-text-inverse` for accent on the inverted selected chip (9.61 / 5.29:1)

### Fixed

- **"database is locked" on playlist refresh** - a refresh failed at once while another connection wrote, e.g. the TMDB library scan (found in the pinned-categories smoke test, 2026-11-08)
  - `merge_channels` ran in a deferred transaction that reads the playlist's rows before its first write. In WAL mode, when another connection commits in between, SQLite refuses the upgrade with `SQLITE_BUSY_SNAPSHOT` (extended code 517) without consulting the busy timeout
  - Every write transaction on the app database now opens through `db::write_transaction` (`BEGIN IMMEDIATE`): the write lock is taken up front and other writers are waited out with the 5 s busy timeout. Used by `merge_channels`, `replace_series_episodes`, both imports, the logo-fallback writes, `migrate_m3u_series` and `seed_epg_sources`; `epg/sources.rs` had its own copy, now removed. The EPG ingest's staging writes go to its own attached database and are unchanged
  - Test `a_refresh_survives_another_writer_committing_during_its_read` commits from a second connection in the middle of the merge's read (rusqlite `hooks`, dev-dependency only); it failed with error 517 before the change

### Removed

- **Dead code cleanup before 3.3.0** - code with no caller in any layer, found with `knip` on the frontend and by reading every `#[allow(dead_code)]` in the backend. Each removal was traced both ways: who calls it, and what it alone kept alive
  - **`get_blocked_channels` command** - registered and wrapped as `getBlockedChannels` in `src/lib/tauri.ts` but never called; `get_parental_settings` already returns `blocked_channels`. Removed with its `generate_handler!` registration and the mock entries in ten test files. `set_blocked_channels` is unchanged
  - **Backend copies of the parental rules** - `parental_domain::is_adult_content` and `should_block_channel` with their tests. The rules run in the frontend (`isAdultContent` and `shouldBlockChannel` in `src/lib/parentalControls.ts`, used by `MainScreen`, `useChannelFilter`, `useParentalHiding` and `epgMatchView`); the backend copy was never called and had drifted (it matched `sex` and lacked `erotic`). PIN validation and Argon2 hashing in `parental_domain` are unchanged
  - **`channel_domain` filter, sort and search helpers** - `filter_by_content_type`, `filter_by_group`, `filter_favorites`, `filter_by_playlist`, `sort_by_name`, `sort_by_order`, `sort_by_category_order`, `normalize_search_query`, `matches_search_query`, `extract_unique_groups` and `toggle_favorite_state`, with their tests. SQL and the frontend do this work. The validators and `provider_epg_id` stay
  - **`series_domain::get_first_episode_title`** with its two tests, and the never-read `XtreamStream.num` field with `de_lenient_opt_i64`, which only that field used. serde skips the unknown `num` key, so a panel sending any value there still parses
  - **Frontend** - the `src/hooks/index.ts` barrel that nothing imported, and `useContentTypeFilter` and `useSearchQuery`, reachable only through it; `filterChannels`, `calculateUnlockExpiry` and `isUnlockExpired` in `parentalControls.ts`; `samePolicy` in `epgSourceView.ts`; the types `AppSettings` and `XtreamCredentials`
  - **`bytes` crate** - a direct dependency no code used. It stays in `Cargo.lock` as a transitive dependency
  - Stale `#[allow(dead_code)]` dropped from `playlist_domain::extract_xtream_credentials` and `tmdb::types::parse_error_body`, which both have callers. The one on `tmdb::MAX_IN_FLIGHT` stays: the constant is read inside `lazy_static!`, which the lint does not see

### Changed

- **One export per component** - `ChannelCard`, `ErrorBoundary`, `GenreSlideshow`, `HomeView`, `LoadingScreen`, `MoviesHero`, `NowPlayingBar`, `PosterCard`, `Rail` and `TopBar` had both a named and a default export; the default is gone. `App.tsx` and `Setup.tsx` import `ErrorBoundary` and `LoadingScreen` by name
  - `PlaylistEpisode` was declared in both `useChannelPlayback.ts` and `src/lib/tauri.ts`; the hook now imports the one in `tauri.ts`
  - `GUIDE_DAY_COUNT`, `GUIDE_SEARCH_LIMIT`, `CHANNEL_HITS` and `keyStatusLine` are no longer exported (used only in their own files); `TmdbAttribution` is no longer re-exported from `settings/index.ts`

### Thanks

- **@chromozoom** for suggesting pinned categories (#89)

## [3.2.2] - 2026-10-27

### Changed

- **Xtream setup takes the full provider link** - providers often hand out `http://host:port/player_api.php?username=…&password=…` (or the `get.php` M3U link), and Open TV expects that form. Every request appends its own `/player_api.php`, so that input became `/player_api.php/player_api.php` and every call answered 404
  - `playlist_domain::normalize_xtream_server_url` runs first in `import_xtream_playlist`: it trims, drops query and fragment, and removes a final `*.php` segment (any case), keeping a path prefix such as `/panel`. Text that is not an http(s) URL is only trimmed, so a missing scheme fails as before
  - `parseXtreamLink` (`src/lib/xtreamLink.ts`) reads `username` and `password` from a link typed or pasted into Setup's Server URL field and fills all three fields, the server cut back the same way. A link without both parameters is left as typed

### Fixed

- **Xtream credentials percent-encoded in `player_api.php` requests** - username and password went into the query unencoded, so a password with `&`, `#`, `+` or a space reached the panel cut short or changed. All six `player_api.php` URLs now come from `player_api_url`, which encodes them with the same set as the guide URL (`utils::CREDENTIAL`, moved from `epg_domain::source`)
- **Xtream credentials percent-encoded in stream URLs** - `build_stream_url` and `series_domain::build_episode_urls` put username and password into `/live|movie|series/{user}/{pass}/…` as typed, so a `/`, `?`, `#`, `%` or space split the path, started a query or cut the URL off
  - Both now encode with `utils::PATH_CREDENTIAL`: only `/ ? # %`, space and control characters. A credential that already worked keeps the exact URL it had, so stored `channels.url` rows and the keys `extract_stream_key_from_url` and `parse_xtream_series_id` read back are unchanged for existing profiles
  - Whether a panel decodes `%2F` and the like in the path is up to the panel; the common nginx-based ones do. An unencoded `#` or `?` could never work
- **Stream URLs with `&`, `$`, `;`, `|`, `` ` ``, `<` or `>` refused before playback** - `validate_stream_url` rejected them as shell metacharacters (since 4df51fc), so an M3U URL with a query string such as `?token=a&exp=1` could not be played, nor a Xtream password with `&`
  - mpv is started through `mpv_command()` with the URL as its own argument and no shell, IPC or text command in between, so those characters reach mpv as plain text. The check now rejects control characters instead; the scheme whitelist (which also keeps out mpv's own `edl://`, `av://` and anything starting with `-`) and the length limit stay

### Removed

- **Unused Xtream helpers** kept under `#[allow(dead_code)]` for features that were planned but never wired in: `fetch_xtream_channels` (a wrapper around `fetch_xtream_channels_with_progress`), `get_xtream_m3u_url` (import goes through `player_api.php`) and `build_episode_url` (next-episode playback came as `series_domain::build_episode_urls` + `play_playlist` instead)

### Thanks

- **@JadMadi** (on X) for reporting the 404 on import with the full provider link, on Debian

## [3.2.1] - 2026-10-25

### Changed

- **Styled scrollbars** - WebView2 on Windows drew the stock scrollbar with arrow buttons on every scroll area (#83)
  - Global `::-webkit-scrollbar` rules in `src/index.css`: a 6px pill thumb in a 10px gutter, tinted from `--color-text` so it follows the theme, transparent track and corner, no buttons. WebView2, WebKitGTK and WKWebView all honour them. `scrollbar-width`/`scrollbar-color` stay unset, since Chromium ignores the pseudo-elements on elements that set either
  - Dropped `scrollbar-hide` from `CategoryBar`: no rule ever defined it, so the bar always had a scrollbar. It keeps the styled one, which mouse users without horizontal scroll need
  - `CategoryBar` uses `overflow-x-scroll`, not `auto`, so its 10px gutter exists from the first layout. With `auto` the gutter appeared once the chips overflowed (after the loading strip), WebKitGTK did not grow the bar's wrapper for it, and the channel list below covered the scrollbar: the thumb could not be grabbed or hovered

### Fixed

- **M3U `#EXTINF` attributes and titles with spaces or commas** - `parse_extinf_line` split the attributes on whitespace and took the title after the last comma, so `group-title="Action Movies"` was stored as `Action` (and `determine_content_type` missed the keyword), `tvg-name` kept only its first word, and `Dexter, Season 1` became `Season 1`
  - The title now starts at the first comma outside double quotes; attributes are read as `key="value"` or `key=value`. A line with no comma outside quotes has no title and imports as `Unknown`
  - Stored rows change on the next refresh. `merge_channels` matches M3U rows on (name, group) with a name-only fallback, so rows whose group changed keep their id and favourite. Rows whose name had a comma become new rows and lose their favourite, channel block, manual guide match and watch history
  - `parental_blocked_categories` compares group names exactly, but no UI has ever set it, so nothing stored there is affected
- **M3U movies and episodes detected by their file** - an M3U row was only typed `vod` or `series` when its group name had a keyword (`movie`, `series`, …) or its URL a provider path (`/movie/`, `/series/`), so a list like `group-title="1910s & Earlier"` with `https://…/film.mp4` URLs landed in Live TV (#84)
  - `determine_content_type` keeps those rules first. Otherwise a URL whose file ending is a video file (`series_domain::is_video_file`: mp4, mkv, avi, mov, m4v, webm, wmv; query string ignored, any case) is on demand: `series` when `parse_episode_name` finds an episode marker in the name, `vod` when not. Stream endings (`ts`, `m3u8`, `flv`) and everything else stay `live`
  - The same `parse_episode_name` call as in `group_series`, so a row typed `series` here is never demoted back to `live` there
  - Takes effect on the next refresh. Episode rows that were live become one series row per show, so a favourite on a single episode row is dropped; movies keep their row and favourite, since `merge_channels` updates the content type of a matched row
- **Category row keeps its height while categories load** - `CategoryBar` returned nothing until `get_channel_groups` answered, so the row appeared 70 px tall after the grid and pushed it down; with a warm DB the answer lands after the first Live cards
  - `categories` in the player store is now `string[] | null`: `null` = not known yet, `[]` = this section has none. MainScreen sets `null` when a request starts (which also drops the previous section's chips) and ignores an answer that arrives after the section changed. For `null` the bar renders an empty strip built from the same row and chip classes, so it is exactly as tall as the chips
- **"No guide data" only after the guide has answered** - cards showed "No guide data" from mount until the first now/next answer (~0.5 s: the 500 ms debounce plus the round trip), on every start, section switch and scroll. The line stays blank until the card's key has been asked; a failed request or an `epg-refreshed` invalidation also leaves it blank until it is asked again
- **Loading placeholders fill the visible grid** - the placeholder grid drew a fixed number of rows, which at 1920x1080 covered 3 of 5 visible rows; it now draws `useResponsiveGrid`'s window rows
- **System mpv started from the Linux AppImage loaded the bundled OpenSSL** - the AppImage's `AppRun` and its GTK hook put `LD_LIBRARY_PATH`, `GTK_PATH`, `GIO_EXTRA_MODULES`, `XDG_DATA_DIRS` and more into `$APPDIR`, and mpv inherited them. A system `libcurl` built against OpenSSL 3.2+ then loaded the image's OpenSSL 3.0 (Ubuntu 22.04 build) and mpv exited with `version 'OPENSSL_3.5.0' not found`, so nothing played on Arch, Fedora, Tumbleweed or newer Ubuntu (#85)
  - Every mpv start (`check_installed`, `play_stream`, `play_playlist`) goes through `mpv_command()`. When `APPDIR` is set it applies `env_without_appdir`: a `:`-separated value loses its entries inside `APPDIR` (exact path or `APPDIR/…`, so `/tmp/.mount_abcdef` survives an `APPDIR` of `/tmp/.mount_abc`), and a variable left empty is removed. Outside an AppImage nothing changes
  - Reproduced with the 3.2.0 AppImage on Arch (openssl 3.6.5, curl 8.23.0, mpv 0.41.0): with the image's environment, `mpv --version` exits 1 unfiltered and 0 through `mpv_command()`. The `-arch` AppImage and the AUR packages bundle no libraries and were not affected
  - `xdg-open` started by the opener plugin inherits the same environment; that spawn is inside the plugin and is not covered here

### Performance

- **Faster first Live frame** - the frontend work between the live `get_channels` answer and the first frame with cards, measured in the real app (instrumented LTO builds, 766x791 window, 7 starts per cell, control and branch back to back): answer to laid-out frame 113 -> 83 ms (DB cached) and 47 -> 28 ms (not cached); Live visible from start 949 -> 914 ms cached, 935 -> 921 ms not cached (within spread)
  - The grid virtualizer mounts one overscan row instead of five (`MainScreen.tsx`): 27 -> 12 cards in the first frame at that window, 60 -> 36 at 1920x1080 (harness -41 ms there). The guide and TMDB look-ahead no longer piggyback on overscan: `lookAheadChannels` takes the visible range plus 5 rows, so prefetch reach is unchanged
  - Card icons (play, stop, favourite, lock) are CSS masks with lucide's own paths (`.icon` in `src/index.css`) instead of lucide components: 120 components and 240 nodes fewer at 60 cards, ~12 of 31 ms of the WebKit render phase in the harness
  - `App` selects only `isSetupComplete` from the player store instead of the whole store, so store updates no longer re-render `App` and the unmemoized `MainScreen`
  - Not changed: with a warm DB the categories answer still lands between the cards commit and the frame and costs ~35 ms before it (165 chips styled and laid out). Holding the row's height did not reduce it

### Thanks

- **@APPLEPIE6969** for reporting the Windows scrollbars with a screenshot (#83), and for the playlist samples that showed M3U movies landing in Live TV (#84)
- **@Aitnah** for tracking down why the Linux AppImage could not play on newer distributions, with the root cause and a ready fix (#85)

## [3.2.0] - 2026-10-22

### Added

- **Channel logo fallback from iptv-org** - live channels whose logo is missing or broken get one from the open iptv-org database
  - `get_channel_summaries` returns `COALESCE(logo_override, logo)`, so the override reaches every list without touching the stored `logo`. Overrides come from the `logo_fallbacks` table; `dead_logo_urls` holds the URLs the UI reported as broken
  - A background job runs once per start, 45 s in, and downloads only when the last download is 7 or more days old (with an ETag, so an unchanged list costs a 304). It fetches iptv-org's `logos.json`, picks one logo per EPG channel id and writes `logo_fallbacks`
  - A logo URL counts as dead only after it was reported in two separate sessions, and the mark expires after 7 days. `report_dead_logos` takes the batches the frontend sends (at most 200 items; items with a blank or over-2048-byte URL are dropped, not the batch)
  - `useChannelLogo` (`src/lib/logoFallback.ts` holds the session map, queue and timer) swaps in the fallback when an image fails and batches the reports. Cards, Now Playing and the guide use it
  - Setting `logo_fallback_enabled` (`"1"`/`"0"`, absent = on) under Settings > Metadata > Channel logos. Switching it off clears all overrides; switching it on recomputes them and starts the job; saving an unchanged value does neither. The recompute reads the setting in its own statement, so a switch-off during a running job sticks. Saving a changed value calls `resetLogoFallbackSession` and reloads the profile's channels with `loadChannels`
  - Broken-image fixes in the guide's programme panel, `MoviesHero` and `DetailView`, which now fall back instead of showing a broken image
  - Measured on a copy of a real 25,861-channel profile with 30,457 iptv-org logos and 601 dead provider URLs: 548 of 15,065 live channels get an override; `get_channels` grows by ~25 KB of 5.3 MB; the summary query is unchanged (49.4 vs 50.0 ms); the recompute after a refresh takes 12 ms (no change) and 16 ms on first import (548 rows written). Boot (LTO builds, 5-7 starts per cell): Home painted and Live painted with a cached DB, and Home with an uncached DB, show no regression; Live with an uncached DB was 73-81 ms later in two of three rounds and equal in the third
- **Channel matching to the guide** - each live channel is matched to a guide channel once, in the backend, instead of the frontend looking up the raw `tvg-id`
  - Two nullable columns on `channels`, written only by the matcher: `epg_match_key` and `epg_match_source` (`id`, `tvg_name`, `name`, `manual`). `get_channel_summaries` sends `epg_match_key` as `epg_id`; the raw `epg_id` stays in `channels` and still drives the logo fallback
  - Pure matcher in `epg_domain/matching.rs`, DB side in `epg/matching.rs`. Pass 1 compares `channel_key(epg_id)` with the keys of the enabled sources applying to the playlist (only guide channels with programmes). Passes 2 and 3 compare `name_key(tvg_name)`, then `name_key(name)`, with the feeds' `<display-name>`s, and run only for channels without any id: on a real profile, name matching over channels whose id the guide lacked gave 9 hits, about half of them another country's schedule. A display name that points at two guide channels in one source matches nothing, there or in any later source. Manual matches are never changed
  - The recompute collects the changed rows first and writes them in one transaction per playlist; a failing playlist is rolled back and logged and the others still count. It runs after an ingest or cache re-read, a playlist import or refresh, and enabling, disabling or removing a source; once after the upgrade, from the background task's first check
  - `get_channel_epg_keys(playlist_id)`; `epg-refreshed` carries `matches_changed` and a new reason `match`. The frontend fetches the keys only when `matches_changed > 0` and patches the channels it holds with `applyEpgKeys` (one pass, unchanged rows keep their objects) instead of reloading the list
  - Settings > EPG shows how many channels are matched, by id, by name and by hand, and how many have an id the guide does not know (`EpgStatus.matches`)
  - Manual match: `Fix a channel…` under the matching line opens a two-step picker. Step 1 filters the live channels the frontend holds (no backend call) and shows how each is matched now; step 2 calls `search_epg_channels(query, limit ≤ 50)` over the guide channels with programmes in the enabled sources of the active profile (substring on display name and key, at least 2 characters, best hits kept incrementally, one per key, labelled by source). `set_channel_epg_match(channel_id, key | null)` stores `(channel_key(key), 'manual')` in one transaction after checking the channel is live and the key has programmes in a source applying to its playlist; `null` hands the row back to the automatic matcher. A manual match survives recomputes, playlist refreshes and its key losing programmes. `get_channel_match_details(playlist_id)` feeds the "Set by hand" list (with Clear) and the per-channel state in step 1. Channels hidden by parental controls are left out of the picker and the list, and adult guide names are hidden while parental controls are locked
  - Measured (release): a real 25,704-live-channel profile recomputes in 40-44 ms the first time and 29-34 ms after, 21 MB peak; a synthetic 200,000-channel playlist with 5,000 guide channels in 270-370 ms and 170-225 ms, 48 MB peak

### Changed

- **EPG subsystem rewritten** - fetch, parse, time handling, storage, scheduling and the Settings tab are replaced; the design is in `docs/plans/2026-10-20-epg-rewrite-design.md` (local)
  - Layering: pure logic in `epg_domain/` (`key`, `time`, `policy`, `text`, `normalize`, `report`, `source`), infrastructure in `epg/` (`sources`, `download`, `decode`, `parse`, `store`, `read`, `service`, `status`), thin handlers in `commands/epg.rs`. The old `epg/xmltv.rs` pipeline is gone
  - Schema: `epg_source` (per profile or global, origin `manual`/`xtream`/`m3u_header`, priority, time policy, status), `epg_channel` (+ `epg_channel_name` for `<display-name>`), `epg_programme` (`WITHOUT ROWID`, PK `(channel_id, start)`, INTEGER epoch seconds). `epg_programs` and `epg_sources` are dropped by a background task after start; the guide is downloaded again. First start seeds one `xtream` source per Xtream playlist, and a global `manual` source when `epg_url` held a custom URL (the Xtream sources are then disabled); every start reconciles missing Xtream sources. Existing settings, playlists and channels are not rewritten (tested byte for byte; checked on a copy of a real DB)
  - Replace semantics: each ingest replaces a channel's rows from the feed's first programme on (a partial feed only inside the window it read), prunes after insert, and replaces the whole source when the time policy or URL changed. A moved or shifted programme can no longer leave a second copy behind
  - Ingest: one request per attempt, body streamed to `<app_data>/epg/<id>.download` and kept gzipped as `<id>.feed.gz` after a successful store; parse through a UTF-8 decode layer (BOM / declared encoding via `encoding_rs`, multi-member gzip); quick-xml 0.42; staging in an attached `ingest.db` with a 32-byte index per programme, normalisation (missing `stop` from the next start, overlap trim, nested kept, duplicate start, 24 h cutoff), swap in `BEGIN IMMEDIATE` chunks of 20k rows on a dedicated connection
  - Parsing: CDATA, comments inside text, lenient entities (`&nbsp;`, unknown names kept), first title/desc/category wins, programmes without `stop`, timestamps shorter than 14 digits, `24:00`, `Z`/`UTC`/`GMT`/`BST`, unreadable zones counted and logged
  - Time correction per source (`set_epg_time_policy`): `as_written` or `local_zone` plus a shift in 30-minute steps (-12 h to +14 h), applied at ingest and re-applied from the cached feed without a download
  - Multiple sources: winner per channel key is the lowest priority among enabled sources applying to the active profile whose stored horizon has not passed. Xtream credentials are percent-encoded in the guide URL. A profile switch emits `epg-refreshed` and runs the due check
  - Commands: `get_epg_now_next`, `get_epg_guide`, `get_epg_guide_keys`, `get_epg_status` (per-source shape), `add_epg_source`, `update_epg_source`, `remove_epg_source`, `refresh_epg`, `set_epg_time_policy`; events `epg-refreshed` and `epg-status`. Removed: `get_channel_epg`, `get_channels_epg`, `get_guide`, `get_guide_epg_ids`, `fetch_epg_data`, `force_refresh_epg`, and the `epg_url` handling in `write_setting`
  - Frontend: `epgIpc.ts`, `epgEvents.ts` (one listener per event), `stores/epg-store.ts`, `useNowNext` (one cache per guide key, batches of 100, boundary timer instead of the 5-minute refetch), `useEpgStatus`, `useNow` (one 30 s tick; cards re-render only when their line changes). `useEpgData`, the 60 s playback poll, the player-store EPG fields and `epgUrl.ts` are removed. One clock formatter with `hourCycle: 'h23'`. `normalizeEpgId` lower-cases with Unicode case mapping like the backend
  - Settings > EPG: sources for the active profile with status, enable, Update, Remove (manual), Add, time correction (stepper, Advanced local-time mode with the next clock change), next automatic update and Update all now. All actions are immediate; nothing EPG-related is in the Save snapshot
  - The Swedish name rule (`generate_epg_id_swedish`) is removed: channels store the provider's EPG id as sent, a blank id as NULL
  - Tests: `npm run test:tz` runs the frontend suite under `TZ=Pacific/Auckland`, also in CI
  - Measured (release, this 8 GB machine): the real 42k-programme feed ingests in ~0.31-0.35 s with ~10 MB peak over baseline and the write lock held at most ~70 ms; a synthetic 430k feed takes ~4.4-5.3 s with ~34 MB peak (the old pipeline needed ~207 MB extra for 430k). Reads: guide keys 5 days 0.3-0.5 ms (was 11.9), guide 763 ids / 3 h 9-11 ms (was 14), now/next 100 ids ~1 ms (was 1.3)
- **New donation addresses** - BTC, ETH and SOL moved to new addresses, and LTC and DOGE were added, in `AboutTab.tsx` and the README. Each address shows its network, with a warning that coins sent on another network do not arrive. The old addresses stay valid because released versions still show them
- **GitHub Sponsors first** - the Sponsors button comes first in About, ahead of Ko-fi and PayPal, and `.github/FUNDING.yml` now lists `github: mewset`, so the repository's Sponsor button includes it. The README has a support line under the header. Ko-fi links use the custom URL `ko-fi.com/mewset`

### Fixed

- **XMLTV offsets without a space were ignored** - the old parser read the offset only at bytes 15..20, so `20261020140000+0200` (no space) or `+02:00` fell back to UTC and the whole guide was off by the offset. Now handled in `epg_domain/time.rs`, which accepts `+HHMM` or `+HH:MM` after any amount of whitespace; a missing or unreadable offset still means UTC. A non-ASCII byte in the stamp used to panic on a string slice
- **Stale programmes next to moved ones** - the old store only upserted on `(channel_epg_id, start_time)`, so a programme whose start moved kept its old row until a day after it ended, and the guide drew both (398 overlapping pairs in one real DB)
- **Valid programmes dropped** - CDATA titles, programmes without `stop`, a single bad byte, `&nbsp;` or another unknown entity, and feeds in ISO-8859-1 or UTF-16 lost programmes or whole guides
- **A truncated feed counted as a full update** - it is now stored as `partial`, only inside the window it covered, and shown as such in Settings
- **Wide punctuation in times and counts** - Schibsted Grotesk's `tnum` feature widens `:`, `,` and `.` to a digit's width (1300 units instead of 543-623, checked with fontTools), so `tabular-nums` turned "20:00" into "20 : 00". Dropped from 8 places whose text has punctuation between digits (ProfileManager counts line, NowPlayingBar range, ChannelCard times, GuideView block range, hour ticks and now marker); kept on the `+N` chip and the time-correction stepper. Render tests fail if a tabular element holds punctuation between digits
- **EPG cleanup** - `normalizeEpgId` is gone: since channel matching the wire carries the backend's match key, and the frontend uses it verbatim (tests pin that it no longer re-normalises). `getErrorMessage` in `src/types/errors.ts` speaks English (its chain is not called by any component today)
- **Nested programmes drawn on top of each other in the TV guide** - a programme inside another (a film inside a movie-night block) got the same position, so one hid the other. `layoutLanes` in `guideLayout.ts` puts a row's programmes in two lanes, laid out once per guide answer; such rows draw two 26 px blocks inside the unchanged 64 px row, and a third overlap is left out and counted in a `+N` chip with an `aria-label` (rows with a chip keep a strip free for it). Selection is keyed by start and lane. The guide and Home take their date and window from the shared `useNow` tick instead of their own 5-minute and 60 s intervals; the guide refetches when Today's window moves, on a new day and on `epg-refreshed`. UI text says "programme" throughout. Measured in the perf harness with a nested fixture: opening the guide renders ~5 ms more (22-24 vs 27-29 ms), scrolling is equal or faster, frames stay at p95 16.7-16.8 ms

## [3.1.2] - 2026-10-18

### Performance

- **Profile switch shows the new profile at once** - `useProfileSwitch.switchTo` awaits only `set_active_profile_id`, then sets the active id and current playlist and starts `loadChannels` without awaiting it. A channel-load failure no longer reverts to the old profile: the user stays on the new one and `channelLoad` carries the error (`error` in the hook is only for a failed backend activation). Callers (`TopBar`, `ProfileManager`) never read `channels` after awaiting it
- **Boot mounts without the channel list** - `checkSetup` in `App.tsx` awaits playlists, active profile, `get_tmdb_status` (errors become null) and `loadParentalSettings` (swallows its own errors) in parallel, sets state, then calls `loadChannels` without awaiting it. `MainScreen` mounts at once and reads `channelLoad`. The pre-mount render is an empty `bg-bg` div (no spinner, no text). Parental settings are in before the first render, so Home shows no blocked title while they load. If `get_parental_settings` fails, the store keeps its defaults (parental controls off) and Home filters nothing. The `MainScreen` mount effect stays for the first-run Setup path
- **Home items carry their channel** - `HomeItem` gained `channel: Option<ChannelSummary>`. `get_home_rows` collects the item ids and reads them in the same `with_db` closure through the new `queries::get_channel_summaries_by_ids` (shares the columns and row mapping with `get_channel_summaries`; ids are chunked at 500 variables, an empty slice runs no query); `get_home_pick` does one more read for the pick's id. `attach_channels` and `attach_pick_channel` fill the field and drop items whose channel row is gone. Lets Home render without the full channel list
- **Home renders from its own channel data** - `MainScreen` no longer builds `channelById` from the store's channel list. `homeVisibleRows` and `homePickView` filter on `item.channel` with the unchanged `isAdultContent` + `shouldBlockChannel` rule, and `HomeView`/`GenreSlideshow` pass the `Channel` to `onOpen` (was the id), so a slide opens the detail view straight away. Home no longer waits for `get_channels`, and a blocked title is dropped before the list exists
- **Faster start: no full-table scans in `setup()`** - `init_schema` ran three one-time EPG migrations on every start: the 2.8.0 duplicate collapse and the two 3.0.0 `lower()` passes. Each read the whole `epg_programs` table and changed nothing once `idx_epg_programs_unique` existed. `update_channel_epg_ids` also re-selected every live channel with a NULL `epg_id`. All of it ran on the main thread before the window maps: ~20 MB of reads and ~100 ms with a warm page cache, and ~465 ms on a normal first start of the day when the DB pages are not cached (strace: ~4,900 page reads on the main thread)
  - `migrate_epg_programs` (`db/schema.rs`) runs the three statements once in one transaction and records `epg_programs_normalized`. The guard is written last, so a failure retries on the next start
  - EPG ids are generated where rows are written: `channel_domain::effective_epg_id` is bound in `create_channels_batch` and in the INSERT and UPDATE of `merge_channels`. A one-time `backfill_channel_epg_ids` (key `epg_ids_backfilled`) covers existing rows. The calls in `lib.rs` setup and in both EPG refresh paths (`commands/epg.rs`) are gone
  - Measured with the installed-style boot harness (real DB layout, 5 runs, before/after back to back): window shown 792 -> 351 ms with the DB not in the page cache and 503 -> 362 ms with it cached; `setup()` 465 -> 9 ms; Rust reads at boot 44 -> 28 MB. The first start after the upgrade pays the old cost once
- **Home reads only what it uses** - `get_home_rows` and `get_home_pick` each loaded all 26k channel rows with all 13 columns to use id, name and type of the vod/series rows. New `queries::get_library_channels` returns `LibraryChannel { id, name, content_type }` for vod and series only, and `build_home_rows`, `build_home_pick` and `library_titles` take it. `cache_key_for` delegates to the new `cache_key_for_parts`. Bench: rows 118 -> 78 ms, pick 113 -> 72 ms, the concurrent pair at boot 208 -> 143 ms
- **`get_channels` selects only the summary columns** - new `queries::get_channel_summaries` reads the eight `ChannelSummary` columns instead of all 13 (the stream URLs alone are ~2 MB for 26k rows). Bench: DB 58 -> 46 ms, Rust allocations 26 -> 12.5 MB, output byte-identical (5,297,182 B). Inside the real app's boot the command got slower (63 -> 92 ms with the DB not cached, 58 -> 68 ms cached) because the removed setup scans used to warm the channels pages; the net boot time still fell
- **Start section decided before the first paint** - `App.tsx` fetches playlists, the active profile and `get_tmdb_status` in parallel and switches to Home before `MainScreen` mounts (`tmdbStatus` now lives in the player store, `homeGateOpen` in `src/lib/tmdb.ts`). Boot no longer renders the Live grid first and no longer fetches `get_channel_groups('live')` for it. Home is painted 1,873 -> 1,245 ms after launch (DB not cached) and 1,556 -> 1,279 ms (cached); boot CPU 3.3 -> 2.7 s; RSS 566 -> 520 MB
- **TMDB scan progress throttled to one event per second** - `tmdb-background-progress` fired per job, up to 5 Hz for the whole library scan, and Home re-rendered on each. `ProgressThrottle` (`tmdb_domain`) on `TmdbSession` drops events inside one second; the final event (`!running` or `done == total`) always passes, and a new scan resets the throttle
- **`get_channels` can filter by content type** - new optional `content_types` parameter (`queries::get_channel_summaries` adds `content_type IN (...)` with bound parameters; order stays `sort_order, name`). Each type goes through `validate_content_type`, an empty list is `InvalidInput`, and without the parameter the rows, order and JSON are unchanged. `getChannels(playlistId?, contentTypes?)` in `src/lib/tauri.ts` passes it, with `LIVE_TYPES` and `LIBRARY_TYPES` constants for the live-first boot that follows
- **Store loads live channels before the library** - new `loadChannels(playlistId)` in the player store fetches `getChannels(id, LIVE_TYPES)` first and sets `liveChannels`, `channels` and `favoriteChannels`, then fetches `LIBRARY_TYPES` and merges: `channels` = `liveChannels` from state (so a favourite toggled in between survives, and the array keeps its identity) ++ vod ++ series. The order across types is now live, vod, series instead of the interleave by per-type `sort_order`, on every path: `setChannels` groups its input the same way (stable within each type) and derives `favoriteChannels` from the grouped list. New `channelLoad: { live, library }` (`'loading' | 'loaded' | 'error'`): a live failure marks both as error and skips the library fetch, a library failure marks only the library; both are logged and the action never rejects. `retryChannels()` refetches only the library after a library-only error (Live stays on screen; the fetch and merge are shared with `loadChannels` in `loadLibraryPart`), otherwise reloads the current playlist. `loadChannels` for a playlist that is not `currentPlaylist` returns without touching the store and logs a warning. A module-level token bumped by `loadChannels` and `setChannels` drops a superseded load's results and status, and so does a change of `currentPlaylist`. `setChannels` (refresh flows, Setup) marks both parts loaded. `pendingFavorites` holds favourite toggles made for titles that are not in `channels` yet (Home opens `DetailView` from `item.channel` before the library arrives; `DetailView` reads it and passes its current value to `toggleChannelFavorite`); the library merge applies them, and `setChannels` and `loadChannels` clear them
- **Parental settings load the blocked list once** - `loadParentalSettings` and the Settings loader take `blocked_channels` from `get_parental_settings` instead of a second `get_blocked_channels` call
- **Settings loads its 17 settings in parallel** - one `Promise.all` instead of 17 sequential `getSetting` round trips
- **Placeholders and Retry while channels load** - `sectionLoadStatus` (`lib/channelLoad.ts`) maps `channelLoad` to one status per section: Home is always loaded; the guide and an unfiltered Live need only the live part; Movies, Series, Favorites and any search need the library too. `MainScreen` renders `ChannelGridPlaceholder` (same grid classes, gaps and card heights as the real rows, pulse from `HomeView`'s skeleton) while loading and `ChannelLoadError` ("Try again" calls `retryChannels`) on error, instead of "Nothing in this section yet" or "No matches". `GuideView` takes `loadStatus` and `onRetry`: "Loading guide…" while loading, the error state on failure. A library failure leaves Live working

### Fixed

- **First-run profile reaches the store** - the normal (first-run) path of `Setup` set `currentPlaylist` and the channels but never `playlists` or `activeProfileId`, and `App.checkSetup` does not run again, so Settings > Profiles and the TopBar switcher showed nothing until a restart. It now sets `playlists` from `getPlaylists()` (falls back to `[playlist]` if that fails), sets `activeProfileId` and saves it with `set_active_profile_id`: the backend only fills `active_profile_id` at startup (`ensure_active_profile`), so on a fresh DB it was unset until the next start. `tmdbStatus` is left alone: `MainScreen` fetches it itself when the store holds `null`. Test: `Setup.firstRun.test.tsx`
- **Playlist refresh dialog starts one refresh** - under StrictMode (dev build) the `isOpen` effect ran twice and the second `refresh_playlist` failed with "database is locked". `RefreshModal` marks the run with a `useRef` and clears it, together with the old result and error, when the dialog closes, so the dialog that stays mounted (Settings) refreshes again on the next opening. In releases this also fixes a second Refresh in the same Settings visit: the dialog stayed mounted with the old result, showed the previous counts and ran no refresh (guard from bd5266c)
- **Frontend log records reach the log file** - `capabilities/default.json` granted no `log:` permission, so every `plugin:log|log` call from `src/lib/logger.ts` was denied and the log held no webview lines. Added `log:default`; frontend errors and warnings now appear in logs users attach. Records still pass the `mask_credentials` formatter in `lib.rs`, and all `logger.*` call sites were audited: none passes a `Playlist` or raw credentials. `formatArgs` in `logger.ts` now formats an `Error` argument as `name: message` (it used to serialize as `{}`). Test: `default_capability_allows_frontend_logging`
- **Settings cannot save after a failed load** - `loadSettings` in `Settings.tsx` swallowed errors and still cleared `isLoading`, so Save came up enabled with component-state defaults and `handleSave` wrote them over every real setting, including the TMDB API key. A `loadFailed` state is now set in the loader's catch and cleared on success; it disables Save, makes `handleSave` return early and shows a short alert in the footer. Save has no other trigger (no keyboard shortcut)
- **Xtream channels prefer the provider's EPG id** - `playlist/xtream.rs` let the Swedish name heuristic (`generate_epg_id_swedish`) override the provider's `epg_channel_id`. On the reporting provider, 68 of 162 channels named `... SE` lost their guide: the heuristic builds `Kanal 5.se` while the provider's own `xmltv.php` uses `kanal5.se`. The provider id now comes first and the heuristic is only a fallback (`channel_domain::effective_epg_id`), which gives guide data to 103 of those channels instead of 35. This reverses the 2.8.0 ordering (eb0bde1) that favoured external Swedish XMLTV feeds. Existing rows get the provider id on the next playlist refresh
- **Live TV cards refetch their guide when a channel's EPG id changes** - `useEpgData.ts` cached misses (`emptyAtRef`, 5 min) and entries (`channelEpgData`) by channel id only. After a playlist refresh changed an id (e.g. the Xtream fix above: `Kanal 5.se` -> `kanal5.se`), the card kept showing no guide for up to five minutes while the TV Guide already had it. Both caches now remember which `epg_id` they were filled for, and a different id refetches at once. Found in the smoke test of this branch
- **New channels get their EPG id on import** - generated ids were only assigned by the per-boot pass, so channels added by an import or refresh showed no guide until the next restart
- **Corrupt blocked lists leave a trace** - `get_parental_settings` turned unparsable `parental_blocked_channels` / `parental_blocked_categories` JSON into an empty list silently. It still returns an empty list but now logs a `warn!` with the key and the parse position (never the value)
- **TMDB scan progress is emitted in decision order** - `emit_progress` asked the throttle (`progress_may_emit`) and emitted after releasing its lock, so two threads could emit a non-final event after the final one. New `TmdbSession::emit_progress_if_due(progress, emit)` takes the decision and runs the emit under one lock (`AppHandle::emit` is synchronous and never re-enters the throttle); `progress_may_emit` is gone. Tested without Tauri with a closure that records the order
- **Old programme no longer stays on a card whose new EPG id has no data** - when a channel's EPG id changed and the fetch for the new id missed, `useEpgData` kept the entry fetched for the old id, so the card went on showing the old programme. The hook now drops it through the new `removeChannelEpgs` store action when a channel misses while `fetchedEpgIdRef` says its stored entry was fetched for a different id
- **Log masking covers `api_key=`** - `mask_credentials` masked `username=` and `password=` pairs only. TMDB sends its key as an `api_key` query parameter, so the key-value pattern now masks that too (`api_key=****`, the rest of the line intact). Nothing logged it, this is hardening now that frontend log records reach the file

### Removed

- **`get_favorites` command** - registered and wrapped in `src/lib/tauri.ts` but never called. `toggle_favorite` and favourites in the channel list are unchanged

## [3.1.1] - 2026-10-13

### Fixed

- **Windows ships mpv 0.41.0 instead of a nightly build** - `release.yml` bundled shinchiro's latest daily build of mpv master. Since mpv commit `13a4bfbc1` (`demux_lavf: read HLS and DASH manifests through the stream`, 2026-09-11) mpv reads the HLS playlist itself and hands it to libavformat, which then resolves segment URLs against the URL from before the provider's `302` to its streaming server. The first segments went to the panel host and got 404, and the picture waited about 9 s for the next playlist reload, which libavformat opens itself and so follows the redirect. A channel took 8-12 s to show a picture on Windows
  - Measured on Windows against the provider: the 3.1.0 nightly took 10-13 s, the same build with `--curl-enabled=no` 10 s (the libcurl backend is not the cause), the official 0.41.0 build about 1.2 s
  - Reproduced locally with a redirecting HLS server and narrowed to the 27 commits between nightlies `69e63f425` (good) and `e76a35ec9` (bad); `13a4bfbc1` is the only one touching HLS, and FFmpeg master on its own (`ffprobe`) resolves the URLs correctly. Building master with `13a4bfbc1` reverted fixes it. Reported upstream as [mpv-player/mpv#18608](https://github.com/mpv-player/mpv/issues/18608)
  - The step downloads `mpv-v0.41.0-x86_64-w64-mingw32.zip` from the mpv release page, checks it against a pinned SHA256 and unpacks the nested zip into `resources/mpv/`. Version and checksum sit next to each other in the step's `env`
  - shinchiro keeps only its last 30 or so builds, so a pin there would have broken within weeks; the official release URL stays
  - The build no longer asks the GitHub API for the latest release, which removes the rate-limit failure path

## [3.1.0] - 2026-10-11

### Fixed

- **Provider credentials no longer written to the log file** - `epg/xmltv.rs` logged `Fetching EPG from: <url>` at info level with the Xtream `xmltv.php` URL unmasked, so every EPG fetch wrote the account's username and password in plain text to `better-ip-tv.log`
  - `fetch_and_parse_epg` now logs the URL through `utils::mask_credentials`
  - `From<reqwest::Error>` and the reqwest branch of `From<anyhow::Error>` in `error.rs` mask the message: reqwest embeds the full request URL (`error sending request for url (...)`), and `AppError::Http` both reaches the log and is shown in the UI
  - `mask_credentials` also masks userinfo (`scheme://user:pass@host`), which a pasted M3U URL can carry
  - The `tauri_plugin_log` formatter in `lib.rs` runs every record through `mask_credentials` before any target (file, stdout, webview), so frontend `logger` calls and future log lines are covered too. It keeps the plugin's default line layout
  - `Settings.tsx` no longer passes the EPG URL to `logger.info` on save; the backend logs it masked
  - Follow-ups from the code review of the fix: the `username=`/`password=` pattern no longer requires a leading `?`/`&` and stops at whitespace, `,`, `;`, `)`, `]`, `}` and quotes, so free-form log lines keep the text after the URL (user agent, attempt counter, reqwest's closing parenthesis) and `key=value` pairs outside a query string are masked too; JSON fields (`"xtream_password":"…"`, as the frontend logger serialises objects) are masked; the Xtream path pattern is anchored to the URL authority so filesystem paths with a `movie`/`series` folder are left intact; username-only userinfo (`http://user@host/`) is masked; `mask_credentials` only allocates when something matched, since it now runs on every record
  - `import_xtream_playlist` in `commands/playlist.rs` and `Setup.tsx` no longer log the Xtream username at info level, and `Setup.tsx` logs the imported playlist's id instead of the whole `Playlist` (which carries the password) at debug level
  - `test_from_reqwest_error_masks_credentials` dials an ephemeral port it has just released instead of port 9, so it cannot hang on a host with a `discard` service
  - The log builder's `timezone_strategy` call is gone: `.format()` replaced the formatter it installed, and the closure already prints local time
- **EPG parsing off the async runtime, with half the memory** - the XMLTV parse and gzip decompression in `epg/xmltv.rs` ran on a tokio worker: 0.1-0.2 s for a 40k-programme feed in a release build and 1.3-2.4 s for a 430k one, stalling every task queued on that worker
  - `fetch_and_parse_epg` is split into `download_epg` (async), `parse_epg_bytes` (pure, sync) and `parse_epg_off_runtime` (`spawn_blocking`)
  - gzip is decoded while it is parsed (`parse_xmltv` takes any `BufRead`) instead of into one `String` first: extra peak memory 45 -> 21 MB for 40k programmes, 431 -> 207 MB for 430k, parse about 20 % faster
  - When the XML breaks off, `finish_parse` drains the rest of the gzip stream so its length and CRC check still runs. Without that, a damaged download parsed into half a guide; with it a damaged download fails as before, and malformed XML in an intact file keeps the programmes read before the fault, as before
  - Text is decoded per field, so a programme whose title is not valid UTF-8 is skipped; before, one Latin-1 byte rejected the whole feed (`Invalid UTF-8 in EPG file`)
  - gzip is detected by its magic bytes only; the `.gz` URL suffix check is gone
  - `parsing_leaves_the_runtime_free_for_other_tasks` runs a ticker beside the parse on a current-thread runtime and fails if the parse blocks the runtime again
- **Large downloads get time, stalled ones are caught, and errors say why** - the shared client's 30 s total timeout also covered reading the body, so a large EPG or playlist on a slow line failed at 30 s while still downloading
  - `http.rs`: the client gets a 30 s `read_timeout` (`STALL_TIMEOUT`, no data at all, headers included) next to its 30 s total (`REQUEST_TIMEOUT`); the EPG download, M3U download and Xtream API calls set `BULK_DOWNLOAD_TIMEOUT` (10 min) per request. No request can time out earlier than before
  - `http::download_error` builds the message from the error kind (`The EPG server stopped sending data`, `took longer than 10 minutes`, `Could not connect to …`), never from reqwest's text, which carries the credentialed URL; the reqwest error stays in the chain for `{:#}` in the log
  - `http::ensure_success`: the EPG and M3U downloads check the status, so a 403 page is no longer parsed. For the EPG that page became a successful refresh with 0 programmes that set `epg_last_fetched` and postponed the next attempt; for M3U it read as "the provider returned no channels"
  - A feed that parses to no programmes is an error (`EMPTY_GUIDE_MESSAGE`) and leaves `epg_last_fetched` alone, matching the existing empty-refresh guard for playlists
  - `xtream.rs`: reqwest reports a body read that timed out as a decode error (`is_decode()`), and `fetch_json_with_retry` treated every decode error as permanent, so a stalled `get_live_streams`/`get_vod_streams`/`get_series` ended the import on the first attempt. `fetch_json_once` now reads the body and decodes it separately: read failures are transient, a body that does not decode is permanent. Decoding moves to `spawn_blocking`
  - Tests run against `http::test_server`, a scripted local server (slow body, stall, status, refused connection) on a clock scaled 1:60
- **Channel cards further down long lists get their programme guide** - `useEpgData` was given the whole filtered list and fetched it 100 channels at a time in list order, moving on only when the cache changed. Channels without guide data were never cached, so they stayed first in line, and once 100 of them had piled up the walk stopped for good. On a real 15,310-channel list it stopped after 7 calls: 64 of the 1,035 channels with guide data got it, the first one left out sat at list position 190, and every card with guide data checked further down showed "No guide data" (70 of 70 in a headless-browser run)
  - `MainScreen` passes the cards in view (virtual rows plus overscan) instead of `filteredChannels`; the TMDB lookup reuses the same visible set
  - A channel the guide had nothing for waits `EMPTY_RETRY` (5 min) before it is asked again, and `epg-refreshed` forgets those misses. A stale cached entry is refetched for every card in view, not only for the playing channel
  - A batch that had to leave channels out (`MAX_CHANNELS`) bumps a pass counter, so the next batch runs even when the first stored nothing
  - `setChannelEpgs` stores a batch with one Map copy and one store update; `setChannelEpg` copied the whole Map once per channel (100 copies of a 15,000-entry Map is 128 ms)
- **Xtream refresh says what the provider sent instead of JSON** - a refresh failed with "The provider sent live streams that could not be read": all four `player_api.php` calls answered 200 within one second with a body that was not JSON, and the log only had serde's "expected value at line 1 column 1"
  - `fetch_json_once` logs the body's size and first 120 characters on one line, credentials masked before the cut (`describe_body`)
  - `UnreadableBody` picks the message: an empty answer or a web page/text ("The account may be in use on another device or briefly blocked; try again in a few minutes"), a rejected login when the panel sends the account envelope with `user_info.auth` 0, and the old message for JSON of another shape
  - Still permanent, not retried: a refusing provider answers the same way again, and extra requests count against its rate limit
- **Xtream answers sent gzip-compressed are read** - a playlist refresh failed because the provider answered every `player_api.php` call with gzip (the new body logging showed `1f 8b ...`); reqwest was built without its `gzip` feature, so the compressed bytes reached the JSON decoder
  - reqwest gets the `gzip` feature: answers marked `Content-Encoding: gzip` are decompressed for every request
  - `fetch_json_once` and `fetch_user_info` also unpack a body that starts with the gzip magic bytes but is not marked (`gunzip_if_gzipped`), as `epg/xmltv.rs` already does; a damaged compressed body reports "sent a damaged compressed answer"

### Performance

- **Large lists: no render with stale derived state, less work per TMDB card** - measured in headless Chromium against the frontend with mocked IPC serving a 26,049-channel playlist, React profiling build
  - `useChannelFilter` filters in a `useMemo` instead of a `useEffect` that wrote to the store. The render that switched section held the previous section's list: Live TV -> Movies committed 90 `PosterCard`s for live channels, Movies -> Live TV 112 `ChannelCard`s for movies. `filteredChannels`/`setFilteredChannels` had no other reader and are removed from the store
  - `useResponsiveGrid` keeps only the viewport size in state and derives the config with `useMemo`. Updating it in an effect laid out one render with the other kind's column count, so every visible card moved to another row parent and mounted twice
  - The scroll reset on a new list (section, category, search) sets the virtualiser's `scrollOffset` to 0 during render and resets the DOM in a `useLayoutEffect`. The `useEffect` reset let the first render pick rows at the previous list's depth
  - Together: Live TV -> Movies 202 -> 64 card mounts, 77 -> 20 ms React time, long tasks 137 + 72 ms -> none; Movies -> Live TV 262 -> 60 mounts, 31 -> 7 ms
  - The Recently added hero ranks its ten candidates in a memo over the list and only re-checks them when `tmdbCards` changes. Before, every card (up to five a second from the background scan) filtered and sorted the whole section, about 9 ms for 7,677 movies: a 40-batch card stream went from 364 to 22 ms React time
  - `isAdultContent` tests one combined pattern on the name and the group instead of nine on their concatenation: 16 -> 4 ms over 26,049 channels, same 618 matches. `parentalControls` gets its first tests
  - `ColorBars` is one element with a hard-stop gradient instead of a wrapper and seven bars. 63 % of the live channels in the test playlist have no logo: 1,464 -> 1,044 DOM nodes in a 1080p Live TV grid and about 30 % less layout time while scrolling. A pixel comparison differs only in the anti-aliasing of two band edges

Measured on the 26,049-channel playlist (15,310 live), headless Chromium, React profiling build, `main` at 86dddd4 against this work:

| Scenario                                      | Before                                               | After                          |
| --------------------------------------------- | ---------------------------------------------------- | ------------------------------ |
| Cards with guide data showing "No guide data" | 70 of 70                                             | 0 of 70                        |
| Live TV -> Movies                             | 202 card mounts, 77 ms React, long tasks 137 + 72 ms | 64 mounts, 20 ms, no long task |
| Movies -> Live TV                             | 262 card mounts, 31 ms React                         | 60 mounts, 7 ms                |
| TMDB card stream (40 batches)                 | 364 ms React                                         | 22 ms                          |

- **Channel list without stream URLs; playback by id** - `get_channels` serialized every `Channel` column: 9.66 MB of JSON for 26,049 channels on each start and profile switch. The stream URL was a quarter of it and, for Xtream, carries the account's username and password
  - `get_channels` and `get_favorites` return `ChannelSummary` (`db/models.rs`): id, name, logo, group_name, epg_id, content_type, is_favorite, created_at, `None` fields skipped. `tvg_name`, `category_order`, `playlist_id` and `sort_order` had no reader in the frontend. 9.66 -> 5.30 MB (-45 %), `JSON.parse` 32 -> 22 ms (V8). The TS `Channel` type follows; `ChannelInput` is gone
  - `play_channel` takes `channel_id` and reads the row, so the webview cannot hand MPV a URL of its own. `get_xtream_series_id` replaces the frontend's `parseXtreamSeriesId`; `series_domain::parse_xtream_series_id` gives `None` for a last segment that is not a number, where `parseInt` accepted a numeric prefix
  - A single Xtream episode plays through `play_episode_with_season` instead of a virtual channel whose URL the frontend built from the credentials. Space no longer tries to resume a virtual episode channel (id -1), which has no row to play

- **TV Guide lists every channel with guide data, virtualized** - the guide showed the first 100 channels with an `epg_id` (`GUIDE_CHANNEL_CAP`, `MAX_GUIDE_CHANNELS`). On a 15,310-channel list with 13,718 ids, 1,069 channels have programmes in the guide's five days
  - `get_guide_epg_ids` (`epg/xmltv.rs`) returns the ids with a programme from today 00:00 to five days later (`validate_guide_ids_window`, at most 168 h). `guideChannels(channels, ids)` keeps those channels in list order, matched with `normalizeEpgId`; a failed lookup falls back to every channel with an id
  - `get_guide` takes up to `GUIDE_MAX_IDS` (5,000) ids. `useGuide` sends all row ids per window, split into requests of that size, after each lookup answer, on a day change and every 5 minutes; the lookup runs again on `epg-refreshed` and on a new calendar day. The programmes in state carry the request they answer, so rows no longer flash "No guide data" between a new set of ids and its request
  - `GuideView` virtualizes the rows (fixed 64 px, overscan 8) with `aria-rowcount`/`aria-rowindex`; a new list starts at the top, a day change keeps the place, the detail panel stays when its row scrolls away, and "Loading guide…" shows until the lookup answers. Clicking the day already shown no longer closes the selected programme
  - Measured with the perf harness (headless Chromium, real export): opening the guide renders 21 rows instead of 100 (1,069 in the guide), layout 38 -> 17 ms, longest task 69 -> 57 ms; scrolling 60 wheel steps through it has no long task and no frame over 16.8 ms, with 32 rows in the DOM

## [3.0.0] - 2026-09-27

### Added

- **The playlist User-Agent is sent to MPV as well** - `build_playback_options` in `commands/playback.rs` now reads `playlist_user_agent_mode` and `playlist_user_agent_custom`, resolves them with the same `http::resolve_playlist_user_agent` the playlist and EPG downloads use, and `MpvPlaybackOptions` gains `user_agent`, which `apply_args` in `playback/mpv.rs` passes as `--user-agent=`. Until now the setting only covered playlist and EPG requests while MPV announced itself with its own default, so providers that allow-list players by User-Agent saw two different clients from one line; the settings helper text said as much and now says otherwise. Covered by two `apply_args` tests
- **Guide blocks carry a native tooltip** - hovering a programme in the TV Guide shows its full name and time (`title` attribute on the block button in `GuideView.tsx`); short blocks truncate long names, children's programmes especially
- **Home page** - a new first section in the rail with a time-of-day greeting and six daily genre slideshows (movies and series separately) built only from titles in the user's own playlist that TMDB rates above 4.0 with more than 50 votes and released in the last 20 years. The day's genres and titles come from a date-seeded planner (`plan_home` in `src-tauri/src/tmdb_domain/mod.rs`), the rows from one cache query joined to the profile's channels (`get_home_rows` in `src-tauri/src/commands/tmdb.rs`); no TMDB requests are made. The page exists only while the background library scan runs with the user's own key, since that is the only way the whole library is rated. `tmdb_metadata` gains `vote_count`; rows searched before this column count as stale for the background scan only, so shared-key users see no extra searches. Frontend: `HomeView.tsx`, `GenreSlideshow.tsx`, `useHomeRows.ts`, `src/lib/greeting.ts`, `Section` gains `'home'`, `Rail` takes `homeAvailable`, `useKeyboardShortcuts` gains `onSearchUnavailable` so `/` on Home goes to Live TV. Under the greeting sits a one-line explanation and an "Our pick of the day" hero (`MoviesHero` gains `eyebrow` and `note` props): TMDB's daily trending lists for movies and series are fetched once per local day with the user's own key (`TmdbClient::trending`, ids cached in the settings keys `home_trending_date`/`home_trending_ids`), interleaved and intersected with the library (`pick_of_the_day` in `tmdb_domain`); when nothing trending is in the library the best-rated title wins (`get_home_pick` in `commands/tmdb.rs`, `useHomeRows` returns `pick`)
- **Hero is TMDB-verified and never adult-labelled** - the "Recently added" banner picks the newest title among the ten newest that pass `isAdultContent` (now applied regardless of parental settings) and have a TMDB match; TMDB searches run with `include_adult=false`, so anything the name heuristic misses never gets a card and never becomes the hero. The ten newest movies and series are requested as soon as channels load so the banner is warm before its section opens (`newestTitles` in `src/lib/newestTitle.ts`, `MainScreen.tsx`)
- **"Recently added" hero on the Series section** - the same `MoviesHero` row now shows the newest series too; its button reads "Open" and opens the detail view through `handleOpenTitle` instead of playing (`MoviesHero.tsx` gains `onOpen`, `MainScreen.tsx` allows the hero for `series`)
- **"Add profile" in the top-bar profile menu** - the switcher's last row opens the same `Setup` form Settings > Profiles uses, in an overlay rendered outside the glass header; the created profile joins the list and becomes active through `useProfileSwitch` (`TopBar.tsx`)
- **3.0 UI: a dark-first redesign, live-programme progress and a TV Guide view** - the token layer started in an earlier release is now complete across `Setup`, `ProfileManager`, `Settings` and its tabs, every modal and `SeriesView`, so no component styles itself outside the palette, apart from the three donation buttons in `AboutTab` which keep their brand colours on purpose
  - The palette is dark by default with an amber accent, chosen with measured contrast rather than picked by eye: `--color-text` on `--color-bg` reads 16.97:1 in dark mode; the raw amber measures 1.85:1 on white and is unusable as text there, so light mode's `--color-accent-text` is a burnt amber (`138 90 0`) at 5.67:1 on gray-50 instead, while dark mode's background is dark enough for the raw amber to serve as `--color-accent-text` too (10.31:1 on `--color-bg`). `--color-on-accent` (dark text on the amber fill) measures 9.98:1
  - Familjen Grotesk and Schibsted Grotesk ship via `@fontsource/familjen-grotesk` and `@fontsource/schibsted-grotesk`, imported by weight in `src/main.tsx`, so no runtime font fetch is added
  - `ChannelEpg` gains `current_start`, `current_end` and `next_start` alongside the existing programme titles (`src-tauri/src/epg/xmltv.rs`), and the live channel card (`ChannelCard.tsx`) uses them to draw a progress line under the current programme
  - A `ColorBars` placeholder (`src/components/ColorBars.tsx`) fills in for channels and titles with no artwork
  - Movie and series posters render uncropped at their native 2:3 ratio (`PosterCard.tsx`), and the grid's virtualised rows measure themselves so a poster row and a live-channel row of different heights never overlap (`useResponsiveGrid.ts`, `MainScreen.tsx`)
  - The store's content-type filter changes from `'all' | 'live' | 'vod' | 'series' | 'favorites'` to a `Section` type (`'live' | 'vod' | 'series' | 'favorites' | 'guide'`), dropping the catch-all `'all'` variant; search now spans every content type instead of only the active one (`useChannelFilter.ts`)
  - `SearchBar.tsx` and `ContentTypeTabs.tsx` are removed. Navigation moves to an icon rail (`Rail.tsx`) plus a glass top bar (`TopBar.tsx`) carrying the profile switcher, now extracted into a `useProfileSwitch` hook
  - A floating now-playing dock replaces the fixed bar, showing programme progress (`NowPlayingBar.tsx`)
  - Settings opens as a view under the top bar instead of a modal overlay, with a vertical section list; it owns Escape via a capture-phase listener with `preventDefault`, closing itself without stopping playback, and its modals carry `role="dialog"` and `aria-modal`
  - Profile cards show a channel count from the new `get_playlist_channel_counts` command (`src-tauri/src/db/queries.rs`, `src-tauri/src/commands/playlist.rs`), plus a relative refresh age and expiry emphasis
  - The first-launch `Setup` screen is redesigned with live MPV detection status and an install link
  - The Movies section gains a "Recently added" hero row (`MoviesHero.tsx`, `src/lib/newestTitle.ts`)
  - A new `get_guide` command (`src-tauri/src/commands/epg.rs`, `src-tauri/src/epg/xmltv.rs`) returns programmes for a set of channels across a time window, validated by `epg_domain::validate_guide_window` (rejects an inverted or zero-width window before it reaches SQL). `GuideView.tsx` renders it, opened with the `G` key and closed through the same Escape ownership order as Settings. Its rows are every live channel (`useChannelFilter.ts`), narrowed by the category chips and by a Favorites chip ahead of them that lasts while the guide stays open
- **TMDB metadata for movies and series** - `src-tauri/src/tmdb_domain/` (title normalisation, match selection, key decision), `src-tauri/src/tmdb/` (client with a four-permit semaphore and one 429 retry, key resolution, background enrichment worker), two cache tables `tmdb_metadata` and `tmdb_episodes` keyed by normalised title rather than channel id, and eight commands (`get_tmdb_cards`, `get_tmdb_details`, `get_tmdb_season`, `search_tmdb`, `set_tmdb_match`, `check_tmdb_key`, `get_tmdb_status`, `delete_tmdb_cache`)
  - The key comes from the user's `tmdb_api_key` setting, else the shared key fetched from `better-iptv.vercel.app/api/tmdb-key` and cached for 24 h; both v3 keys and v4 read tokens are accepted
  - `PosterCard` and `MoviesHero` take a `tmdb` prop from the new `tmdbCards` store map, filled by `useTmdbCards` from the visible virtual rows and the `tmdb-card` event
  - `DetailView.tsx` replaces `SeriesView.tsx` for both movies and series (backdrop, poster, cast, trailer via the opener plugin, seasons and episode rows with TMDB filling gaps), with trailers preferring English regardless of the metadata language (`include_video_language=en,<lang>,null`, an English official trailer first); `TmdbMatchModal.tsx` stores manual matches as `manual = 1`
  - Settings gains a Metadata section (Ctrl+4; Parental, Profiles and About move to Ctrl+5-7) and both it and About carry the TMDB attribution
  - Fixtures under `src-tauri/tests/fixtures/tmdb/` are real API responses; live tests are `#[ignore]` and need `TMDB_API_KEY`
- **Opt-in background enrichment of the whole TMDB library** - the `tmdb_background_enrich` setting (`"0"`/`"1"`, default off) lets `tmdb::enrich::schedule_library_scan` queue every movie and series of the active profile without a fresh cache row on a second, low-priority queue in `TmdbSession`; the worker's `select!` is biased to the foreground queue and starts a background job at most once per 200 ms (five per second), so visible rows are never slowed. The backend refuses to set the flag without `tmdb_api_key`, clears it in the same write when the key is emptied, and re-checks the key on every scan, so the shared key never carries the load. The scan runs 30 s after start, after an import, a refresh or a profile switch, and when the flag is turned on; each finished title emits `tmdb-background-progress` `{ done, total, running }` and `get_tmdb_status` carries `background_enrich` and `background_progress`

### Credits

- **@orcdev** reviewed the app's UI in a live stream on 2026-09-23; that review prompted this redesign

### Changed

- **New logo: a play triangle cut into five channel stripes on the amber plate** - the blue B-and-arrow logo is replaced by a single-colour vector mark chosen from seven candidates. `src/assets/logo/logo.svg` (mark on the rounded `#F2B441` plate, dark ink) and `mark.svg` (amber mark on transparent) are the sources; `logo-{64,128,256,512,1024}.{png,webp}` are rendered from `logo.svg` with `rsvg-convert` and `cwebp -lossless`, `mark-{256,512,1024}.png` from `mark.svg`, and every file in `src-tauri/icons/` (including `icon.icns` and `icon.ico`) from `logo-1024.png` via `tauri icon`, mobile folders dropped. The rail, Setup, About, the loading screen and the favicon pick the new files up through their existing imports; no component changed
- **Dependency updates closing 17 of 18 Dependabot advisories** - Dependabot alerts were enabled on the repository, deliberately without `dependabot.yml` and with security updates left off, so it flags and never opens a pull request. The first scan reported 18 advisories against the Rust tree, none of which `npm audit` can see
  - `openssl` 0.10.75 -> 0.10.81, `rustls-webpki` 0.103.9 -> 0.103.15, `serde_with` 3.17.0 -> 3.22.0 and `tauri` 2.10.3 -> 2.11.6. All inside semver, so `Cargo.toml` is untouched and only `Cargo.lock` moves
  - `rand` needed four copies resolved. 0.8.5, 0.9.2 and 0.10.0 moved to 0.8.8, 0.9.5 and 0.10.3. The fourth, 0.7.3, had no fix in its own line and sat inside an advisory range starting at 0.7.0; it left as a side effect of the Tauri bump, which drops `kuchikiki` for a newer html5ever stack and takes the `selectors` -> `phf_codegen` -> `phf_generator` chain with it
  - That chain was a build dependency reached only by `tauri-build` during code generation, never linked into the binary. Dependabot labels every cargo dependency `runtime` because `Cargo.lock` does not record the distinction the way npm's lockfile does, so the Rust list reads more severe than what ships warrants
  - The eight `openssl` advisories are all low-level APIs - `Deriver::derive`, AES key wrap, `MdCtxRef::digest_final`, the PSK and cookie trampolines - reached by neither this code nor the TLS paths `reqwest` uses. They are fixed because the fix costs a lockfile line, not because they were reachable
  - The `tauri` advisory is the one touching this project's own boundary: origin confusion letting a remote page invoke local-only commands. The configured CSP sets `script-src 'self'`, so no remote script runs in the webview, and `img-src` permits remote channel logos, which cannot reach IPC
  - `glib` stays at 0.18.5 and keeps its advisory open. The fix is 0.20.0, a major bump owned by Tauri's GTK stack rather than by this project, and the finding is unsoundness in the `Iterator` impls for `VariantStrIter` rather than a reachable hole. It waits for Tauri to move
  - `@tauri-apps/api`, `@tauri-apps/plugin-log`, `@tauri-apps/plugin-opener` and `@tauri-apps/cli` move with the crates. The Tauri CLI refuses to build when an npm package and its Rust crate differ on major or minor, so bumping the crate is not optional on the JavaScript side. It is one change, not two, and `npm run ci:test` only catches it with `--with-build`, since the app build is behind that flag locally while CI always runs it
  - The other 31 advisories are npm and every one is scoped `development` - vite, postcss, js-yaml, vitest, rollup. `npm audit --omit=dev` reports zero; none of that code is bundled into the app

- **npm dependencies updated within semver, clearing the remaining 31 advisories** - every one was scoped `development`, so none of it was ever bundled into the app, which is why `npm audit --omit=dev` read zero while `npm audit` read nineteen
  - `npm update` alone was enough; `package.json` is untouched because the declared caret ranges already permitted these versions, and only `package-lock.json` moves. vite 7.2.2 -> 7.3.6, vitest 4.0.16 -> 4.1.11, postcss 8.5.6 -> 8.5.28, prettier 3.7.3 -> 3.9.8 and the rest of the tree with them
  - The vite advisories were the ones worth closing despite being dev-only: a path traversal and two `server.fs.deny` bypasses in the dev server, which is a real surface while `npm run tauri dev` is running on a developer's machine, even though it never ships
  - prettier crossing two minors without reformatting a single file was checked before the build rather than assumed, since a formatting change would have meant a reformat commit and a `.git-blame-ignore-revs` entry
  - Majors are deliberately left: Vite 8, Vitest 5, Tailwind 4, TypeScript 7, ESLint 10 and `@vitejs/plugin-react` 6 each carry breaking changes and belong in their own change, not in a security sweep

- **`libdbus-1-dev` added to the Ubuntu package list in the test and release workflows** - Tauri 2.11 routes through `tao` 0.35, which pulls in `dbus` and `libdbus-sys`. That crate's build script resolves `dbus-1` through pkg-config, and neither workflow installed the headers. It builds locally because the development machine has them, which is exactly the kind of gap that only ever appears on a runner

### Fixed

- **Movies and series in a live-shaped grid say what they are** - a movie or series shown in search results or Favorites rendered the live card's "No guide data" line; `ChannelCard.tsx` now takes a `tmdb` prop and shows `Movie · 2011 · ★ 5.8` (or `Movie · Group` without a match) and the TMDB poster, and `MainScreen.tsx` requests cards for movie and series rows in live grids too. The "Recently added" banner shows the TMDB title instead of the provider's file-style name (`MoviesHero.tsx`)
- **Provider credentials no longer shown in Settings > EPG** - the `epg_url` setting stores an Xtream provider's guide address with the account's username and password in the query string, and the EPG tab printed it verbatim in the URL field. The field now shows it masked and read-only (`src/lib/epgUrl.ts`, `EpgTab.tsx`), with "Use a different URL" to switch to a custom address; an empty field still falls back to the provider's guide on save
- Switching section, choosing a category chip, or starting/clearing a search now scrolls the grid back to the top instead of keeping the previous list's scroll offset (`MainScreen.tsx`); returning from the detail view keeps its place
- **EPG channel ids match regardless of case** - channels whose ids the Swedish name heuristic in `playlist/xtream.rs` writes as `SVT1.se`, `SVT2.se` or `TV4.se` showed no guide data against a feed that writes `svt1.se`, which is what an Xtream provider's `xmltv.php` does, because `epg_programs` lookups compared `channel_epg_id` exactly. Measured on one Xtream profile: 703 channel ids matched exactly, 744 without regard to case, and the 41 missing were largely the Swedish channels
  - `epg_domain::normalize_epg_id` trims and ASCII lower-cases an id; ASCII-only so it agrees with SQLite's `lower()`
  - `store_epg_programs` stores the normalised id, and `get_current_program`, `get_next_program`, `get_programs_for_channels` and `get_guide` look it up normalised while keying their results by the id the caller asked with, so the frontend is unchanged and `idx_channel_time` still serves every lookup
  - `init_schema` lower-cases rows stored before this, after `idx_epg_programs_unique` exists: `UPDATE OR IGNORE` keeps one row where both spellings share a slot and a `DELETE` drops the rest. A test covers a pre-2.8.0 database without the unique index

- **Off-air channels show their next programme** - a channel between broadcasts, such as SVT2 before its midday start, has no current programme, and `useEpgData` dropped the whole entry, so the card said "No guide data" although `get_channels_epg` had returned the next programme
  - `EpgEntry.current` is optional; entries with only a `next` are stored, and `ChannelCard` and `NowPlayingBar` show "Off air" followed by the next programme and its start time
  - `epgTime.isEpgEntryStale` replaces the hook-local `hasEnded`: an entry is stale when its current programme has ended or, for an off-air entry, when its next programme has begun. It gates both the playing channel's refetch and the dock's fallback to the playback strings

- **Playback failures are shown instead of swallowed, and Play presses are debounced** - MPV opens the stream after the app has already reported success, so when a provider answered HTTP 503 the only trace was MPV exiting and the dock vanishing, which the poll could not tell apart from the user closing the window. Four presses in one second also spawned MPV four times, each opening a provider connection
  - `playback_status` replaces `is_playing` and returns `{ playing, failed }`. `MpvPlayer::status` records the exit code when it sees the process gone; `exit_code_is_failure` treats mpv's 1, 2 and 3 (init error, file could not be played, some playlist entries failed) as failures and a normal quit (0) or `stop()`'s signal (no code) as not. A failure is reported once
  - `useChannelPlayback` shows a toast from the new store `toast` slot when the poll reports `failed`, and when a start rejects outright. `Toast` is a glass notice above the dock position, `role="status"`, dismissable, gone after six seconds
  - `lib/playGuard` gates `play`, `playEpisode` and `playLocalEpisodes`: no start while one is in flight or within 2 s of the previous one. Stop is never gated

- **No white flash at startup** - the window and webview painted white until the stylesheet loaded. `tauri.conf.json` sets the window's `backgroundColor` to `#0F1013` (the dark `--color-bg`), and `index.html` paints the same colour in an inline `<style>` before any CSS arrives. Light-theme users see a brief dark frame instead, since the CSP (`script-src 'self'`) rules out an inline script that could read the cached theme first

## [2.9.0] - 2026-09-11

### Added

- **Each Xtream profile card shows when its subscription runs out** - the panel reports an expiry date for every account and nothing in the app ever read it, so the first sign of a lapsed subscription was channels that stopped playing
  - `player_api.php` called with no `action` answers with the account envelope rather than a stream list. `xtream::fetch_user_info` reads `user_info.exp_date` from it, and `XtreamUserInfo` decodes that field through `de_lenient_opt_string`, since a panel running `JSON_NUMERIC_CHECK` sends the timestamp as a JSON number and a strict `Option<String>` rejects the whole response. A test asserts both shapes land on the same value
  - Unlike the import calls, this one is a single attempt with no retry. Sixty seconds of backoff for a line of text is not a trade worth making when the caller can fall back to the value it stored last time
  - `playlist_domain::parse_xtream_exp_date` holds the reading of the field: Unix seconds, with a missing field, an empty string, `0` and anything unparsable all meaning no expiry date. `0` matters on its own, since panels use it for lifetime accounts and rendering it literally would claim the subscription ended in January 1970. A date already in the past is returned like any other, because the caller, not the parser, decides how to word it
  - `xtream_expiry_for_storage` converts that instant to RFC 3339 in UTC. The same string is stored and handed to the frontend, so the format is a contract and has its own test
  - `playlists.xtream_exp_date` caches the last known value, added by `ALTER TABLE` in `init_schema` like `category_order` before it, with a test that seeds a pre-column database and proves the migration runs. Writing `None` clears the column, so an account upgraded to lifetime stops showing the date it used to have rather than keeping it
  - `get_subscription_expiry` decides whether to ask the provider at all. `playlist_domain::subscription_check_due` leaves a stored expiry alone while it is still in the future, however old the check: the date only moves on a renewal, and a renewal cannot shorten it, so an account in good standing costs one request and then nothing. Everything else is asked about at most hourly, built like `update_check_due` and `epg_refresh_due` before it
  - The hourly floor is what `playlists.xtream_exp_checked_at` exists for. It is never displayed; it exists because a lifetime account, which reports no date at all, is indistinguishable in the cache from one never checked, and without a timestamp such a profile would ask the provider on every visit forever. The same floor covers a subscription that has run out and is not renewed. Providers rate limit this hard: the panel behind the profile this was tested against answers `{"message": "Line is invalid"}` with HTTP 403 to every request for a while once it has seen too many, including ones that succeeded seconds earlier
  - A renewal still shows up, because an expired date is exactly the state that keeps asking. When the provider cannot be reached the stored value is returned instead, and when there is neither, the command returns `None` and the row is not rendered at all. An unreachable provider is not an error here; the line is decoration and must never interrupt someone whose provider is down
  - The line sits under the type on each card in Settings → Profiles rather than beside the active playlist in General, so a user comparing profiles sees every subscription at once instead of having to activate one to read its date. `useSubscriptionExpiries` asks for every Xtream profile in parallel on mount, keyed by a joined id string so a freshly built array argument cannot re-run the effect, and `formatSubscriptionExpiry` words the line, switching to "Subscription ended" for a date that has passed and returning nothing for a value it cannot parse, so a corrupted row renders as absence rather than as "Invalid Date"
  - Only the day is shown. Xtream reports a clock time too, but it is noise for a subscription. There is no countdown, no colour and no warning state; the request was the date, and a date is what it shows
  - Prompted by Fredolx/open-tv, where the same field is read, though the feature here was built from the Xtream API rather than from that implementation

- **A security policy, and private vulnerability reporting** - the repository had no security contact, no `SECURITY.md` and no disclosure process, so anyone finding a problem had only the public issue tracker, which is where the details reach an attacker before a fixed release does
  - GitHub's private vulnerability reporting is now enabled, and `SECURITY.md` points at it rather than at an address. That keeps a personal mailbox out of a public file and gives the report a private thread, a draft advisory and a place to credit the reporter
  - The policy states a week as the first-reply target and tells a reporter what to do if that passes: open an ordinary issue saying only that a security report is waiting, with no details. A policy that promises nothing about response time is the reason reporters go public
  - Disclosure terms are deliberately loose. Report privately, allow time for a fix, then publish freely; a reporter who wants a deadline sets it in the report. Demanding indefinite silence is what makes researchers skip the private channel
  - The scope section names the actual threat model, a playlist or programme guide the user did not write, and lists what counts: argument injection into MPV, anything in a provider response that reaches code execution or file access, escaping the webview CSP, exposure of stored credentials or the parental PIN, and any unrequested network listener. Out of scope are MPV's own bugs, a provider's servers, an attacker who already has local access, and the app fetching addresses the user typed
  - Only the latest release is patched, which is stated rather than implied; there is no branch to backport to
  - Prompted by Fredolx/open-tv#424, where a researcher reported six findings publicly and said outright that the absent security contact was why. Our code was checked against all six classes and matched none of them, so this closes the process gap the report exposed rather than a vulnerability

- **Update check against the GitHub release list** - `check_for_update` asks `api.github.com` for the newest non-prerelease release, compares its tag with the running version and returns the tag plus its release URL when it is newer
  - `update_domain::is_newer_version` parses `MAJOR.MINOR.PATCH` numerically, tolerating a leading `v`, a missing component and a `-rc1` suffix. A string comparison would rank `2.10.0` below `2.9.0`; the test for that case is the reason the function exists rather than an inline compare
  - Either side unparsable means "not newer", so a version the app cannot read never produces a badge
  - `update_domain::update_check_due` spaces the network call a day apart, built like `epg_refresh_due`. The newest tag seen is cached in the `update_latest_version` setting, so the badge survives a restart without another request, and the timestamp is only stamped on success, so a failed check retries at the next start instead of going quiet for a day
  - Every failure path returns `None`: disabled, offline, rate limited, unreadable body. The check never blocks startup and never raises a dialog
  - `useUpdateCheck` calls it once per mount; `MainScreen` renders a link beside the title when it resolves, opening the release page through `openUrl` as the About tab already does
  - The release page is the target rather than an asset, because a user who installed from the AUR should update through their package manager and the app cannot tell how it was installed
  - New setting `update_check_enabled`, default on, with a toggle under Settings → General

- **A pull request that sets the app version now fails its check, on the offending line** - CONTRIBUTING.md tells contributors not to bump the version, since four files carry it and the maintainer moves them together at release time, but nothing enforced it and a bump only surfaced as a conflict later
  - `.github/workflows/version-guard.yml` compares the app version at the base commit and at the pull request's head, and prints one `::error` annotation per file that moved, anchored to the line that sets it. GitHub renders those on the line itself in Files changed, which is where the contributor is already looking when they fix it
  - The job is read-only and has no `pull-requests: write`, so it cannot label or comment, and a fork can never gain write access through it. The first version used `pull_request_target` for a label and a comment; the annotation carries the same information in the place it is needed, so the elevated token was dropped rather than justified. The file says as much, since moving the trigger later to regain write access would reintroduce the risk
  - The check compares resolved version values at both commits instead of reading the diff. `Cargo.lock` carries a `version` line for every dependency, so a diff-based match would fire on any pull request that legitimately bumps a crate; only the `[[package]]` entry for `better-ip-tv` counts, and `Cargo.toml` reads its `[package]` section rather than a dependency's version
  - `scripts/version-files.mjs` holds the extraction, the comparison, the line lookup and the annotation text; `scripts/check-version-bump.mjs` is git plumbing and exits 1 on a mismatch. Twenty tests cover them, including that a crate whose name merely starts with `better-ip-tv` cannot be read instead of the app, and that an annotation never contains a newline, which would end it early and print the rest as ordinary log output
  - `vitest.config.ts` now includes `scripts/**/*.test.mjs`, so CI tooling is tested with everything else instead of sitting unexecuted
  - Verified against the real 2.8.0 to 2.8.1 bump in this repository: four annotations at `package.json:4`, `Cargo.toml:3`, `Cargo.lock:308` and `tauri.conf.json:4`, all matching the actual files. The workflow itself is unrun until a pull request arrives

### Changed

- **CONTRIBUTING.md now explains the versioning** - the project has followed semver since 2.0.0, but nothing said so; it showed only in the `version:major|minor|patch` scripts and the conventional-commits line. A new Versioning section maps commit type to release size, states that the highest class among the changes decides the whole release, and asks contributors not to bump the version in a PR, since four files carry it and the maintainer moves them together
  - The section now also records the project's one deliberate departure from strict semver, and draws it on domain rather than on size: a `feat:` that touches none of what the app is for - playback, playlists and channels, the programme guide, profiles, parental controls - may ship in a PATCH however large it is, while anything inside that list is a MINOR even at two lines. The update check is the worked example, since it adds something to the app without changing anything about watching television. Strict semver makes any new feature a MINOR regardless, so the intro says the versioning is "based on" semver rather than that it follows it
  - A second paragraph states that the table describes how releases are normally sized rather than deciding on its own, and that the maintainer takes the call at release time and can read a borderline change either way. Contributors still label by type and never size a release in a pull request

- **`cargo fmt --check` is now one of the checks** - `scripts/ci-test-local.sh` runs it ahead of clippy, so `npm run ci:test` fails on unformatted Rust exactly as CI does; `test.yml` gained the matching step, and CONTRIBUTING.md lists `cargo fmt` again after `f27e826` pulled the advice for want of enforcement
  - The one-time reformat of `src-tauri` is its own commit, 23 of 32 files and no net change in line count. It is listed in `.git-blame-ignore-revs`, which GitHub honours on its own; locally it takes `git config blame.ignoreRevsFile .git-blame-ignore-revs` once

### Fixed

- **The MPV bundled with the Windows installer was never used** - `tauri.conf.json` declared the resource as `"../resources/mpv/*"`, and `tauri_utils::resources::resource_relpath` rewrites every `..` component to a directory literally named `_up_`. The player therefore installed to `_up_/resources/mpv/mpv.exe` while `playback::mpv::get_mpv_path` looked for `mpv/mpv.exe` beside the executable, missed, logged "Bundled MPV not found, falling back to system MPV" and spawned `mpv.exe` from `PATH`. On a machine without MPV installed that is every stream failing, with 120 MB of unused player sitting in the install directory
  - Confirmed against the shipped 2.8.1 artifacts rather than from the source alone. The NSIS installer lists `better-ip-tv.exe` at the root next to `_up_/resources/mpv/mpv.exe`, and the MSI's decoded Directory and File tables place it at `<INSTALLDIR>\_up_\resources\mpv`
  - The resource is now declared in the map form, `{ "../resources/mpv/": "mpv/" }`, which names the destination directly. `resource_relpath` is applied to the destination string, and `mpv/` contains no parent component, so the files land at `mpv/mpv.exe` relative to the resource directory. On Windows that directory is the executable's own, for both NSIS and MSI, so the path `get_mpv_path` already checks is the one that now exists and no Rust change is needed
  - The directory form with a trailing slash was chosen over the glob `{ "../resources/mpv/*": "mpv/" }`, which reaches the same destination but silently skips subdirectories. The old list form skipped them too, so any `doc` or `fonts` directory in the shinchiro archive has never been packaged
  - Also removes a trap: with the glob, an empty `resources/mpv` fails the build with "glob pattern ../resources/mpv/* path not found or didn't match any files", so the Linux and macOS builds were passing only because `.gitkeep` matched it. The deb ships `usr/lib/Better IPTV/_up_/resources/mpv/.gitkeep` and nothing else. The map form accepts an empty directory
  - `get_mpv_path` resolving from `current_exe()` is correct on Windows because the two directories coincide there, and is left alone. `app.path().resource_dir()` would be the accurate source and is worth revisiting if MPV is ever bundled on macOS, where resources live in `Contents/Resources`; that needs an `AppHandle` threaded into the function and is a separate change
  - Unverified: the fixed installer has not been run on Windows. The destination is verified by executing the real `tauri-utils` 2.8.3 functions against a replica directory, where the old list form reproduced the shipped layout exactly, and the resource directory's location is verified from the shipped installers' own trees

- **A refresh that returned nothing emptied the playlist** - a provider answering with an HTML error page under HTTP 200, an expired subscription or a truncated response all parse to an empty channel list. `merge_channels` then found every stored row unmatched and deleted the playlist's entire contents, favourites included, while `refresh_playlist` logged the result as a success
  - `playlist_domain::validate_refresh_not_empty` refuses a zero-channel result, and `refresh_playlist` calls it after the fetch and before the database work, so nothing is written on the way out. The message names the playlist as kept rather than only reporting a failure, because it reaches the user through the refresh dialog
  - The check sits in the domain layer rather than in `merge_channels`, whose contract is to make the stored rows match the list it is handed. "An empty list means the fetch failed" is policy, and policy belongs with the command
  - A provider that has genuinely removed every channel is not a supported case; the user can delete the playlist. Treating zero as a failure is the safe reading in every other situation
  - `parser.rs` accepts a file with no `#EXTM3U` header and skips lines it does not recognise, which is why an HTML page parses cleanly to nothing rather than raising a parse error. That leniency is deliberate and unchanged; this guard is the backstop
  - Found during the whole-branch review of the refresh work below, which made the gap visible: that fix promises a refresh will not remove channels, and this was the remaining path where one still could

- **An import that returned nothing created an empty playlist** - the same cause as the refresh case above, with a milder symptom: nothing is destroyed, but the user gets a playlist that silently contains no channels and no hint whether the address, the subscription or the app is at fault
  - `playlist_domain::validate_import_not_empty` refuses a zero-channel result. `import_playlist` calls it on the raw parse result before grouping and before the playlist row is created, and `import_xtream_playlist` calls it after the fetch, so neither writes a row on the way out
  - It is a separate function from the refresh guard rather than a shared one with a parameter. Nothing exists yet on an import, so the refresh wording about the playlist being kept would be nonsense; a test asserts the two messages do not drift into each other
  - An Xtream account with no active subscription answers every list endpoint with an empty array rather than an error, which is the same shape arriving by a different route

- **A provider that sent a category id as a number failed the whole playlist import** - `XtreamStream.category_id` was a strict `Option<String>`, and the streams are decoded as one `Vec`, so a single row carrying `"category_id":7` instead of `"7"` rejected the entire response. `fetch_json_with_retry` classifies a decode error as permanent, so it failed fast rather than after the retry budget
  - The cause is on the panel side: Xtream Codes panels are PHP, and `JSON_NUMERIC_CHECK` on `json_encode` turns every digit-only string into a JSON number. It is per-panel, which is why the field is a string from most providers and a number from some
  - `category_id` now uses the existing `de_lenient_opt_string`, so both forms land as `Some("7")` and match the category map. It also folds `""` to `None`; an empty string used to be kept and then silently miss every lookup
  - The same treatment went on `XtreamCategory.category_id` and `category_name`, and on `SeriesMetadata.name`. The category path is wrapped in `unwrap_or_default`, so a number there was not fatal but emptied the map and left every channel ungrouped, which is harder to notice. A category named `2024` or a series named `1883` hits the same edge
  - `#[serde(default, ...)]` is required alongside `deserialize_with` on the `Option` fields: a custom deserializer turns a missing key into an error, where a plain `Option` gets `None` for free

- **VOD URLs hardcoded `.mp4` whatever the provider served** - `build_stream_url` wrote the extension as a literal, so a film delivered as `mkv` or `m4v` produced a URL the provider does not serve. `get_vod_streams` reports the real one in `container_extension`, which was never read
  - The field is now captured and used for the `vod` arm, falling back to `mp4` when it is absent, empty or unusable, which reproduces the old output exactly for providers that omit it
  - The `series` arm deliberately keeps `mp4`. That URL is an id carrier that `parseXtreamSeriesId` and `extract_stream_key_from_url` read the id back out of, and it never reaches MPV; episodes get their own URLs from `Episode.container_extension`. A comment on the function says so
  - `safe_container_extension` constrains the value to one to eight ASCII alphanumerics. MPV is spawned through `Command::arg` with no shell, and `validate_stream_url` already rejects shell metacharacters, so this is not an injection fix; it stops a value like `mkv?token=x` or `mp4/../../admin` from rewriting the request path of a URL that is also stored and logged
  - No migration is needed. `extract_stream_key_from_url` ignores the extension, so the next playlist refresh rewrites stored VOD URLs while keeping favourites
  - Both bugs came to light through **@francois2metz**'s work in his own fork, where he had patched them for himself in May 2026. He never filed either one; the fork is what pointed us at them. The fix here is written from scratch against this tree
  - On the approach, for whoever revisits this: carrying the id as a `serde_json::Value` and looking the category up with `to_string()` does not work, because `Value` renders as JSON and the string form comes back quoted, which would send every string-id provider to Uncategorized. Normalising to a bare `String` through the lenient helper is what avoids that

- **The user agent claimed to be version 2.1.1** - `DEFAULT_HTTP_USER_AGENT` ended in a literal `Better-IPTV/2.1.1`, written when the setting was added in `4bd85d4` and never derived from anything. Every playlist and EPG request since has identified the app as 2.1.1, and the preview under Settings → General showed the same stale string from a second literal of its own
  - Both halves now come from the version in `package.json`: Rust builds the constant with `concat!` and `env!("CARGO_PKG_VERSION")`, and the frontend reads an `__APP_VERSION__` define. `dev-scripts/sync-version.cjs` already keeps `Cargo.toml` equal to `package.json`, so one bump moves both
  - `scripts/app-version.mjs` reads the version for `vite.config.ts` and `vitest.config.ts` alike; a copy in each config would be the same drift that caused the bug. `eslint.config.js` declares the injected global
  - `src/lib/userAgent.ts` replaces the literal that lived in `GeneralTab.tsx`, so the preview cannot disagree with what is sent
  - `http::tests::the_default_user_agent_carries_the_running_app_version` fails on any version that stops following the crate, which is what the old constant did silently. The built bundle was checked too: it carries the prefix plus an injected `"2.8.1"`
  - The three preset agents (TiviMate, VLC) are still written out in both languages. They are fixed strings that name other products, so they cannot go stale the same way, but the duplication is real

- **Refreshing a playlist deleted the channels it had just inserted** - step 4 of `merge_channels` in `src-tauri/src/db/mutations.rs` pruned stale rows with `id NOT IN (matched_ids)` scoped to the playlist. `matched_ids` only ever holds ids of rows that existed before the refresh, so the rows step 3 had inserted moments earlier in the same transaction satisfied the inverse match and were deleted with the stale ones
  - The `removed > 0` guard meant it only fired when at least one old row had genuinely gone, which describes most real refreshes: keep one, drop one, add two left a single channel behind while still reporting `added: 2`
  - The `matched_ids.is_empty()` branch was a second hole. When nothing matched it deleted the whole playlist, fresh rows included, and still counted them as added
  - Step 4 now builds an explicit list of stale ids (existing rows not in `matched_ids`) and deletes exactly those, still through `json_each` so a large playlist cannot trip `SQLITE_MAX_VARIABLE_NUMBER`. The `is_empty` branch is gone; the explicit list covers that case with no special handling, and `MergeResult.removed` now equals the number of rows actually deleted
  - The same fix repairs M3U series refresh. `replace_series_episodes` runs after `merge_channels` and looks up series rows by name and group; freshly added series rows used to be deleted before it ran, so a new series came through the refresh with no episodes at all. They now survive, and the episodes land
  - Three tests cover the keep-drop-add shape for Xtream and M3U matching, and a refresh that matches nothing. A fourth, `test_merge_channels_prunes_more_stale_rows_than_sqlite_variable_limit`, drops 33,000 rows in one refresh: the pre-existing large-playlist test keeps 33,000 and drops one, and once the JSON array carries stale ids instead of kept ids that test passes against a bound-parameter `IN (?, ?, ...)` regression. Verified by swapping the delete to bound parameters; the old test stayed green, the new one fails with "variable number must be between ?1 and ?32766"
  - **@andrezinhovg** found this in his fork at `904f8e0`. His fix uses a temp table because it was written against the older `channels_to_keep` version of step 4; ours is written against the `json_each` rewrite instead

- **Generic taskbar icon on KDE Plasma and GNOME Shell for installed Linux builds** - `src-tauri/templates/better-iptv.desktop` rendered `StartupWMClass` from `{{{name}}}`, the product name `Better IPTV`, while the window reports the binary name: `hyprctl clients` shows `class=better-ip-tv` for the release binary
  - KDE's libtaskmanager matches StartupWMClass against the X11 class, then the Wayland app_id case-insensitively, then app_id as a desktop-file name, desktopEntryName and Name against app_id, and last Exec by pid. Every step failed for `Better IPTV` versus `better-ip-tv`, and the pid fallback did not help because our Exec is wrapped in `env WEBKIT_DISABLE_DMABUF_RENDERER=1`. GNOME Shell uses the same StartupWMClass fallback
  - The window class is the binary name because `app.enableGTKAppId` is off, and it stays off: a real GTK application id turns on GApplication uniqueness, so a second launch would hand off to the first instance
  - The template now writes `StartupWMClass={{{exec}}}`, which is what Tauri's own default template does; our template's first commit swapped it for `{{{name}}}`, which is where the bug came from. A literal `better-ip-tv` was considered and rejected: the bundler's exec value and the window class both come from the main binary name, which equals the package name only while `Cargo.toml` declares no `[[bin]]` and `tauri.conf.json` sets no `mainBinaryName`, so a literal would go stale the moment either changed
  - `desktop_entry_tests::startup_wm_class_uses_the_exec_variable` in `src-tauri/src/lib.rs` asserts the template line is literally `StartupWMClass={{{exec}}}`, and `deb_and_rpm_bundles_render_this_template` reads `tauri.conf.json` and checks that both the deb and rpm `desktopTemplate` entries still point at the template, so the first test cannot keep passing on a file nobody renders
  - deb, rpm and the AppImage all render from this one template. The AUR `better-iptv-bin` package copies the desktop file out of the -arch AppImage and rewrites only Exec and Icon, so it inherits the fix at the next release without a PKGBUILD change
  - **@andrezinhovg** reported the symptom in his fork at `7ca4ec0` and fixed it there with deb/rpm postinst scripts symlinking `com.m0s.better-ip-tv.desktop`. Without `enableGTKAppId` that identifier is never the window class, so the symlink would have matched nothing; the fix here takes his diagnosis but not his patch

### Removed

- **The unreachable `search_channels` command** - the search bar filters client-side: `SearchBar` writes `searchQuery` into the player store and `useChannelFilter` narrows the loaded list on name and group with `includes()`. The IPC command had no caller in any layer; the `searchChannels` wrapper in `src/lib/tauri.ts` was exported but never imported, and nothing else invoked the command name
  - Tauri 2 app commands are not capability-gated and `withGlobalTauri` is off, so the command was reachable only from our own webview, and nothing in it called it
  - Removed with it: the `generate_handler!` registration in `src-tauri/src/lib.rs`, `queries::search_channels` and its two tests, `channel_domain::validate_search_query` with its two length constants and its test, and the `searchChannels` wrapper in `src/lib/tauri.ts`
  - `idx_channel_search` in `schema.rs` is deliberately left in place. Dropping a `CREATE INDEX` does not remove it from existing databases, so retiring it is a separate migration decision, and nothing shows the `ORDER BY name` paths do not benefit from it
  - **@andrezinhovg** removed the same dead code in his fork at `6bf6718`

## [2.8.1] - 2026-09-09

### Changed

- **Favicon was still the Vite scaffold logo** - `index.html` had carried `/vite.svg` since the initial commit, so the purple-and-yellow Vite mark was the page icon in every build
  - It now references `./src/assets/logo/logo-256.webp` by relative path. Vite rewrites asset URLs in `index.html` at build time, and the file is already bundled because `Setup.tsx`, `LoadingScreen.tsx` and `AboutTab.tsx` import it, so the favicon resolves to the same hashed asset instead of adding a second copy
  - `public/` held only `vite.svg` and `tauri.svg`, neither of them referenced after the swap, and is gone. `vite.config.ts` does not set `publicDir`, so the build is unaffected by its absence
  - Visible in a browser tab during `npm run dev`; the packaged app draws its window and taskbar icon from `src-tauri/icons/`, which is unchanged

### Fixed

- **macOS app icon was a 16x16 image upscaled to icon size** - `src-tauri/icons/icon.icns` was not an ICNS container at all, but a 16x16 PNG saved under the `.icns` extension (734 bytes, `icns` magic absent). macOS had nothing but those 256 pixels to draw from, so Finder, the Dock, Get Info and the Quick Look preview all showed a heavily blurred logo (Issue: #62)
  - The initial commit shipped a valid ICNS. A single logo swap on 2026-02-26 broke it twice within three minutes: `fa0a47a` replaced it with a 1024x1024 PNG and `da136a4`, the follow-up meant to correct the source image, with a 16x16 PNG - each still carrying the `.icns` name. It shipped that way in five releases, 2.5.0 through 2.8.0, because the failure is invisible on Linux and Windows
  - Regenerated with `tauri icon` from `src/assets/logo/logo-1024.png` (converted to RGBA first; the source is RGB and the CLI needs an alpha channel). The file is now a valid `icns` container of 895342 bytes carrying `ic07`-`ic14` plus the legacy `is32`/`il32`/`s8mk`/`l8mk` chunks, i.e. every size from 16x16 up to 1024x1024
  - Only `icon.icns` changed. The `.ico` and the PNG variants listed in `tauri.conf.json` were already correct, and the artwork is unchanged

- **Xtream refresh merged channels of different types that share an id** - `merge_channels` keyed Xtream rows on the bare number at the end of the stream URL, but panels number live streams, movies and series independently, so a live channel and a movie with id 500 matched the same row. Whichever came last in the playlist overwrote that row's URL and content type; the other one was left unmatched and deleted, taking any favourite on it along
  - `extract_stream_key_from_url` (was `extract_stream_id_from_url`) now keys on `{live|movie|series}:{id}`, read from the URL's content segment; an unrecognised segment falls back to the bare id so unusual URL shapes still match by number
  - `merge_channels_xtream_ids_do_not_collide_across_content_types` reproduces the loss - `removed: 1` before the fix, `0` after

- **`scripts/ci-test-local.sh` was not executable in git** - tracked as `100644`, so `./scripts/ci-test-local.sh` from a fresh clone failed with "Permission denied"; it only ran locally because of a chmod git never saw. Now `100755`
  - CONTRIBUTING.md now lists the prerequisites CI installs and points at `npm run ci:test`; it no longer suggests `npm run test` (watch mode), a bare `cargo clippy` from the repo root, or `cargo fmt`, which CI does not check

### Credits

Thanks to @KenAdamss for reporting the blurred macOS icon in Issue #62. The Get
Info screenshot showed the icon blurred at every size rather than only at large
sizes, which pointed at the source file instead of at a missing retina variant.

## [2.8.0] - 2026-09-03

### Added

- **Batched EPG lookup** - New `get_channels_epg(epg_ids)` command returns `{ current, next }` per EPG id (max 500 ids)
  - `useEpgData` now makes one IPC call for the visible grid instead of up to 100 `get_channel_epg` calls
  - `get_channel_epg` unchanged, still used by the Now Playing bar

- **Automatic EPG refresh** - Background task on the Tauri runtime
  - Checks every 15 minutes (first check 30 s after startup) whether `epg_last_fetched` is older than 6 hours and an `epg_url` is set
  - Reuses the force-refresh path and emits `epg-refreshed`; the frontend clears its EPG cache and refetches
  - `epg_domain::epg_refresh_due` is the pure decision function
  - Manual (Update Now, URL save) and automatic refreshes are serialised; the background task skips its check while another refresh is running
  - Attempts are spaced at least one hour apart via a new `epg_last_attempt` setting (`epg_domain::epg_retry_allowed`), so a broken EPG URL is not re-downloaded at every 15-minute poll

- **Xtream `epg_channel_id`** - Live streams now carry the provider's EPG id
  - Used when the Swedish name heuristic (`" SE"` suffix) yields nothing, so existing external-XMLTV setups keep matching
  - Existing profiles pick up the ids on their next playlist refresh via `merge_channels`

- **M3U series browsing** - Series in M3U playlists get the same Browse → seasons → episodes flow as Xtream
  - `series_domain::parse_episode_name` recognises `S01E02`, `1x02` and `Season 1 Episode 2` markers; `group_series` collapses episode rows into one `channels` row per `(group, series name)`
  - New `series_episodes` table (cascade on channel delete) holds season, episode, title and URL per row; `SeriesEpisode` model
  - New commands `get_local_series_info(channel_id)` and `play_series_episodes(episode_ids)`; the latter queues URLs from the database, never from the frontend
  - `SeriesView` takes a `loadSeries` callback instead of Xtream credentials; `MainScreen` picks the loader by profile type
  - Rows in a series group with no episode marker (iptv-org's "Series" category, "Game Show Network") are reclassified as `live`
  - One-time startup migration (`migrate_m3u_series`, settings key `m3u_series_grouped`) converts existing M3U profiles; a favourite on any episode row moves to the series
  - `merge_channels` now also refreshes `content_type` on matched rows; M3U refresh replaces the episode set via `replace_series_episodes`

### Changed

- **Database work off the async runtime** - `commands::with_db` runs every rusqlite call on `tokio::task::spawn_blocking`
  - Pool checkout happens inside the blocking closure
  - `parse_m3u` (local file reads) and Argon2 PIN verification also run on the blocking pool
  - `MpvPlayer` moved from `tokio::sync::Mutex` to `std::sync::Mutex` and is driven from the blocking pool (`playback::play_stream`, `stop`, `is_playing`, `check_mpv_installed`); the up-to-5 s wait in `stop` no longer stalls other commands
  - `PlaybackSettings` moved from `commands::playback` to `playback`
  - No IPC command names, arguments or return shapes changed

- **Xtream retry policy** - Only connection errors, 5xx, 408 and 429 are retried
  - 4xx (wrong credentials, missing endpoint) and undecodable JSON fail immediately instead of after 60 s of backoff

### Fixed

- **EPG rows duplicated on every refresh** - `INSERT OR REPLACE` had no unique key to conflict on
  - Migration collapses existing duplicates and adds `UNIQUE(channel_epg_id, start_time)`
  - `store_programs` now upserts (`ON CONFLICT ... DO UPDATE`) inside one transaction

- **Endless forced EPG refetch in the channel grid** - The manual-refresh effect in `useEpgData` re-fired on every completed fetch once the refresh trigger was non-zero; it now acts once per trigger

- **Saving an EPG URL did not record the fetch time** - `fetch_epg_data` now stamps `epg_last_fetched`, so the background task does not re-download right after a manual fetch

- **Series click on M3U profiles was a silent no-op** - `MainScreen` only rendered `SeriesView` for Xtream credentials and logged nothing otherwise

- **Arch AppImage Died at Startup** - Every `-arch.AppImage` from v2.6.0 through v2.7.0 crashed immediately with `Failed to spawn child process "././/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess"` (Issue: #60)
  - The repack step in `release.yml` deleted `usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/` (the helper processes) but kept `usr/lib/libwebkit2gtk-4.1.so.0`. linuxdeploy had patched that library to look for its helpers at exactly that relative path, resolved against the AppDir, and the WebKit build has no `WEBKIT_EXEC_PATH` override, so the spawn could only fail
  - It went unnoticed because the AUR package never runs `AppRun`: its wrapper starts the binary with `LD_LIBRARY_PATH=/usr/lib`, i.e. system WebKit. The standalone AppImage was the only broken path
  - Removing only the WebKit libraries is not enough either: system WebKit then resolves against the bundled Ubuntu `libsharpyuv`, and `libavif.so.16` fails on `SharpYuvConvertWithOptions`
  - Fix: the `-arch` build drops `usr/lib`, `apprun-hooks` and `AppRun.wrapped` entirely and ships a plain `AppRun` that execs the binary against the system libraries, the same thing the AUR wrapper does. Asset shrinks from 90 MB to ~6 MB. `AppRun` checks for `libwebkit2gtk-4.1.so.0` first and prints the `pacman`/`dnf` command when it is missing
  - Verified on Arch (Hyprland, Wayland) by running the repacked AppImage: it spawns `/usr/lib/webkit2gtk-4.1/WebKit{Network,Web}Process` and renders the UI. The regular AppImage on the same machine opens a blank window with `EGL_BAD_PARAMETER`, so the separate build is still needed
  - The step now fails if any `usr/lib` survives in the AppDir, and selects the source AppImage with `! -name "*-arch.AppImage"` so a re-run cannot repack its own output
  - `aur-repo/PKGBUILD` no longer `chmod`s `AppRun.wrapped`, which the new build does not contain

### Credits

Thanks to @omeringen for reporting the `-arch` AppImage crash in Issue #60 with
the full error output. The relative `././/lib/x86_64-linux-gnu/webkit2gtk-4.1/`
path in that message is what made the linuxdeploy rewrite traceable.

## [2.7.0] - 2026-08-31

### Added

- **MPV Playback Settings** - Full control over video playback from the Playback tab
  - Video Output: `gpu-next` (default), `gpu`, or `x11` software fallback (`--vo`)
  - Deinterlacing: auto (default), always on, or off (`--deinterlace`)
  - Start in Fullscreen: launch MPV fullscreen (`--fullscreen`)
  - Start Volume: 0-100% slider (`--volume`)
  - Cache Duration: 10s to 5min for stream buffering (`--cache-secs`)
  - Hardware Acceleration toggle now actually works (was UI-only before)
  - All settings persisted in SQLite and read via single `get_multiple_settings` call
  - Backend refactored: `MpvPlaybackOptions` struct replaces scattered args, shared by channel and series playback

- **Reorganized Settings Tabs** - Cleaner settings layout with 6 tabs (was 5)
  - General: theme, playlist refresh, user-agent (slimmed down)
  - Playback: all MPV settings + audio/subtitle language (moved from General)
  - EPG: dedicated tab for EPG URL, status, and force refresh (extracted from General)
  - Parental, Profiles, About: unchanged
  - Keyboard shortcuts updated to Ctrl+1-6

- **Channel Logo Fallback** - Graceful fallback when channel logos fail to load
  - Added `onError` handler on logo `<img>` to detect broken/unreachable logo URLs
  - Falls back to gradient + initial letter instead of showing a broken image
  - State resets on remount so logos get a fresh attempt when scrolled back into view

- **Next Program in Channel Cards** - Show upcoming EPG program on channel cards
  - Channel cards now display both current (📺) and next (⏭) program titles
  - Backend already returned next program data; frontend now captures and displays it
  - `channelEpgData` store changed from `Map<number, string>` to `Map<number, { current, next? }>`
  - Next program shown in muted gray below the current program in blue

- **Design Token Layer** - Semantic colors and a fluid type scale
  - CSS variables in `src/index.css` for the roles the UI has: `bg`, `surface`, `surface-hover`, `text`, `text-muted`, `border`, `accent`, `accent-hover`
  - Exposed as Tailwind colors via `rgb(var(--color-x) / <alpha-value>)`, so `bg-surface` replaces `bg-white dark:bg-gray-800` and opacity modifiers like `bg-surface/50` still work
  - Values are this app's existing palette, counted off the codebase rather than chosen fresh — `bg-white`/`dark:bg-gray-800` appears 17 times, plus `border-gray-200`/`dark:border-gray-700`, `bg-gray-50`/`dark:bg-gray-900`, `hover:bg-gray-100`/`dark:hover:bg-gray-700`
  - Accent stays `blue-600` in both themes: accent surfaces always carry white text, and white on `blue-500` measures 3.68:1, under the 4.5:1 AA threshold. `blue-600` gives 5.17:1
  - `fontSize` scale `fluid-xs` … `fluid-3xl` using `clamp()`, for use on a TV as well as a desktop monitor. Added but not yet applied to components
  - Purely additive — the default palette is untouched, so existing `gray-*` classes still resolve and components migrate one at a time
  - Idea adapted from PR #57 by @andrezinhovg; palette values, accent choice and contrast work are ours

### Fixed

- **Channel Cards Now Play on Click** - The whole card is a click target, not just the Play button (Issue: #55)
  - Reported twice on Windows as "clicking a channel does nothing" (#55). Nothing was swallowing the click: the card body simply had no `onClick`, so only the Play button, the favorite star and the parental overlay were live pixels
  - The reporter noting that "keyboard navigation works" is the same finding from the other side - there is no arrow-key navigation in the app, so what worked was Tab landing on the Play button and Enter firing the very same handler
  - Card root gets `onClick` + `cursor-pointer`; the Play button now calls `stopPropagation()` so a click on it fires `onPlay` once instead of twice (the second call would have toggled playback straight back off)
  - Card stays a plain `div` - no `role`/`tabIndex`. It is a mouse shortcut, not a second control: a `role="button"` card would nest buttons inside a button and add a third tab stop to every card in a 10,000-channel list. The Play button remains the keyboard and screen-reader path
  - Logo `<img>` set to `draggable={false}`: images are draggable by default, and a click that starts with a few pixels of drag becomes a drag gesture that never fires a click - on the biggest target on the card
  - Covered by `src/test/components/ChannelCard.click.test.tsx`

- **Log File Paths Were Wrong on Every Platform** - Documentation pointed users at directories that do not exist (Issue: #55)
  - Verified against `tauri-2.10.3/src/path/desktop.rs:278-290`: `app_log_dir()` resolves to `dirs::data_local_dir()/<identifier>/logs`, and on macOS to `~/Library/Logs/<identifier>`
  - Windows said `%APPDATA%` (Roaming) - logs are written to `%LOCALAPPDATA%`
  - Linux omitted the identifier: `~/.local/share/better-ip-tv/logs` should be `~/.local/share/com.m0s.better-ip-tv/logs`
  - macOS said `~/Library/Application Support/...` - logs are in `~/Library/Logs/com.m0s.better-ip-tv/`
  - This is why bug reports arrive without logs: the reporter on #55 answered the log request with "I don't have such a file"
  - Corrected in `README.md`, `.github/ISSUE_TEMPLATE/bug_report.yml` and `CLAUDE.md`

- **Theme Switcher** - Light/dark/system theme now actually works
  - Previously, `index.html` had `class="dark"` hardcoded and no code toggled it
  - New `src/lib/theme.ts` module: `applyTheme()` sets/removes `dark` class on `<html>`, listens to `prefers-color-scheme` for "system" mode
  - Theme applied instantly on click (no need to save first)
  - `localStorage` cache prevents flash of wrong theme on startup; SQLite remains authoritative
  - `<body>` background now uses `bg-gray-100 dark:bg-gray-900` instead of hardcoded `bg-gray-900`

- **Parental Controls Bypass** - Require PIN to disable parental controls
  - Previously, unchecking "Enable Parental Controls" bypassed PIN protection entirely
  - Now triggers PIN verification modal when a PIN is set and user tries to disable
  - Enabling parental controls still works without PIN (nothing to protect yet)

- **Xtream Series Parsing** - Tolerate mixed string/number types from provider panels
  - Xtream panels are inconsistent about JSON scalar types: the same field arrives as `3` from one provider and `"3"` from another, IDs flip between quoted and bare, and optional numbers arrive as `""` instead of `null`
  - serde is strict by default, so a single mistyped field rejected the _entire_ response — one odd `episode_num` lost the whole series listing
  - New `LooseScalar` untagged enum plus `de_lenient_*` helpers widen what is accepted for `Season`, `Episode`, `EpisodeInfo`, `SeriesMetadata` and `XtreamStream`; anything that parsed before parses identically
  - Out-of-range integers now error instead of silently truncating through `as i32`
  - Also covers two fields beyond the reported ones: `SeriesMetadata.rating` (declared `String`, sent as a number) and `XtreamStream.stream_id`/`num` (declared `i64`, sent quoted)
  - Found via PR #56 by @andrezinhovg

- **Missing Series Artwork** - Add `cover` alias to `XtreamStream.stream_icon`
  - `get_series` returns artwork as `cover` while `get_live_streams`/`get_vod_streams` use `stream_icon`
  - Without the alias, series responses parsed cleanly but silently yielded `stream_icon: None`, so every series lost its artwork with no error anywhere
  - Found via PR #56 by @andrezinhovg

- **Playlist Refresh on Large Playlists** - Avoid SQLite's bound-parameter limit when pruning stale channels
  - The prune step built `id NOT IN (?, ?, ...)` with one bound parameter per kept channel
  - Once the keep-set reached `SQLITE_MAX_VARIABLE_NUMBER` (32766) the refresh failed with `variable number must be between ?1 and ?32766` — reachable on real playlists, which routinely exceed that once VOD is included
  - Now passes the ids as a single JSON array and prunes via `json_each()`, binding exactly 2 parameters regardless of playlist size
  - Measured against a temp-table approach at 49k kept ids: `json_each` 183ms vs temp table 337ms, and it leaves no per-connection state behind on pooled connections
  - Found via PR #56 by @andrezinhovg

- **Provider Logos over Plain HTTP** - Allow `http:` in the CSP `img-src` directive
  - Logos render as raw `<img src={channel.logo}>`; many providers still serve them over plain HTTP, so they were blocked outright
  - Trade-off accepted knowingly: `img-src http:` permits mixed-content images, so a network attacker could substitute logo imagery. `connect-src`/`media-src` already allowed `http:` for the streams themselves
  - Found via PR #56 by @andrezinhovg

- **Stale Profile Name After Rename** - Keep `currentPlaylist` in sync
  - `currentPlaylist` is its own copy in the store rather than a lookup into `playlists`, so renaming the active profile updated only the list
  - Three consumers kept showing the old name until the next profile switch or restart: Settings > General, the refresh modal, and the stale-playlist prompt
  - Found via PR #56 by @andrezinhovg

- **Broken Production Build** - `useEpgData` return type no longer contradicts the store
  - `UseEpgDataResult.channelEpgData` was still `Map<number, string>` after the next-program work widened the store to `Map<number, { current, next? }>`
  - `npm run build` runs `tsc && vite build`, so this failed the build outright; caught while verifying the fixes above

- **ESLint Browser Globals** - Add `localStorage`, `MediaQueryList`, `MediaQueryListEvent`
  - The globals list is maintained by hand; the theme switcher work introduced uses that were not declared, so `npm run lint` reported 4 `no-undef` errors

- **Category Bar Ignored the Light Theme** - The one component sitting inline in the main UI with no light-mode variant
  - `bg-gray-800/50` band, `bg-gray-700` chips and `focus:ring-offset-gray-900` rendered as a dark band across an otherwise light app once the theme switcher started working
  - Migrated to design tokens; the band, chips, focus ring and accent now all follow the theme
  - Inactive chip text moved from `text-gray-300` to `text-text`: 14.7:1 against the chip surface instead of 7.0:1, which matters at TV viewing distance. The active chip is still distinguished by its accent fill
  - Chips gained a border matching the channel cards — chip against band is only 1.2:1 on its own, so without an edge they dissolve into the bar. Border sits on the shared base class so active and inactive chips stay the same size and nothing shifts when the selection moves

- **CI Would Have Failed on the Next Push** - Two blockers in `test.yml`, both found while verifying the above
  - `npm run format:check` failed on 5 files, all touched by recent work: `ChannelCard.tsx`, `Settings.tsx`, `settings/constants.ts`, `settings/GeneralTab.tsx`, `hooks/useEpgData.ts`. Formatting only — the sole non-whitespace changes were trailing commas
  - `cargo clippy --all-targets -- -D warnings` failed on `channel_domain::sort_by_name` (`unnecessary_sort_by`). That line dates from the December refactor and is present on `origin/main`; it only started failing because CI pins `stable` and the lint tightened in clippy 1.98. Replaced with `sort_by_key`, matching the sibling sort functions. It was the crate's only clippy warning

### Changed

- **README Brought Back in Sync With the App** - Rewrote the parts that no longer described what ships
  - Quick Start described buttons that do not exist: the setup screen has **M3U URL** / **Xtream Codes** tabs and an **Add Playlist** button, not "Import M3U Playlist" and a Local File / URL chooser
  - EPG setup moved to Settings → **EPG**, and the settings shortcut is `Ctrl+1-6`, matching the six-tab reorganization in this release
  - Download table now lists the real release asset names (`Better.IPTV_<version>_...`, dots not hyphens). The Windows `.exe` is an NSIS setup installer, not a portable build, and the `.dmg` is Apple Silicon only - both were described wrong
  - `-arch.AppImage` guidance widened past Arch: it is the right build on any distro with a current `webkit2gtk`, Fedora included (Issue: #54). Names the `EGL_BAD_PARAMETER` symptom so the error text is searchable
  - MPV section leads with Windows needing nothing, and drops the "New in v2.3.0" marker three releases later. Same for the FAQ entry
  - Parental troubleshooting no longer tells people to upgrade to v2.3.0; replaced with the PIN reset that actually helps
  - New "Where your files live" table for the database and the log, because `app_data_dir()` and `app_log_dir()` resolve to different roots on Windows (Roaming vs Local) and macOS (Application Support vs Logs)
  - Playback Settings added to the feature list; language count corrected from 19 to 18 (the 19th entry is "None (Original)"); channel-count claims unified on the 150,000 figure the FAQ already used
  - Playing a channel now documented as clicking anywhere on the card

- **Channel Artwork Fit** - Fit artwork to the card based on content type
  - Movie and series artwork is poster-shaped and designed to fill its frame, so it is now cropped to the card with `object-cover`
  - Live channel logos are wide, transparent marks with their own margins; cropping those cuts the logo, so they stay letterboxed with `object-contain`
  - Adds `decoding="async"` on the artwork so image decode does not block the main thread during scroll

### Removed

- **Unreachable Components** - `ChannelHeader`, `SectionErrorBoundary` and `withSectionErrorBoundary`
  - All three had zero references anywhere in `src`; `App.tsx` uses `ErrorBoundary` and nothing else
  - `SectionErrorBoundary` also carried a bug no one could hit: `text-white` over a translucent `bg-red-500/5` panel, i.e. invisible text in light mode. Deleting it removes the bug with the code

### Performance

- **Scroll Performance** - Eliminate GPU paint thrashing and reduce unnecessary re-renders
  - Remove `transition-shadow` from ChannelCard: stops GPU from rasterizing shadow blur every frame during scroll (biggest single improvement for weak hardware like Intel HD 620)
  - Increase virtualizer overscan from 3 to 5: pre-renders more rows to reduce DOM churn at scroll boundaries
  - Stabilize `handlePlayChannel` callback: read parental control state via `getState()` at call time instead of reactive dependencies, reducing dependency array from 6 to 1 so `ChannelCard` `memo()` properly skips re-renders during scroll

### Tests

- Add `ChannelCard.memo.test.ts` documenting Zustand store action reference stability
- Add `lenient_scalar_tests` covering every Xtream JSON shape that previously failed to parse, including the silent `cover` artwork loss and out-of-range integer rejection
- Add `test_merge_channels_prunes_playlist_larger_than_sqlite_variable_limit`, exercising 33 000 kept channels. The count must stay above 32766 for the test to mean anything — verified to fail against the old implementation and pass against the new one

### Credits

Thanks to @andrezinhovg for reporting the Xtream parsing, SQLite prune, CSP and
profile-rename issues in PR #56. The fixes shipped here were written
independently, but the underlying bugs — including the silent loss of series
artwork, which produced no error of any kind — were found through that report.

The design token layer and fluid type scale come from the same contributor's
TV-readability work in PR #57 and #58. Those branches predate several commits on
main and could not be merged, but the idea is a good one and is adopted here on
current code — with this project's own palette values, a blue accent to match
the logo, and contrast measured rather than assumed.

## [2.6.1] - 2026-03-10

### Fixed

- **Scroll Performance** - Stabilize ChannelCard `React.memo()` callbacks
  - Replace inline arrow functions (`onPlay`, `onToggleFavorite`) with stable callback references
  - Previously, every scroll frame created ~56 new function references (28 visible cards × 2 callbacks), defeating memo()
  - Now only cards entering/leaving the viewport actually re-render
  - Reduce MPV status polling interval from 1s to 3s (fewer IPC calls during playback)

## [2.6.0] - 2026-03-09

### Added

- **About Tab** - New settings tab with app info, PayPal/crypto donation CTAs, and log folder shortcut
  - `truncateAddress` utility for crypto address display with tests
  - Uses `tauri-plugin-opener` (`openPath`/`openUrl`) for external links
  - Keyboard shortcut: Ctrl+5

- **Expanded Logging** - Comprehensive backend logging coverage
  - Channel commands: debug logging for get/search/favorite operations with result counts
  - Playback commands: info logging for play/stop with channel name and content type
  - M3U import: info log at start (matching Xtream pattern)
  - Settings: debug logging for get/set operations
  - Performance timing: `Instant`-based elapsed time for batch insert, merge, EPG fetch/parse/store
  - App startup: version, database path, connection pool size
  - Removed `is_playing` debug log from polling endpoint (fired every second, spamming logfile)

### Changed

- **SQLite Connection Pooling** - Replace single `Arc<Mutex<Connection>>` with r2d2 pool
  - New deps: `r2d2 0.8`, `r2d2_sqlite 0.25`
  - Pool size: 4 connections with per-connection PRAGMA initialization
  - Concurrent reads in WAL mode, serialized writes (SQLite native behavior)
  - Commands use `pool.get()` instead of `state.db.lock().await`

- **Parameterized SQL** - Eliminate dynamic SQL string formatting
  - `merge_channels`: dynamic parameterized delete via `Vec<Box<dyn ToSql>>`
  - `get_stale_playlists`: days parameter via SQL bind instead of format interpolation

- **Code Quality**
  - DRY: `map_playlist_row()` + `PLAYLIST_SELECT_COLUMNS` (mirrors existing channel pattern)
  - DRY: Shared `db/test_helpers.rs` for test setup functions
  - `create_channels_batch`: use `prepare_cached` for repeated inserts
  - Dead code: `#[cfg(test)]` for test-only `create_channel`, removed unused model structs

- **UI Performance Optimization** - Systematic re-render elimination and search pipeline rework
  - Zustand selectors: replace full-store destructuring with individual selectors across MainScreen, CategoryBar, useKeyboardShortcuts, useEpgData, useChannelFilter
  - Component memoization: `React.memo` on NowPlayingBar, ContentTypeTabs, SearchBar, CategoryBar
  - Stable callback refs: `useCallback` on handlePlayChannel, handlePlayEpisode, handlePinSuccess, handleStop
  - Search debounce: new `useDebouncedValue` hook (300ms) decouples typing from filtering
  - Filter consolidation: MainScreen's inline 13-dependency filter effect replaced by `useChannelFilter` hook with `useMemo` base list selection
  - Polling dedup: remove duplicate `isPlaying` (2s) and EPG (60s) intervals from MainScreen, delegate to `useChannelPlayback` hook
  - `toggleChannelFavorite`: rebuild only affected content-type array instead of all 6 arrays
  - Parental blocking cache: `useMemo` Map replaces per-card `shouldBlockChannel` calls in render loop

### Removed

- Unused `react-window` dependency (replaced by `@tanstack/react-virtual`)
- Unused `src/assets/react.svg`

## [2.5.0] - 2026-02-26

### Added

- **Favorites System** - Full favorites support with dedicated tab and interactive toggle
  - New "Favorites" tab in content type navigation (alongside All/Live/Movies/Series)
  - Star icon tab using `lucide-react` Star component
  - Clickable favorite star on every channel card (top-right of logo area)
  - Non-favorites show subtle star on hover, favorites show filled yellow star
  - Accessible `<button>` with dynamic `aria-label` ("Add to favorites" / "Remove from favorites")
  - `toggleChannelFavorite` store action: persists via IPC then updates all local state arrays
  - `favoriteChannels` pre-filtered array in Zustand store (same pattern as liveChannels/vodChannels/seriesChannels)
  - Favorites span all content types (live, vod, series) in a single view
  - CategoryBar hidden when Favorites tab is active (prevents invalid backend call)
  - Search works within favorites
  - Parental controls apply to favorites
  - Implementation:
    - Type: `ContentTypeFilter` extended with `'favorites'` in `useChannelFilter.ts`, `player-store.ts`
    - Store: `favoriteChannels` + `toggleChannelFavorite` in `stores/player-store.ts`
    - UI: `ContentTypeTabs.tsx` (new tab), `ChannelCard.tsx` (interactive star)
    - Integration: `MainScreen.tsx` (filter switch, CategoryBar guard, toggle wiring)
    - Hook: `useChannelFilter.ts` (favorites case in switch)
  - Backend: No changes needed (existing `toggle_favorite`, `get_favorites`, `is_favorite` column)

- **Playlist User-Agent Settings** - Configurable request identity for provider compatibility
  - New setting in Settings > General > Playlist Requests
  - Presets: `Default (Better-IP-TV)`, `TiviMate`, `VLC`, and `Custom`
  - Custom value input with live preview of current HTTP header
  - Input validation on frontend and backend (trim, max length, no line breaks)
  - Implementation:
    - Frontend: `GeneralTab.tsx`, `Settings.tsx`, `settings/constants.ts`
    - Backend: validation in `commands/settings.rs`
    - Backend: resolution utilities in `http.rs`

### Changed

- **Playlist/Xtream Request Behavior** - Selected User-Agent is now applied to playlist fetches
  - M3U URL imports and refreshes send selected User-Agent
  - Xtream API channel/category requests send selected User-Agent
  - Implementation: `commands/playlist.rs`, `playlist/parser.rs`, `playlist/xtream.rs`

- **EPG User-Agent Scope (Xtream-only)** - EPG requests reuse selected User-Agent only for active Xtream EPG URL
  - If EPG URL matches active profile Xtream `xmltv.php` endpoint, playlist User-Agent is reused
  - External/custom EPG URLs keep default HTTP behavior (no forced custom/preset override)
  - Implementation: `commands/epg.rs`, `epg/xmltv.rs`

### Improved

- **User-Agent Fallback Safety** - Invalid custom values safely fall back to app default
  - Prevents malformed header values from breaking imports/refresh

## [2.4.0] - 2026-01-27

### Added

- **Keyboard Shortcuts** - Global media shortcuts for faster navigation
  - Space: Toggle play/stop (suppressed in input fields)
  - `/`: Focus search bar
  - Escape: Stop playback
  - Guards against firing inside input/textarea/select elements
  - Implementation:
    - New `useKeyboardShortcuts` hook in `src/hooks/useKeyboardShortcuts.ts`
    - `SearchBar` converted to `forwardRef` for keyboard focus support
    - Hook activated in `MainScreen.tsx` with search input ref

- **Playlist Auto-Refresh (Merge-based)** - Keep channel lists up to date
  - Startup stale check: prompts user if playlist >7 days old
  - Manual refresh button in Settings > General > Playlist section
  - Merge strategy preserves favorites for existing channels
  - Xtream match key: `stream_id` extracted from URL path
  - M3U match key: `(name, group_name)` with `name`-only fallback
  - Removed channels deleted from DB; new channels inserted; existing updated
  - Progress modal with live/vod/series counts during fetch
  - Summary modal showing added/updated/removed counts
  - Implementation:
    - Backend: `merge_channels()` in `mutations.rs` (single transaction)
    - Backend: `extract_stream_id_from_url()` helper for Xtream URL parsing
    - Backend: `update_playlist_last_updated()` in `mutations.rs`
    - Backend: `get_stale_playlists()` query in `queries.rs`
    - Backend: `refresh_playlist` and `get_stale_playlist_ids` commands in `commands/playlist.rs`
    - Frontend: `RefreshModal` component in `src/components/modals/RefreshModal.tsx`
    - Frontend: `refreshPlaylist()` and `getStalePlaylistIds()` IPC wrappers
    - Frontend: `MergeResult` type in `src/types/index.ts`
    - Frontend: Refresh button in `GeneralTab.tsx`, stale prompt in `MainScreen.tsx`
    - Model: `MergeResult` struct in `db/models.rs`

- **Force EPG Update** - Manual EPG refresh button in Settings
  - New "Update Now" button in Settings > General > EPG section
  - Shows EPG status: last updated timestamp and program count
  - Refreshes EPG data from configured URL without changing settings
  - Useful when EPG source updates data or after network issues
  - Loading spinner and disabled state during update
  - Error handling with user-friendly messages
  - Implementation:
    - Backend: `force_refresh_epg` and `get_epg_status` commands in `commands/epg.rs`
    - Database: `get_epg_program_count` query, `epg_last_fetched` setting
    - Frontend: EPG status card with refresh button in `Settings.tsx`
    - TypeScript: `EpgStatus` and `EpgRefreshResult` types in `lib/tauri.ts`

- **Xtream EPG Auto-Population** - Automatic EPG URL setup for Xtream providers
  - When importing Xtream playlist, EPG URL is auto-populated from provider
  - Uses standard Xtream `xmltv.php` endpoint with credentials
  - EPG URL defaults to Xtream provider when cleared (never empty for Xtream users)
  - User can still override with custom EPG source in settings
  - Implementation:
    - Backend: `get_xtream_epg_url()` helper in `playlist/xtream.rs`
    - Auto-save in `import_xtream_playlist` command after successful import
    - Default fallback in `set_setting` command when `epg_url` is empty
    - Database: `get_playlist_by_id` query in `queries.rs`
    - Utility: `mask_credentials()` for safe logging of EPG URLs

### Improved

- **SQLite WAL Mode & PRAGMAs** - Database performance and correctness improvements
  - Enabled WAL (Write-Ahead Logging) for better concurrent read/write performance
  - Enabled `foreign_keys = ON` — CASCADE deletes were silently ignored without this
  - Set `synchronous = NORMAL` (safe with WAL, faster than default FULL)
  - Set `cache_size = 10000` (~40MB) and `temp_store = memory`
  - Implementation: `lib.rs` — `execute_batch` after `Connection::open()`

- **Release Profile Optimization** - Smaller and faster production binaries
  - Added `[profile.release]` to `Cargo.toml`: `lto = true`, `codegen-units = 1`, `strip = true`
  - Skipped `panic = 'abort'` — Tauri needs unwind for cleanup

- **Settings Component Refactoring** - Modular architecture for better maintainability
  - Split 717-line monolith into focused tab components (~150 lines each)
  - New structure: `src/components/settings/`
    - `GeneralTab.tsx` - EPG, Theme, Language settings
    - `PlaybackTab.tsx` - Hardware acceleration
    - `ParentalTab.tsx` - PIN, channel blocking, visibility modes
    - `constants.ts` - Shared types (Theme, LanguageCode, ParentalVisibility)
    - `index.ts` - Barrel exports
  - Main `Settings.tsx` now thin orchestrator (413 lines, handles state + modals)
  - Tab components are pure presentation (props in, UI out) - easier to test
  - Contributor-friendly: each feature area isolated in its own file

- **MainScreen Component Cleanup** - Use existing extracted components
  - Replaced inline code with existing `SearchBar`, `ContentTypeTabs`, `NowPlayingBar` components
  - Reduced MainScreen.tsx from 606 to 503 lines (-103 lines)
  - Removed unused icon imports (Search, Tv, Film, Clapperboard, Square)
  - Better accessibility: NowPlayingBar has aria-label on stop button

- **Consolidated Credential Masking** - Single implementation for URL credential masking
  - Merged duplicate `mask_credentials()` (utils) and `mask_sensitive_data()` (mpv.rs)
  - Uses `lazy_static` for one-time regex compilation (better performance)
  - Now handles both query params (`?username=X`) and Xtream path-based URLs (`/series/user/pass/`)
  - Removed regex dependency from playback/mpv.rs

### Fixed

### Changed

## [2.3.1] - 2025-12-29

### Fixed

- **Linux EGL Display Fix for Arch/Manjaro** - Fixed "Could not create default EGL display: EGL_BAD_PARAMETER" crash on Arch Linux and other rolling-release distros
  - Root cause: Bundled WebKit libs from Ubuntu conflicted with Wayland/EGL on newer systems
  - Solution: New Arch-compatible AppImage (`*-arch.AppImage`) without bundled WebKit libs
  - Uses system WebKit which is properly integrated with the graphics stack
  - Regular AppImage still available for Ubuntu/Debian users
  - Implementation:
    - `.github/workflows/release.yml`: Creates separate Arch AppImage after main build
    - Extracts AppImage, removes bundled webkit2gtk/gdk-pixbuf/gio/gtk libs, repacks
    - AUR package updated to use Arch-specific AppImage

### Changed

- **Release artifacts now include two Linux AppImage variants**:
  - `Better.IPTV_x.x.x_amd64.AppImage` - Full bundle for Ubuntu/Debian
  - `Better.IPTV_x.x.x_amd64-arch.AppImage` - Arch-compatible (uses system libs)

## [2.3.0] - 2025-12-23

### Added

- **Parental Controls** - Comprehensive content restriction system with PIN protection
  - **PIN Protection**: Secure 4-6 digit PIN with Argon2 hashing
    - Backend: `set_parental_pin`, `verify_parental_pin`, `reset_parental_pin` commands
    - Argon2 password hashing (memory-hard, GPU-resistant)
    - Unique cryptographic salt per PIN
  - **Manual Channel Blocking**: Select specific channels to block
    - Virtualized channel selection modal for performance with 10,000+ channels
    - Search and bulk select/deselect functionality
    - Blocked channels stored as JSON array in settings
  - **Auto-Detection**: Automatic blocking of adult content
    - Regex patterns for +18, XXX, Adult, Erotic, Porn markers
    - Configurable toggle in Settings
  - **Category Blocking**: Block entire channel categories at once
  - **Three Visibility Modes**:
    - Hide: Blocked channels completely filtered from list (default)
    - Lock Icon: Shows channel with lock icon overlay (clickable to unlock)
    - Blur: Shows blurred channel with lock icon (clickable to unlock)
  - **PIN Verification Before Playback**: Blocked channels require PIN before streaming
    - Click on blocked channel (or lock overlay) triggers PIN modal
    - Correct PIN unlocks and starts playback
    - Incorrect PIN shows error, prevents playback
  - **Secure PIN Reset**: Must verify current PIN before resetting parental controls
  - **Session-Based Unlock**: Temporarily unlock with PIN (resets on app restart)
  - **Filter Integration**: Parental filter applied between category and search filters
  - Implementation:
    - Backend: 6 new Tauri commands in `src-tauri/src/commands.rs` (~140 lines)
    - Database: `delete_setting()` helper function
    - Frontend: Extended Zustand store with parental state
    - Utilities: `src/lib/parentalControls.ts` - Detection and filtering logic
    - Modals: `PinEntryModal.tsx`, `ChannelBlockingModal.tsx`
    - UI: Comprehensive Parental Controls section in Settings
    - Visual: Lock/blur overlay system in `ChannelCard.tsx`

- **Bundled MPV for Windows** - MPV player now included in Windows installer
  - Windows installer size increased from ~6MB to ~100MB
  - Latest MPV Windows build bundled in `resources/mpv/` directory
  - MPV uses date-based builds (format: `mpv-x86_64-YYYYMMDD-git-HASH.7z`)
  - Automatic fallback to system MPV if bundled version fails
  - Eliminates need for manual MPV installation on Windows
  - Implementation:
    - `scripts/download-mpv.sh`: Downloads MPV Windows build (supports version argument)
    - `src-tauri/tauri.conf.json`: Bundles MPV in Windows resources
    - `src-tauri/src/mpv/player.rs`: `get_mpv_path()` checks bundled path first on Windows
    - `.github/workflows/release.yml`: Downloads MPV during Windows build
  - macOS and Linux still use system MPV (via Homebrew/package managers)

### Changed

- **Modal System - Replaced native browser dialogs**
  - Created reusable modal components: `ConfirmationModal.tsx` and `ErrorModal.tsx`
  - Replaced all `window.confirm()` and `alert()` calls across the application
  - Affected components:
    - `Settings.tsx`: PIN reset confirmation, save error handling
    - `ProfileManager.tsx`: Profile operations errors (5 instances)
    - `ChannelBlockingModal.tsx`: Save error handling
  - Features:
    - Consistent styling with app theme (light/dark mode support)
    - Customizable titles, messages, and button labels
    - Danger variant for destructive actions (red styling with AlertTriangle icon)
    - Proper z-index layering for nested modals
  - Implementation:
    - `ConfirmationModal`: Supports danger/primary variants, custom button text
    - `ErrorModal`: Red AlertCircle icon, single action button

- **EPG URL Settings - Removed hardcoded default**
  - EPG URL field now starts empty instead of pre-filled with `https://iptv-epg.org/files/epg-se.xml.gz`
  - Added helpful recommendation text with clickable link to iptv-epg.org
  - Prevents confusion for users whose Xtream providers include EPG data
  - Implementation: `Settings.tsx` lines 39-40 (state initialization) and lines 246-256 (help text)

- **MPV Path Resolution (Windows)** - New platform-specific logic
  - Windows: Checks `resources/mpv/mpv.exe` first, falls back to system PATH
  - macOS/Linux: Uses system MPV only (unchanged behavior)

### Performance

- **Channel Blocking Modal Optimization** - Virtualized rendering for large channel lists
  - Uses `@tanstack/react-virtual` for efficient DOM rendering
  - Renders only ~10-15 visible items instead of all channels
  - Smooth scrolling and instant search with 10,000+ channels
  - 68px estimated item height with 5-item overscan buffer

### Refactored

- **Rust Backend Architecture** - Comprehensive code organization refactoring for maintainability and testability

  **Commands Layer Reorganization**
  - Split monolithic `commands.rs` (668 lines) into 7 focused command modules:
    - `commands/playback.rs` - MPV playback control (59 lines)
    - `commands/playlist.rs` - M3U and Xtream playlist management (215 lines)
    - `commands/channel.rs` - Channel queries and favorites (52 lines)
    - `commands/epg.rs` - EPG data fetching (50 lines)
    - `commands/series.rs` - Series/VOD playback (118 lines)
    - `commands/settings.rs` - Settings and profile management (60 lines)
    - `commands/parental.rs` - Parental controls (130 lines)
  - All commands maintain identical signatures - zero breaking changes
  - Clear module boundaries with `commands/mod.rs` re-exporting all commands

  **Database Layer Separation**
  - Split `db/operations.rs` into focused CQRS pattern:
    - `db/queries.rs` - All SELECT queries (read operations, 420 lines)
      - Functions: `get_playlists`, `get_channels`, `search_channels`, `get_favorites`, `get_setting`, `get_multiple_settings`, `get_channel_groups`
    - `db/mutations.rs` - All INSERT/UPDATE/DELETE (write operations, 349 lines)
      - Functions: `create_playlist`, `delete_playlist`, `rename_playlist`, `create_channels_batch`, `toggle_favorite`, `set_setting`, `delete_setting`, `update_channel_epg_ids`
  - 35 unit tests for database operations

  **Domain Business Logic Extraction**
  - Created 5 new domain modules for pure business logic (sync, no database, no async):
    - `playlist_domain/mod.rs` (342 lines, 11 tests)
      - Validation: `validate_playlist_name`, `validate_playlist_source`, `validate_xtream_credentials`
      - Construction: `build_m3u_playlist`, `build_xtream_playlist`
      - Utilities: `assign_playlist_id_to_channels`, `batch_channels` (with `DEFAULT_BATCH_SIZE = 1000`)
    - `channel_domain/mod.rs` (437 lines, with planned filter/sort functions)
      - Validation: `validate_search_query`, `validate_content_type`, `validate_playlist_id`, `validate_channel_id`
      - Filtering: `filter_by_content_type`, `filter_favorites`, `filter_by_playlist`, `filter_by_group` (planned)
      - Sorting: `sort_by_name`, `sort_by_order`, `sort_by_category_order` (planned)
      - Search: `normalize_search_query`, `matches_search_query` (planned)
    - `epg_domain/mod.rs` (157 lines, 13 tests)
      - Validation: `validate_epg_url`, `validate_channel_epg_id`
      - Utilities: `normalize_epg_url`, `is_gzipped_url`
    - `series_domain/mod.rs` (219 lines, 14 tests)
      - Types: `PlaylistEpisode` struct
      - Validation: `validate_server_url`, `validate_credentials`, `validate_episodes`
      - URL Building: `build_episode_urls`
    - `parental_domain/mod.rs` (247 lines, 14 tests)
      - PIN Security: `validate_pin`, `hash_pin`, `verify_pin_hash` (Argon2)
      - Filtering: `is_adult_content`, `should_block_channel` (planned)
  - Extracted playback domain (Week 2, Day 6):
    - `playback/mod.rs` - Business logic orchestration (54 lines)
      - Functions: `play_channel`, `stop`, `is_playing`, `check_mpv_installed`
    - `playback/mpv.rs` - MPV player integration (unchanged location, enhanced validation)
  - All commands updated to delegate business logic to domain modules

  **Code Quality & Security**
  - Fixed ALL 19 clippy warnings:
    - 17 dead code warnings (planned functions marked with `#[allow(dead_code)]`)
    - 1 unnecessary lazy evaluation (`or_else` → `or`)
    - 2 bool assert comparisons (`assert_eq!(x, true)` → `assert!(x)`)
  - Comprehensive URL validation in all domains:
    - EPG: `http://` or `https://` validation, whitespace trimming
    - Series: Server URL and credentials validation
    - Playlist: M3U source and Xtream credentials validation
    - MPV: Multi-protocol support (http, https, rtsp, rtmp, rtp, udp)
  - Security enhancements:
    - Shell injection protection in `playback/mpv.rs` (blocks `, $, ;, |, &, \n)
    - URL length limits (4096 characters max)
    - Credential masking in logs (`password=***REDACTED***`)

  **Testing & Documentation**
  - Test suite expanded: 35 → 93 tests (+165% increase)
  - All domain modules have comprehensive unit tests
  - Zero compilation errors, zero clippy warnings
  - All 93 tests passing (verified with `cargo test --lib`)

  **Benefits**
  - **Maintainability**: Largest file reduced from 668 to ~215 lines (68% reduction)
  - **Testability**: Business logic testable without Tauri/database/async
  - **Separation of Concerns**: Commands (async/IO) vs Domains (sync/logic)
  - **Code Reuse**: Domain functions usable across multiple commands
  - **Developer Experience**: Idiomatic Rust patterns, clear module boundaries
  - **Zero Regressions**: All Tauri commands maintain identical signatures

### Improved

- **Settings UI - Tab-based Navigation**
  - Replaced long scrolling form with clean tab-based layout
  - Four organized tabs: General (EPG, Theme, Language), Playback (Hardware Acceleration), Parental (All parental controls), Profiles (Profile Manager)
  - Keyboard shortcuts: Ctrl+1 (General), Ctrl+2 (Playback), Ctrl+3 (Parental), Ctrl+4 (Profiles)
  - Fixed content height (`min-h-[700px]`) eliminates jumping when switching tabs
  - Modern design with border-bottom navigation instead of filled backgrounds
  - Active tab indicated by blue underline (`border-blue-600`)
  - Improved organization reduces cognitive load: ~175 lines per tab vs 574 all at once
  - Implementation:
    - New components: `src/components/ui/tabs.tsx` (Radix UI Tabs primitives)
    - New utility: `src/lib/utils.ts` (classname merging with `clsx` + `tailwind-merge`)
    - Dependencies: `@radix-ui/react-tabs`, `clsx`, `tailwind-merge`
    - Controlled tab state with keyboard event listener for shortcuts
    - File: `src/components/Settings.tsx` (~580 lines)

### Fixed

- **Parental Controls - Auto-detect now actually blocks channels**
  - Auto-detect toggle now scans all channels and adds adult content to blocked list when saving settings
  - Previously only filtered at runtime without persisting to blocked channels list
  - Now logs: `"Auto-detect found X additional adult channels"`
  - Implementation: `Settings.tsx` handleSave() scans channels using `isAdultContent()` when auto-detect enabled

- **Parental Controls - Visibility modes now work correctly**
  - "Lock Icon" and "Blur" modes now show channels with visual overlay
  - Previously all blocked channels were hidden regardless of visibility mode
  - Filter now only hides channels when `parentalVisibility === 'hide'`
  - Implementation: `MainScreen.tsx` line 110 - Added visibility mode check to parental filter

- **Parental Controls - Lock overlay now clickable**
  - Click anywhere on locked channel card to trigger PIN verification
  - Added visual hover feedback (opacity change) to indicate clickability
  - Tooltip: "Click to unlock with PIN"
  - Implementation: `ChannelCard.tsx` - Added onClick handler to parental overlay div

- **PIN Modal - State reset between uses**
  - PIN modal now resets all state (PIN input, error, isSubmitting) when reopened
  - Previously would show "Processing..." if reopened after successful verification
  - Added useEffect hook that resets state when `isOpen` changes to true
  - Also updated `resetForm()` to include `isSubmitting` state
  - Implementation: `PinEntryModal.tsx` lines 27-36 and line 86

## [2.2.0] - 2025-12-17

### Added

- **Category Quick-Access Bar** - New horizontal scrollable bar for filtering by provider categories
  - Backend: `get_channel_groups()` function in `src-tauri/src/db/operations.rs`
  - Tauri command: `get_channel_groups(playlist_id, content_type?)` returns unique categories
  - Frontend: New `CategoryBar` component with chip-style buttons
  - Zustand store: Added `categoryFilter`, `categories`, `setCategoryFilter`, `setCategories`
  - Auto-fetches categories when content type tab changes
  - Filter resets to "All" when switching content type tabs
  - Supports filtering within Live TV, Movies, and Series tabs independently

- **Provider Category Ordering** - Categories now display in the provider's original order
  - New `category_order` column in channels table stores provider's category position
  - Xtream API categories are fetched and indexed before streams
  - Database migration auto-adds column for existing installations
  - Categories sorted by `MIN(category_order)` instead of alphabetically

- **Category Tests** - 2 new Rust unit tests for `get_channel_groups()` function

### Changed

- Channel filtering logic now includes category filter layer between content type and search

### Fixed

- **Xtream Category Names** - Fixed missing category names from Xtream API
  - Xtream API returns `category_id` in streams but not `category_name`
  - Now fetches categories separately (`get_live_categories`, `get_vod_categories`, `get_series_categories`)
  - Builds category ID → name map before processing streams
  - Users need to re-import playlist for categories to appear

## [2.1.1] - 2025-12-02

### Added

- **Typed Error System (Rust)** - New `AppError` enum in `src-tauri/src/error.rs`
  - Structured error types: `Database`, `Http`, `InvalidInput`, `PlaylistNotFound`, `ChannelNotFound`, `Mpv`, `Parse`, `Epg`, `Io`, `Config`
  - JSON-serializable with `thiserror` + `serde` integration
  - All Tauri commands now return `Result<T, AppError>` instead of `Result<T, String>`
  - Input validation on all commands

- **Frontend Error Handling**
  - `src/types/errors.ts`: TypeScript types matching Rust `AppError`
  - `src/hooks/useErrorHandler.ts`: Toast-based error display with auto-dismiss
  - `SectionErrorBoundary` component for granular error isolation

- **Extracted React Hooks** - Improved code organization
  - `useChannelFilter`: Channel filtering and search logic
  - `useChannelPlayback`: MPV playback control
  - `useEpgData`: EPG fetching with automatic refresh

- **Extracted UI Components**
  - `ChannelCard`: Individual channel display
  - `ChannelHeader`: Page header with playlist info
  - `SearchBar`: Search input with keyboard handling
  - `ContentTypeTabs`: Live/VOD/Series tab navigation
  - `NowPlayingBar`: Current playback status display

- **Database Performance Indexes**

  ```sql
  CREATE INDEX idx_channels_playlist_id ON channels(playlist_id);
  CREATE INDEX idx_channels_epg_id ON channels(epg_id);
  CREATE INDEX idx_watch_history_channel_id ON watch_history(channel_id);
  ```

- **Test Coverage** - 76 automated tests total
  - 32 Rust unit tests (database operations, MPV player, error handling)
  - 44 Frontend tests (error types, hooks, component behavior)

### Changed

- **MPV Player Refactoring** (`src-tauri/src/mpv/player.rs`)
  - Extracted helper methods: `apply_default_args()`, `apply_playback_options()`, `log_command()`, `spawn_mpv()`
  - New `MpvPlaybackOptions` struct for cleaner API
  - ~40% reduction in code duplication

- **MainScreen Component** - Reduced from 800+ to ~400 lines through hook extraction

### Fixed

- Channel ID handling for virtual/temporary channels (now uses `id: -1`)
- Error messages now display Swedish translations for known error types

### Technical Debt

- Consolidated 15+ `.map_err(|e| e.to_string())` patterns into typed errors
- Merged 3 overlapping EPG `useEffect` hooks into single `useEpgData` hook
- Removed string-based error propagation throughout Rust backend

## [2.1.0] - 2025-11-21

### Added

- **Multi-Profile System** - Manage multiple IPTV playlists as profiles
  - Card-based UI in Settings for easy profile management
  - Create, rename, delete, and switch between profiles
  - Active profile indication with visual badge (blue highlight)
  - Automatic profile switching with channel reload
  - Setup component reusable as modal for creating profiles within Settings
  - Automatic migration for existing users (first playlist becomes active profile)
  - Warning modal when attempting to delete the last profile
  - Seamless profile switching preserves EPG and favorites data

- **Language Settings** - Choose default audio and subtitle languages from 19 supported languages
  - Settings stored as ISO language codes for MPV integration
  - Dropdown selectors in Settings > Language Settings
  - Languages: Swedish, English, Norwegian, Danish, Finnish, German, French, Spanish, Italian, Portuguese, Dutch, Polish, Russian, Arabic, Turkish, Japanese, Chinese, Korean, and "Original"
  - MPV receives `--alang=` and `--slang=` parameters for each stream

- **Comprehensive Logging System** - Persistent application logging for troubleshooting
  - Backend: `tauri-plugin-log` with automatic file rotation
  - Frontend: Unified logging across TypeScript/React components
  - Log files stored at platform-specific locations:
    - Linux: `~/.local/share/better-ip-tv/logs/better-ip-tv.log`
    - Windows: `%APPDATA%\com.m0s.better-ip-tv\logs\better-ip-tv.log`
    - macOS: `~/Library/Application Support/com.m0s.better-ip-tv/logs/better-ip-tv.log`
  - Debug level in development, Info level in production
  - 10MB file rotation with 1 archived log retained

- **EPG Fetch Optimization** - Conditional EPG fetching
  - Only fetches EPG data when URL actually changes
  - Prevents unnecessary network requests when saving other settings
  - Added debug logging to track EPG fetch decisions

- **Responsive Grid Layout** - Dynamic card layout that adapts to screen size
  - Cards scale automatically based on viewport dimensions
  - Columns adjust from 2 (mobile) to 7 (4K displays)
  - Card height optimized to show ~4 rows on any screen
  - Improved space utilization on large monitors
  - Smooth resize handling with debounced updates

### Fixed

- **Wayland/Hyprland Compatibility** - Resolved EGL_BAD_PARAMETER crash on Wayland systems
  - Pinned WebKit2GTK to stable version 2.44.1 in GitHub Actions build pipeline
  - Fixes compatibility issues on Arch Linux with Hyprland and other Wayland compositors

- **Dropdown Dark Mode Styling** - Fixed dropdown menu colors in dark theme
  - Added `dark:[color-scheme:dark]` CSS property to properly style native select elements
  - Dropdown now respects dark theme in all browsers

- **Default Tab Selection** - Live TV tab now selected by default
  - Changed default content type filter from "All" to "Live" for better UX
  - Users see live channels immediately when opening the app

- **Non-Functional Setting Removed** - Removed "Remember Position" setting
  - Setting did nothing due to MPV being started with `--no-resume-playback` flag
  - Cleaned up associated MPV flags

- **Credential Masking in Logs** - Sensitive data protection for bug reports
  - Masks Xtream username and password parameters in MPV logs
  - Prevents accidental credential leakage when sharing log files in issue reports
  - Uses regex to replace credentials with `***` while preserving log structure

- **Custom HTTP User-Agent** - Improved provider compatibility
  - All external HTTP requests now use proper user-agent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Better-IPTV/2.1.0`
  - Shared HTTP client with connection pooling and reasonable timeouts (30s default)
  - Centralized HTTP client management for consistency
  - Prevents potential provider blocking of generic `reqwest/0.12.x` user-agent

### Changed

- Replaced all console logging with persistent file logging
  - Frontend: `console.*` → `logger.*` (23 replacements)
  - Backend: `println!`/`eprintln!` → log macros (27 replacements)

## [2.0.1] - 2025-11-15

### Fixed

- Version bumping in build pipeline
- AppImage permissions issue
- EGL display errors on Wayland systems

## [2.0.0] - 2025-11-10

### Added

- Initial stable release
- M3U/M3U8 playlist import
- Xtream Codes API support
- EPG (Electronic Program Guide) integration
- Live TV, Movies (VOD), and TV Series support
- Dark/light theme
- Favorites system
- Cross-platform support (Linux, Windows, macOS)
- GitHub Actions CI/CD
- AUR (Arch User Repository) package

[2.2.0]: https://github.com/mewset/better-ip-tv/compare/v2.1.1...v2.2.0
[2.1.1]: https://github.com/mewset/better-ip-tv/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/mewset/better-ip-tv/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/mewset/better-ip-tv/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/mewset/better-ip-tv/releases/tag/v2.0.0
