-- Runs the player controls in a real mpv, without a window (`controls.rs`).
-- Three entries of silence and colour; the last line says how it went.

local path = os.getenv('BIPTV_CONTROLS')
local file = assert(io.open(path))
local source = file:read('*a')
file:close()
-- The script's own locals, to press its buttons without a mouse
local controls = assert(loadstring(source .. [[

return {
  play_next = play_next,
  has_next = has_next,
  open_tracks = function()
    w, h, s, targets = 1920, 1080, 1, {}
    draw_tracks_panel(assdraw.ass_new(), 900, true)
  end,
  press = function(id)
    for _, t in ipairs(targets) do if t.id == id then return t.fn() end end
    error('no button ' .. id)
  end,
}]], '@controls.lua'))()

local function finish(result)
  print('RESULT ' .. result)
  mp.command('quit')
end

local function check(what, got, wanted)
  if got ~= wanted then
    error(what .. ': ' .. tostring(got) .. ', not ' .. tostring(wanted), 0)
  end
end

-- Before mpv 0.39 there are no styles to pick
local has_styles = mp.get_property('sub-border-style') ~= nil

local function pick_subtitles()
  mp.commandv('sub-add', os.getenv('BIPTV_SUBS'), 'auto', 'English', 'en')
  controls.open_tracks()
  controls.press('subtitle-track')
  controls.open_tracks()
  controls.press('sid-1')
  check('picked subtitles', mp.get_property('sid'), '1')
end

-- One step per entry that starts to play
local steps = {
  function()
    if os.getenv('BIPTV_PHASE') == 'restore' then
      check('remembered size', math.floor(mp.get_property_number('sub-scale') * 100 + 0.5), 95)
      check('remembered shadow', mp.get_property_number('sub-shadow-offset'), has_styles and 2 or 0)
      finish('ok')
      return
    end
    controls.open_tracks()
    controls.press('subsize--5')
    check('offers styles', pcall(controls.press, 'substyle-Shadow'), has_styles)
    pick_subtitles()
    controls.open_tracks()
    controls.press('subtitle-track')
    controls.open_tracks()
    controls.press('sid-no')
    controls.play_next()
  end,
  function()
    check('entry after Next', mp.get_property_number('playlist-pos'), 1)
    check('subtitles after Off', mp.get_property('options/sid'), 'no')
    -- Off with mpv's own key
    pick_subtitles()
    mp.command('cycle sub')
    check('subtitles after the key', mp.get_property('sid'), 'no')
    -- As reconnect.lua waits: idle, with no entry
    mp.set_property('idle', 'yes')
    mp.command('playlist-play-index none')
    mp.add_timeout(0.3, function()
      local ok, err = pcall(function()
        check('entry while waiting', mp.get_property_number('playlist-pos', -1), -1)
        check('has a next entry', controls.has_next(), true)
        controls.play_next()
      end)
      if not ok then finish(err) end
    end)
  end,
  function()
    check('entry after Next while waiting', mp.get_property_number('playlist-pos'), 2)
    check('has a next entry at the end', controls.has_next(), false)
    check('subtitles after Off with a key', mp.get_property('options/sid'), 'no')
    finish('ok')
  end,
}

local step = 0
mp.register_event('file-loaded', function()
  step = step + 1
  local ok, err = pcall(steps[step])
  if not ok then finish(err) end
end)
