import { useState, useEffect, useRef } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { refreshPlaylist } from '../../lib/tauri';
import { logger } from '../../lib/logger';
import { errorText } from '../../lib/errorText';
import { useModalDialog } from '../../hooks/useModalDialog';
import ModalFrame from './ModalFrame';
import { neutralButton, primaryButton } from './dialogStyles';
import type { MergeResult } from '../../types';

interface FetchProgress {
  live_count: number;
  vod_count: number;
  series_count: number;
}

interface RefreshModalProps {
  isOpen: boolean;
  onClose: () => void;
  playlistId: number;
  playlistName: string;
  /** Called after a successful refresh so the parent can reload channels */
  onRefreshComplete?: (result: MergeResult) => void;
}

const count = (n: number) => n.toLocaleString('en-US');

/** The line under the number: what was removed, when anything was, and the total. */
function summary({ removed, total }: MergeResult): string {
  const inTotal = `${count(total)} in total.`;
  return removed > 0 ? `${count(removed)} removed. ${inTotal}` : inTotal;
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-border-strong border-t-accent"
    />
  );
}

/**
 * The sections fetched so far and the one being fetched. An Xtream provider
 * is asked for live, movies and series in that order, with one event as each
 * is in; an M3U playlist is one file and sends none.
 */
function ProgressSteps({ progress, received }: { progress: FetchProgress; received: number }) {
  const sections = [
    { label: 'Live TV', found: progress.live_count },
    { label: 'Movies', found: progress.vod_count },
    { label: 'Series', found: progress.series_count },
  ];
  const current =
    received === 0 ? 'Downloading' : received < 3 ? sections[received].label : 'Saving';
  return (
    <ul className="mt-4 divide-y divide-border border-t border-border text-sm">
      {sections
        .slice(0, received)
        // A provider without movies, say, has nothing to report for them
        .filter((s) => s.found > 0)
        .map((s) => (
          <li key={s.label} className="flex items-center gap-3 py-2.5">
            <span className="flex-1 text-text">{s.label}</span>
            <span className="tabular-nums text-text-muted">{count(s.found)}</span>
            <Check className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          </li>
        ))}
      <li className="flex items-center gap-3 py-2.5">
        <span className="flex-1 text-text">{current}</span>
        <Spinner />
      </li>
    </ul>
  );
}

const NO_PROGRESS: FetchProgress = { live_count: 0, vod_count: 0, series_count: 0 };

export default function RefreshModal({
  isOpen,
  onClose,
  playlistId,
  playlistName,
  onRefreshComplete,
}: RefreshModalProps) {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [progress, setProgress] = useState(NO_PROGRESS);
  // Sections that are in: one event each
  const [received, setReceived] = useState(0);
  const [result, setResult] = useState<MergeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Marks a refresh as started for the current opening. State guards read a
  // stale closure when StrictMode re-runs the effect, a ref does not.
  const startedRef = useRef(false);

  // Listen for progress events
  useEffect(() => {
    if (!isOpen) return;

    const unlisten = listen<FetchProgress>('refresh-progress', (event) => {
      setProgress(event.payload);
      setReceived((n) => n + 1);
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [isOpen]);

  // Start refresh when modal opens
  useEffect(() => {
    if (!isOpen) {
      // Closed: forget the finished run so the next opening refreshes again
      startedRef.current = false;
      setResult(null);
      setError(null);
      return;
    }
    if (startedRef.current) return;
    startedRef.current = true;

    setIsRefreshing(true);
    setProgress(NO_PROGRESS);
    setReceived(0);
    setResult(null);
    setError(null);

    refreshPlaylist(playlistId)
      .then((mergeResult) => {
        setResult(mergeResult);
        onRefreshComplete?.(mergeResult);
        logger.info(
          `Playlist "${playlistName}" refreshed: +${mergeResult.added} ~${mergeResult.updated} -${mergeResult.removed}`
        );
      })
      .catch((err) => {
        setError(errorText(err));
        logger.error('Playlist refresh failed:', err);
      })
      .finally(() => {
        setIsRefreshing(false);
      });
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Closable once there is an outcome, which is also when the X is shown.
  const dialog = useModalDialog({
    isOpen,
    onCancel: onClose,
    busy: !result && !error,
  });

  if (!isOpen) return null;

  const title = result
    ? `${playlistName} is up to date`
    : error
      ? 'Refresh failed'
      : `Refreshing ${playlistName}`;

  return (
    <ModalFrame
      dialog={dialog}
      title={title}
      icon={
        error && <AlertCircle className="mt-1 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
      }
      onClose={result || error ? onClose : undefined}
    >
      {isRefreshing && <ProgressSteps progress={progress} received={received} />}

      {result && (
        <>
          <p className="mt-5 flex items-baseline gap-2 text-text">
            {result.added > 0 ? (
              <>
                <span className="font-display text-5xl font-semibold tracking-tight text-accent-text">
                  {count(result.added)}
                </span>{' '}
                <span className="text-lg">new</span>
              </>
            ) : (
              <span className="text-lg">Nothing new</span>
            )}
          </p>
          <p className="mt-1 text-sm text-text-muted">{summary(result)}</p>
          <div className="mt-6 flex justify-end">
            <button type="button" onClick={onClose} className={primaryButton}>
              Done
            </button>
          </div>
        </>
      )}

      {error && (
        <>
          <p className="mt-2 break-words text-sm leading-relaxed text-text-muted">{error}</p>
          <div className="mt-6 flex justify-end">
            <button type="button" onClick={onClose} className={neutralButton}>
              Close
            </button>
          </div>
        </>
      )}
    </ModalFrame>
  );
}
