-- Better IPTV: the player's controls, laid out like a streaming service's.
--
-- One hover area: moving the mouse anywhere shows everything (a gradient,
-- a Close ✕ at the top right, the timeline and the buttons at the bottom);
-- it fades after a few seconds of stillness and stays while paused.
--
--                                                                   ✕
--
--   37:16 ━━━━━━━━━━━━━━━●─────────────────────────  −5:44
--   ▶  ⏭  🔊 ──●──          S2:E5  Episode name           ▤  💬  ⚙  ⛶
--
-- Click the picture to pause, double-click for fullscreen. ←/→ jump 10 s,
-- ↑/↓ change the volume. Hovering the timeline previews the frame there
-- once it is downloaded (see Previews). In an episode's last minute a "Next
-- Episode" button shows on its own. Live TV leaves out the timeline.
--
-- Options (script-opts, prefix biptv-player-): series (episode panel and pause screen),
-- live (yes for live TV), accent (hex
-- RRGGBB of the progress and highlights; the app's amber by default), mpv (the
-- player program, for the previews) and work (a private folder for them).

local assdraw = require 'mp.assdraw'
local options = require 'mp.options'
local utils = require 'mp.utils'

local opts = { series = '', live = false, accent = 'F2B441', font = 'Noto Sans', mpv = 'mpv', work = '', guide = '' }
options.read_options(opts, 'biptv-player')

mp.set_property('osc', 'no')
mp.set_property('osd-bar', 'no')

---------------------------------------------------------------------------
-- Colours and drawing
---------------------------------------------------------------------------

-- ASS colours are BGR
local function bgr(hex)
  hex = hex:gsub('#', '')
  return hex:sub(5, 6) .. hex:sub(3, 4) .. hex:sub(1, 2)
end
local ACCENT = bgr(opts.accent)
local WHITE = 'FFFFFF'
local GREY = bgr('B3B3B3')
local TRACK = bgr('5A5A5A')
local BUFFERED = bgr('8C8C8C')
local PANEL = bgr('262626')
-- Text on the accent (the LIVE badge): dark, as on the app's amber buttons
local ON_ACCENT = bgr('111111')

local overlay = mp.create_osd_overlay('ass-events')
local w, h, s = 0, 0, 1 -- osd size and scale (1 at 1080p)

-- One ASS event: position, colour, alpha (00 opaque .. FF clear), then body
-- While set, everything drawn is cut to this box (x1, y1, x2, y2), and
-- hit targets with it: a list that scrolls by pixels
local clip_box = nil
local function clip_tag()
  if not clip_box then return '' end
  return string.format('\\clip(%d,%d,%d,%d)', clip_box[1], clip_box[2], clip_box[3], clip_box[4])
end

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

-- Part of a ring, `frac` of the way round clockwise from 12 o'clock, between
-- radii `ri` and `ro`: one shape of short straight sides (ASS has no arcs)
local function ring_arc(ass, cx, cy, ro, ri, frac, colour)
  frac = math.min(1, frac or 0)
  if frac <= 0 then return end
  local steps = math.max(2, math.ceil(72 * frac))
  local pts = {}
  for k = 0, steps do
    local a = 2 * math.pi * frac * k / steps
    table.insert(pts, string.format('%.1f %.1f', cx + ro * math.sin(a), cy - ro * math.cos(a)))
  end
  for k = steps, 0, -1 do
    local a = 2 * math.pi * frac * k / steps
    table.insert(pts, string.format('%.1f %.1f', cx + ri * math.sin(a), cy - ri * math.cos(a)))
  end
  ass:new_event()
  ass:append(string.format('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H%s&\\1a&H00&%s\\p1}m %s l %s{\\p0}',
    colour, clip_tag(), pts[1], table.concat(pts, ' ', 2)))
end

local function text(ass, x, y, str, size, colour, an, bold, alpha)
  event(ass, x, y, colour, alpha,
    string.format('{\\fn%s\\fs%d\\b%d\\bord0\\shad0}%s', opts.font, size, bold and 1 or 0,
      str:gsub('\\', '\\\\'):gsub('{', '\\{'):gsub('}', '\\}')), an)
end

-- A vector icon: `path` in a 24×24 box, drawn `size` px wide at x,y (top-left)
local function icon(ass, x, y, size, path, colour, alpha)
  local k = size / 24
  local scaled = path:gsub('(-?[%d%.]+)', function(n) return string.format('%.1f', tonumber(n) * k) end)
  event(ass, x, y, colour, alpha, '{\\p1}' .. scaled .. '{\\p0}')
end

