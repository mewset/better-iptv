import { useState, useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Search } from 'lucide-react';
import type { Channel } from '../../types';
import { searchChannels } from '../../lib/searchText';
import { useModalDialog } from '../../hooks/useModalDialog';
import { cn } from '../../lib/utils';
import ModalFrame from './ModalFrame';
import { neutralButton, primaryButton, textField } from './dialogStyles';

interface ChannelBlockingModalProps {
  isOpen: boolean;
  onClose: () => void;
  channels: Channel[];
  initialBlockedIds: Set<number>;
  onUpdate: (blockedIds: Set<number>) => void;
}

/**
 * The block list editor. It only edits: Done hands the list to its host
 * (Settings), which writes it with everything else on "Save changes".
 *
 * Its content is mounted only while open, so every opening starts from the
 * blocks its host holds at that moment: the host renders it closed before
 * the saved blocks have loaded.
 */
export default function ChannelBlockingModal(props: ChannelBlockingModalProps) {
  if (!props.isOpen) return null;
  return <BlockList {...props} />;
}

function BlockList({ onClose, channels, initialBlockedIds, onUpdate }: ChannelBlockingModalProps) {
  const [blockedIds, setBlockedIds] = useState<Set<number>>(new Set(initialBlockedIds));
  const [searchQuery, setSearchQuery] = useState('');
  const parentRef = useRef<HTMLDivElement>(null);

  // Filter channels by search query
  const filteredChannels = useMemo(
    () => searchChannels(channels, searchQuery),
    [channels, searchQuery]
  );

  // Virtual scrolling for performance with large channel lists
  const virtualizer = useVirtualizer({
    count: filteredChannels.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 60, // Height of each channel row
    overscan: 5,
  });

  // Toggle channel block status
  const toggleChannel = (channelId: number | undefined) => {
    if (!channelId) return;

    setBlockedIds((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(channelId)) {
        newSet.delete(channelId);
      } else {
        newSet.add(channelId);
      }
      return newSet;
    });
  };

  // Select/deselect all filtered channels
  const toggleAll = () => {
    const filteredIds = filteredChannels
      .map((c) => c.id)
      .filter((id): id is number => id !== undefined);
    const allBlocked = filteredIds.every((id) => blockedIds.has(id));

    setBlockedIds((prev) => {
      const newSet = new Set(prev);
      if (allBlocked) {
        // Unblock all filtered
        filteredIds.forEach((id) => newSet.delete(id));
      } else {
        // Block all filtered
        filteredIds.forEach((id) => newSet.add(id));
      }
      return newSet;
    });
  };

  const handleDone = () => {
    onUpdate(blockedIds);
    onClose();
  };

  // Mounted only while open (see above), and Escape is its Cancel.
  const dialog = useModalDialog({ isOpen: true, onCancel: onClose });

  const allFilteredBlocked = filteredChannels.every((c) => c.id && blockedIds.has(c.id));

  return (
    <ModalFrame
      dialog={dialog}
      title="Block channels"
      subtitle={`${blockedIds.size.toLocaleString('en-US')} of ${channels.length.toLocaleString('en-US')} channels blocked`}
      onClose={onClose}
      className="h-[80vh] max-w-3xl"
    >
      <div className="mt-4 flex shrink-0 items-center gap-3">
        <div className="relative flex-1">
          <Search
            className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-text-faint"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search channels..."
            className={cn(textField, 'pl-11')}
          />
        </div>
        <button type="button" onClick={toggleAll} className={cn(neutralButton, 'h-11')}>
          {allFilteredBlocked ? 'Unblock all' : 'Block all'}
        </button>
      </div>

      {/* Channel list - Virtualized for performance */}
      <div ref={parentRef} className="-mx-2 mt-3 min-h-0 flex-1 overflow-y-auto">
        {filteredChannels.length === 0 ? (
          <div className="py-12 text-center text-sm text-text-muted">No channels found</div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const channel = filteredChannels[virtualItem.index];
              return (
                <div
                  key={virtualItem.key}
                  className={virtualItem.index > 0 ? 'border-t border-border' : undefined}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualItem.size}px`,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  <label className="flex h-full cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-text/5">
                    <input
                      type="checkbox"
                      checked={channel.id ? blockedIds.has(channel.id) : false}
                      onChange={() => toggleChannel(channel.id)}
                      className="h-4 w-4 shrink-0 rounded border-border-strong accent-accent focus:ring-2 focus:ring-accent"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-text">{channel.name}</div>
                      {channel.group_name && (
                        <div className="truncate text-xs text-text-muted">{channel.group_name}</div>
                      )}
                    </div>
                  </label>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="mt-4 flex shrink-0 justify-end gap-3">
        <button type="button" onClick={onClose} className={neutralButton}>
          Cancel
        </button>
        <button type="button" onClick={handleDone} className={primaryButton}>
          Done
        </button>
      </div>
    </ModalFrame>
  );
}
