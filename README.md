<div align="center">
  <img src="src/assets/logo/logo-256.png" alt="Better IPTV logo" width="160"/>

# Better IPTV

**A free IPTV player for Linux, Windows and macOS**

[![Test Build](https://github.com/mewset/better-iptv/workflows/Test%20Build/badge.svg)](https://github.com/mewset/better-iptv/actions)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20%7C%20macOS-blue.svg)](#get-started)
[![AUR](https://img.shields.io/aur/version/better-iptv?logo=archlinux&label=AUR)](https://aur.archlinux.org/packages/better-iptv)
[![License: GPL v2](https://img.shields.io/badge/License-GPL%20v2-blue.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-better--iptv.vercel.app-informational)](https://better-iptv.vercel.app)

[Download](https://github.com/mewset/better-iptv/releases/latest) • [Get started](#get-started) • [What you get](#what-you-get) • [Questions](#questions-and-problems) • [Website](https://better-iptv.vercel.app)

</div>

Better IPTV is a desktop app for watching IPTV. You bring the playlist or login from your IPTV provider, and the app turns it into live TV with a TV guide, and movies and series with posters, plots and ratings.

- **Free and open source.** No account, no ads, no subscription.
- **Private.** Your playlists, logins and history stay on your computer. [Privacy](#privacy) lists every connection the app makes.
- **Quick with big playlists.** It stays quick even with 150,000 channels.

> **Better IPTV does not come with any channels.** It plays the playlist or login you get from your provider. You are responsible for following your provider's terms and your local laws.

> **One developer, zero revenue.** Better IPTV is built in spare time. If you use it often, [a monthly sponsorship](https://github.com/sponsors/mewset) keeps it going ([other ways to support](#support-the-project)).

<div align="center">
  <img src="resources/screenshots/movies.webp" alt="Movies section with a banner and a grid of posters" width="960"/>
</div>

---

## Get started

Three steps, and the first one is only for Linux and macOS.

### 1. Install MPV (Linux and macOS)

Better IPTV shows the video in [MPV](https://mpv.io/), a free video player that opens in its own window. **On Windows, MPV comes with the app, so skip to step 2.**

On Linux and macOS, install it first:

```bash
sudo apt install mpv      # Ubuntu, Debian
sudo pacman -S mpv        # Arch, Manjaro
sudo dnf install mpv      # Fedora
brew install mpv          # macOS, with Homebrew (brew.sh)
```

### 2. Download Better IPTV

Pick the file for your system from the [latest release](https://github.com/mewset/better-iptv/releases/latest):

| Your system                          | File to download                                       |
| ------------------------------------ | ------------------------------------------------------ |
| Windows                              | `Better.IPTV_<version>_x64-setup.exe` (or the `.msi`)  |
| macOS on Apple Silicon (M1 or newer) | `Better.IPTV_<version>_aarch64.dmg`                    |
| Ubuntu, Debian                       | `Better.IPTV_<version>_amd64.deb`                      |
| Fedora                               | `Better.IPTV-<version>-1.x86_64.rpm`                   |
| Arch, Manjaro                        | The AUR (below), or `Better.IPTV_<version>_amd64-arch.AppImage` |
| Other Linux                          | One of the two AppImages (see below)                   |

On Arch or Manjaro you can install it from the AUR:

```bash
yay -S better-iptv-bin   # prebuilt
yay -S better-iptv       # meta-package, pulls in better-iptv-bin
```

On macOS, the first start may be blocked. [The app does not start](#installing-and-starting) shows how to allow it.

<details>
<summary><strong>Two AppImages, which one?</strong></summary>

The standard AppImage brings its own copy of the WebKit libraries, built on Ubuntu. On a distro with a newer `webkit2gtk` (Arch, Manjaro, Fedora) those clash, and the app opens a white window or stops with `Could not create default EGL display`. The `-arch` AppImage uses your system's `webkit2gtk` instead, so despite the name it is the right file on any distro with recent libraries.

It brings nothing of its own, so it needs `webkit2gtk-4.1`, `gtk3` and `mpv` from your distro, and tells you if they are missing:

```bash
sudo pacman -S webkit2gtk-4.1 gtk3 mpv      # Arch, Manjaro
sudo dnf install webkit2gtk4.1 gtk3 mpv     # Fedora

chmod +x Better.IPTV_*_amd64-arch.AppImage
./Better.IPTV_*_amd64-arch.AppImage
```

</details>

### 3. Add your playlist

The first time you open the app, it asks for your playlist. Give it a name, then fill in what your provider gave you:

- **A playlist link or file (M3U):** paste the link, or the path to a `.m3u` file on your computer
- **A login (Xtream Codes):** the server address, username and password. If your provider sent one long link instead, paste the whole link and the app fills in the three fields for you

Click **Import playlist**. Live TV, movies and series come in together. Pick a channel and it starts playing.

---

## What you get

### Live TV

<img src="resources/screenshots/live-tv.webp" alt="Live TV grid where every channel card shows what's on now, what's next and a progress bar" width="720"/>

- Every channel shows what's on now, what's next, and how far along the programme is
- Channels are grouped the way your provider groups them. Pin the categories you use most and they stay first in the bar
- Star a channel to add it to Favorites
- Missing or broken channel logos are filled in automatically, from the open [iptv-org](https://github.com/iptv-org/database) database. You can turn this off

### TV Guide

<img src="resources/screenshots/guide.webp" alt="TV Guide with the day's programmes across your channels on one timeline" width="720"/>

- Press `G` from anywhere to see the schedule for all your channels on one timeline, today and the coming days
- Click a programme and press **Watch now** to switch to that channel

### Movies and series

<img src="resources/screenshots/movie-detail.webp" alt="Movie detail page with backdrop, plot, cast and a trailer button" width="720"/>&nbsp;<img src="resources/screenshots/series-detail.webp" alt="Series detail page with seasons and episodes" width="720"/>

- A poster, the year and a rating on every title, from [TMDB](https://www.themoviedb.org/). No account needed
- A banner at the top shows titles from your library that are trending or popular right now
- Sort by name, year, rating or what your provider added last
- A page for each title with the plot, cast and a trailer, and for series every season and episode
- Start an episode and the rest of the season plays after it
- Wrong poster? Press **Wrong title?** on the title's page and pick the right one

### Home

<img src="resources/screenshots/home.webp" alt="Home page with a greeting, the pick of the day and a genre slideshow" width="960"/>

- A pick of the day, and daily genre slideshows of the best-rated movies and series in your playlist
- Home needs your own free TMDB key. [Posters and details](#posters-and-details) shows how to turn it on

### Search

<img src="resources/screenshots/search.webp" alt="Search results with a movie from the library and, below it, movies that are not in the library" width="720"/>

- Press `/` and type. Channels, movies and series in one search, split into Live TV, Movies and Series
- Accents don't matter: "tele" finds "Télé"
- Movies and series your provider doesn't have show up too, further down, so you can save them for later. Not when you search under Live TV

### Watch later

<img src="resources/screenshots/watch-later.webp" alt="Watch later list with titles ready to watch and, greyed out, titles that are not in the library" width="720"/>

- Press the bookmark on a movie or series to save it. Every profile has its own list
- Got a tip about something your provider doesn't have? Search for it and save it anyway. It waits in the list as **Not in library**, and you can play it from there once your playlist has it
- A movie leaves the list when you have watched it

### And more

- **Profiles.** One per provider or playlist, each with its own favorites and pinned categories. Switch or add one from the menu in the top-right corner
- **Parental controls.** A PIN of 4 to 6 digits. Block channels yourself, or let the app find adult channels by their labels. Blocked channels can be hidden, shown with a lock, or blurred
- **Keyboard.** Move through channels, movies and series with the arrow keys and press Enter to play. [All shortcuts](#keyboard-shortcuts)
- **Several channels at once.** Turn on **Allow multiple player windows** in Settings → Playback and each channel opens in its own window
- **Your languages.** Pick your preferred audio and subtitle language in Settings → Playback, and the player chooses those when a stream has them
- **Plays almost anything.** MPV handles every common video format and uses your graphics card
- **Light or dark**, following your system or your own choice

---

## Settings worth knowing

### The TV guide

A provider login (Xtream) brings its own guide, and the app sets it up for you. For an M3U playlist, or to add a second guide, open **Settings → EPG** and add the guide's address (an XMLTV link). A guide you add yourself is used by every profile. If your provider has no guide, the app suggests [iptv-epg.org](https://iptv-epg.org/).

The app updates the guides every six hours while it runs. **Settings → EPG** shows when each guide was last updated, and why an update failed.

- **Times off by an hour or two?** Every guide has a time correction. Shift it in half-hour steps. If the guide writes your local time but labels it wrong (a common provider mistake), turn on **Treat the guide's times as this computer's local time** under Advanced instead, which also follows daylight saving
- **A channel shows no guide, or the wrong one?** Channels are matched to the guide by their EPG id, or by name when they have none. **Settings → EPG** shows how many are matched, and **Fix a channel…** lets you pick a channel's guide yourself

### Posters and details

Posters and details from TMDB are on from the start and need no account. Under **Settings → Metadata** you can:

- turn them off, if you would rather not have titles looked up
- choose the language for plots and titles
- add your **own TMDB API key** (free at [themoviedb.org](https://www.themoviedb.org/settings/api)), which lets the app fetch details for your whole library in the background and turns on Home
- hide the cast on movie and series pages
- turn off the filled-in channel logos

When this is on, the app sends TMDB the names and years of your movies and series to find them, the ones you save in Watch later included, and what you search for, together with the language you chose. The pictures load from TMDB too. Searches under Live TV and in the TV Guide stay in the app. Your login, your playlist and your channel list are never sent.

---

## Keyboard shortcuts

| Key                     | What it does                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `/`                     | Search                                                                                     |
| `↓` in the search box   | Go to the first result                                                                     |
| `←` `→` `↑` `↓`         | Move through channels, movies and series                                                   |
| `Enter`                 | Play or open the highlighted item                                                          |
| `Space`                 | Stop playback; on a highlighted button, press that button                                  |
| `G`                     | Open or close the TV Guide                                                                 |
| `Escape`                | Clear the search, then close the guide, a detail page or Settings; otherwise stop playback |
| `Home` / `End`          | First or last in the row (`Ctrl` for the whole list)                                       |
| `Page Up` / `Page Down` | One screen up or down                                                                      |
| `Ctrl+1` … `Ctrl+7`     | Jump between the sections of Settings                                                      |

In the video window (fullscreen, volume, skipping), MPV's own keys apply: see the [MPV keyboard reference](https://mpv.io/manual/stable/#keyboard-control).

---

## Privacy

There is no account, no telemetry and no analytics. Everything the app knows about you is in one file on your computer ([where your files are](#where-your-files-are)). Delete it and the app is back to its first start.

These are all the connections the app makes:

| To                      | What                                                            | When                                                           |
| ----------------------- | --------------------------------------------------------------- | -------------------------------------------------------------- |
| Your provider           | Playlist, guide, streams                                        | Always                                                         |
| Guide addresses you add | The guide                                                       | Every six hours while that guide is on                         |
| TMDB                    | The names and years of your movies and series, and what you search for | While posters and details are on (default), never your channel list, or searches under Live TV and in the TV Guide |
| Better IPTV website     | A request for the shared TMDB key; only the app version is sent | Once a day while posters and details are on, never if you use your own key |
| iptv-org                | A download of their public logo list; nothing about you is sent | At most once a week, can be turned off in Settings → Metadata  |
| GitHub                  | A check for a new version                                       | Once a day, can be turned off in Settings → General            |

Channel logos load straight from the addresses in your playlist, and filled-in logos from the address iptv-org lists for them. Those are other people's servers, and like any picture on the web, they see your IP address when a logo loads.

Your provider login is stored on your computer and hidden in the log file, so a log is safe to attach to a bug report.

---

## Questions and problems

### Playing

<details>
<summary><strong>Why does the video open in a separate window?</strong></summary>

Because MPV plays it. That is what gives you every video format, hardware acceleration and MPV's own controls. The app window stays for browsing; the video window is MPV's.
</details>

<details>
<summary><strong>MPV does not open</strong></summary>

On Linux and macOS MPV has to be installed (see [Get started](#get-started)). To check, run `mpv --version` in a terminal; it should print a version. On Windows MPV comes with the app, so this should not happen. If it does, [report a bug](https://github.com/mewset/better-iptv/issues/new) and attach your log.
</details>

<details>
<summary><strong>I stop a channel, start another and get "The provider refused the stream"</strong></summary>

The full message is _Couldn't play …. The provider refused the stream, maybe because your line is already in use._ Many providers allow one stream at a time and count the previous one as open for a little while after you stop it, so changing channels quickly trips the limit. Some of them are more generous with players they know. Go to **Settings → General → User-Agent** and pick **TiviMate** or **VLC**; the app then presents itself as that player to your provider. If that does not help, wait half a minute between channels, or ask your provider how many streams your line allows.
</details>

<details>
<summary><strong>Channels buffer</strong></summary>

It is usually the provider's server. Try another channel, and raise **Cache duration** in **Settings → Playback** so the player keeps more video in reserve.
</details>

<details>
<summary><strong>Does it work with a VPN?</strong></summary>

Yes. Turn the VPN on before you start a stream.
</details>

<details>
<summary><strong>Can I play video files from my computer?</strong></summary>

No. Better IPTV is for streams. MPV on its own plays local files well.
</details>

### TV guide

<details>
<summary><strong>A channel has no guide</strong></summary>

Three things have to be in place. The profile needs a guide (set up for you with an Xtream login, added in **Settings → EPG** for M3U). The guide has to be downloaded (**Update** in Settings → EPG). And the channel has to match a channel in that guide: by its EPG id (`tvg-id` in an M3U), or by name if it has none. A channel whose id the guide does not know stays empty rather than getting a guess. **Fix a channel…** in Settings → EPG lets you pick the guide channel yourself. Cards update as soon as the guide or a match changes.
</details>

<details>
<summary><strong>The guide's times are wrong</strong></summary>

See [The TV guide](#the-tv-guide) above. Every guide has a time correction, and neither fix needs a new download.
</details>

### Movies and series

<details>
<summary><strong>A movie has no poster, or the wrong one</strong></summary>

No poster means TMDB found nothing under the name your provider uses; the app then keeps the provider's own picture. The wrong poster means it found the wrong title. Open the title and press **Wrong title?** to search TMDB yourself, or mark it as not on TMDB.
</details>

<details>
<summary><strong>Do I need a TMDB account?</strong></summary>

No. The app comes with a shared key that covers normal browsing. Your own key (free) is only needed for the Home tab, or if the shared key ever stops working.
</details>

<details>
<summary><strong>I can't see the Home tab</strong></summary>

Home needs ratings for your whole library, which the shared key is not meant to carry. Under **Settings → Metadata**, add your own TMDB API key (free at [themoviedb.org](https://www.themoviedb.org/settings/api)), press **Test**, and turn on **Fetch details for the whole library in the background**. Home appears in the side bar right away and fills in as the details come in; a large library takes a while, and the page tells you how far it has come. Turning the background fetch or the key off hides Home again.
</details>

<details>
<summary><strong>A series won't play the next episode, or is missing</strong></summary>

With an Xtream login, not every provider offers series. Check your login, then press **Refresh** in **Settings → General** to fetch the playlist again. With an M3U playlist, the app can only group episodes into a season when they are named like `Show S01E02`, `Show 1x02` or `Show Season 1 Episode 2`.
</details>

### Installing and starting

<details>
<summary><strong>The app does not start</strong></summary>

- **Linux:** make the AppImage runnable with `chmod +x`. A white window or an `EGL_BAD_PARAMETER` crash means you want the `-arch` AppImage (see [Download Better IPTV](#2-download-better-iptv))
- **Windows:** check that Windows Defender did not quarantine it
- **macOS:** allow the app under System Settings → Privacy & Security. If macOS only offers to move it to the Trash, run `xattr -dr com.apple.quarantine "/Applications/Better IPTV.app"` in Terminal
</details>

<details>
<summary><strong>Scrolling stutters on Linux</strong></summary>

The app turns off WebKit's DMA-BUF renderer by default, because on some systems it leaves the window blank. You can try it by starting the app with `WEBKIT_DISABLE_DMABUF_RENDERER=0`, e.g. `WEBKIT_DISABLE_DMABUF_RENDERER=0 ./Better.IPTV_*.AppImage`. Scrolling may get smoother, but on some systems it causes flicker or a blank window; if so, go back to the default.
</details>

<details>
<summary><strong>How many channels can it handle?</strong></summary>

Playlists of 150,000+ channels have been used during development without trouble. The app only draws what is on screen.
</details>

<details>
<summary><strong>I forgot my parental PIN</strong></summary>

The PIN cannot be recovered, by design. Delete `better-ip-tv.db` from the data folder below and add your playlist again. This removes everything you have saved in the app.
</details>

### Where your files are

|         | Data (`better-ip-tv.db`)                              | Log (`better-ip-tv.log`)                    |
| ------- | ----------------------------------------------------- | ------------------------------------------- |
| Linux   | `~/.local/share/com.m0s.better-ip-tv/`                | `~/.local/share/com.m0s.better-ip-tv/logs/` |
| Windows | `%APPDATA%\com.m0s.better-ip-tv\`                     | `%LOCALAPPDATA%\com.m0s.better-ip-tv\logs\` |
| macOS   | `~/Library/Application Support/com.m0s.better-ip-tv/` | `~/Library/Logs/com.m0s.better-ip-tv/`      |

**Settings → About** has an **Open logs folder** button.

Something else? [Open an issue](https://github.com/mewset/better-iptv/issues/new) or ask in [Discussions](https://github.com/mewset/better-iptv/discussions).

---

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the development setup and the rules for pull requests.

- [Report a bug](https://github.com/mewset/better-iptv/issues/new)
- [Suggest a feature](https://github.com/mewset/better-iptv/issues/new)
- [Discussions](https://github.com/mewset/better-iptv/discussions), where every release is announced

[CHANGELOG_USER.md](CHANGELOG_USER.md) lists what changed in each version, in plain words.

Built with Rust, [Tauri](https://tauri.app/), React and [MPV](https://mpv.io/).

---

## License

[GNU General Public License v2.0](LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.

---

## Thanks

- **[MPV](https://mpv.io/)** for the playback
- **[Tauri](https://tauri.app/)** for the cross-platform shell
- **[TMDB](https://www.themoviedb.org/)** for the posters, plots and cast
- **[iptv-org](https://github.com/iptv-org/database)** for the channel logos
- **[Open TV](https://github.com/Fredolx/open-tv)** for showing the way
- Everyone who has filed an issue, reviewed the UI or sent a fix

---

## Support the project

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
