-- Better IPTV: names the queued episodes and resumes the first.
--
-- The queue arrives as a playlist (`queue.rs`), which can give an entry a title
-- but no options. mpv puts a title inside the file before the playlist's, and
-- there it is often the release's name, so each entry gets its own forced here.
--
-- Option (script-opts, prefix biptv-queue-): start, the seconds into the first
-- entry to begin at.

local opts = { start = 0 }
require 'mp.options'.read_options(opts, 'biptv-queue')

-- Before reconnect.lua (50), which opens an entry again where it was lost
mp.add_hook('on_load', 40, function()
  local entry = mp.get_property_number('playlist-pos', 0)
  local title = mp.get_property('playlist/' .. entry .. '/title')
  if title then mp.set_property('file-local-options/force-media-title', title) end
  if entry == 0 and opts.start > 0 then
    mp.set_property('file-local-options/start', tostring(opts.start))
  end
end)
