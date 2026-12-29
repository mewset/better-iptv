-- Better IPTV: picks a stream up again after the connection was lost.
--
-- mpv retries a dropped connection within milliseconds and then reports the
-- end of the file, so a provider that is gone for a few seconds ended the
-- channel, or moved a series on to its next episode. Here the same entry is
-- opened again, a film or an episode where it was, after a wait that grows:
-- providers block accounts that ask too often.
--
-- A stream that never opened is left alone, so a dead channel still says so
-- at once. Unless it was picked while the connection was lost, as with Next:
-- then it is the one that is waited for.

local options = require 'mp.options'
local opts = { live = false }
options.read_options(opts, 'biptv-reconnect')

-- Seconds before each attempt. After the last one the player gives up.
local waits = { 0.5, 1, 2, 4, 8, 15, 30 }
-- Played this long since it came back, a stream gets all its attempts again.
-- Less, and one that keeps dropping would be asked for without end.
local steady_secs = 30
-- An end this close to the length is the end: lengths are not exact.
local end_margin_secs = 10

local entry           -- the playlist entry these are about
local opened = false  -- it has played
local down = false    -- the connection was lost, and nothing has opened since
local attempts = 0
local reopening = false -- the next start is ours, not a new entry
local recovered = false -- an entry that failed to open plays after all
local direct = false  -- it was opened by its own address, not one from yt-dlp
local loaded_at       -- when it was last opened
local resumed_at      -- where a film was reopened, until it ends or drops again
local position, duration, size, format
local end_reason
local timer, idle_before

-- In the middle and on top: the player controls shade the edges of the window
local message = mp.create_osd_overlay('ass-events')
message.data = '{\\an5\\pos(640,360)\\fs34\\bord2}Connection lost. Reconnecting…'
message.res_x, message.res_y, message.z = 1280, 720, 100

mp.observe_property('time-pos', 'number', function(_, v) position = v or position end)
mp.observe_property('duration', 'number', function(_, v) duration = v or duration end)
mp.observe_property('file-size', 'number', function(_, v) size = v or size end)
mp.observe_property('file-format', 'string', function(_, v) format = v or format end)

local function at_the_end()
  return position and duration and position >= duration - end_margin_secs
end

-- Whether the entry stopped because its connection was lost
local function lost()
  if not opened then return down and end_reason == 'error' end
  if end_reason == 'error' then return true end
  if end_reason ~= 'eof' then return false end
  -- A channel has no end, unless it is a recording: a file has a size. So has
  -- an HLS channel in some mpv versions, but that is its playlist's
  if opts.live then return format == 'hls' or not (size and at_the_end()) end
  if not duration or at_the_end() then return false end
  -- Reopened and ended without playing on: the file is shorter than it says
  return not (resumed_at and position and position <= resumed_at + 1)
end

local function stop_waiting()
  if timer then timer:kill() end
  timer = nil
  if idle_before then mp.set_property('idle', idle_before) end
  idle_before = nil
end

mp.register_event('start-file', function()
  stop_waiting()
  if not reopening then
    entry, opened = mp.get_property_number('playlist-pos'), false
    -- The provider has been asked these times already, whichever entry it was
    if not down then attempts = 0 end
    resumed_at, position, duration, size, format = nil, nil, nil, nil, nil
  end
end)

mp.add_hook('on_load', 50, function()
  if reopening and not opts.live and position then
    resumed_at = position
    mp.set_property('file-local-options/start', tostring(position))
  end
  reopening = false
end)

mp.register_event('file-loaded', function()
  opened, down, loaded_at = true, false, mp.get_time()
  recovered = recovered or attempts > 0
  direct = mp.get_property('stream-path') == mp.get_property('path')
end)

mp.register_event('playback-restart', function()
  message:remove()
end)

mp.register_event('end-file', function(event) end_reason = event.reason end)

-- mpv waits for this before it moves on, or quits after the last entry
mp.add_hook('on_after_end_file', 50, function()
  if not lost() then
    -- mpv would exit as if the stream had failed, for the attempts that did
    local last = entry == mp.get_property_number('playlist-count') - 1
    if recovered and last and end_reason == 'eof' and mp.get_property('idle') == 'no' then
      mp.command('quit 0')
    end
    return
  end
  if loaded_at and mp.get_time() - loaded_at >= steady_secs then attempts = 0 end
  loaded_at, down = nil, true
  attempts = attempts + 1
  local wait = waits[attempts]
  if not wait then
    mp.command('quit 2')
    return
  end
  -- mpv asks yt-dlp about an address that does not open, which takes seconds
  -- and asks the provider once more. One it was not needed for goes without.
  if direct then mp.set_property('ytdl', 'no') end
  -- Idle rather than held in this hook: the window can still be closed
  idle_before = mp.get_property('idle')
  mp.set_property('idle', 'yes')
  mp.command('playlist-play-index none')
  message:update()
  timer = mp.add_timeout(wait, function()
    reopening = true
    mp.commandv('playlist-play-index', tostring(entry))
  end)
end)
