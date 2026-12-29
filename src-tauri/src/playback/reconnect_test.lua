-- Runs reconnect.lua in a real mpv, without a window (`reconnect.rs`). Five
-- entries of silence, which do not open while the provider is "down"; the
-- last line says how it went.

local down = false
local dead = 3 -- an entry that never opens, provider or not
local opened = {}

local function finish(result)
  print('RESULT ' .. result)
  mp.command('quit')
end

local function pos() return mp.get_property_number('playlist-pos', -1) end

mp.add_hook('on_load', 60, function()
  if down or pos() == dead then
    mp.set_property('stream-open-filename', '/nowhere/at/all')
  elseif pos() == 0 then
    -- Ends long before its length, as a stream whose connection is lost
    mp.set_property('file-local-options/end', '1')
  end
end)

mp.register_event('end-file', function(event)
  if pos() == 0 and event.reason == 'eof' then
    down = true
    -- While reconnect.lua waits for its first attempt: Next
    mp.add_timeout(0.2, function()
      if pos() ~= -1 then return finish('not waiting at entry ' .. pos()) end
      mp.commandv('playlist-play-index', '1')
    end)
    mp.add_timeout(0.6, function() down = false end)
  end
end)

mp.register_event('file-loaded', function()
  table.insert(opened, pos())
  if pos() == 1 then
    -- No outage now, so an entry that does not open is passed at once
    mp.commandv('playlist-play-index', tostring(dead))
  elseif pos() == 4 then
    finish('opened ' .. table.concat(opened, ' '))
  end
end)

mp.register_event('shutdown', function() print('LEFT AFTER ' .. table.concat(opened, ' ')) end)
