<div align="center">
  <img src="src/assets/logo/logo-256.png" alt="Better IPTV Logo" width="200"/>

# Better IPTV

**A dark, content-first IPTV player for Linux, Windows and macOS**

[![Test Build](https://github.com/mewset/better-iptv/workflows/Test%20Build/badge.svg)](https://github.com/mewset/better-iptv/actions)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20%7C%20macOS-blue.svg)](#-installation)
[![AUR](https://img.shields.io/aur/version/better-iptv?logo=archlinux&label=AUR)](https://aur.archlinux.org/packages/better-iptv)
[![License: GPL v2](https://img.shields.io/badge/License-GPL%20v2-blue.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-better--iptv.vercel.app-informational)](https://better-iptv.vercel.app)

[Website](https://better-iptv.vercel.app) • [What you get](#-what-you-get) • [Installation](#-installation) • [Getting started](#-getting-started) • [FAQ](#-faq) • [Contributing](#-contributing)
</div>

> **Note:** Better IPTV is a player, not a provider. It plays the playlists you bring. You are responsible for following your provider's terms and your local laws.

> **One developer, zero revenue.** Better IPTV is free and open source, built in spare time. If you use it often, [a monthly sponsorship](https://github.com/sponsors/mewset) keeps it going ([other ways to support](#-support-the-project)).

<div align="center">
  <img src="resources/screenshots/movies.webp" alt="Movies section with a Recently added banner and a grid of posters" width="960"/>
</div>

---

## 📺 What is Better IPTV?

Better IPTV is a desktop app for watching IPTV: live channels, movies and series from an M3U playlist or an Xtream Codes provider. It keeps everything on your computer, plays video through MPV, and stays quick even with a playlist of 150,000 channels.

- **Made to browse.** Posters, ratings and plots from TMDB, a TV guide, and a dark interface built around the content rather than around menus.
- **Made to keep private.** Your playlists, credentials and history never leave your machine. The app only talks to an outside service when a feature needs it, and [Privacy](#-privacy) lists every one of them.
- **Made to last.** One SQLite file holds your data. Delete it and the app is back to first launch. Nothing phones home.

---

## ✨ What you get

### Live TV

- Channels grouped the way your provider groups them, with a category bar for quick filtering and a Favorites section for the ones you actually watch
- The current and next programme on every channel card, with a progress line showing how far the programme has come
- A **TV Guide** (press `G`): what is on now and next across your channels, with a "Watch now" button on any programme
- A missing or broken channel logo is replaced with one from the open [iptv-org](https://github.com/iptv-org/database) database (can be turned off)

<img src="resources/screenshots/live-tv.webp" alt="Live TV grid with programme names and progress lines" width="720"/>&nbsp;<img src="resources/screenshots/guide.webp" alt="TV Guide with a now line" width="720"/>

### Movies and series

- Real posters, year and rating on every card, fetched from [TMDB](https://www.themoviedb.org/)
- A **Home page** with "Our pick of the day" and daily genre slideshows of the best-rated movies and series in your playlist (needs your own TMDB key with the background scan on, see the FAQ)
- A **detail page** for each title: backdrop, plot, cast, a trailer link, and for series the seasons and episodes
- **Series playback that queues the rest of the season**, for Xtream and for M3U playlists that name their episodes (`Show S01E02`, `Show 1x02`, `Show Season 1 Episode 2`)
- A "Recently added" banner at the top of Movies and Series, showing the newest title your provider added
- Wrong poster? "Wrong title?" on the detail page lets you pick the right match, or mark a title as not on TMDB

<img src="resources/screenshots/movie-detail.webp" alt="Movie detail page with backdrop, plot, cast and a trailer button" width="720"/>&nbsp;<img src="resources/screenshots/series-detail.webp" alt="Series detail page with seasons" width="720"/>

<img src="resources/screenshots/home.webp" alt="Home page with a greeting, the pick of the day and a genre slideshow" width="960"/>

### Search and navigation

- Search across everything (press `/`), instant even on huge playlists
- A side rail for Home (when you use your own TMDB key with the background scan on), Live TV, Movies, Series, Favorites and the TV Guide; search and the profile switcher at the top
- Keyboard shortcuts for the things you do all the time (see below)

<img src="resources/screenshots/search.webp" alt="Search results mixing series and movies, each with its poster, year and rating" width="720"/>

### Profiles

- One profile per playlist or provider; switch between them from the top-right menu, and add a new one from the same place
- Each profile keeps its own favorites, pinned categories, TV guides and playlist refresh

### Parental controls

- A 4–6 digit PIN, hashed with Argon2, that locks the controls
- Block channels by hand, or let the app pick out adult content by its labels
- Blocked channels can be hidden, shown with a lock, or blurred; a locked one plays after the PIN

### Playback

- MPV does the playing: hardware acceleration, every codec, HLS, RTSP and RTMP streams
- Choose the video renderer, deinterlacing, start volume, fullscreen at start and how many seconds to buffer
- Preferred audio and subtitle languages (18 languages), passed to MPV for every stream
- The User-Agent you pick in Settings → General (TiviMate, VLC or your own) goes out with every stream too, for providers that only accept known players
- If a stream cannot be played, the app tells you instead of doing nothing

### Looks

- Light or dark after your system, or the one you pick in Settings → General
- New fonts, a floating now-playing dock, and a colour-bar placeholder for channels without a logo

---

## 📥 Installation

### 1. MPV

Better IPTV plays video through [MPV](https://mpv.io/), in its own window.

**Windows:** nothing to do. MPV is included in the installer.

**Linux and macOS:** install MPV first.

```bash
sudo apt install mpv      # Ubuntu/Debian
sudo pacman -S mpv        # Arch Linux
sudo dnf install mpv      # Fedora
brew install mpv          # macOS
```

### 2. Better IPTV

Download from [Releases](https://github.com/mewset/better-iptv/releases/latest):

| Platform              | File                                                                        |
| --------------------- | --------------------------------------------------------------------------- |
| Windows               | `Better.IPTV_<version>_x64-setup.exe` (or the `.msi`)                       |
| Ubuntu/Debian         | `Better.IPTV_<version>_amd64.deb` or `Better.IPTV_<version>_amd64.AppImage` |
| Fedora/RHEL           | `Better.IPTV-<version>-1.x86_64.rpm`                                        |
| Arch/Manjaro          | AUR (below), or `Better.IPTV_<version>_amd64-arch.AppImage`                 |
| macOS (Apple Silicon) | `Better.IPTV_<version>_aarch64.dmg`                                         |

**Arch/Manjaro via the AUR:**

```bash
yay -S better-iptv-bin   # prebuilt
yay -S better-iptv       # meta-package, pulls in better-iptv-bin
```

<details>
<summary><strong>Two AppImages, which one?</strong></summary>

The standard AppImage bundles WebKit libraries built on Ubuntu. On a distro with a current `webkit2gtk` (Arch, Manjaro, Fedora) those clash, and the app opens a white window or dies with `Could not create default EGL display`. The `-arch` AppImage uses your system's `webkit2gtk` instead, so despite the name it is the right file on any distro with recent libraries.

It bundles nothing, so it needs `webkit2gtk-4.1`, `gtk3` and `mpv` from your distro, and tells you if they are missing:

```bash
sudo pacman -S webkit2gtk-4.1 gtk3 mpv      # Arch/Manjaro
sudo dnf install webkit2gtk4.1 gtk3 mpv     # Fedora

chmod +x Better.IPTV_*_amd64-arch.AppImage
./Better.IPTV_*_amd64-arch.AppImage
```

</details>

---

## 🚀 Getting started

### Add your playlist

The first screen asks for one playlist. Give it a name, then either:

- **M3U:** paste the playlist URL, or the path to a `.m3u` file on your computer
- **Xtream Codes:** enter the server URL, username and password from your provider

Click **Import playlist**. Live TV, Movies and Series import together. More playlists can be added later from the profile menu in the top-right corner.

### Watch

- Pick a section in the side rail, use the category bar to narrow it down, or press `/` and type
- Click a channel to play it. MPV opens in its own window; the app shows what is playing in a dock at the bottom
- Click a movie or series to open its detail page, then **Play** (or **Play S1 E1** for a series). The rest of the season queues automatically
- Hover a card and click the star to add it to Favorites

### The programme guide

Each profile has its own guides. An Xtream provider's guide is set up on its own when you add the playlist. For an M3U playlist, or to add a second guide, open **Settings → EPG** and add an XMLTV address. The app refreshes the guides every six hours while it runs, and **Settings → EPG** shows when each one was last updated and why an update failed.

- **Times off by an hour or two?** Every guide has a time correction. Shift it in half-hour steps, or, if the guide writes your local time but labels it as UTC (a common provider mistake), turn on **Treat the guide's times as this computer's local time** under Advanced, which also follows daylight saving. Neither needs a new download.
- **A channel shows no guide, or the wrong one?** Channels are matched to the guide by their EPG id, or by name when they have no id at all. **Settings → EPG** shows how many are matched, and **Fix a channel…** lets you pick a channel's guide yourself.

### Posters and details

TMDB metadata is on from the start and needs no account. Under **Settings → Metadata** you can:

- turn it off, if you would rather not have titles looked up
- choose the language for plots and titles
- add your **own TMDB API key** (free at [themoviedb.org](https://www.themoviedb.org/settings/api)), which also unlocks fetching details for your whole library in the background
- turn off **channel logos from iptv-org**, the replacements for missing or broken channel logos

When metadata is on, the app sends the names of your movies and series to TMDB to find them, and nothing else.

<img src="resources/screenshots/settings-metadata.webp" alt="Settings, Metadata section" width="720"/>

---

## ⌨️ Keyboard shortcuts

| Key                     | Action                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `Space`                 | Stop playback; on a focused button, press that button                                      |
| `/`                     | Focus the search box                                                                       |
| `↓` in the search box   | Go to the first result                                                                     |
| `←` `→` `↑` `↓`         | Move through channels, movies and series                                                   |
| `Home` / `End`          | First or last in the row (`Ctrl` for the whole list)                                       |
| `Page Up` / `Page Down` | Move one screen up or down                                                                 |
| `Enter`                 | Play or open the highlighted item                                                          |
| `G`                     | Open or close the TV Guide                                                                 |
| `Escape`                | Clear the search, then close the guide, a detail page or Settings; otherwise stop playback |
| `Ctrl+1` … `Ctrl+7`     | Jump between Settings sections                                                             |

For controls inside the video window (fullscreen, volume, seeking), see the [MPV keyboard reference](https://mpv.io/manual/stable/#keyboard-control).

---

## 🔒 Privacy

Everything Better IPTV knows about you is in one SQLite file on your computer (locations below). There is no account, no telemetry and no analytics.

These are all the network requests the app makes:

| To                      | What                                                            | When                                                           |
| ----------------------- | --------------------------------------------------------------- | -------------------------------------------------------------- |
| Your provider           | Playlist, guide, streams                                        | Always                                                         |
| Guide addresses you add | The guide                                                       | Every six hours while that guide is on                         |
| TMDB                    | The names of your movies and series                             | While metadata is on (default), never for live channels        |
| Better IPTV website     | A request for the shared TMDB key; only the app version is sent | Once a day while metadata is on, never if you use your own key |
| iptv-org                | A download of their public logo list; nothing about you is sent | At most once a week, can be turned off in Settings → Metadata  |
| GitHub                  | A version check                                                 | Once a day, can be turned off in Settings → General            |

Channel logos load straight from the addresses in your playlist. A replacement logo loads from the address the iptv-org list gives for it. Those are other people's servers, and like any image on the web, they see your IP address when a logo loads.

Your provider credentials are stored locally and masked in the log file, so a log is safe to attach to a bug report.

---

## ❓ FAQ

<details>
<summary><strong>Why does video open in a separate window?</strong></summary>

Because MPV plays it. That is what gives you every codec, hardware acceleration and MPV's own controls. The app window stays for browsing; the video window is MPV's.
</details>

<details>
<summary><strong>MPV does not open</strong></summary>

On Linux and macOS MPV has to be installed (`mpv --version` should print a version). On Windows it is bundled, so this should not happen; if it does, file a bug with your log.
</details>

<details>
<summary><strong>No guide data on a channel</strong></summary>

A profile needs a guide (set up on its own for Xtream, added in **Settings → EPG** for M3U) that has been downloaded (**Update** in Settings → EPG). Then the channel must match a channel in that guide: by its EPG id (`tvg-id` in an M3U), or by name if it has no id. A channel whose id the guide does not know stays empty rather than getting a guess. Settings → EPG shows how many channels are matched, and **Fix a channel…** lets you pick the guide channel yourself. Cards update as soon as the guide or a match changes.
</details>

<details>
<summary><strong>A movie has no poster, or the wrong one</strong></summary>

No poster means TMDB found nothing for the provider's name of the title; the app keeps the provider's artwork. The wrong poster means it found the wrong title. Open the title and use **Wrong title?** to search TMDB yourself, or mark it as not on TMDB.
</details>

<details>
<summary><strong>Do I need a TMDB account?</strong></summary>

No. The app ships with a shared key that covers normal browsing. Your own key (free) is only needed for the Home page, which wants the whole library fetched in the background, or if the shared key ever stops working.
</details>

<details>
<summary><strong>I can't see the Home tab</strong></summary>

Home only shows up when the app has ratings for your whole library, which the shared key is not meant to carry. Under **Settings → Metadata**, add your own TMDB API key (free at [themoviedb.org](https://www.themoviedb.org/settings/api)), press **Test**, and turn on **Fetch details for the whole library in the background**. Home appears in the side rail right away and fills in as the scan runs; a large library takes a while, and the page tells you how far it has come. Turning the scan or the key off hides Home again.
</details>

<details>
<summary><strong>How many channels can it handle?</strong></summary>

Playlists of 150,000+ channels have been used during development without trouble. The grid only renders what is on screen.
</details>

<details>
<summary><strong>I stop a channel, start another and get "The provider refused the stream"</strong></summary>

The full message is _Couldn't play …. The provider refused the stream, maybe because your line is already in use._ Many providers allow one stream per line and count the previous one as open for a little while after you stop it, so quick zapping trips the limit. Some of them are more generous with players they recognise. Go to **Settings → General → User-Agent** and pick **TiviMate** or **VLC**; the app then identifies itself as that player for playlist downloads, the guide and every stream. If that does not help, wait half a minute between channels or ask your provider how many connections your line allows.
</details>

<details>
<summary><strong>Does it work with a VPN?</strong></summary>

Yes. Turn the VPN on before you start a stream.
</details>

<details>
<summary><strong>Can I play local video files?</strong></summary>

No. Better IPTV is for streams. MPV itself plays local files well.
</details>

<details>
<summary><strong>I forgot my parental PIN</strong></summary>

Delete `better-ip-tv.db` from the data folder below and add your playlist again. There is no recovery by design.
</details>

---

## 🛠️ Troubleshooting

**Channels buffer.** It is usually the provider's server. Try another channel, and raise the buffer in Settings → Playback → Cache.

**Series missing after an Xtream import.** Not every provider offers series through the API. Check your credentials and refresh the playlist from Settings → Profiles.

**The app does not start.**

- Linux: `chmod +x` the AppImage. A white window or an `EGL_BAD_PARAMETER` crash means you want the `-arch` AppImage (see Installation)
- Windows: check that Windows Defender did not quarantine it
- macOS: allow the app under System Settings → Privacy & Security. If macOS only offers to move it to the Trash, run `xattr -dr com.apple.quarantine "/Applications/Better IPTV.app"` in Terminal

**Scrolling stutters on Linux.** The app turns off WebKit's DMA-BUF renderer by default, because on some systems it leaves the window blank. You can try it by starting the app with `WEBKIT_DISABLE_DMABUF_RENDERER=0`, e.g. `WEBKIT_DISABLE_DMABUF_RENDERER=0 ./Better.IPTV_*.AppImage`. Scrolling may get smoother, but on some systems it causes flicker or a blank window; if so, go back to the default.

**Where your files are**

|         | Data (`better-ip-tv.db`)                              | Log (`better-ip-tv.log`)                    |
| ------- | ----------------------------------------------------- | ------------------------------------------- |
| Linux   | `~/.local/share/com.m0s.better-ip-tv/`                | `~/.local/share/com.m0s.better-ip-tv/logs/` |
| Windows | `%APPDATA%\com.m0s.better-ip-tv\`                     | `%LOCALAPPDATA%\com.m0s.better-ip-tv\logs\` |
| macOS   | `~/Library/Application Support/com.m0s.better-ip-tv/` | `~/Library/Logs/com.m0s.better-ip-tv/`      |

Settings → About has an **Open logs folder** button.

---

## 🤝 Contributing

Bug reports, feature ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the development setup and the rules for PRs.

- [Report a bug](https://github.com/mewset/better-iptv/issues/new)
- [Suggest a feature](https://github.com/mewset/better-iptv/issues/new)
- [Discussions](https://github.com/mewset/better-iptv/discussions), where every release is announced

Built with Rust, [Tauri](https://tauri.app/), React and [MPV](https://mpv.io/).

---

## 📝 Changelog

[CHANGELOG_USER.md](CHANGELOG_USER.md) lists what changed in each version, in plain words.

---

## 📄 License

[GNU General Public License v2.0](LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.

---

## 🙏 Acknowledgments

- **[MPV](https://mpv.io/)** for the playback
- **[Tauri](https://tauri.app/)** for the cross-platform shell
- **[TMDB](https://www.themoviedb.org/)** for the posters, plots and cast
- **[Open TV](https://github.com/Fredolx/open-tv)** for showing the way
- Everyone who has filed an issue, reviewed the UI or sent a fix

---

## 💖 Support the project

One developer, zero revenue. Better IPTV has no ads, no subscriptions and no company behind it. If you use it often, a small contribution helps keep it going.

- **GitHub Sponsors** (monthly support helps the most): [github.com/sponsors/mewset](https://github.com/sponsors/mewset)
- **Ko-fi**: [ko-fi.com/mewset](https://ko-fi.com/mewset)
- **PayPal**: [paypal.me/MattiasAndersson59](https://paypal.me/MattiasAndersson59)

**Crypto:** send only on the network listed. Coins sent on any other network, for example ETH on an L2 such as Base or Arbitrum, will not arrive.

| Coin | Network  | Address                                       |
| ---- | -------- | --------------------------------------------- |
| BTC  | Bitcoin  | `bc1qk68zvuc75uzxn2p70se9p6jqrdydjddxk3c4nm`  |
| ETH  | Ethereum | `0xB91e9AB3D1E83eD42a1F71FF09217c8D1dfb557f`  |
| SOL  | Solana   | `x989A2UWTTLrLWRgGR4kqpkQ65FWRqf7EzJ1dqbmNKW` |
| LTC  | Litecoin | `ltc1qyn6nxcydfuxnaclehl538yzdp0xug0e6kcn9na` |
| DOGE | Dogecoin | `DTwQM82aYgLN3bBfQ7YXHU6W8j94o785iZ`          |
