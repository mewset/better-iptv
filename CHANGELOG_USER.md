# What's New in Better IPTV

A simple overview of new features and improvements.

---

## Unreleased

### New Features

- Added subtitle styles, and the player now remembers your subtitle size and style

### Thanks

- **@RyanBeckett** for the subtitle styles (PR: #127)

## Version 3.6.5 (December 29, 2026)

### New Features

- Added Watch later: save movies and series for later, even ones your provider doesn't have yet

### Improvements

- Search results now show up faster while you type
- Home now opens faster, especially with large playlists
- When an Xtream provider can't be reached, the app now usually tells you within seconds instead of after a long wait
- The player now reconnects when a stream is interrupted for a short while, instead of closing

### Fixes

- Fixed a bug where your login could be visible when a stream failed to start
- Fixed a bug where nothing would play on some older Linux versions, e.g. Ubuntu 22.04 and Debian 12
- Fixed a bug where watch progress could be saved to the wrong title if the playlist was refreshed while you were watching
- Fixed a bug where subtitles could come back in the next episode after you turned them off
- Fixed a bug where a series that was slow to load could start after you switched profile
- Fixed a bug where a movie or series could keep the wrong poster after you chose "Not on TMDB"
- Fixed a bug where screen readers could read out the hidden name of a locked movie or series
- Fixed a bug where a series with many episodes wouldn't play on Windows (Issue: #125)

### Thanks

- **@CryptoMarius** for reporting that a series with many episodes wouldn't play on Windows (Issue: #125)

## Version 3.6.0 (December 25, 2026)

### New Features

- Added watch progress: movies and episodes resume where you left off, and watched ones get a mark. You can also mark them yourself, a whole season at once
- Play on a series now starts the next episode, or resumes the one you left part-way. Click the poster or More info to open the series page
- Added new player controls in the style of the app. If you prefer mpv's own, you can switch back in Settings → Playback

### Improvements

- The now-playing bar shows the poster, how far along you are and what's on next, with a play/pause button
- The player's own controls show the channel or movie name instead of a file name
- Movies and series marked 4K by the provider get a 4K badge on their poster
- Days in the TV guide without any program data are greyed out
- Better IPTV uses less memory while it is left open
- Home has a rotating banner and rows you can scroll sideways: what's on your favourite channels now, your favourite movies and series, and today's genres
- The player window opens right away, before the picture has started
- Updated the dialogs to match the new look from 3.0.0

### Fixes

- Fixed a playlist refresh clearing a whole section when the provider sent an empty answer
- Fixed some live channels playing sound but no picture for a while after they start (Issue: #122)

### Thanks

- **@RyanBeckett** for watch progress, Play on series, the new player controls, the new now-playing bar, the new Home, the 4K badge, greyed-out guide days and lower memory use (#97, #104, #107, #110, #111, #112, #118, #121)
- **@dageekkid** for reporting live channels with sound but no picture on macOS (#122)

## Version 3.5.1 (December 18, 2026)

### Fixes

- Fixed series with many seasons not showing all of them
- Fixed Better IPTV not finding mpv on macOS when the app was opened from Finder (Issue: #122)
- Fixed video not showing on some configurations. The video output setting now defaults to Auto

### Thanks

- **@dageekkid** for reporting that mpv would not start on macOS (#122)

## Version 3.5.0 (December 6, 2026)

### New Features

- Added search on Home
- Added a setting to hide the cast on movie and series pages
- Added a tile view for a series' episodes
- Added a setting that lets you watch several channels at once, each in its own player window (Issue: #119)

### Improvements

- Search results are now split into Movies, Series and Live TV, and a movie or series in the results opens its page
- Series episodes now show when they aired

### Fixes

- Fixed movies and series named in another language, e.g. a French or German copy, getting no artwork or details

### Thanks

- **@RyanBeckett** for search on Home, search results split by type, a tile view for episodes, a setting to hide the cast, and artwork for titles named in another language (#99, #101, #108, #116, #117)
- **@chromozoom** for suggesting several channels at once in separate windows (Issue: #119)

## Version 3.4.0 (November 17, 2026)

### New Features

- The banner in Movies and Series now rotates through trending and popular titles from your library
- Added sorting for Movies and Series, e.g. by name, year, rating or recently added. Update your Xtream playlist once to get ratings and dates
- Added moving through channels, movies and series with the arrow keys; press Enter to play
- Added search that finds names whatever their accents, e.g. "tele" finds "Télé"
- Added a button that clears the search box

### Improvements

- Error messages now say what went wrong, e.g. when a playlist cannot be imported or a channel cannot start
- Parental controls in Settings now open with your PIN while they are turned on
- Deleting a profile now asks first
- Empty lists now say why they are empty, e.g. when a search finds nothing in the chosen category
- Xtream setup now accepts a server address without http://
- Improved startup speed
- Play buttons and other controls on cards now appear instantly when you hover
- Episode lists now show just the episode's name, without the series name and episode number in front
- Escape now closes the Add profile dialog
- Settings sections now open at the top, the section list stays in view, and fields keep a readable width on wide screens
- Very wide screens now show more channels and posters per row
- Tidied up labels and button texts in Settings

### Fixes

- Fixed series that would not open, or showed no episodes, with some Xtream providers
- Fixed the Space key not pressing buttons when you move around with the keyboard, e.g. Play or the favorite star
- Fixed Escape in the search box stopping playback; it now clears the search first
- Fixed playlists saved in older text formats not importing, or showing broken letters
- Fixed some streams being refused, e.g. rtmps and SRT links
- Fixed a local playlist not importing when given as a file:// address or a path in quotes
- Fixed the video player staying open after you closed the app
- Fixed the now-playing bar staying on screen after you pressed Stop
- Fixed the now-playing bar not showing an episode you started
- Fixed the list of blocked channels opening empty, which could remove your earlier blocks when saved
- Fixed channels keeping their old name after your provider renamed them
- Fixed a playlist update that could merge two channels with the same name into one
- Fixed a playlist update that could leave you without categories
- Fixed adding a profile twice when pressing Enter twice
- Fixed the theme not going back when you pressed Cancel in Settings
- Fixed Enter not working in the PIN box
- Fixed the banner showing only a thin strip of its picture on very wide screens
- Fixed faint vertical stripes in the banner in Movies and Series
- Fixed an empty strip under the banner picture in smaller windows
- Fixed blocked channels showing their picture unblurred on Linux when "Show blurred" is chosen
- Fixed the player window showing the first episode's name for every episode in a season
- Fixed text showing through panels and dialogs on Linux
- Fixed movies being matched to films that are not out yet
- Fixed "Open logs folder" in Settings doing nothing
- Fixed channel cards in the same row not lining up
- Fixed the profile menu being partly hidden in the TV Guide
- Fixed time labels overlapping in the TV Guide
- Fixed hard-to-read titles when hovering a poster in the light theme
- Fixed profile names being cut off in a narrow window
- Fixed movies and series without a cover showing an empty frame
- Fixed missing episode pictures and descriptions for series from some providers
- Fixed the Add profile window being cut off on smaller screens
- Fixed the playlist update window still saying it was updating after an update had failed
- Fixed some language names missing their accents, e.g. Français

### Thanks

- **@h4r0n1** for finding and fixing series that would not open with some Xtream providers (#93)
- **@andrezinhovg** for the idea and groundwork behind moving through channels, movies and series with the arrow keys
- **@RyanBeckett** for sorting and a rotating banner in Movies and Series, cleaner episode names, a Linux setting that can make scrolling smoother, and for removing a flicker that came with it (#94, #95, #96, #98, #100, #102, #105)

## Version 3.3.0 (November 11, 2026)

### New Features

- Added pinning of categories, so the ones you use most always come first (Issue: #89)

### Fixes

- Fixed updating a playlist sometimes failing with "database is locked", e.g. while TMDB information was being fetched at the same time

### Thanks

- **@chromozoom** for suggesting pinned categories (#89)

## Version 3.2.2 (October 27, 2026)

### Improvements

- Xtream setup now accepts the full link from your provider and fills in the server, username and password for you

### Fixes

- Fixed some channels refusing to play, e.g. M3U links with extra settings in the address or Xtream passwords with special characters

### Thanks

- **@JadMadi** (on X) for reporting the Xtream import failing with the full link from the provider

## Version 3.2.1 (October 25, 2026)

### Improvements

- Scrollbars now match the app's look on Windows, instead of the grey Windows scrollbar with arrow buttons

### Fixes

- Fixed a bug that could put some M3U items in the wrong category, e.g. a TV series under Live TV
- Fixed the channel list jumping down when the categories appear
- Fixed channels briefly showing "No guide data" before their programme appeared
- Fixed channels not playing in the Linux AppImage on newer distributions (Issue: #85)

### Thanks

- **@APPLEPIE6969** for reporting the Windows scrollbars with a screenshot (#83), and for the playlist samples that showed M3U movies landing in Live TV (#84)
- **@Aitnah** for tracking down why the Linux AppImage could not play on newer distributions, with a ready fix (#85)

## Version 3.2.0 (October 22, 2026)

### New Features

**Rebuilt TV guide**

- Each profile now has its own TV guide. Your provider's guide is set up automatically, and you can add more guide addresses in Settings → EPG
- If a guide's times are off, you can correct them per guide in Settings → EPG: shift them in half-hour steps, or treat them as your computer's local time, which also follows daylight saving changes. No new download is needed
- Settings → EPG shows the status of each guide: when it was last updated, how many programmes it has, and why an update failed
- Channels without a guide id now find their TV guide by name
- Settings → EPG shows how many channels are matched to the TV guide, and "Fix a channel…" lets you pick a channel's guide yourself when it shows the wrong one or none

### Improvements

- Channels with a missing or broken logo now get one from the open iptv-org database. You can turn this off in Settings → Metadata
- Updating a large TV guide uses a fraction of the memory it used to
- Settings → About has new crypto addresses for donations, now also Litecoin and Dogecoin, and shows which network to send each one on

### Fixes

- TV guide times are no longer off by a few hours with EPG sources that write their time zone in a less common format
- A programme no longer shows twice in the TV guide when the provider moves it to another time
- Overlapping programmes, like a film inside a movie-night block, no longer cover each other in the TV guide
- Programmes no longer go missing from the TV guide with guides that use special characters, other text encodings or leave out end times
- A guide download that breaks off midway is no longer reported as a successful update
- Broken images no longer show in the TV guide's programme panel, the Movies banner or detail pages
- Times and dates no longer show stray spaces around their punctuation, like "20 : 00" on channel cards, in the TV guide and in Settings → Profiles

### Thanks

- **@Neobond** for reporting that the TV guide was two hours off and following up with the details, which led to the TV guide being rebuilt from the ground up (Discussion: #73)

## Version 3.1.2 (October 18, 2026)

### Improvements

- Better IPTV starts faster and opens Home sooner, with no loading screen while your channels load

### Fixes

- A profile added on first start shows up in Settings → Profiles right away
- Settings no longer reset to defaults when they could not be loaded
- Refreshing a playlist a second time from Settings refreshes it again instead of showing the previous result
- More channels from Xtream providers show their TV guide after the next playlist refresh
- New channels show their TV guide right after an import instead of after a restart

## Version 3.1.1 (October 13, 2026)

### Fixes

- Channels on Windows start playing much faster

## Version 3.1.0 (October 11, 2026)

### Improvements

**Big performance improvements for large playlists**

- Switching between Live TV, Movies and Series is much quicker, with no flash of the wrong list
- Movies and Series stay smooth while posters and ratings load in the background
- Large playlists load faster when the app starts and when you switch profile
- The TV Guide now lists every channel that has a programme guide, not just the first 100

### Fixes

- Fixed a minor bug that could cause login details to be written in plain text to the app's log file
- Large program guides and playlists on slow connections no longer fail to download after 30 seconds
- Importing a provider playlist now retries when the channel list download stalls
- A failed program guide update now says why it failed, instead of reporting success with an empty guide
- Fixed a bug where a small error in a provider's program guide could throw away the whole guide
- Channels further down a long list now show what's on, instead of "No guide data"
- When a provider turns a playlist update away, the app now says so (for example a busy account or a wrong password) instead of an unclear error
- Fixed playlist updates failing for providers that send their channel list compressed

## Version 3.0.0 (September 27, 2026)

### New Features

**A New Look**

- Dark by default, with an amber accent and new fonts
- A new logo: a play triangle cut into channel stripes, in amber, used for the app icon, the side rail and the first-run screen
- A side rail takes you to Live TV, Movies, Series, Favorites and the TV Guide; the search and profile switcher sit in a bar at the top
- Movie and series posters are no longer cropped, and live channels show how far the current programme has come
- What's playing now floats in a small dock over the grid instead of a bar below it
- Settings opens as a page with a section list instead of a pop-up, and the first-run setup screen has been redesigned
- Channels without a logo get a colour-bar placeholder with the channel's initial

**TV Guide**

- See what is on now and next across your channels, and press G to open it
- Hover a programme to see its full name and time, handy for short blocks with long names

**Posters, ratings and details from TMDB**

- Movies and series show their real poster, year and rating, and the "Recently added" banner gets a proper backdrop
- Opening a movie or a series shows a detail page with the plot, cast, a trailer link and, for series, seasons and episodes
- Wrong match? "Wrong title?" on the detail page lets you pick the right one, or mark a title as not on TMDB
- Works out of the box with a shared key; you can add your own TMDB key under Settings → Metadata, choose the language, or turn the feature off
- When it is on, the titles of your movies and series are sent to TMDB to look them up. Nothing else leaves the app
- With your own TMDB key you can let the app fetch posters and details for your whole library in the background, at a gentle pace

**Home**

- A new Home page greets you and shows a handful of genre slideshows, movies and series separately, picked fresh every day from the well-rated titles in your own playlist
- "Our pick of the day" at the top: a title from your playlist that is trending on TMDB today, or the best-rated one when nothing trending is in your library
- Click a slide to open the title's detail page
- Home appears when you use your own TMDB key with "Fetch details for the whole library in the background" turned on under Settings → Metadata, because it needs your whole library rated

### Improvements

- The User-Agent you choose under Settings → General (TiviMate, VLC or your own) is now sent with every stream too, not only when the playlist and guide are downloaded. Providers that only accept known players, or that allow a second connection for them, now see the same player for everything
- The "Recently added" banner only features titles that TMDB recognises and never anything labelled as adult content, whether or not parental controls are on
- The Series section starts with a "Recently added" banner for the newest series, like Movies already does
- The profile menu in the top right now has an "Add profile" row, so you can add a playlist or provider without going into Settings
- Updated the app framework and several of the libraries Better IPTV is built on, including security fixes

### Fixes

- More channels now show their program guide when the guide comes from your Xtream provider
- A channel that is off air between broadcasts now says so and shows its next program, instead of "No guide data"
- If a stream can't be played, the app now tells you instead of silently doing nothing
- Pressing Play several times in a row no longer starts the stream again and again
- The app no longer flashes white when it starts
- Settings → EPG no longer shows your provider username and password in the guide address
- Switching between Live TV, Movies and Series, picking a category, or clearing a search now starts at the top of the list instead of where you last scrolled

### Thanks

- **@orcdev**, whose live review of the app's look prompted this redesign

## Version 2.9.0 (September 11, 2026)

### New Features

- Added a version check, so you know when a new version is released. It can be turned off in Settings
- Each profile in Settings now shows when its Xtream subscription runs out

### Fixes

- Hardened how MPV is bundled in the Windows installer, so playback works without installing MPV separately
- Fixed Xtream playlists from some providers not importing, or importing without categories
- Fixed movies not playing when the provider serves them in a format other than MP4
- The app now identifies itself with its real version number when fetching playlists and program guides
- Refreshing a playlist no longer removes channels your provider has just added
- A refresh that returns no channels now reports an error instead of emptying the playlist
- Adding a playlist that returns no channels now reports an error instead of creating an empty one
- The taskbar now shows the app icon on KDE Plasma and GNOME

### Thanks

- **@francois2metz**, whose work in his own fork pointed us at both Xtream problems
- **@andrezinhovg**, whose work in his own fork pointed us at the refresh and taskbar problems

## Version 2.8.1 (September 9, 2026)

### Fixes

- The app icon no longer looks blurry on macOS (Issue: #62)
- Refreshing an Xtream playlist could replace a live channel with a movie, or drop one of them, when the provider used the same ID for both

### Thanks

- **@KenAdamss** for reporting the blurred macOS icon (Issue: #62)

## Version 2.8.0 (September 3, 2026)

### New Features

**EPG Updates Itself**

- The program guide now refreshes automatically every six hours while the app is running
- Channel cards update on their own after a refresh; the **Update Now** button in Settings still works
- If the EPG address is broken, the app retries at most once an hour instead of every quarter hour

**Series in M3U Playlists**

- Series from an M3U playlist now show up as one card per show. Browse opens seasons and episodes, and Play queues the rest of the season, just like Xtream
- Episodes are recognised from names like `S01E02`, `1x02` or `Season 1 Episode 2`
- Existing playlists are converted the first time you start the app; a favourite on an episode moves to the show

### Improvements

- The app stays responsive while a large playlist imports or refreshes, and while MPV shuts down
- Wrong Xtream username or password is reported right away instead of after a minute
- Program info for the channel grid loads in one request instead of one per channel

### Fixes

- EPG ids sent by Xtream providers were not always matched correctly, so some channels showed no current or next program. Refresh your playlist once (Settings → Profiles) to pick up the ids on an existing profile
- The program guide database no longer grows with every refresh
- The channel grid no longer keeps re-requesting program info in the background after a refresh
- Clicking Browse on a series in an M3U playlist no longer does nothing
- Channels that were only filed under a "Series" category, but are ordinary channels, now show under Live TV with a Play button
- Fixed a crash on launch ("WebKitNetworkProcess (No such file or directory)") in the plain `*-arch.AppImage` when run directly rather than installed from the AUR. It now uses your system's WebKitGTK as intended and has shrunk from 90 MB to about 6 MB. It needs `webkit2gtk-4.1` and `gtk3` installed and tells you so if they are missing (Issue: #60)

### Thanks

- **@omeringen** for reporting the `-arch` AppImage crash with the exact error output, which pointed straight at the cause (Issue: #60)

## Version 2.7.0 (August 31, 2026)

### New Features

**Video Playback Settings**

- New settings in the Playback tab to customize how video plays:
  - **Video Output** - switch renderer if you get a black screen or visual glitches
  - **Deinterlacing** - fixes jagged lines on live TV channels (especially 1080i broadcasts like SVT)
  - **Start in Fullscreen** - open the player in fullscreen automatically
  - **Start Volume** - choose the volume level when playback starts
  - **Cache Duration** - increase buffering if your connection is unstable
- Audio and subtitle language settings moved here from General for easier access
- Hardware acceleration toggle now actually takes effect

**Reorganized Settings**

- Settings are now split into 6 tabs for easier navigation
- EPG settings have their own tab
- Playback tab contains all video and audio settings in one place

**Channel Logo Fallback**

- Channel logos that fail to load now show the channel's initial letter on a colored background instead of a broken image

**Next Program on Channel Cards**

- Channel cards now show what's coming up next, so you can see both the current and the next program at a glance

### Bug Fixes

**Clicking a Channel Now Plays It**

- Previously only the blue Play button at the bottom of a card started playback - clicking the channel logo or name did nothing, which made the app look frozen
- Now you can click anywhere on a channel card to start it, the way you'd expect
- Thanks to everyone who reported this (Issue: #55)

**Log Files Are Where We Say They Are**

- The log file location in the README and the bug report form was wrong on Windows, macOS and Linux, so anyone who went looking for their log found an empty folder
- The correct paths are now listed - handy if you ever need to report a problem (Issue: #55)

**Theme Switcher Now Works**

- Switching between Light, Dark, and System theme in Settings now actually changes the app's appearance
- "System" follows your OS preference and updates automatically if you change it
- Your theme choice is applied instantly when you click it

**Series and Movies Get Their Artwork Back**

- Series covers were missing entirely for many providers - the artwork was being discarded silently, with nothing shown as an error
- Movie and series artwork now fills the card properly, while live TV logos stay fully visible instead of being cropped

**Series and Episodes Load from More Providers**

- Some providers send episode and season numbers in a slightly different format, which previously caused the whole series list to fail to load
- Better IPTV now accepts both formats, so series should appear for providers where they used to be missing

**Large Playlists Refresh Correctly**

- Refreshing a very large playlist (roughly 33,000 channels or more) failed with a database error and left the playlist un-updated
- Playlist refresh now works regardless of how many channels you have

**Channel Logos on Older Providers**

- Logos served over an insecure (plain HTTP) connection were blocked and never appeared
- These now load normally

**Renaming a Profile Updates Everywhere**

- Renaming the profile you are currently using left the old name showing in Settings and in the refresh dialogs until you switched profiles or restarted
- The new name now appears immediately everywhere

**Category Bar Follows the Light Theme**

- The row of category buttons stayed dark even in Light mode, showing up as a dark stripe across an otherwise light window
- It now matches whichever theme you have chosen
- The category names are also easier to read from a distance, and the buttons have a clearer edge so they stand out from the bar

### Improvements

**Smoother Scrolling on Slower Hardware**

- Scrolling through large channel lists (50,000+ channels) should feel significantly smoother, especially on older computers with integrated graphics
- Reduced unnecessary work when scrolling - the app now skips re-drawing cards that haven't changed

**Clearer Install and Setup Instructions**

- The README had drifted out of date: setup steps named buttons that no longer exist, download filenames were wrong, and EPG setup pointed at the wrong settings tab
- The `-arch` AppImage is now explained properly - despite the name it is the right download for any Linux distro with up-to-date system libraries, Fedora included (Issue: #54)
- Added a table showing where your database and log file live on each platform

### Thanks

- **@andrezinhovg** for reporting the series artwork, series loading, large-playlist refresh, channel logo and profile rename issues, and for the groundwork on making the interface readable on a big TV

---

## Version 2.6.1 (March 10, 2026)

### Improvements

**Smoother Scrolling**

- Scrolling through large channel lists is now noticeably smoother - this fix should have been included in 2.6.0 but didn't make it in time

---

## Version 2.6.0 (March 9, 2026)

### New Features

**About Tab**

- New "About" tab in Settings with app version, donation links, and a button to open the log folder

### Improvements

**Faster Backend**

- The app now handles multiple operations at once instead of queuing them one by one
- Browsing channels while loading EPG data no longer causes delays

**Better Logging**

- More detailed logging for easier troubleshooting

**Smoother Channel Browsing**

- Searching channels is now faster and smoother, especially with large playlists (10,000+ channels)
- Switching between Live TV, Movies, Series, and Favorites tabs feels more responsive
- Toggling favorites no longer causes the channel list to briefly flicker
- The app makes fewer background requests while watching, reducing unnecessary work

---

## Version 2.5.0 (February 26, 2026)

### New Features

**Favorites**

- New **Favorites** tab next to Live TV, Movies, and Series
- Click the **star** on any channel card to add it to your favorites
- Stars appear when you hover over a channel - click to save it
- Your favorites include all types: live channels, movies, and series in one place
- Search works within your favorites too
- Favorites are saved and survive playlist refreshes

**Custom User-Agent for Playlist Requests**

- New setting in **Settings > General > Playlist Requests**
- Choose between **Default**, **TiviMate**, **VLC**, or **Custom** User-Agent
- Add your own User-Agent string when a provider requires it
- See a live preview of the exact header that will be sent

### Improvements

**Smarter EPG User-Agent Handling**

- If your EPG comes from your active Xtream provider, the same selected User-Agent is used
- If your EPG is from an external URL, the app does **not** force your custom/preset User-Agent

### Bug Fixes

---

## Version 2.4.0 (January 27, 2026)

### New Features

**Keyboard Shortcuts**

- Press **Space** to play or stop the current channel
- Press **/** to jump to the search bar instantly
- Press **Escape** to stop playback
- Shortcuts are disabled while typing in search or other input fields

**Playlist Auto-Refresh**

- The app now checks if your playlist is older than 7 days and offers to refresh it on startup
- New **Refresh** button in Settings > General to manually update your channel list
- Smart merge: new channels are added, removed channels are cleaned up, and your **favorites are preserved**
- Shows a progress summary with how many channels were added, updated, or removed

**Better EPG (TV Guide) Experience**

- **Automatic setup for Xtream providers** - When you add an Xtream Codes playlist, the app now automatically configures your TV guide! No more manually finding and entering EPG URLs.
- **Smart default** - If you clear the EPG URL field, it automatically falls back to your Xtream provider's TV guide. The EPG is always configured for Xtream users!
- **Manual refresh button** - New "Update Now" button in Settings > General lets you refresh EPG data anytime without changing settings.
- **EPG status display** - See at a glance when your TV guide was last updated and how many programs are loaded.
- You can still use a custom EPG source if you prefer - just enter a different URL in Settings.

### Improvements

### Bug Fixes

---

## Version 2.3.1 (December 29, 2025)

### Bug Fixes

**Fixed Crash on Arch Linux / Manjaro**

- Fixed a startup crash that showed "Could not create default EGL display" error
- This affected users on Arch Linux, Manjaro, and other rolling-release distros using Wayland
- The app now provides a special Arch-compatible version that works perfectly with your system

### What's New for Linux Users

**Two AppImage Options:**

- **Arch/Manjaro/Fedora users**: Download the `*-arch.AppImage` version
- **Ubuntu/Debian users**: Download the regular `.AppImage` version

The Arch version uses your system's graphics libraries instead of bundled ones, which fixes the compatibility issue on newer Linux systems.

**AUR users**: The package has been updated to use the Arch-compatible version automatically!

---

## Version 2.3.0 (December 23, 2025)

### New Features

**Parental Controls 🔒**

- Protect your family with PIN-protected content restrictions
- **Set a secure PIN** (4-6 digits) to control access to restricted content
- **Block specific channels** - Choose exactly which channels to restrict
  - Easy-to-use channel selection with search
  - Works smoothly even with thousands of channels
- **Auto-detect adult content** - Automatically blocks channels with +18, XXX, or Adult in the name
  - Now actually adds channels to your blocked list when you save settings!
- **Block entire categories** - Block all channels in categories like "Adult" at once
- **Three viewing modes**:
  - Hide blocked channels completely (default)
  - Show with a lock icon - Click the lock to unlock with PIN
  - Show blurred with a lock icon - Click to unlock with PIN
- **PIN required to watch blocked content** - Enter your PIN before any blocked channel can play
- **Secure PIN reset** - Must enter current PIN before you can reset parental controls
- **Temporary unlock** - Enter PIN to temporarily access blocked content (locks again when you restart the app)
- All settings easily managed from the Settings menu

Perfect for families who want to ensure kids only see appropriate content!

### Improvements

**Smoother User Experience 🎨**

- **Professional modal dialogs** - Replaced old-style browser popups with beautiful custom dialogs
  - All confirmation and error messages now appear in sleek, modern modals
  - Consistent design across the entire app
  - Works great in both light and dark modes
- **Clearer EPG setup** - EPG URL field is now empty by default with a helpful recommendation link to iptv-epg.org
  - No more confusing pre-filled URLs
  - Easy to find EPG sources if your provider doesn't include them

**Parental Controls Work Better Now! 🔧**

- **Auto-detect actually works** - When you enable auto-detect and save, the app now scans all your channels and adds adult content to the blocked list (it didn't do this before!)
- **Lock and Blur modes now show channels** - Previously these modes would hide channels just like "Hide" mode. Now they actually show the channels with a lock icon or blur effect, and you can click them to unlock!
- **Easier to unlock channels** - Just click anywhere on a locked channel card to enter your PIN and watch
- **PIN modal works smoothly** - Fixed a bug where the PIN entry would get stuck on "Processing..." if you unlocked multiple channels in a row

**No More MPV Installation on Windows! 🎉**

- Windows users no longer need to install MPV separately
- Everything you need is included in the installer
- Just download, install, and start watching - that's it!
- The app will automatically use the included video player
- If you already have MPV installed, the app will still work perfectly

**Note for Mac and Linux users**: You'll still install MPV the usual way (via Homebrew on Mac or your package manager on Linux). This change only affects Windows.

**Fixed Linux Wayland Display Issue 🐧**

- Fixed crash on startup for Linux users with Wayland display server
- The app now automatically works around a WebKit bug that caused "EGL_BAD_PARAMETER" errors
- No configuration needed - it just works!

**Better Settings Organization 📑**

- Settings menu now uses clean tabs instead of a long scrolling list
- Four organized tabs: General, Playback, Parental, and Profiles
- Much easier to find what you're looking for!
- Smooth navigation with keyboard shortcuts (Ctrl+1, Ctrl+2, Ctrl+3, Ctrl+4)

---

## Version 2.2.0 (December 17, 2025)

### New Features

**Category Quick-Access Bar**

- New horizontal scrollable bar showing provider categories (Sweden, Norway, F1, etc.)
- Click any category chip to instantly filter channels
- Categories update automatically based on your selected content type (Live TV, Movies, Series)
- "All" button to show all channels in the current tab
- Categories now appear in your provider's original order (not alphabetically)

This makes it much faster to find channels from your favorite categories without having to search!

**Note**: If you had the app before this update, please re-import your playlist in Settings to see categories.

---

## Version 2.1.1 (December 2, 2025)

### Improvements

**Better Error Handling**

- Clearer and more informative error messages
- Errors in one part of the app no longer crash the whole application

**Faster Performance**

- Improved database performance for large channel lists
- Optimized code for a smoother experience

**Higher Quality**

- 76 new automated tests for improved stability
- Restructured code for easier maintenance and fewer bugs

---

## Version 2.1.0 (November 21, 2025)

### New Features

**Multiple Profiles**

- Add and manage multiple IPTV playlists as separate profiles
- Easily switch between different providers or setups
- Each profile keeps its own channels and favorites

**Language Preferences**

- Set your preferred audio language (19 languages available)
- Set your preferred subtitle language
- Includes Swedish, English, Norwegian, Danish, Finnish, German, French, Spanish, Italian, Portuguese, Dutch, Polish, Russian, Arabic, Turkish, Japanese, Chinese, and Korean

**Responsive Layout**

- Channel cards now adapt to your screen size
- Better experience on everything from phones to 8K monitors

### Improvements

**Better Compatibility**

- Fixed crashes on Wayland systems (Arch Linux with Hyprland, etc.)
- Works better with more IPTV providers

**Usability**

- Live TV is now the default view when opening the app
- Dark mode now works properly in all dropdown menus
- Removed confusing "Remember Position" setting that didn't work

**Privacy**

- Log files now hide your login credentials automatically
- Safe to share logs when reporting bugs

---

## Version 2.0.1 (November 15, 2025)

### Fixes

- Fixed AppImage not launching on some systems
- Fixed display errors on Wayland

---

## Version 2.0.0 (November 10, 2025)

### First Stable Release

- Import M3U/M3U8 playlists or use Xtream Codes
- Live TV, Movies, and TV Series support
- Electronic Program Guide (EPG)
- Mark channels as favorites
- Dark and light themes
- Works on Linux, Windows, and macOS
