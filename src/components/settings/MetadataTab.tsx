import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { checkTmdbKey, type TmdbStatus } from '../../lib/tauri';
import {
  TMDB_BACKGROUND_PROGRESS_EVENT,
  backgroundProgressLine,
  type TmdbBackgroundProgress,
} from '../../lib/tmdb';
import { TMDB_LANGUAGE_OPTIONS, TMDB_ATTRIBUTION, type TmdbLanguage } from './constants';
import { logger } from '../../lib/logger';
import { errorText } from '../../lib/errorText';
import tmdbLogo from '../../assets/tmdb/tmdb-blue-short.svg';

interface MetadataTabProps {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  apiKey: string;
  onApiKeyChange: (key: string) => void;
  /** The key as stored; `status` describes this one, not what is typed. */
  savedApiKey: string;
  language: TmdbLanguage;
  onLanguageChange: (language: TmdbLanguage) => void;
  status: TmdbStatus | null;
  onClearCache: () => Promise<void>;
  backgroundEnrich: boolean;
  onBackgroundEnrichChange: (enabled: boolean) => void;
  logoFallbackEnabled: boolean;
  onLogoFallbackEnabledChange: (enabled: boolean) => void;
  /** The Cast row on a movie's or series' detail page. */
  showCast: boolean;
  onShowCastChange: (show: boolean) => void;
}

/** The one-line key status, spec §3. */
function keyStatusLine(status: TmdbStatus | null, apiKey: string): string {
  if (!status) return '';
  if (apiKey.trim()) return status.user_key_rejected ? 'Key rejected by TMDB' : 'Using your key';
  if (status.shared_key_rejected)
    return 'Could not fetch TMDB data. Try generating your own key at themoviedb.org.';
  if (status.has_shared_key) return 'Using the shared key';
  return 'No key available: add your own';
}

export function TmdbAttribution() {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-2/50 p-3">
      <img src={tmdbLogo} alt="TMDB" className="h-4 w-auto" />
      <p className="text-xs text-text-muted">{TMDB_ATTRIBUTION}</p>
    </div>
  );
}

