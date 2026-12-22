import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { searchTmdb, setTmdbMatch, type TmdbCandidate, type TmdbDetails } from '../../lib/tauri';
import type { Channel } from '../../types';
import { logger } from '../../lib/logger';
import { errorText } from '../../lib/errorText';
import { useModalDialog } from '../../hooks/useModalDialog';
import ModalFrame from './ModalFrame';
import {
  neutralButton,
  primaryButton,
  quietButton,
  rowActionButton,
  textField,
} from './dialogStyles';
import { cn } from '../../lib/utils';

interface TmdbMatchModalProps {
  isOpen: boolean;
  channel: Channel | null;
  /** Prefilled search: the normalised title (or the provider name). */
  initialQuery: string;
  onClose: () => void;
  onMatched: (details: TmdbDetails) => void;
}

/**
 * Manual TMDB match for one title: search, pick a candidate, or declare the
 * title absent from TMDB. Both outcomes are stored as `manual` so automatic
 * re-matching never overrides them.
 */
export default function TmdbMatchModal({
  isOpen,
  channel,
  initialQuery,
  onClose,
  onMatched,
}: TmdbMatchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<TmdbCandidate[]>([]);
  const [state, setState] = useState<'idle' | 'searching' | 'done'>('idle');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<globalThis.HTMLInputElement>(null);
  const contentType = channel?.content_type === 'series' ? 'series' : 'vod';

  const runSearch = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setState('searching');
    setError('');
    try {
      setResults(await searchTmdb(trimmed, contentType));
    } catch (err) {
      logger.debug('TMDB manual search failed:', err);
      setResults([]);
      setError(errorText(err));
    } finally {
      setState('done');
    }
  };

  // Open: reset to the initial query and search it once.
  useEffect(() => {
    if (!isOpen) return;
    setQuery(initialQuery);
    setResults([]);
    setError('');
    runSearch(initialQuery);
    inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialQuery, channel?.id]);

  // Escape is Cancel, Tab stays inside, and closing hands the focus back to
  // "Wrong title?" (it used to land on the page, where Enter did nothing)
  const dialog = useModalDialog({
    isOpen: isOpen && channel !== null,
    onCancel: onClose,
    busy: saving,
  });

  if (!isOpen || !channel) return null;

  const choose = async (tmdbId: number | null) => {
    setSaving(true);
    try {
      const details = await setTmdbMatch(channel.id, tmdbId);
      onMatched(details);
      onClose();
    } catch (err) {
      logger.error('Failed to store the TMDB match:', err);
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalFrame
      dialog={dialog}
      title="Find the right title"
      onClose={onClose}
      className="max-h-[80vh] max-w-2xl"
    >
      <form
        className="mt-4 flex shrink-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
      >
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search TMDB"
          className={textField}
        />
        <button type="submit" className={cn(primaryButton, 'h-11')}>
          <Search className="h-4 w-4" aria-hidden="true" />
          Search
        </button>
      </form>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
        {error && <p className="mb-3 text-sm text-danger">{error}</p>}
        {state === 'searching' && <p className="text-text-muted">Searching…</p>}
        {state === 'done' && !error && results.length === 0 && (
          <p className="text-text-muted">No titles found</p>
        )}
        <ul className="divide-y divide-border">
          {results.map((c) => {
            const name =
              c.original_title && c.original_title !== c.title
                ? `${c.title} (${c.original_title})`
                : c.title;
            return (
              <li key={c.tmdb_id} className="flex items-center gap-4 py-3 pr-1">
                <div className="h-[72px] w-[48px] shrink-0 overflow-hidden rounded-md bg-surface-2">
                  {c.poster_url && (
                    <img
                      src={c.poster_url}
                      alt=""
                      draggable={false}
                      className="h-full w-full object-cover"
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text">{name}</p>
                  {c.year && <p className="text-xs text-text-muted">{c.year}</p>}
                  {c.overview && (
                    <p className="line-clamp-2 text-xs text-text-muted">{c.overview}</p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={saving}
                  aria-label={`Use this: ${name}`}
                  onClick={() => choose(c.tmdb_id)}
                  className={rowActionButton}
                >
                  Use this
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-4 flex shrink-0 justify-between">
        <button
          type="button"
          disabled={saving}
          onClick={() => choose(null)}
          className={cn(quietButton, '-ml-3')}
        >
          Not on TMDB
        </button>
        <button type="button" onClick={onClose} className={neutralButton}>
          Cancel
        </button>
      </div>
    </ModalFrame>
  );
}
