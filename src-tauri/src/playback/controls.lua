-- Better IPTV: the player's own controls, drawn over the video in place of
-- mpv's (Settings → Playback). Based on pull request #111 by RyanBeckett.
--
-- Moving the mouse anywhere shows everything: Close at the top right, the
-- timeline and one row of buttons at the bottom. It fades after a few seconds
-- of stillness and stays while paused. Live TV has no timeline.
--
-- A click on the picture pauses, a double click goes fullscreen. ←/→ jump
-- 10 s and ↑/↓ change the volume, unless the viewer's input.conf says otherwise.
--
-- Options (script-opts, prefix biptv-player-): live (yes for live TV) and
-- series (the series' name, for the pause screen). The queued episodes' titles
-- are the playlist's.

local assdraw = require 'mp.assdraw'
local options = require 'mp.options'
local utils = require 'mp.utils'
local unpack = unpack or table.unpack

-- A viewer who turned mpv's controls off (osc=no in mpv.conf) has others in
-- their place, such as uosc: leave those alone
if not mp.get_property_bool('osc', true) then return end

local opts = { appearance_dir = '', live = false, series = '' }
options.read_options(opts, 'biptv-player')

local FONT = 'Noto Sans'

---------------------------------------------------------------------------
-- Colours and drawing
---------------------------------------------------------------------------

-- ASS colours are BGR
local function bgr(hex)
  hex = hex:gsub('#', '')
  return hex:sub(5, 6) .. hex:sub(3, 4) .. hex:sub(1, 2)
end
local ACCENT = bgr('F2B441')
local WHITE = 'FFFFFF'
local GREY = bgr('B3B3B3')
local TRACK = bgr('5A5A5A')
local BUFFERED = bgr('8C8C8C')
local PANEL = bgr('262626')
-- Text on the accent (the LIVE badge): dark, as on the app's amber buttons
local ON_ACCENT = bgr('111111')

local overlay = mp.create_osd_overlay('ass-events')
local w, h, s = 0, 0, 1 -- osd size and scale (1 at 1080p)

-- While set, everything drawn is cut to this box (x1, y1, x2, y2), and
-- click targets with it
local clip_box = nil
local function clip_tag()
  if not clip_box then return '' end
  return string.format('\\clip(%d,%d,%d,%d)', clip_box[1], clip_box[2], clip_box[3], clip_box[4])
end

-- One ASS event: position, colour, alpha (00 opaque .. FF clear), then body
local function event(ass, x, y, colour, alpha, body, an)
  ass:new_event()
  ass:append(string.format('{\\an%d\\pos(%.1f,%.1f)\\bord0\\shad0\\1c&H%s&\\1a&H%s&%s}',
    an or 7, x, y, colour, alpha or '00', clip_tag()))
  ass:append(body)
end

local function rect(ass, x, y, rw, rh, colour, alpha)
  if rw <= 0 or rh <= 0 then return end
  event(ass, 0, 0, colour, alpha,
    string.format('{\\p1}m %d %d l %d %d %d %d %d %d{\\p0}', x, y, x + rw, y, x + rw, y + rh, x, y + rh))
end

local function rounded(ass, x, y, rw, rh, r, colour, alpha)
  ass:new_event()
  ass:append(string.format('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H%s&\\1a&H%s&%s}', colour, alpha or '00', clip_tag()))
  ass:draw_start()
  ass:round_rect_cw(x, y, x + rw, y + rh, r)
  ass:draw_stop()
end

local function circle(ass, cx, cy, r, colour, alpha)
  rounded(ass, cx - r, cy - r, 2 * r, 2 * r, r, colour, alpha)
end

-- Text for inside an ASS event: nothing in a title is read as a tag
local function esc(str)
  return (str:gsub('\\', '\\\239\187\191'):gsub('{', '\\{'):gsub('}', '\\}'):gsub('%s+', ' '))
end

local function text(ass, x, y, str, size, colour, an, bold)
  event(ass, x, y, colour, '00', string.format('{\\fn%s\\fs%d\\b%d}%s', FONT, size, bold and 1 or 0, esc(str)), an)
end

-- A vector icon: `path` in a 24×24 box, drawn `size` px wide at x,y (top-left)
local function icon(ass, x, y, size, path, colour, alpha)
  local k = size / 24
  local scaled = path:gsub('(-?[%d%.]+)', function(n) return string.format('%.1f', tonumber(n) * k) end)
  event(ass, x, y, colour, alpha, '{\\p1}' .. scaled .. '{\\p0}')
end

local ICONS = {
  play = 'm 5 2 l 22 12 5 22 m 6.7 5 l 6.7 19 18.6 12',
  pause = 'm 4 3 l 10 3 10 21 4 21 m 5.5 4.5 l 5.5 19.5 8.5 19.5 8.5 4.5 ' ..
    'm 14 3 l 20 3 20 21 14 21 m 15.5 4.5 l 15.5 19.5 18.5 19.5 18.5 4.5',
  vol = 'm 2 9 l 7 9 l 13 3 l 13 21 l 7 15 l 2 15 m 3.5 10.5 l 3.5 13.5 7.6 13.5 11.5 17.5 11.5 6.5 7.6 10.5',
  wave1 = 'm 15 8 b 17 10 17 14 15 16 l 16 17 b 19 14 19 10 16 7',
  wave2 = 'm 17 5 b 21 9 21 15 17 19 l 18 20 b 23 15 23 9 18 4',
  mute = 'm 16 9 l 17 8 l 23 14 l 22 15 m 22 8 l 23 9 l 17 15 l 16 14',
  next = 'm 3 3 l 16 12 l 3 21 m 4.6 6 l 4.6 18 13.2 12 m 18 3 l 19.7 3 l 19.7 21 l 18 21',
  episodes = 'm 7 3 l 22 3 l 22 14 l 20 14 l 20 5 l 7 5 m 4 6 l 19 6 l 19 17 l 17 17 l 17 8 l 4 8 m 1 9 l 16 9 l 16 21 l 1 21 m 2.5 10.5 l 2.5 19.5 14.5 19.5 14.5 10.5',
  subs = 'm 1 3 l 23 3 l 23 18 l 19 18 l 19 22 l 15 18 l 1 18 m 2.5 4.5 l 2.5 16.5 15.6 16.5 17.5 18.4 17.5 16.5 21.5 16.5 21.5 4.5',
  subs_lines = 'm 4 8 l 10 8 l 10 10 l 4 10 m 12 8 l 20 8 l 20 10 l 12 10 m 4 12 l 14 12 l 14 14 l 4 14 m 16 12 l 20 12 l 20 14 l 16 14',
  full = 'm 1 1 l 9 1 l 9 3 l 3 3 l 3 9 l 1 9 m 15 1 l 23 1 l 23 9 l 21 9 l 21 3 l 15 3 m 1 15 l 3 15 l 3 21 l 9 21 l 9 23 l 1 23 m 21 15 l 23 15 l 23 23 l 15 23 l 15 21 l 21 21',
  unfull = 'm 7 1 l 9 1 l 9 9 l 1 9 l 1 7 l 7 7 m 15 1 l 17 1 l 17 7 l 23 7 l 23 9 l 15 9 m 1 15 l 9 15 l 9 23 l 7 23 l 7 17 l 1 17 m 15 15 l 23 15 l 23 17 l 17 17 l 17 23 l 15 23',
  -- Two crossed bars
  close = 'm 3 5 l 5 3 l 12 10 l 19 3 l 21 5 l 14 12 l 21 19 l 19 21 l 12 14 l 5 21 l 3 19 l 10 12',
  chevron = 'm 5 8 l 7 6 l 12 11 l 17 6 l 19 8 l 12 15',
  chevron_up = 'm 5 16 l 7 18 l 12 13 l 17 18 l 19 16 l 12 9',
  check = 'm 3 12 l 5 10 l 9 14 l 19 4 l 21 6 l 9 18',
}

-- A gear: eight teeth round a ring, the hole wound the other way so it stays open
local function gear()
  local cx, cy, teeth = 12, 12, 8
  local outer, root, hole = 11.5, 8.6, 3.6
  local pts, inner = {}, {}
  for i = 0, teeth - 1 do
    local a = i * 2 * math.pi / teeth
    local half = math.pi / teeth
    for _, p in ipairs({ { a - half * 0.95, root }, { a - half * 0.45, outer }, { a + half * 0.45, outer },
      { a + half * 0.95, root } }) do
      local r = p[2] - 1.6
      table.insert(inner, 1, string.format('%.2f %.2f', cx + r * math.cos(p[1]), cy + r * math.sin(p[1])))
      table.insert(pts, string.format('%.2f %.2f', cx + p[2] * math.cos(p[1]), cy + p[2] * math.sin(p[1])))
    end
  end
  local path = 'm ' .. pts[1] .. ' l ' .. table.concat(pts, ' ', 2)
  path = path .. ' m ' .. inner[1] .. ' l ' .. table.concat(inner, ' ', 2)
  local ring = {}
  for i = 0, 24 do
    local a = i * 2 * math.pi / 24
    table.insert(ring, string.format('%.2f %.2f', cx + hole * math.cos(a), cy + hole * math.sin(a)))
  end
  path = path .. ' m ' .. ring[1] .. ' l ' .. table.concat(ring, ' ', 2)
  ring = {}
  hole = hole - 1.5
  for i = 24, 0, -1 do
    local a = i * 2 * math.pi / 24
    table.insert(ring, string.format('%.2f %.2f', cx + hole * math.cos(a), cy + hole * math.sin(a)))
  end
  return path .. ' m ' .. ring[1] .. ' l ' .. table.concat(ring, ' ', 2)
end
ICONS.gear = gear()

---------------------------------------------------------------------------
-- State
---------------------------------------------------------------------------

local mouse = { x = -1, y = -1 }
local visible = true
local last_activity = mp.get_time()
local hidden_after = 3
local targets = {} -- clickable rects of the last render: {x, y, w, h, fn, id}
local panel = nil -- 'tracks' | 'episodes' | 'settings' | nil
-- A panel column longer than the screen scrolls: its first shown row, by
-- column title, kept while the panel stays open; and the areas the wheel
-- scrolls in the last render ({x, y, w, h, key, max})
local col_offset = {}
local scroll_regions = {}
local seeking = false

-- Asks for a redraw (see Render)
local dirty = true
local function render() dirty = true end

local function prop(name, default)
  local v = mp.get_property_native(name)
  if v == nil then return default end
  return v
end

local function fmt_time(secs)
  secs = math.max(0, math.floor(secs or 0))
  local hh, mm, ss = math.floor(secs / 3600), math.floor(secs / 60) % 60, secs % 60
  if hh > 0 then return string.format('%d:%02d:%02d', hh, mm, ss) end
  return string.format('%d:%02d', mm, ss)
end

local function inside(x, y, rw, rh)
  return mouse.x >= x and mouse.x <= x + rw and mouse.y >= y and mouse.y <= y + rh
end

-- An area the mouse can click; returns whether it is hovered
local function target(id, x, y, rw, rh, fn)
  if clip_box then
    local x2, y2 = math.min(x + rw, clip_box[3]), math.min(y + rh, clip_box[4])
    x, y = math.max(x, clip_box[1]), math.max(y, clip_box[2])
    rw, rh = x2 - x, y2 - y
    if rw <= 0 or rh <= 0 then return false end
  end
  table.insert(targets, { x = x, y = y, w = rw, h = rh, fn = fn, id = id })
  return inside(x, y, rw, rh)
end

local function playlist_count() return prop('playlist-count', 0) end
-- The entry that plays, or played last: while reconnect.lua waits there is
-- none, and Next goes on from the one that was lost
local last_pos = 0
mp.observe_property('playlist-pos', 'number', function(_, pos)
  if pos and pos >= 0 then last_pos = pos end
end)
local function playlist_pos()
  local pos = prop('playlist-pos', -1)
  return pos >= 0 and pos or last_pos
end
-- Go to a playlist entry, playing: also when this one was paused
local function play_entry(index)
  mp.commandv('playlist-play-index', tostring(index))
  mp.set_property_bool('pause', false)
end
local function play_next() play_entry(playlist_pos() + 1) end
local function has_next() return not opts.live and playlist_pos() + 1 < playlist_count() end

-- How the app titles queued episodes, "S2 E5 · Name": season, number, name.
-- Anything else is a name alone.
local function parse_episode(title)
  local season, number, name = title:match('^S(%d+) E(%d+) · (.*)$')
  if not season then return nil, nil, title end
  -- "S1 E7 · Episode 7" says it twice
  if name == 'Episode ' .. number then name = '' end
  return tonumber(season), tonumber(number), name
end

---------------------------------------------------------------------------
-- Timeline, volume and title
---------------------------------------------------------------------------

local function timeline_geometry()
  local x0, x1 = 210 * s, w - 210 * s
  local y = h - 148 * s
  return x0, x1, y
end

local function draw_gradient(ass, top)
  -- Bands from 70 % black to clear (ASS has no gradients), on whole pixels
  -- so no two overlap: an overlap draws a darker line
  local height = math.floor((top and 220 or 320) * s)
  local bands = math.max(1, math.floor(height / 4))
  local edges = {}
  for i = 0, bands do edges[i] = math.floor(height * i / bands) end
  for i = 0, bands - 1 do
    -- Eased: dark near the edge, fading quickly toward the middle
    local t = (i + 0.5) / bands
    local alpha = string.format('%02X', math.floor(0x4C + (0xFF - 0x4C) * t * t * (3 - 2 * t)))
    local y0, y1 = edges[i], edges[i + 1]
    if top then rect(ass, 0, y0, w, y1 - y0, '000000', alpha)
    else rect(ass, 0, h - y1, w, y1 - y0, '000000', alpha) end
  end
end

local function draw_timeline(ass)
  local x0, x1, y = timeline_geometry()
  local duration = prop('duration', 0)
  local pos = prop('time-pos', 0)
  if duration <= 0 then return end
  local hovered = target('timeline', x0 - 10 * s, y - 24 * s, x1 - x0 + 20 * s, 48 * s, function()
    seeking = true
  end) or seeking
  local thick = (hovered and 10 or 6) * s
  local frac = math.min(1, math.max(0, pos / duration))
  if seeking and x1 > x0 then
    -- Dragging: follow the mouse now, not the seek MPV is still doing
    frac = math.min(1, math.max(0, (mouse.x - x0) / (x1 - x0)))
    pos = frac * duration
  end
  local cache = prop('demuxer-cache-time', 0)
  local buffered = math.min(1, math.max(frac, cache / duration))
  rect(ass, x0, y - thick / 2, x1 - x0, thick, TRACK)
  rect(ass, x0, y - thick / 2, (x1 - x0) * buffered, thick, BUFFERED)
  rect(ass, x0, y - thick / 2, (x1 - x0) * frac, thick, ACCENT)
  circle(ass, x0 + (x1 - x0) * frac, y, (hovered and 12 or 6) * s, ACCENT)
  text(ass, 80 * s, y, fmt_time(pos), 28 * s, WHITE, 4)
  text(ass, w - 80 * s, y, '−' .. fmt_time(math.max(0, duration - pos)), 28 * s, WHITE, 6)

  -- The time under the mouse
  if hovered and mouse.x >= x0 and mouse.x <= x1 then
    text(ass, mouse.x, y - 34 * s, fmt_time((mouse.x - x0) / (x1 - x0) * duration), 28 * s, WHITE, 2, true)
  end
end

local last_drag_seek = 0
local function seek_to_mouse(exact)
  -- While dragging, a keyframe seek at most every 80 ms; the release seeks exactly
  if not exact then
    local now = mp.get_time()
    if now - last_drag_seek < 0.08 then return end
    last_drag_seek = now
  end
  local x0, x1 = timeline_geometry()
  local frac = math.min(1, math.max(0, (mouse.x - x0) / (x1 - x0)))
  mp.commandv('seek', tostring(frac * 100), exact and 'absolute-percent+exact' or 'absolute-percent+keyframes')
end

local function button(ass, id, x, cy, size, path, fn)
  local hovered = target(id, x - 8 * s, cy - size / 2 - 8 * s, size + 16 * s, size + 16 * s, fn)
  local sz = size * (hovered and 1.2 or 1)
  icon(ass, x + size / 2 - sz / 2, cy - sz / 2, sz, path, WHITE)
  return hovered
end

local volume_x, volume_width = 0, 0
local volume_drag = false
local function draw_volume(ass, x, cy, size)
  local muted = prop('mute', false)
  local volume = prop('volume', 100)
  target('volume', x - 8 * s, cy - size / 2 - 8 * s, size + 16 * s, size + 16 * s, function()
    mp.commandv('cycle', 'mute')
  end)
  icon(ass, x, cy - size / 2, size, ICONS.vol, WHITE)
  if muted or volume == 0 then
    icon(ass, x, cy - size / 2, size, ICONS.mute, WHITE)
  else
    icon(ass, x, cy - size / 2, size, ICONS.wave1, WHITE)
    if volume > 50 then icon(ass, x, cy - size / 2, size, ICONS.wave2, WHITE) end
  end
  volume_x, volume_width = x + size + 22 * s, 140 * s
  local active = target('volume-slider', volume_x - 8 * s, cy - 22 * s, volume_width + 16 * s, 44 * s,
    function() volume_drag = true end)
  local fill = muted and 0 or volume_width * math.min(1, volume / 100)
  rect(ass, volume_x, cy - 2 * s, volume_width, 4 * s, TRACK)
  rect(ass, volume_x, cy - 2 * s, fill, 4 * s, WHITE)
  circle(ass, volume_x + fill, cy, (active and 9 or 7) * s, WHITE)
end

local function set_volume_from_mouse()
  local frac = math.min(1, math.max(0, (mouse.x - volume_x) / volume_width))
  mp.set_property_number('volume', math.floor(frac * 100 + 0.5))
  mp.set_property_bool('mute', false)
end

-- Live TV: a badge and the channel. A film or episode: its name, centred.
local function draw_title(ass, x, cy)
  local title = prop('media-title', '')
  if opts.live then
    rounded(ass, x, cy - 16 * s, 70 * s, 32 * s, 4 * s, ACCENT)
    text(ass, x + 35 * s, cy, 'LIVE', 20 * s, ON_ACCENT, 5, true)
    text(ass, x + 86 * s, cy, title, 32 * s, WHITE, 4, true)
    return
  end
  local season, number, name = parse_episode(title)
  -- A long name is shortened, so it stays clear of the buttons either side
  if #name > 60 then name = name:sub(1, 59):gsub('[\192-\255]?[\128-\191]*$', ''):gsub('%s+$', '') .. '…' end
  if season then
    event(ass, w / 2, cy, WHITE, '00', string.format('{\\fn%s\\fs%d\\b1}S%d:E%d{\\b0\\1c&H%s&}   %s', FONT,
      32 * s, season, number, GREY, esc(name)), 5)
  else
    text(ass, w / 2, cy, name, 32 * s, WHITE, 5, true)
  end
end

---------------------------------------------------------------------------
-- Panels
---------------------------------------------------------------------------

-- Language names for the codes files carry (ISO 639-1, and 639-2 in both
-- its forms); anything else shows its code
local LANGUAGES = {}
for _, row in ipairs({
  { 'English', 'en', 'eng' }, { 'German', 'de', 'deu', 'ger' }, { 'French', 'fr', 'fra', 'fre' },
  { 'Spanish', 'es', 'spa' }, { 'Italian', 'it', 'ita' }, { 'Portuguese', 'pt', 'por' },
  { 'Dutch', 'nl', 'nld', 'dut' }, { 'Swedish', 'sv', 'swe' }, { 'Danish', 'da', 'dan' },
  { 'Norwegian', 'no', 'nor', 'nb', 'nob', 'nn', 'nno' }, { 'Finnish', 'fi', 'fin' },
  { 'Icelandic', 'is', 'isl', 'ice' }, { 'Polish', 'pl', 'pol' }, { 'Czech', 'cs', 'ces', 'cze' },
  { 'Slovak', 'sk', 'slk', 'slo' }, { 'Hungarian', 'hu', 'hun' }, { 'Romanian', 'ro', 'ron', 'rum' },
  { 'Bulgarian', 'bg', 'bul' }, { 'Greek', 'el', 'ell', 'gre' }, { 'Turkish', 'tr', 'tur' },
  { 'Russian', 'ru', 'rus' }, { 'Ukrainian', 'uk', 'ukr' }, { 'Serbian', 'sr', 'srp' },
  { 'Croatian', 'hr', 'hrv' }, { 'Slovenian', 'sl', 'slv' }, { 'Bosnian', 'bs', 'bos' },
  { 'Albanian', 'sq', 'sqi', 'alb' }, { 'Lithuanian', 'lt', 'lit' }, { 'Latvian', 'lv', 'lav' },
  { 'Estonian', 'et', 'est' }, { 'Irish', 'ga', 'gle' }, { 'Welsh', 'cy', 'cym', 'wel' },
  { 'Arabic', 'ar', 'ara' }, { 'Hebrew', 'he', 'heb' }, { 'Persian', 'fa', 'fas', 'per' },
  { 'Hindi', 'hi', 'hin' }, { 'Urdu', 'ur', 'urd' }, { 'Bengali', 'bn', 'ben' },
  { 'Tamil', 'ta', 'tam' }, { 'Telugu', 'te', 'tel' }, { 'Punjabi', 'pa', 'pan' },
  { 'Chinese', 'zh', 'zho', 'chi' }, { 'Japanese', 'ja', 'jpn' }, { 'Korean', 'ko', 'kor' },
  { 'Thai', 'th', 'tha' }, { 'Vietnamese', 'vi', 'vie' }, { 'Indonesian', 'id', 'ind' },
  { 'Malay', 'ms', 'msa', 'may' }, { 'Filipino', 'tl', 'tgl', 'fil' }, { 'Catalan', 'ca', 'cat' },
  { 'Basque', 'eu', 'eus', 'baq' }, { 'Galician', 'gl', 'glg' }, { 'Latin', 'la', 'lat' },
}) do
  for k = 2, #row do LANGUAGES[row[k]] = row[1] end
end

local function language_name(code)
  if not code or code == '' then return nil end
  local key = code:lower()
  return LANGUAGES[key] or LANGUAGES[key:match('^(%a+)[-_]') or ''] or code:upper()
end

-- "English", or "English · Commentary" when the track has a title of its own
local function track_label(t)
  local parts = {}
  local title = t.title and t.title:gsub('^%s+', ''):gsub('%s+$', '') or ''
  -- Some files put the language only in the title ("EN")
  local name = language_name(t.lang) or LANGUAGES[title:lower()]
  if name then table.insert(parts, name) end
  local plain = title:lower()
  if title ~= '' and plain ~= (t.lang or ''):lower() and plain ~= (name or ''):lower()
    and LANGUAGES[plain] ~= name then
    table.insert(parts, title)
  end
  if #parts == 0 then table.insert(parts, (t.type == 'sub' and 'Subtitles ' or 'Track ') .. t.id) end
  return table.concat(parts, ' · ')
end

-- A panel of choices in columns above the button at `anchor_x`, open while
-- the mouse is on the button or the panel. `cols`: { title, items }, each
-- item { id, label, selected, fn }.
local function draw_columns_panel(ass, anchor_x, anchor_hovered, cols, colw)
  local row = 52 * s
  colw = colw * s
  local rows = 0
  for _, col in ipairs(cols) do rows = math.max(rows, #col[2]) end
  -- As many rows as fit between the top of the window and the controls; a
  -- longer column (a film with twenty subtitle languages) scrolls
  local fit = math.max(3, math.floor((h - 120 * s - 110 * s - 40 * s) / row))
  local shown = math.min(rows, fit)
  local pw, ph = colw * #cols + 40 * s, 90 * s + shown * row + 20 * s
  local px = math.max(20 * s, math.min(w - pw - 20 * s, anchor_x - pw / 2))
  local py = h - 120 * s - ph
  if not anchor_hovered and not inside(px, py, pw, ph + 40 * s) then
    panel = nil
    col_offset = {}
    return
  end
  rounded(ass, px, py, pw, ph, 6 * s, PANEL)
  -- A click between the choices is not one on the picture
  target('panel', px, py, pw, ph, function() end)
  for c, col in ipairs(cols) do
    local cx = px + 20 * s + (c - 1) * colw
    local items = col[2]
    local max_off = math.max(0, #items - shown)
    local off = col_offset[col[1]]
    if off == nil then
      -- Opening: the selected item in view
      off = 0
      for i, item in ipairs(items) do
        if item.selected and i > shown then off = i - shown end
      end
    end
    off = math.max(0, math.min(off, max_off))
    col_offset[col[1]] = off
    text(ass, cx + 30 * s, py + 30 * s, col[1], 34 * s, WHITE, 7, true)
    for i = off + 1, math.min(#items, off + shown) do
      local item = items[i]
      local ry = py + 80 * s + (i - off - 1) * row
      local hovered = target(item.id, cx, ry, colw - 10 * s, row, item.fn)
      if item.selected then icon(ass, cx, ry + row / 2 - 12 * s, 24 * s, ICONS.check, WHITE) end
      clip_box = { math.floor(cx), math.floor(ry), math.floor(cx + colw - 10 * s), math.ceil(ry + row) }
      text(ass, cx + 40 * s, ry + row / 2, item.label, 28 * s, (hovered or item.selected) and WHITE or GREY, 4,
        item.selected)
      clip_box = nil
    end
    if max_off > 0 then
      table.insert(scroll_regions, { x = cx, y = py, w = colw, h = ph, key = col[1], max = max_off })
      -- More above or below: a quiet count beside the column's title, and at its foot
      if off > 0 then
        text(ass, cx + colw - 30 * s, py + 30 * s, '▲ ' .. off, 22 * s, GREY, 9, false)
      end
      local below = #items - off - shown
      if below > 0 then
        text(ass, cx + colw - 30 * s, py + ph - 10 * s, '▼ ' .. below .. ' more', 22 * s, GREY, 3, false)
      end
    end
  end
end

-- A positioned speaker cue can be classified as a sign by libass.
-- Include it when scaling, without stripping positioning or speaker colours.
mp.set_property_native('sub-scale-signs', true)

-- The styles need `sub-border-style` (mpv 0.39): an older mpv draws no box
-- and a pale shadow, so there the panel has the size alone
local subtitle_styles = mp.get_property('sub-border-style') and {
  { name = 'Outline', border = 'outline-and-shadow', outline = 1.65, shadow = 0 },
  { name = 'Shadow', border = 'outline-and-shadow', outline = 0, shadow = 2 },
  { name = 'Boxed', border = 'opaque-box', outline = 3, shadow = 0 },
} or {}

-- Each preference has its own fixed-width record. A window changing size
-- cannot overwrite a newer style picked in another window. Open existing
-- records without truncating them, including when two windows first save.
local function preference_path(key)
  if opts.appearance_dir ~= '' then
    return utils.join_path(opts.appearance_dir, 'subtitle-' .. key)
  end
end

local function read_preference(key)
  local path = preference_path(key)
  local file = path and io.open(path, 'rb')
  if not file then return end
  local value = file:read(8)
  file:close()
  if value and #value == 8 then return value:match('^(%S+)%s*$') end
end

local function save_preference(key, value)
  local path = preference_path(key)
  if not path then return end
  local file = io.open(path, 'r+b')
  if not file then
    local empty = io.open(path, 'ab')
    if empty then empty:close(); file = io.open(path, 'r+b') end
  end
  if file then
    local written = file:write(string.format('%-8s', value))
    local closed = file:close()
    if written and closed then return end
  end
  mp.msg.warn('Could not save subtitle ' .. key)
end

local function apply_subtitle_size(percent)
  mp.set_property_number('sub-scale', percent / 100)
  mp.set_property_number('secondary-sub-scale', percent / 100)
end

local function set_subtitle_style(style)
  mp.set_property('sub-border-style', style.border)
  mp.set_property_number('sub-outline-size', style.outline)
  mp.set_property_number('sub-shadow-offset', style.shadow)
  -- Styled tracks have their own style table. Replace just the border fields,
  -- leaving language colours, positioning, and unrelated user options intact.
  local overrides = {}
  for _, entry in ipairs(prop('sub-ass-style-overrides', {})) do
    if not entry:match('^BorderStyle=') and not entry:match('^Outline=') and not entry:match('^Shadow=') then
      table.insert(overrides, entry)
    end
  end
  table.insert(overrides, 'BorderStyle=' .. (style.border == 'opaque-box' and '3' or '1'))
  table.insert(overrides, 'Outline=' .. style.outline)
  table.insert(overrides, 'Shadow=' .. style.shadow)
  mp.set_property_native('sub-ass-style-overrides', overrides)
end

local saved_size = tonumber(read_preference('size') or '')
if saved_size and saved_size >= 50 and saved_size <= 200 and saved_size % 5 == 0 then
  apply_subtitle_size(saved_size)
end
local saved_style = read_preference('style')
for _, style in ipairs(subtitle_styles) do
  if style.name == saved_style then set_subtitle_style(style) end
end

-- A stream's video renditions ("1080p · 5.2 Mb/s"); most streams have one
local function quality_label(t)
  local parts = {}
  local hgt = t['demux-h']
  if hgt then table.insert(parts, hgt .. 'p') end
  local rate = t['hls-bitrate'] or t['demux-bitrate']
  if rate and rate > 0 then table.insert(parts, string.format('%.1f Mb/s', rate / 1e6)) end
  if #parts == 0 then table.insert(parts, t.title or ('Version ' .. t.id)) end
  return table.concat(parts, ' · ')
end

-- Tracks picked in the menus, to be found again by language in the next
-- episode: mpv keeps a pick as the track's number, and the next file may
-- number its languages differently (German first in one, English in another).
-- Off, from the menu or a key, stays off.
local by_language = {}
mp.register_event('start-file', function()
  for property in pairs(by_language) do
    if mp.get_property('options/' .. property) ~= 'no' then mp.set_property(property, 'auto') end
  end
end)

local track_picker_open = false
local function draw_tracks_panel(ass, anchor_x, anchor_hovered)
  -- The choice holds for the episodes after this one too: each new file
  -- picks its tracks afresh, by language, so the language is kept as well
  local sid = prop('sid', false)
  local subs = { { id = 'sid-no', label = 'Off', selected = sid == false or sid == 'no', fn = function()
    mp.set_property('sid', 'no')
    mp.set_property('slang', '')
    by_language.sid = nil
  end } }
  for _, t in ipairs(prop('track-list', {})) do
    if t.type == 'sub' then
      table.insert(subs, { id = 'sid-' .. t.id, label = track_label(t), selected = t.selected, fn = function()
        mp.set_property('sid', tostring(t.id))
        if t.lang and t.lang ~= '' then
          mp.set_property('slang', t.lang)
          by_language.sid = true
        end
      end })
    end
  end
  local pw, ph = 540 * s, (#subtitle_styles > 0 and 318 or 170) * s
  local px = math.max(10 * s, math.min(w - pw - 20 * s, anchor_x - pw / 2))
  local py = h - 120 * s - ph
  local row = 46 * s
  local shown = math.min(#subs, math.max(1, math.floor((py - 20 * s) / row)))
  local extra = track_picker_open and shown * row or 0
  if not anchor_hovered and not inside(px, py - extra, pw, ph + extra + 40 * s) then
    panel = nil
    track_picker_open = false
    col_offset.Subtitles = nil
    return
  end

  local function control(id, x, y, width, height, fn, selected)
    local hovered = target(id, x, y, width, height, fn)
    rounded(ass, x, y, width, height, 6 * s, selected and ACCENT or hovered and BUFFERED or TRACK)
    rounded(ass, x + 2 * s, y + 2 * s, width - 4 * s, height - 4 * s, 5 * s, PANEL)
  end

  target('subtitle-panel', px, py - extra, pw, ph + extra, function() end)
  rounded(ass, px, py - extra, pw, ph + extra, 12 * s, PANEL)
  local selected_index = 1
  for i, item in ipairs(subs) do
    if item.selected then selected_index = i end
  end
  if track_picker_open then
    local off = math.min(col_offset.Subtitles or math.max(0, selected_index - shown), #subs - shown)
    col_offset.Subtitles = off
    for i = 1, shown do
      local item = subs[off + i]
      local y = py - extra + (i - 1) * row
      local hovered = target(item.id, px, y, pw, row, function()
        item.fn()
        track_picker_open = false
        col_offset.Subtitles = nil
      end)
      clip_box = { math.floor(px), math.floor(y), math.ceil(px + pw - 20 * s), math.ceil(y + row) }
      text(ass, px + 28 * s, y + row / 2, item.label, 24 * s, item.selected and ACCENT or hovered and WHITE or GREY, 4, item.selected)
      clip_box = nil
    end
    table.insert(scroll_regions, { x = px, y = py - extra, w = pw, h = extra, key = 'Subtitles', max = #subs - shown })
  end

  local left, right = px + 24 * s, px + pw - 24 * s
  text(ass, left, py + 43 * s, 'Subtitles', 34 * s, WHITE, 4, true)
  local tx, tw = right - 240 * s, 240 * s
  control('subtitle-track', tx, py + 20 * s, tw, row, function()
    track_picker_open = not track_picker_open
    col_offset.Subtitles = nil
  end)
  clip_box = { math.floor(tx), math.floor(py), math.ceil(right - 35 * s), math.ceil(py + 70 * s) }
  text(ass, tx + 12 * s, py + 43 * s, subs[selected_index].label, 24 * s, WHITE, 4)
  clip_box = nil
  icon(ass, right - 32 * s, py + 32 * s, 22 * s, track_picker_open and ICONS.chevron or ICONS.chevron_up, GREY)
  rect(ass, left, py + 84 * s, right - left, 1 * s, TRACK)

  local percent = math.floor(prop('sub-scale', 1) * 100 + 0.5)
  local cy = py + 127 * s
  text(ass, left, cy, 'Text size', 26 * s, WHITE, 4, true)
  text(ass, right - 104 * s, cy, percent .. '%', 28 * s, WHITE, 5, true)
  for _, delta in ipairs({ -5, 5 }) do
    local x = right - (delta < 0 and 208 or 48) * s
    local next_size = math.max(50, math.min(200, 5 * math.floor(percent / 5 + 0.5) + delta))
    control('subsize-' .. delta, x, cy - 24 * s, 48 * s, 48 * s, function()
      apply_subtitle_size(next_size)
      save_preference('size', tostring(next_size))
    end)
    text(ass, x + 24 * s, cy, delta < 0 and '−' or '+', 32 * s, next_size == percent and GREY or WHITE, 5)
  end

  if #subtitle_styles == 0 then return end
  text(ass, left, py + 180 * s, 'Style', 26 * s, WHITE, 4, true)
  local gap = 10 * s
  local sw = (right - left - 2 * gap) / 3
  local border = prop('sub-border-style', 'outline-and-shadow')
  local shadow = prop('sub-shadow-offset', 0)
  local current = border ~= 'outline-and-shadow' and 'Boxed' or shadow > 0 and 'Shadow' or 'Outline'
  for i, style in ipairs(subtitle_styles) do
    local x, y = left + (i - 1) * (sw + gap), py + 202 * s
    control('substyle-' .. style.name, x, y, sw, 94 * s, function()
      set_subtitle_style(style)
      save_preference('style', style.name)
    end, current == style.name)
    rounded(ass, x + 12 * s, y + 9 * s, sw - 24 * s, 44 * s, 4 * s, BUFFERED)
    local cx = x + sw / 2
    if style.name == 'Boxed' then rect(ass, cx - 27 * s, y + 11 * s, 54 * s, 40 * s, ON_ACCENT) end
    event(ass, cx, y + 31 * s, WHITE, '00',
      string.format('{\\fn%s\\fs%d\\b1\\bord%.1f\\shad%.1f\\3c&H000000&\\4c&H000000&}Aa',
        FONT, 32 * s, style.name == 'Outline' and 2 * s or 0, style.shadow * s), 5)
    text(ass, cx, y + 72 * s, style.name, 23 * s, current == style.name and ACCENT or WHITE, 5)
  end
end

-- The gear: playback speed, how the picture fills the window, and the
-- stream's quality when it offers more than one (an IPTV stream rarely does;
-- a film's 4K copy is a separate title, chosen in the app)
local function draw_settings_panel(ass, anchor_x, anchor_hovered)
  local speed = prop('speed', 1)
  local speeds = {}
  for _, v in ipairs({ 0.5, 0.75, 1, 1.25, 1.5 }) do
    table.insert(speeds, {
      id = 'speed-' .. v,
      label = v == 1 and 'Normal' or (tostring(v) .. '×'),
      selected = math.abs(speed - v) < 0.01,
      fn = function() mp.set_property_number('speed', v) end,
    })
  end
  local keepaspect = prop('keepaspect', true)
  local panscan = prop('panscan', 0)
  local fit = keepaspect and panscan < 0.5
  local picture = {
    { id = 'pic-fit', label = 'Fit', selected = fit, fn = function()
      mp.set_property_bool('keepaspect', true); mp.set_property_number('panscan', 0)
    end },
    { id = 'pic-fill', label = 'Fill', selected = keepaspect and not fit, fn = function()
      mp.set_property_bool('keepaspect', true); mp.set_property_number('panscan', 1)
    end },
    { id = 'pic-stretch', label = 'Stretch', selected = not keepaspect, fn = function()
      mp.set_property_number('panscan', 0); mp.set_property_bool('keepaspect', false)
    end },
  }
  -- The audio language, here rather than with the subtitles
  local audio = {}
  for _, t in ipairs(prop('track-list', {})) do
    if t.type == 'audio' then
      table.insert(audio, { id = 'aid-' .. t.id, label = track_label(t), selected = t.selected,
        fn = function()
          mp.set_property('aid', tostring(t.id))
          -- Kept for the episodes after this one (see the subtitles)
          if t.lang and t.lang ~= '' then
            mp.set_property('alang', t.lang)
            by_language.aid = true
          end
        end })
    end
  end
  local cols = {}
  if #audio > 0 then table.insert(cols, { 'Audio', audio }) end
  table.insert(cols, { 'Speed', speeds })
  table.insert(cols, { 'Picture', picture })
  local qualities = {}
  for _, t in ipairs(prop('track-list', {})) do
    if t.type == 'video' and not t.image and not t.albumart then
      table.insert(qualities, {
        id = 'vid-' .. t.id,
        label = quality_label(t),
        selected = t.selected,
        h = t['demux-h'] or 0,
        fn = function() mp.set_property('vid', tostring(t.id)) end,
      })
    end
  end
  if #qualities > 1 then
    table.sort(qualities, function(a, b) return a.h > b.h end)
    table.insert(cols, { 'Quality', qualities })
  end
  draw_columns_panel(ass, anchor_x, anchor_hovered, cols, 290)
end

-- The queued episodes, under the titles the app gave them; a click plays one
local function draw_episodes_panel(ass, anchor_x, anchor_hovered)
  local pos = playlist_pos()
  local items = {}
  for i = 0, playlist_count() - 1 do
    table.insert(items, {
      id = 'episode-' .. i,
      label = prop('playlist/' .. i .. '/title', 'Episode ' .. (i + 1)),
      selected = i == pos,
      -- The one playing just closes the list: playing it again would restart it
      fn = function()
        panel = nil
        if i ~= pos then play_entry(i) end
      end,
    })
  end
  draw_columns_panel(ass, anchor_x, anchor_hovered, { { 'Episodes', items } }, 620)
end

---------------------------------------------------------------------------
-- Next episode and the pause screen
---------------------------------------------------------------------------

-- Where an episode's credits start: a chapter named for them when the file
-- has one; else the last 5 % of it, and never less than its last 2½ minutes
local function credits_start(duration)
  for _, c in ipairs(prop('chapter-list', {})) do
    local title = (c.title or ''):lower()
    if (c.time or 0) > duration * 0.5
      and (title:find('credit') or title:find('outro') or title:find('ending')) then
      return c.time
    end
  end
  return duration - math.max(150, duration * 0.05)
end

-- Offer to skip the credits once per episode. Expiry only dismisses the offer.
local credits_prompt_seconds = 10
local credits_dismissed, credits_elapsed, credits_frame = false, 0, nil
mp.register_event('file-loaded', function()
  credits_dismissed, credits_elapsed, credits_frame = false, 0, nil
end)

local function draw_next_episode_card(ass)
  if opts.live or credits_dismissed or not has_next() then return end
  local duration = prop('duration', 0)
  local pos = prop('time-pos', 0)
  if duration < 300 or pos < credits_start(duration) then
    credits_elapsed, credits_frame = 0, nil
    return
  end
  if prop('pause', false) or panel or seeking or volume_drag then
    credits_frame = nil
    return
  end

  local bw, bh = 232 * s, 52 * s
  -- Above the timeline also while that is hidden: moving the mouse to the
  -- card brings the controls up, and it must not jump away from under it
  local bx, by = w - bw - 80 * s, h - 236 * s
  local cw, gap = 172 * s, 16 * s
  local cx = bx - cw - gap
  local now = mp.get_time()
  local over_actions = inside(cx, by, cw + gap + bw, bh)
  if credits_frame and not over_actions then
    credits_elapsed = credits_elapsed + now - credits_frame
  end
  credits_frame = now
  if credits_elapsed >= credits_prompt_seconds then
    credits_dismissed = true
    return
  end

  local hovered = target('next-card', bx, by, bw, bh, play_next)
  rounded(ass, bx, by, bw, bh, 8 * s, hovered and WHITE or ACCENT)
  local track = bw - 20 * s
  local tx, ty = bx + 10 * s, by + bh - 7 * s
  rect(ass, tx, ty, track, 3 * s, ON_ACCENT, 'B0')
  rect(ass, tx, ty, track * (1 - credits_elapsed / credits_prompt_seconds), 3 * s, ON_ACCENT, '30')
  icon(ass, bx + 24 * s, by + bh / 2 - 15 * s, 26 * s, ICONS.next, ON_ACCENT)
  text(ass, bx + 60 * s, by + bh / 2 - 2 * s, 'Next Episode', 26 * s, ON_ACCENT, 4, true)

  local stay = target('watch-credits', cx, by, cw, bh, function()
    credits_dismissed = true
    render()
  end)
  text(ass, bx - gap + s, by + bh / 2 - s, 'Watch Credits', 25 * s, '000000', 6, true)
  text(ass, bx - gap, by + bh / 2 - 2 * s, 'Watch Credits', 25 * s, stay and ACCENT or WHITE, 6, true)
  if not over_actions then render() end
end

-- Provider text in lines of at most `chars` characters (libass wraps only
-- at the window's edge), and at most `max` lines, the last one ending "…"
local function wrap(str, chars, max)
  local lines, line, used = {}, '', 0
  local function flush()
    lines[#lines + 1] = line
    line, used = '', 0
  end
  -- Count UTF-8 characters rather than bytes. Split unbroken provider text
  -- at character boundaries, allowing extra room for wide glyphs.
  for word in str:gmatch('%S+') do
    local width = 0
    for ch in word:gmatch('[%z\1-\127\194-\244][\128-\191]*') do
      width = width + (#ch >= 3 and 2 or 1)
    end
    if used > 0 and used + 1 + width > chars then flush() end
    if #lines >= max then break end
    if width > chars then
      for ch in word:gmatch('[%z\1-\127\194-\244][\128-\191]*') do
        local n = #ch >= 3 and 2 or 1
        if used + n > chars then flush() end
        if #lines >= max then break end
        line, used = line .. ch, used + n
      end
    else
      if used > 0 then line, used = line .. ' ', used + 1 end
      line, used = line .. word, used + width
    end
  end
  if line ~= '' then flush()
  elseif #lines == max then
    lines[max] = lines[max]:gsub('[%.,;:]+$', '') .. '…'
  end
  return lines
end

-- What is paused, at the left: the series and the episode, or the film
local function draw_pause_details(ass)
  local season, number, name = parse_episode(prop('media-title', ''))
  local title = opts.series ~= '' and opts.series or name
  local details = {}
  if season then
    table.insert(details, (season == 0 and 'Specials' or 'Season ' .. season) .. ' · Episode ' .. number)
  end
  if name ~= '' and name ~= title then table.insert(details, name) end
  local titles
  titles, details = wrap(title, 25, 2), wrap(table.concat(details, ' — '), 54, 2)
  if #titles + #details == 0 then return end

  -- Darken only the left side, keeping the picture visible to the right
  for i = 0, 95 do
    local x = math.floor(w * i / 128)
    local opacity = 0.8 * (1 + math.cos(math.pi * i / 96)) / 2
    rect(ass, x, 0, math.floor(w * (i + 1) / 128) - x, h, '000000',
      string.format('%02X', math.floor(255 * (1 - opacity))))
  end
  local x, y = w * 0.07, (h - (#titles * 86 + #details * 54) * s) / 2
  for _, line in ipairs(titles) do
    text(ass, x, y, line, 86 * s, WHITE, 7, true)
    y = y + 86 * s
  end
  for _, line in ipairs(details) do
    text(ass, x, y, line, 44 * s, WHITE, 7, true)
    y = y + 54 * s
  end
end

---------------------------------------------------------------------------
-- Render
---------------------------------------------------------------------------

-- The wheel scrolls a long panel column while one is open; otherwise it is
-- left to MPV's own bindings (it is only bound while it is needed)
local wheel_bound = false

local function scroll_at_mouse(delta)
  for _, r in ipairs(scroll_regions) do
    if inside(r.x, r.y, r.w, r.h) then
      col_offset[r.key] = math.max(0, math.min((col_offset[r.key] or 0) + delta * 2, r.max))
      render()
      return true
    end
  end
  return false
end

local function sync_wheel()
  local want = #scroll_regions > 0
  if want and not wheel_bound then
    mp.add_forced_key_binding('WHEEL_UP', 'biptv-wheel-up', function() scroll_at_mouse(-1) end)
    mp.add_forced_key_binding('WHEEL_DOWN', 'biptv-wheel-down', function() scroll_at_mouse(1) end)
    wheel_bound = true
  elseif not want and wheel_bound then
    mp.remove_key_binding('biptv-wheel-up')
    mp.remove_key_binding('biptv-wheel-down')
    wheel_bound = false
  end
end

local last_drawn = nil
local function draw_now()
  local dims = mp.get_property_native('osd-dimensions')
  if not dims or dims.w == 0 then return end
  w, h = dims.w, dims.h
  s = math.min(w / 1920, h / 1080) * 1.1
  targets = {}
  scroll_regions = {}
  local ass = assdraw.ass_new()

  if visible then
    local paused = prop('pause', false)
    if paused and not opts.live and not panel and not seeking and not inside(0, h - 180 * s, w, 60 * s) then
      draw_pause_details(ass)
    end
    draw_gradient(ass, true)
    draw_gradient(ass, false)

    -- Close: the player goes, back to the app
    local close_size = 40 * s
    local cx, cyy = w - 103 * s - close_size / 2, 76 * s
    button(ass, 'close', cx, cyy, close_size, ICONS.close, function() mp.command('quit') end)

    if not opts.live then draw_timeline(ass) end

    local cy, size = h - 70 * s, 48 * s
    local x = 100 * s
    button(ass, 'play', x - 12 * s, cy, size, paused and ICONS.play or ICONS.pause, function()
      mp.commandv('cycle', 'pause')
    end)
    x = x + 90 * s
    if has_next() then
      button(ass, 'next', x - 12 * s, cy, size, ICONS.next, play_next)
      x = x + 90 * s
    end
    draw_volume(ass, x - 12 * s, cy, size)
    if not paused or opts.live then
      clip_box = { math.ceil(volume_x + volume_width + 16 * s), math.floor(cy - size),
        math.floor(w - (playlist_count() > 1 and 496 or 380) * s), math.ceil(cy + size) }
      draw_title(ass, volume_x + volume_width + 40 * s, cy)
      clip_box = nil
    end

    -- Right side, from the edge inwards
    local rx = w - 103 * s
    button(ass, 'full', rx - size / 2, cy, size, prop('fullscreen', false) and ICONS.unfull or ICONS.full,
      function() mp.commandv('cycle', 'fullscreen') end)
    rx = rx - 116 * s
    local settings_hover = button(ass, 'settings', rx - size / 2, cy, size, ICONS.gear, function()
      panel = panel == 'settings' and nil or 'settings'
    end)
    if settings_hover then panel = 'settings' end
    local settings_x = rx
    rx = rx - 116 * s
    local tracks_hover = button(ass, 'tracks', rx - size / 2, cy, size, ICONS.subs, function()
      panel = panel == 'tracks' and nil or 'tracks'
    end)
    local lk = tracks_hover and 1.2 or 1
    icon(ass, rx - size * lk / 2, cy - size * lk / 2, size * lk, ICONS.subs_lines, WHITE)
    if tracks_hover then
      if panel ~= 'tracks' then track_picker_open = false end
      panel = 'tracks'
    end
    local tracks_x = rx
    rx = rx - 116 * s
    local episodes_hover, episodes_x = false, rx
    if playlist_count() > 1 then
      episodes_hover = button(ass, 'episodes', rx - size / 2, cy, size, ICONS.episodes, function()
        panel = panel == 'episodes' and nil or 'episodes'
      end)
      if episodes_hover then panel = 'episodes' end
    end

    if panel == 'tracks' then draw_tracks_panel(ass, tracks_x, tracks_hover) end
    if panel == 'settings' then draw_settings_panel(ass, settings_x, settings_hover) end
    if panel == 'episodes' then draw_episodes_panel(ass, episodes_x, episodes_hover) end
  end

  draw_next_episode_card(ass)

  sync_wheel()

  -- Unchanged frames are not sent: an overlay update makes MPV redraw the OSD
  local key = w .. 'x' .. h .. ass.text
  if key ~= last_drawn then
    last_drawn = key
    overlay.res_x, overlay.res_y = w, h
    overlay.data = ass.text
    overlay:update()
  end
end

-- Everything asks for a redraw with render(); it happens at most 30 times a
-- second, however fast the mouse moves or properties change
mp.add_periodic_timer(1 / 30, function()
  if dirty then
    dirty = false
    draw_now()
  end
end)

---------------------------------------------------------------------------
-- Showing and hiding
---------------------------------------------------------------------------

local function set_visible(v)
  if visible == v then return end
  visible = v
  mp.set_property('cursor-autohide', v and 'no' or 'always')
  if not v then panel = nil end
  render()
end

local function activity()
  last_activity = mp.get_time()
  set_visible(true)
end

-- The clock and the hide-after-idle check: four times a second is enough
mp.add_periodic_timer(0.25, function()
  if not visible then
    -- Only the next-episode offer changes while the controls are hidden
    render()
    return
  end
  local idle = mp.get_time() - last_activity > hidden_after
  -- A mouse outside the window (-1) is over nothing
  local over_controls = mouse.y >= 0 and (mouse.y > h - 220 * s or mouse.y < 140 * s)
  local busy = prop('pause', false) or panel or seeking or volume_drag
  if idle and not busy and not over_controls then set_visible(false) end
  render()
end)

---------------------------------------------------------------------------
-- Mouse
---------------------------------------------------------------------------

local function hit()
  for i = #targets, 1, -1 do
    local t = targets[i]
    if mouse.x >= t.x and mouse.x <= t.x + t.w and mouse.y >= t.y and mouse.y <= t.y + t.h then return t end
  end
end

mp.observe_property('mouse-pos', 'native', function(_, pos)
  if not pos then return end
  local moved = pos.x ~= mouse.x or pos.y ~= mouse.y
  mouse.x, mouse.y = pos.x, pos.y
  if pos.hover == false then
    mouse.x, mouse.y = -1, -1
    return
  end
  if moved then
    activity()
    if seeking then seek_to_mouse(false) end
    if volume_drag then set_volume_from_mouse() end
  end
  -- Redraw now: waiting for the next tick makes hover and scrubbing lag
  if moved then render() end
end)

-- A click on the picture pauses; two in quick succession go fullscreen
-- (mpv tells the second one apart; the first waits that long before it pauses)
local pending_click = nil
local last_double = -1
local function drop_click()
  if not pending_click then return false end
  pending_click:kill()
  pending_click = nil
  return true
end
mp.add_forced_key_binding('MBTN_LEFT', 'biptv-click', function(e)
  if e.event == 'down' then
    -- With the controls hidden, the only targets drawn are the Next Episode
    -- card's, so they stay clickable
    local t = hit()
    if t then
      t.fn()
      if t.id == 'timeline' then seek_to_mouse(false) end
      if t.id == 'volume-slider' then set_volume_from_mouse() end
      activity()
      return
    end
    if not drop_click() and mp.get_time() - last_double > 0.1 then
      pending_click = mp.add_timeout(prop('input-doubleclick-time', 300) / 1000, function()
        pending_click = nil
        mp.commandv('cycle', 'pause')
      end)
    end
    activity()
  elseif e.event == 'up' then
    if seeking then
      seek_to_mouse(true)
      seeking = false
    end
    volume_drag = false
  end
end, { complex = true })
mp.add_forced_key_binding('MBTN_LEFT_DBL', 'biptv-dbl', function()
  if hit() then return end
  drop_click()
  last_double = mp.get_time()
  mp.commandv('cycle', 'fullscreen')
end)
mp.add_forced_key_binding('MOUSE_LEAVE', 'biptv-leave', function()
  mouse.x, mouse.y = -1, -1
  volume_drag = false
  panel = nil
end)

---------------------------------------------------------------------------
-- Keys
---------------------------------------------------------------------------

-- Not forced: a key the viewer bound in input.conf keeps their binding
local function key(name, ...)
  local command = { ... }
  mp.add_key_binding(name, 'biptv-key-' .. name, function()
    mp.commandv(unpack(command))
    activity()
  end, { repeatable = true })
end
if not opts.live then
  key('LEFT', 'seek', '-10')
  key('RIGHT', 'seek', '10')
end
key('UP', 'add', 'volume', '5')
key('DOWN', 'add', 'volume', '-5')

---------------------------------------------------------------------------
-- Start
---------------------------------------------------------------------------

for _, name in ipairs({ 'fullscreen', 'media-title', 'track-list', 'playlist-pos', 'osd-dimensions' }) do
  mp.observe_property(name, 'native', render)
end
-- Changed from a key, the app or anywhere else: show where it landed
for _, name in ipairs({ 'pause', 'mute', 'volume' }) do
  mp.observe_property(name, 'native', activity)
end
mp.register_event('file-loaded', activity)

-- Last, from here rather than on the command line: if this script could not
-- load, mpv's own controls would still be there
mp.set_property('osc', 'no')
mp.set_property('osd-bar', 'no')