export default function MetadataTab({
  enabled,
  onEnabledChange,
  apiKey,
  onApiKeyChange,
  savedApiKey,
  language,
  onLanguageChange,
  status,
  onClearCache,
  backgroundEnrich,
  onBackgroundEnrichChange,
  logoFallbackEnabled,
  onLogoFallbackEnabledChange,
  showCast,
  onShowCastChange,
}: MetadataTabProps) {
  const [testResult, setTestResult] = useState<string>('');
  const [testing, setTesting] = useState(false);
  const [clearResult, setClearResult] = useState('');
  const hasOwnKey = apiKey.trim() !== '';

  // The scan's progress: the snapshot from the status on open, then live.
  const [progress, setProgress] = useState<TmdbBackgroundProgress | null>(null);
  const statusProgress = status?.background_progress ?? null;
  useEffect(() => {
    setProgress(statusProgress);
  }, [statusProgress]);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<TmdbBackgroundProgress>(TMDB_BACKGROUND_PROGRESS_EVENT, (event) => {
      setProgress(event.payload);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((err) => logger.warn('Failed to listen for TMDB progress:', err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const progressLine = backgroundProgressLine(progress);

  const handleTest = async () => {
    setTesting(true);
    setTestResult('');
    try {
      // Trimmed, as Save stores it.
      await checkTmdbKey(apiKey.trim());
      setTestResult('Key works');
    } catch (err) {
      setTestResult(errorText(err));
    } finally {
      setTesting(false);
    }
  };

  const handleClear = async () => {
    setClearResult('');
    try {
      await onClearCache();
      setClearResult('Cache cleared');
    } catch (err) {
      logger.error('Failed to clear the TMDB cache:', err);
      setClearResult(`Could not clear the cache: ${errorText(err)}`);
    }
  };

  return (
    <div className="space-y-6">
      <section>
        <h3 className="mb-4 text-lg font-semibold text-text">Posters and details</h3>
        <div className="space-y-4">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => onEnabledChange(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            <span className="text-sm font-medium text-text">
              Fetch posters and details from TMDB
            </span>
          </label>
          <p className="text-xs text-text-faint">
            Names and years of your movies and series, and what you search for outside Live TV and
            the TV Guide, are sent to TMDB to look them up. Your login, your playlist and your
            channel list are never sent.
          </p>

          <div>
            <label
              htmlFor="tmdb-api-key"
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              TMDB API key
            </label>
            <div className="flex gap-2">
              <input
                id="tmdb-api-key"
                type="text"
                value={apiKey}
                onChange={(e) => onApiKeyChange(e.target.value)}
                placeholder="Optional. Uses Better IPTV's shared key when empty."
                autoComplete="off"
                spellCheck={false}
                className="flex-1 rounded-lg border border-border-strong bg-surface px-4 py-2 font-mono text-sm text-text focus:border-transparent focus:ring-2 focus:ring-accent"
              />
              <button
                type="button"
                onClick={handleTest}
                disabled={testing || !apiKey.trim()}
                className="rounded-lg bg-surface-2 px-4 py-2 text-sm font-semibold text-text hover:bg-surface-hover disabled:opacity-50"
              >
                Test
              </button>
            </div>
            {testResult && (
              <p className="mt-1 text-xs text-text-muted" role="status">
                {testResult}
              </p>
            )}
            {/* The status is the stored key's: a key being typed has none yet. */}
            <p className="mt-1 text-xs text-text-faint">
              {apiKey.trim() === savedApiKey ? keyStatusLine(status, apiKey) : ''}
            </p>
          </div>

          <div>
            <label
              htmlFor="tmdb-language"
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Metadata language
            </label>
            <select
              id="tmdb-language"
              value={language}
              onChange={(e) => onLanguageChange(e.target.value as TmdbLanguage)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              {TMDB_LANGUAGE_OPTIONS.map((l) => (
                <option key={l.tag} value={l.tag}>
                  {l.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-faint">
              English is used when a translation is missing.
            </p>
          </div>

          <div>
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={backgroundEnrich}
                disabled={!hasOwnKey}
                onChange={(e) => onBackgroundEnrichChange(e.target.checked)}
                className="h-4 w-4 accent-accent disabled:opacity-50"
              />
              <span
                className={`text-sm font-medium ${hasOwnKey ? 'text-text' : 'text-text-muted'}`}
              >
                Fetch details for the whole library in the background
              </span>
            </label>
            <p className="mt-1 text-xs text-text-faint">
              {hasOwnKey
                ? 'Searches TMDB for every movie and series once, at a gentle pace, so posters and details are ready before you scroll to them'
                : 'Needs your own TMDB API key'}
            </p>
            {progressLine && (
              <p className="mt-1 text-xs text-text-muted" role="status">
                {progressLine}
              </p>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleClear}
              className="rounded-lg bg-surface-2 px-4 py-2 text-sm font-semibold text-text hover:bg-surface-hover"
            >
              Clear cached metadata
            </button>
            {clearResult && (
              <span className="text-xs text-text-muted" role="status">
                {clearResult}
              </span>
            )}
          </div>
        </div>
      </section>

      <section>
        <h3 className="mb-4 text-lg font-semibold text-text">Detail page</h3>
        <div className="space-y-4">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={showCast}
              onChange={(e) => onShowCastChange(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            <span className="text-sm font-medium text-text">Show the cast</span>
          </label>
          <p className="text-xs text-text-faint">
            The row of actors from TMDB at the bottom of a movie&apos;s or series&apos; page.
          </p>
        </div>
      </section>

      <section>
        <h3 className="mb-4 text-lg font-semibold text-text">Channel logos</h3>
        <div className="space-y-4">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={logoFallbackEnabled}
              onChange={(e) => onLogoFallbackEnabledChange(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            <span className="text-sm font-medium text-text">
              Fill in missing channel logos from iptv-org
            </span>
          </label>
          <p className="text-xs text-text-faint">
            When a live channel&apos;s logo is missing or broken, Better IPTV looks it up in the
            open iptv-org database (iptv-org.github.io). Nothing about you is sent.
          </p>
        </div>
      </section>

      <TmdbAttribution />
    </div>
  );
}