local ICONS = {
  play = 'm 6 3 l 21 12 l 6 21',
  resume = 'm 5 2 l 22 12 5 22 m 6.7 5 l 6.7 19 18.6 12',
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
  check = 'm 3 12 l 5 10 l 9 14 l 19 4 l 21 6 l 9 18',
  chevron = 'm 5 8 l 7 6 l 12 11 l 17 6 l 19 8 l 12 15',
  chevron_up = 'm 5 16 l 7 18 l 12 13 l 17 18 l 19 16 l 12 9',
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
local hover_id = nil
local panel = nil -- 'tracks' | 'episodes' | 'settings' | nil
-- A panel column longer than the screen scrolls: its first shown row, by
-- column title, kept while the panel stays open; and the areas the wheel
-- scrolls in the last render ({x, y, w, h, key, max})
local col_offset = {}
local scroll_regions = {}
local seeking = false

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
local function playlist_pos() return prop('playlist-pos', 0) end
local function has_next() return not opts.live and playlist_pos() + 1 < playlist_count() end

-- "S2 E5 · Name" (how the app titles episodes) → "S2:E5", "Name"
local function split_title(title)
  local se, name = title:match('^(S%d+ E%d+) · (.*)$')
  if se then return se:gsub(' ', ':'), name end
  return nil, title
end

---------------------------------------------------------------------------
-- Previews
---------------------------------------------------------------------------
-- A provider line often allows one connection, which the player holds, so a
-- frame cannot be fetched from the stream a second time. The player downloads
-- ahead into its cache instead (the app's cache options), and a preview comes
-- from there: `dump-cache` writes a sliver of the cache at the hovered time
-- to a file (instant), and a hidden mpv decodes its first frame, the keyframe
-- at or just before that time, to raw BGRA for `overlay-add`. One request at
-- a time; while one runs, only the newest position waits.

-- Defined under Render (it asks for a redraw); the previews redraw when a frame arrives
local render
local last_drawn = nil

-- `file` is the frame on show: a new name for every frame (never rewritten,
-- so the file MPV has mapped is never truncated under it), only taken once
-- it holds a whole frame. A frame MPV maps past its end crashes the player.
local preview = { file = nil, w = 0, h = 0, t = nil, tried = nil, busy = false, pending = nil, gen = 0,
  shown = nil, old = {} }
preview_wanted = false

-- Names unique to this player (its pid) and to each frame
local pid = tostring(mp.get_property_number('pid', 0))
local function preview_path(name) return utils.join_path(opts.work, 'preview-' .. pid .. '-' .. name) end

function preview_size()
  local tw = math.floor(320 * s / 1.1)
  local dw, dh = prop('dwidth', 16), prop('dheight', 9)
  if dw <= 0 or dh <= 0 then dw, dh = 16, 9 end
  return tw, math.floor(tw * dh / dw / 2) * 2
end

-- Whether `t` is downloaded, in one of the cache's ranges
local function cached(t)
  local state = prop('demuxer-cache-state', {})
  for _, r in ipairs(state['seekable-ranges'] or {}) do
    if t >= (r['start'] or 0) and t <= (r['end'] or 0) - 0.5 then return true end
  end
  return false
end

-- A whole w×h BGRA frame, and nothing less
local function whole_frame(path, w, h)
  local info = utils.file_info(path)
  return info ~= nil and info.is_file and info.size == w * h * 4
end

-- Files of frames no longer shown: deleting one MPV still maps is safe on
-- unlink-style systems, but keep the last two to be sure
local function forget_old(path)
  table.insert(preview.old, path)
  while #preview.old > 2 do os.remove(table.remove(preview.old, 1)) end
end

local function preview_run(t)
  preview.busy, preview.tried = true, t
  local tw, th = preview_size()
  preview.gen = preview.gen + 1
  local out = preview_path(preview.gen .. '.bgra')
  local sliver = preview_path('sliver.mkv')
  local function finish()
    preview.busy = false
    if preview.pending then
      local next_t = preview.pending
      preview.pending = nil
      if next_t ~= preview.tried then preview_run(next_t) end
    end
  end
  mp.command_native_async({ 'dump-cache', tostring(t), tostring(t + 0.1), sliver }, function(ok)
    if not ok then return finish() end
    mp.command_native_async({
      name = 'subprocess',
      playback_only = false,
      capture_stdout = true,
      args = { opts.mpv, '--no-config', '--really-quiet', '--no-terminal', '--load-scripts=no', '--no-audio',
        '--no-sub', '--frames=1', '--hwdec=no', '--vf=scale=' .. tw .. ':' .. th .. ',format=bgra',
        '--of=rawvideo', '--ovc=rawvideo', '--o=' .. out, sliver },
    }, function(done, result)
      -- An exit without a whole frame (a sliver with no keyframe) shows nothing
      if done and result and result.status == 0 and whole_frame(out, tw, th) then
        if preview.file then forget_old(preview.file) end
        preview.file, preview.w, preview.h, preview.t = out, tw, th, t
        render()
      else
        os.remove(out)
      end
      finish()
    end)
  end)
end

-- Ask for the frame at `t` (to the second); false when it is not downloaded
function preview_request(t)
  if opts.work == '' or not cached(t) then return false end
  t = math.floor(t)
  if preview.t ~= t and preview.tried ~= t then
    if preview.busy then preview.pending = t else preview_run(t) end
  end
  return true
end

-- Whether a frame is ready to show
function preview_ready() return preview.file ~= nil end

function preview_show(x, y)
  local file = preview.file
  if not file then return end
  local key = file .. '@' .. x .. ',' .. y
  if preview.shown == key then return end
  -- Checked again right before MPV maps it
  if not whole_frame(file, preview.w, preview.h) then
    preview.file = nil
    return
  end
  mp.command_native({ 'overlay-add', 1, x, y, file, 0, 'bgra', preview.w, preview.h, preview.w * 4 })
  preview.shown = key
end

function preview_hide()
  if preview.shown then
    mp.command_native({ 'overlay-remove', 1 })
    preview.shown = nil
  end
end

local function preview_reset()
  preview_hide()
  if preview.file then forget_old(preview.file) end
  preview.file, preview.t, preview.tried, preview.pending = nil, nil, nil, nil
end
mp.register_event('file-loaded', preview_reset)
mp.register_event('shutdown', function()
  preview_hide()
  for _, path in ipairs(preview.old) do os.remove(path) end
  if preview.file then os.remove(preview.file) end
  os.remove(preview_path('sliver.mkv'))
end)

---------------------------------------------------------------------------
-- Layout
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
  -- 10 px bands: smooth enough over video, a third of the events to draw
  local bands = math.max(1, math.floor(height / 10))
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
  local x0m, x1m = timeline_geometry()
  local frac = math.min(1, math.max(0, pos / duration))
  if seeking and x1m > x0m then
    -- Dragging: follow the mouse now, not the seek MPV is still doing
    frac = math.min(1, math.max(0, (mouse.x - x0m) / (x1m - x0m)))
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

  -- Preview: the time under the mouse, and the frame there once downloaded
  preview_wanted = false
  if hovered and mouse.x >= x0 and mouse.x <= x1 then
    local t = (mouse.x - x0) / (x1 - x0) * duration
    local tw, th = preview_size()
    local tx = math.floor(math.min(w - tw - 10, math.max(10, mouse.x - tw / 2)))
    local ty = math.floor(y - 40 * s - th)
    if preview_request(t) then
      preview_wanted = true
      rect(ass, tx - 3, ty - 3, tw + 6, th + 6, WHITE, '40')
      if preview_ready() then preview_show(tx, ty) end
      text(ass, mouse.x, ty + th + 6 * s, fmt_time(t), 28 * s, WHITE, 8, true)
    else
      text(ass, mouse.x, y - 34 * s, fmt_time(t), 28 * s, WHITE, 2, true)
    end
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

local function button(ass, id, x, cy, size, path, fn, scale_hover)
  local hovered = target(id, x - 8 * s, cy - size / 2 - 8 * s, size + 16 * s, size + 16 * s, fn)
  local k = (hovered and scale_hover ~= false) and 1.2 or 1
  local sz = size * k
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

-- Text for inside an ASS override run: backslashes and braces escaped.
local function esc(str)
  return (str:gsub('\\', '\\\\'):gsub('{', '\\{'):gsub('}', '\\}'))
end

-- What a live channel shows now, sent by the app as the guide changes
-- ('biptv-programme'); empty without guide data.
local programme = ''

local function draw_title(ass, x, cy)
  local title = prop('media-title', '')
  local se, name = split_title(title)
  -- "S1:E7  Episode 7" says it twice: a provider's bare "Episode N" goes
  if se and name and name == ('Episode ' .. (se:match('E(%d+)$') or '')) then name = '' end
  if opts.live then
    rounded(ass, x, cy - 16 * s, 70 * s, 32 * s, 4 * s, ACCENT)
    text(ass, x + 35 * s, cy, 'LIVE', 20 * s, ON_ACCENT, 5, true)
    if programme ~= '' then
      -- "LIVE  Programme   Channel": the programme bold, the channel lighter
      event(ass, x + 86 * s, cy, WHITE, '00', string.format('{\\fn%s\\fs%d\\b1}%s{\\b0\\1c&H%s&}   %s',
        opts.font, 32 * s, esc(programme), GREY, esc(title)), 4)
    else
      text(ass, x + 86 * s, cy, title, 32 * s, WHITE, 4, true)
    end
    return
  end
  -- Films and episodes: centred in the bar; a long name is shortened so it
  -- stays clear of the buttons either side
  local cx = w / 2
  local function short(str, n)
    if #str <= n then return str end
    return str:sub(1, n - 1):gsub('[\128-\191]*$', ''):gsub('%s+$', '') .. '…'
  end
  if se and name == '' then
    text(ass, cx, cy, se, 32 * s, WHITE, 5, true)
  elseif se then
    event(ass, cx, cy, WHITE, '00', string.format('{\\fn%s\\fs%d\\b1}%s{\\b0\\1c&H%s&}   %s', opts.font,
      32 * s, se, GREY, esc(short(name, 48))), 5)
  else
    text(ass, cx, cy, short(title, 60), 32 * s, WHITE, 5, true)
  end
end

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
  colw = (colw or 340) * s
  local rows = 0
  for _, col in ipairs(cols) do rows = math.max(rows, #col[2]) end
  -- As many rows as fit between the top of the window and the controls; a
  -- longer column (a film with twenty subtitle languages) scrolls
  local fit = math.max(3, math.floor((h - 120 * s - 110 * s - 40 * s) / row))
  local shown = math.min(rows, fit)
  local pw, ph = colw * #cols + 40 * s, 90 * s + shown * row + 20 * s
  local px = math.min(w - pw - 20 * s, anchor_x - pw / 2)
  local py = h - 120 * s - ph
  if not anchor_hovered and not inside(px, py, pw, ph + 40 * s) then
    panel = nil
    col_offset = {}
    return
  end
  rounded(ass, px, py, pw, ph, 6 * s, PANEL)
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
      text(ass, cx + 40 * s, ry + row / 2, item.label, 28 * s, (hovered or item.selected) and WHITE or GREY, 4,
        item.selected)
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

local function subtitle_sizes()
  local scale = prop('sub-scale', 1)
  local sizes = {}
  for _, opt in ipairs({ { 'Small', 0.8 }, { 'Medium', 1 }, { 'Large', 1.3 } }) do
    table.insert(sizes, {
      id = 'subsize-' .. opt[1],
      label = opt[1],
      selected = math.abs(scale - opt[2]) < 0.05,
      fn = function() mp.set_property_number('sub-scale', opt[2]) end,
    })
  end
  return sizes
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
-- number its languages differently (German first in one, English in another)
local by_language = {}
mp.register_event('start-file', function()
  for property in pairs(by_language) do mp.set_property(property, 'auto') end
end)

local function draw_tracks_panel(ass, anchor_x, anchor_hovered)
  -- The choice holds for the episodes after this one too: each new file
  -- picks its tracks afresh, by language, so the language is kept as well
  local sid = prop('sid', false)
  local subs = { { id = 'sid-no', label = 'Off', selected = sid == false or sid == 'no', fn = function()
    mp.set_property('sid', 'no')
    mp.set_property('slang', '')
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
  draw_columns_panel(ass, anchor_x, anchor_hovered,
    { { 'Subtitles', subs }, { 'Subtitle size', subtitle_sizes() } }, 300)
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

-- The series' episodes, as Netflix lists them: a season picker, then the
-- season's episodes with their progress. The app queues the whole series
-- (titles "S2 E5 · Name") and hands over each one's watch progress in a
-- guide file, one entry per playlist entry: { w = watched, p = position,
-- d = duration }.
local guide = nil
local function load_guide()
  if guide then return guide end
  guide = {}
  if opts.guide ~= '' then
    local f = io.open(opts.guide, 'r')
    if f then
      local parsed = utils.parse_json(f:read('*a') or '')
      f:close()
      if type(parsed) == 'table' then guide = parsed end
    end
  end
  return guide
end

-- An episode left for the next one (it ended, or Next) counts as watched,
-- as the app records it; a jump (the episode list, or the player settling
-- on the entry it starts at) marks nothing
local passed = {}
local last_pos = nil
mp.observe_property('playlist-pos', 'number', function(_, pos)
  if pos and last_pos and pos == last_pos + 1 then passed[last_pos] = true end
  last_pos = pos
end)

local function parse_episode(title)
  local season, number, name = title:match('^S(%d+) E(%d+) · (.*)$')
  if season then return tonumber(season), tonumber(number), name end
  return nil, nil, title
end

-- Watched, and how far through (0-1), for playlist entry `idx`
local function episode_progress(idx, current)
  if current then
    local d, t = prop('duration', 0), prop('time-pos', 0)
    if d > 0 then return t >= d * 0.9, t / d, math.max(0, d - t) end
  end
  local g = load_guide()[idx + 1] or {}
  if passed[idx] then return true, 1, 0 end
  local d, p = tonumber(g.d) or 0, tonumber(g.p) or 0
  if g.w then return true, 1, 0 end
  if d > 0 and p > 0 then return false, p / d, d - p end
  return false, 0, 0
end

-- Choosing an episode in the list: the one playing just closes the list
-- (playing it again would restart it, and the restart would overwrite its
-- progress); another resumes where it was left, as the app's Resume does.
-- Leaving an episode keeps its position for coming back to it.
local pending_seek = nil
local function choose_episode(idx)
  local pos = playlist_pos()
  if idx == pos then
    panel = nil
    render()
    return
  end
  local g = load_guide()
  local t, d = prop('time-pos', 0), prop('duration', 0)
  if t > 30 then
    local entry = g[pos + 1] or {}
    entry.p, entry.d = t, d
    if d > 0 and t >= d * 0.9 then entry.w = true end
    g[pos + 1] = entry
  end
  local target_entry = g[idx + 1] or {}
  local p, dd = tonumber(target_entry.p) or 0, tonumber(target_entry.d) or 0
  if not target_entry.w and not passed[idx] and p > 30 and (dd == 0 or p < dd * 0.95) then
    pending_seek = { idx = idx, t = p }
  else
    pending_seek = nil
  end
  mp.commandv('playlist-play-index', tostring(idx))
end
mp.register_event('file-loaded', function()
  if pending_seek and playlist_pos() == pending_seek.idx then
    mp.commandv('seek', tostring(pending_seek.t), 'absolute')
  end
  pending_seek = nil
end)

local episodes_season = nil -- the season shown, while the panel is open
local episodes_pos = nil -- the playing entry when the list last drew
local episodes_need, episodes_need_key = 0, nil -- the panel's rows' height, and what it was worked out for
local season_menu = false      -- the season list, when the tabs don't fit
local open_episode = nil       -- the playlist entry whose details are open
local reveal_episode = false

local DIM = bgr('7D7D7D')
local SOFT = bgr('BDBDBD')
local ROW_HOVER = bgr('2E2E2E')
local ROW_PLAYING = bgr('111111')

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

-- The episode list: season tabs, then the season's episodes, each with its
-- state (watched, playing, not started); a click opens an episode's details
-- (length and air date, plot, and a Play button), one at a time.
local function draw_episodes_panel(ass, anchor_x, anchor_hovered)
  -- Drawn a quarter larger than its sizes say, so its titles match the other
  -- panels' items (28 at the player's scale) and its smallest text (the
  -- plot, 21 here) is just under them. Like everything in the player it
  -- follows the window's size; no wider than the window allows
  local base = s
  local s = math.min(s * 1.25, (w - 60 * base) / 640)
  local count = playlist_count()
  local pos = playlist_pos()
  local g = load_guide()
  -- The playlist, grouped by season
  local seasons, by_season, current_season = {}, {}, nil
  local generic = true
  for idx = 0, count - 1 do
    local season, number, name = parse_episode(prop('playlist/' .. idx .. '/title', '') or '')
    season = season or 0
    if not by_season[season] then
      by_season[season] = {}
      table.insert(seasons, season)
    end
    local info = g[idx + 1] or {}
    table.insert(by_season[season], {
      idx = idx, number = number, name = name,
      about = type(info.a) == 'string' and info.a or nil,
      plot = type(info.t) == 'string' and info.t or nil,
    })
    if name ~= ('Episode ' .. tostring(number)) then generic = false end
    if idx == pos then current_season = season end
  end
  if #seasons == 0 then return end
  -- Opened, or the next episode started: show the playing one, open
  if not episodes_season or not by_season[episodes_season] or episodes_pos ~= pos then
    if episodes_pos ~= nil and episodes_pos ~= pos then col_offset = {} end
    episodes_season = current_season or seasons[1]
    open_episode = pos
    episodes_pos = pos
  end
  local list = by_season[episodes_season]

  local pw = 640 * s
  local head = 134 * s
  local text_x = generic and 100 * s or 126 * s
  local text_w = pw - text_x - 90 * s
  local chars = math.floor(text_w / (21 * s * 0.36))
  -- Keep the panel compact in tall windows and clear of the timeline.
  local bottom_gap = 176 * base
  local panel_limit = math.min(690 * s, h - bottom_gap - 150 * base)
  local avail = panel_limit - head - 20 * s
  if avail < 56 * s then return end
  -- An open episode always fits whole: its plot is cut to the lines that fit
  local SUB_H, ABOUT_H, LINE_H, PLAY_H = 25 * s, 23 * s, 27 * s, 36 * s
  local max_lines = math.floor((avail - 56 * s - SUB_H - ABOUT_H - PLAY_H - 12 * s) / LINE_H)
  max_lines = math.max(1, math.min(6, max_lines))

  -- A row's height: taller for the playing one (its time left) and when open
  local function row_height(ep, open, current, lines)
    local hgt = 56 * s
    if current or open then hgt = hgt + SUB_H end
    if open then
      if ep.about then hgt = hgt + ABOUT_H end
      hgt = hgt + lines * LINE_H + (lines > 0 and 4 * s or 0)
      if not current then hgt = hgt + PLAY_H end
      hgt = hgt + 8 * s
    end
    return hgt
  end

  -- The panel keeps one height while it is open: the most any season needs
  -- with any one episode open (up to the room there is). Sized to the
  -- season shown, it shrank going to a shorter season, the tabs moved out
  -- from under the pointer, and the panel closed
  local need_key = table.concat({ w, h, count, pos }, ':')
  if episodes_need_key ~= need_key then
    local most = 0
    for _, season in ipairs(seasons) do
      local closed, extra = 0, 0
      for _, ep in ipairs(by_season[season]) do
        local current = ep.idx == pos
        local shut = row_height(ep, false, current, 0)
        closed = closed + shut
        local lines = ep.plot and #wrap(ep.plot, chars, max_lines) or 0
        extra = math.max(extra, row_height(ep, true, current, lines) - shut)
      end
      most = math.max(most, closed + extra)
    end
    episodes_need, episodes_need_key = most, need_key
  end

  -- Each episode's state, and its row's height (taller when open)
  local watched_count = 0
  for _, ep in ipairs(list) do
    ep.current = ep.idx == pos
    ep.watched, ep.frac, ep.left = episode_progress(ep.idx, ep.current)
    if ep.watched and not ep.current then watched_count = watched_count + 1 end
    ep.open = ep.idx == open_episode
    ep.lines = (ep.open and ep.plot) and wrap(ep.plot, chars, max_lines) or {}
    ep.h = row_height(ep, ep.open, ep.current, #ep.lines)
  end

  -- The list scrolls by pixels in a fixed window: as tall as the season,
  -- up to the room there is; rows past its edges are cut off there
  local tops, content = {}, 0
  for i, ep in ipairs(list) do
    tops[i] = content
    content = content + ep.h
  end
  local view_h = math.min(math.max(content, episodes_need), avail)
  local STEP = 48 * s
  local max_off = math.max(0, (content - view_h) / STEP)
  local key = 'episodes-' .. episodes_season
  local off = col_offset[key]
  if off == nil then
    -- The open (or playing) episode whole, with the one above it when both fit
    off = 0
    for i, ep in ipairs(list) do
      if ep.open or ep.current then
        local top = tops[i]
        if i > 1 and ep.h + list[i - 1].h <= view_h then top = tops[i - 1] end
        off = top / STEP
        break
      end
    end
  end
  if reveal_episode then
    for i, ep in ipairs(list) do
      if ep.open then
        local first = tops[i] / STEP
        local last = (tops[i] + ep.h - view_h) / STEP
        off = math.min(first, math.max(off, last))
        break
      end
    end
    reveal_episode = false
  end
  off = math.max(0, math.min(off, max_off))
  col_offset[key] = off
  local scroll_px = off * STEP
  local rows_h = view_h

  local ph = head + rows_h + 20 * s
  local px = math.min(w - pw - 30 * base, anchor_x - pw / 2)
  local py = h - bottom_gap - ph
  local over_panel = inside(px, py, pw, ph)
  local moving_to_panel = inside(anchor_x - 32 * base, py + ph, 64 * base, bottom_gap - 70 * base)
  if not anchor_hovered and not over_panel and not moving_to_panel then
    panel = nil
    episodes_season = nil
    episodes_pos = nil
    season_menu = false
    open_episode = nil
    col_offset = {}
    return
  end
  rounded(ass, px, py, pw, ph, 8 * s, PANEL)

  -- Header: the series, how far through the season, and a strip of it
  local series = opts.series ~= '' and opts.series or 'Episodes'
  local left, right = px + 28 * s, px + pw - 28 * s
  local summary = watched_count .. ' of ' .. #list .. ' watched'
  clip_box = { math.floor(left), math.floor(py), math.floor(right - #summary * 10 * s), math.ceil(py + 50 * s) }
  text(ass, left, py + 28 * s, series, 30 * s, WHITE, 4, true)
  clip_box = nil
  text(ass, right, py + 28 * s, summary, 19 * s, GREY, 6, false)

  -- Fit the whole season between the header margins. Drop gaps when
  -- individual episodes would be too narrow to distinguish.
  local width = right - left
  local gap = math.min(4 * s, width / #list / 5)
  if gap < 1 then gap = 0 end
  local pitch = (width + gap) / #list
  local y = py + 52 * s
  if gap == 0 then rect(ass, left, y, width, 5 * s, TRACK) end
  for k, ep in ipairs(list) do
    local x = left + (k - 1) * pitch
    if ep.watched and not ep.current then
      rect(ass, x, y, pitch - gap, 5 * s, BUFFERED)
    elseif gap > 0 then
      rect(ass, x, y, pitch - gap, 5 * s, TRACK)
    end
    if ep.current then rect(ass, x, y, (pitch - gap) * math.min(1, ep.frac), 5 * s, ACCENT) end
  end

  -- Season tabs (with their episode counts), or a list when they don't fit
  local ty = py + 94 * s
  local function label_of(season, short)
    if season == 0 then return short and 'Sp' or 'Specials' end
    return (short and 'S' or 'Season ') .. season
  end
  local function tabs_width(short)
    local total = 0
    for _, season in ipairs(seasons) do
      total = total + (#label_of(season, short) + #tostring(#by_season[season]) + 1) * 21 * s * 0.44 + 34 * s
    end
    return total
  end
  local short = tabs_width(false) > pw - 56 * s
  if #seasons > 1 and (not short or tabs_width(true) <= pw - 56 * s) then
    local tx = px + 28 * s
    for _, season in ipairs(seasons) do
      local label = label_of(season, short)
      local chosen = season == episodes_season
      local lw = #label * 21 * s * (chosen and 0.44 or 0.42)
      local cw = #tostring(#by_season[season]) * 17 * s * 0.55
      local hovered = target('season-' .. season, tx - 6 * s, ty - 22 * s, lw + cw + 20 * s, 44 * s, function()
        episodes_season = season
        open_episode = nil
        col_offset['episodes-' .. season] = nil
        render()
      end)
      text(ass, tx, ty, label, 21 * s, (chosen or hovered) and WHITE or GREY, 4, chosen)
      text(ass, tx + lw + 6 * s, ty + 1 * s, tostring(#by_season[season]), 17 * s, DIM, 4, false)
      if chosen then rounded(ass, tx, ty + 20 * s, lw + cw + 6 * s, 4 * s, 2 * s, ACCENT) end
      tx = tx + lw + cw + 34 * s
    end
  elseif #seasons > 1 then
    -- Too many seasons for tabs: a button and a list
    local mx, my, mw = px + 28 * s, ty - 22 * s, 240 * s
    local hovered = target('season-menu', mx, my, mw, 44 * s, function()
      season_menu = not season_menu
      col_offset.seasons = nil
      render()
    end)
    rounded(ass, mx, my, mw, 44 * s, 4 * s, hovered and '505050' or '3A3A3A')
    text(ass, mx + 18 * s, ty, label_of(episodes_season, false), 21 * s, WHITE, 4, true)
    icon(ass, mx + mw - 36 * s, ty - 10 * s, 20 * s, ICONS.chevron, WHITE)
  end
  rect(ass, px + 28 * s, py + head - 12 * s, pw - 56 * s, 1, '333333')

  -- The rows, cut to the window
  local vy = py + head
  clip_box = { math.floor(px), math.floor(vy), math.ceil(px + pw), math.ceil(vy + view_h) }
  for i, ep in ipairs(list) do
    local ry = vy + tops[i] - scroll_px
    if ry + ep.h > vy and ry < vy + view_h then
    local rx, rw = px, pw
    local hovered = not season_menu and target('episode-' .. ep.idx, rx, ry, rw, ep.h, function()
      open_episode = (open_episode == ep.idx) and -1 or ep.idx
      reveal_episode = open_episode == ep.idx
      render()
    end)
    -- The playing row is marked by its darker background; how far through
    -- each episode is shows in its status icon's ring
    if ep.current then
      rect(ass, rx, ry, rw, ep.h, ROW_PLAYING)
    elseif hovered then
      rect(ass, rx, ry, rw, ep.h, ROW_HOVER)
    end
    local bg = ep.current and ROW_PLAYING or (hovered and ROW_HOVER or PANEL)
    -- State: amber play in a ring filling with the time watched (playing),
    -- a tick (watched), a grey ring filling the same way (part-watched), an
    -- empty grey ring (not started)
    local ix, iy = px + 46 * s, ry + 28 * s
    if ep.current then
      circle(ass, ix, iy, 22 * s, '3A3A3A')
      circle(ass, ix, iy, 19 * s, bg)
      ring_arc(ass, ix, iy, 22 * s, 19 * s, ep.frac, ACCENT)
      circle(ass, ix, iy, 16 * s, ACCENT)
      icon(ass, ix - 8 * s, iy - 9 * s, 18 * s, ICONS.play, ON_ACCENT)
    elseif ep.watched then
      circle(ass, ix, iy, 15 * s, ROW_HOVER)
      icon(ass, ix - 9 * s, iy - 9 * s, 18 * s, ICONS.check, DIM)
    elseif ep.frac > 0 then
      circle(ass, ix, iy, 15 * s, '4A4A4A')
      circle(ass, ix, iy, 11.6 * s, bg)
      ring_arc(ass, ix, iy, 15 * s, 11.6 * s, ep.frac, ACCENT)
    else
      circle(ass, ix, iy, 15 * s, '4A4A4A')
      circle(ass, ix, iy, 12 * s, bg)
    end
    local dim = ep.watched and not ep.current
    if not generic then
      text(ass, px + 114 * s, iy, tostring(ep.number or i), 22 * s, dim and bgr('555555') or bgr('777777'), 6, true)
    end
    local tx = px + text_x
    text(ass, tx, iy, ep.name, 23 * s, ep.current and WHITE or (dim and DIM or bgr('DDDDDD')), 4, ep.current)
    -- Details, when open; the playing one always shows its time left
    local y = iy + 28 * s
    if ep.current or ep.open then
      local sub
      if ep.current then
        sub = ep.left > 60 and (math.floor(ep.left / 60 + 0.5) .. ' min left') or 'Playing'
      elseif ep.watched then
        sub = 'Watched'
      elseif ep.frac > 0 then
        sub = math.floor(ep.left / 60 + 0.5) .. ' min left'
      else
        sub = 'Not started'
      end
      text(ass, tx, y, sub, 20 * s, ep.current and ACCENT or GREY, 4, ep.current)
      y = y + SUB_H
    end
    if ep.open then
      if ep.about then
        text(ass, tx, y - 1 * s, ep.about, 18 * s, bgr('8A8A8A'), 4, false)
        y = y + ABOUT_H
      end
      for _, line in ipairs(ep.lines) do
        text(ass, tx, y, line, 21 * s, SOFT, 4, false)
        y = y + LINE_H
      end
      if #ep.lines > 0 then y = y + 4 * s end
      if not ep.current then
        -- Play (again, for one already watched; it resumes one left part-way)
        local label = ep.watched and 'Play again' or (ep.frac > 0 and 'Resume' or 'Play')
        -- As wide as the label (widths measured in Noto Sans Bold, per unit
        -- of font size), with the icon's 12 of padding mirrored after it
        local label_w = ({ Play = 1.534, Resume = 2.92, ['Play again'] = 3.765 })[label] * 18
        local bw, bh = (36 + label_w + 14) * s, 38 * s
        local over = target('play-' .. ep.idx, tx, y - 10 * s, bw, bh, function() choose_episode(ep.idx) end)
        rounded(ass, tx, y - 10 * s, bw, bh, 4 * s, over and bgr('FFC966') or ACCENT)
        icon(ass, tx + 12 * s, y - 10 * s + bh / 2 - 8 * s, 16 * s, ICONS.play, ON_ACCENT)
        text(ass, tx + 36 * s, y - 10 * s + bh / 2, label, 18 * s, ON_ACCENT, 4, true)
      end
    end
    -- The chevron: down when closed, up when open
    local cx, cy = px + pw - 52 * s, iy
    if ep.open then
      icon(ass, cx, cy - 12 * s, 24 * s, ICONS.chevron_up, WHITE)
    else
      icon(ass, cx, cy - 12 * s, 24 * s, ICONS.chevron, GREY)
    end
    end
  end
  clip_box = nil
  if max_off > 0 then
    table.insert(scroll_regions, { x = px, y = py + head, w = pw, h = ph - head, key = key, max = max_off })
    -- A scrollbar down the right edge: the handle is the part of the season
    -- in view, at where it sits in the season
    local tx, ty0, th = px + pw - 14 * s, vy + 6 * s, view_h - 12 * s
    rounded(ass, tx, ty0, 6 * s, th, 3 * s, '484848')
    local hh = math.max(36 * s, th * view_h / content)
    local hy = ty0 + (th - hh) * off / max_off
    rounded(ass, tx, hy, 6 * s, hh, 3 * s, 'C8C8C8')
  end

  -- The season list (only when the tabs don't fit), over the rows
  if season_menu and #seasons > 1 then
    local item = 52 * s
    local mx, my, mw = px + 28 * s, ty + 26 * s, 240 * s
    local n = math.min(#seasons, 10, math.max(1, math.floor((py + ph - my - 12 * s) / item)))
    local first = col_offset.seasons
    if not first then
      for i, season in ipairs(seasons) do
        if season == episodes_season then first = i - 1 - math.floor(n / 2) end
      end
    end
    first = math.max(0, math.min(first or 0, #seasons - n))
    col_offset.seasons = first
    rounded(ass, mx, my, mw, n * item + 12 * s, 4 * s, '1E1E1E')
    if n < #seasons then
      -- Give the menu priority over the episode list underneath.
      table.insert(scroll_regions, 1, { x = mx, y = my, w = mw, h = n * item + 12 * s,
        key = 'seasons', max = #seasons - n, step = 1 })
      local track = n * item
      local thumb = math.max(12 * s, track * n / #seasons)
      rect(ass, mx + mw - 7 * s, my + 6 * s + (track - thumb) * first / (#seasons - n), 4 * s, thumb, GREY)
    end
    for k = 1, n do
      local season = seasons[first + k]
      local iy2 = my + 6 * s + (k - 1) * item
      local over = target('season-pick-' .. season, mx, iy2, mw, item, function()
        episodes_season = season
        season_menu = false
        open_episode = nil
        col_offset['episodes-' .. season] = nil
        render()
      end)
      if over then rect(ass, mx, iy2, mw, item, '505050', '40') end
      text(ass, mx + 18 * s, iy2 + item / 2, label_of(season, false), 20 * s,
        (season == episodes_season or over) and WHITE or GREY, 4, season == episodes_season)
      text(ass, mx + mw - 16 * s, iy2 + item / 2, #by_season[season] .. ' ep', 16 * s, GREY, 6, false)
    end
  end
end

-- Where an episode's credits start: a chapter named for them when the file
-- has one; else the last 5 % of it, and never less than its last 2½ minutes
local function credits_start(duration)
  for _, c in ipairs(prop('chapter-list', {})) do
    local title = (c.title or ''):lower()
    if (c.time or 0) > duration * 0.5
      and (title:find('credit') or title:find('outro') or title:find('ending') or title:find('end')) then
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
  local bx, by = w - bw - 80 * s, h - (visible and 236 or 108) * s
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

  local hovered = target('next-card', bx, by, bw, bh, function() mp.command('playlist-next') end)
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

---------------------------------------------------------------------------
-- Render
---------------------------------------------------------------------------

-- The wheel scrolls a long panel column while one is open; otherwise it is
-- left to MPV's own bindings (it is only bound while it is needed)
local wheel_bound = false

local function scroll_at_mouse(delta)
  for _, r in ipairs(scroll_regions) do
    if inside(r.x, r.y, r.w, r.h) then
      col_offset[r.key] = math.max(0, math.min((col_offset[r.key] or 0) + delta * (r.step or 2), r.max))
      render()
      return true
    end
  end
  return false
end

function sync_wheel()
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

-- Use the same playlist entry as the episode panel. Films may only have a title.
local function draw_pause_details(ass)
  local season, number, name = parse_episode(prop('media-title', ''))
  local info = load_guide()[playlist_pos() + 1] or {}
  local title = season and opts.series ~= '' and opts.series or name
  local episode = ''
  if season then
    local label = season == 0 and 'Specials' or 'Season ' .. season
    episode = label .. ' · Episode ' .. number
    if name ~= '' and name ~= 'Episode ' .. number and name ~= title then
      episode = episode .. ' — ' .. name
    end
  end
  local title_step, episode_step, plot_step = 86, 54, 36
  local titles = wrap(title, 25, 2)
  local episodes = wrap(episode, 54, 2)
  local heading = #titles * title_step + #episodes * episode_step
  -- Leave room for the close button and the timeline. Keep short blocks
  -- centred and move longer ones up only as far as necessary.
  local bottom = h / s - 210
  local max_lines = math.max(1, math.floor((bottom - 130 - heading) / plot_step))
  local plot = type(info.t) == 'string' and wrap(info.t, 56, max_lines) or {}
  if #titles + #episodes + #plot == 0 then return end

  -- Darken only the left side, keeping the picture visible to the right.
  for i = 0, 95 do
    local x = math.floor(w * i / 128)
    local opacity = 0.8 * (1 + math.cos(math.pi * i / 96)) / 2
    rect(ass, x, 0, math.floor(w * (i + 1) / 128) - x, h, '000000', string.format('%02X', math.floor(255 * (1 - opacity))))
  end
  local height = heading + #plot * plot_step
  local x, y = w * 0.07, math.min((h - height * s) / 2, (bottom - height) * s)
  local function line(str, size, step, bold)
    text(ass, x, y, str, size * s, WHITE, 7, bold)
    y = y + step * s
  end
  for _, str in ipairs(titles) do line(str, 86, title_step, true) end
  for _, str in ipairs(episodes) do line(str, 44, episode_step, true) end
  for _, str in ipairs(plot) do line(str, 38, plot_step, false) end
end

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
    button(ass, 'play', x - 12 * s, cy, size, paused and ICONS.resume or ICONS.pause, function()
      mp.commandv('cycle', 'pause')
    end)
    x = x + 90 * s
    if has_next() then
      button(ass, 'next', x - 12 * s, cy, size, ICONS.next, function() mp.command('playlist-next') end)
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
    if tracks_hover then panel = 'tracks' end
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

  if not (visible and preview_wanted) then preview_hide() end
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
local dirty = true
function render() dirty = true end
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
  local idle = mp.get_time() - last_activity > hidden_after
  local over_controls = mouse.y > h - 220 * s or mouse.y < 140 * s
  if visible and idle and not prop('pause', false) and panel == nil and not seeking and not volume_drag and not over_controls then
    set_visible(false)
  end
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
  local t = hit()
  hover_id = t and t.id or nil
  -- Redraw now: waiting for the next tick makes hover and scrubbing lag
  if moved then render() end
end)

-- A click on the picture pauses; two in quick succession go fullscreen
local pending_click = nil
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
    if pending_click then
      pending_click:kill()
      pending_click = nil
      mp.commandv('cycle', 'fullscreen')
    else
      pending_click = mp.add_timeout(0.25, function()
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
mp.add_forced_key_binding('MBTN_LEFT_DBL', 'biptv-dbl', function() end)
mp.add_forced_key_binding('MOUSE_LEAVE', 'biptv-leave', function()
  mouse.x, mouse.y = -1, -1
  volume_drag = false
  panel = nil
end)

---------------------------------------------------------------------------
-- Keys, as on the streaming services
---------------------------------------------------------------------------

local function key(name, fn) mp.add_forced_key_binding(name, 'biptv-key-' .. name, function() fn(); activity() end) end
if not opts.live then
  key('LEFT', function() mp.commandv('seek', '-10') end)
  key('RIGHT', function() mp.commandv('seek', '10') end)
end
key('UP', function() mp.commandv('add', 'volume', '10') end)
key('DOWN', function() mp.commandv('add', 'volume', '-10') end)
key('SPACE', function() mp.commandv('cycle', 'pause') end)
key('f', function() mp.commandv('cycle', 'fullscreen') end)
key('m', function() mp.commandv('cycle', 'mute') end)

mp.register_script_message('biptv-programme', function(title)
  programme = title or ''
  render()
end)

for _, name in ipairs({ 'pause', 'fullscreen', 'mute', 'volume', 'media-title', 'track-list', 'playlist-pos' }) do
  mp.observe_property(name, 'native', function() render() end)
end
mp.observe_property('pause', 'bool', function() activity() end)
mp.register_event('file-loaded', activity)
