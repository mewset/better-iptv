import { useState, useEffect, useRef, useImperativeHandle } from 'react';
import {
  getSetting,
  setSetting,
  resetParentalPin,
  getTmdbStatus,
  deleteTmdbCache,
} from '../lib/tauri';
import type { TmdbStatus } from '../lib/tauri';
import { usePlayerStore } from '../stores/player-store';
import { logger } from '../lib/logger';
import { errorText } from '../lib/errorText';
import { resetLogoFallbackSession } from '../lib/logoFallback';
import type { Quality } from '../lib/versions';
import { applyTheme } from '../lib/theme';
import { reloadAfterPlaylistRefresh } from '../lib/afterPlaylistRefresh';
import { cn } from '../lib/utils';
import ProfileManager from './ProfileManager';
import PinEntryModal from './modals/PinEntryModal';
import ChannelBlockingModal from './modals/ChannelBlockingModal';
import ConfirmationModal from './modals/ConfirmationModal';
import ErrorModal from './modals/ErrorModal';
import RefreshModal from './modals/RefreshModal';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs';
import {
  GeneralTab,
  PlaybackTab,
  EpgTab,
  ParentalTab,
  MetadataTab,
  AboutTab,
  LANGUAGE_OPTIONS,
  USER_AGENT_OPTIONS,
  TMDB_LANGUAGE_OPTIONS,
  type TmdbLanguage,
  type Theme,
  type LanguageCode,
  type UserAgentMode,
  type VideoOutput,
  type DeinterlaceMode,
  type ParentalVisibility,
} from './settings/index';

/** What MainScreen may ask of an open Settings view. */
export interface SettingsHandle {
  /**
   * Run `leave` now when nothing is unsaved; otherwise ask first ("Discard
   * changes?") and run it only on Discard.
   */
  requestLeave: (leave: () => void) => void;
}

interface SettingsProps {
  onClose: () => void;
  /** Section shown when the view opens (the guide's empty state opens 'epg'). */
  initialTab?: string;
  /** Lets the host route navigation away from Settings through the unsaved-edits check. */
  leaveRef?: React.Ref<SettingsHandle>;
}

/** The left nav's sections, in display order. Ctrl+1-7 below maps to these by index. */
const SECTIONS: Array<{ value: string; name: string; description: string }> = [
  { value: 'general', name: 'General', description: 'Playlist, appearance, updates' },
  { value: 'playback', name: 'Playback', description: 'MPV, video, audio, subtitles' },
  { value: 'epg', name: 'EPG', description: 'Sources, updates and time correction' },
  { value: 'metadata', name: 'Metadata', description: 'Posters and details from TMDB' },
  { value: 'parental', name: 'Parental', description: 'PIN and blocked content' },
  { value: 'profiles', name: 'Profiles', description: 'Playlists and providers' },
  { value: 'about', name: 'About', description: 'Version and licenses' },
];

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'password', 'email', 'url', 'tel', 'number']);

/**
 * A section whose values come from the settings load. While they are unknown
 * (the load failed) it shows defaults, so it is inert: acting on a default
 * would write over the real value, as "Set PIN" would over a PIN that only
 * failed to load.
 */
function LoadedSection({ unknown, children }: { unknown: boolean; children: React.ReactNode }) {
  return (
    <fieldset disabled={unknown} className={cn('min-w-0', unknown && 'opacity-60')}>
      {children}
    </fieldset>
  );
}

/** A field one types text in; Escape there belongs to the field, not to Settings. */
function isTextEntry(target: globalThis.EventTarget | null): boolean {
  if (target instanceof globalThis.HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  if (target instanceof globalThis.HTMLTextAreaElement) return true;
  return target instanceof globalThis.HTMLElement && target.isContentEditable;
}

export default function Settings({ onClose, initialTab = 'general', leaveRef }: SettingsProps) {
  const { channels, loadParentalSettings, currentPlaylist, clearTmdbCards, loadChannels } =
    usePlayerStore();

  // UI state
  const [activeTab, setActiveTab] = useState(initialTab);
  // A section opens at its top: the view kept the scroll position of the
  // section before it, which hid the new one's heading and first settings
  const viewRef = useRef<globalThis.HTMLDivElement>(null);
  const selectTab = (tab: string) => {
    setActiveTab(tab);
    if (viewRef.current) viewRef.current.scrollTop = 0;
  };
  const [isLoading, setIsLoading] = useState(true);
  // A failed load leaves the state at its defaults; saving then would overwrite real values.
  const [loadFailed, setLoadFailed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // General tab state
  const [theme, setTheme] = useState<Theme>('system');
  const [playlistUserAgentMode, setPlaylistUserAgentMode] = useState<UserAgentMode>('default');
  const [playlistUserAgentCustom, setPlaylistUserAgentCustom] = useState('');
  const [updateCheckEnabled, setUpdateCheckEnabled] = useState(true);

  // Playback tab state
  const [hardwareAcceleration, setHardwareAcceleration] = useState(true);
  const [videoOutput, setVideoOutput] = useState<VideoOutput>('gpu-next');
  const [deinterlace, setDeinterlace] = useState<DeinterlaceMode>('auto');
  const [startFullscreen, setStartFullscreen] = useState(false);
  // Which version of a film plays by default; 'original' is no dub
  const [preferredQuality, setPreferredQuality] = useState<Quality>('4k');
  const [preferredLanguage, setPreferredLanguage] = useState('original');
  const [multipleWindows, setMultipleWindows] = useState(false);
  const [cacheSecs, setCacheSecs] = useState(30);
  const [startVolume, setStartVolume] = useState(100);
  const [audioLang, setAudioLang] = useState<LanguageCode>('none');
  const [subtitleLang, setSubtitleLang] = useState<LanguageCode>('none');

  // Metadata tab state; the originals decide what Save has to invalidate.
  const [tmdbEnabled, setTmdbEnabled] = useState(true);
  const [tmdbApiKey, setTmdbApiKey] = useState('');
  const [tmdbLanguage, setTmdbLanguage] = useState<TmdbLanguage>('en-US');
  const [tmdbBackgroundEnrich, setTmdbBackgroundEnrich] = useState(false);
  const [tmdbStatus, setTmdbStatus] = useState<TmdbStatus | null>(null);
  const [originalTmdbLanguage, setOriginalTmdbLanguage] = useState('');
  const [originalTmdbKey, setOriginalTmdbKey] = useState('');
  const [originalTmdbEnabled, setOriginalTmdbEnabled] = useState(true);
  const [logoFallbackEnabled, setLogoFallbackEnabled] = useState(true);
  const [originalLogoFallback, setOriginalLogoFallback] = useState(true);
  // The Cast row on a movie's or series' detail page
  const [showCast, setShowCast] = useState(true);

  // Parental tab state
  const [parentalEnabled, setParentalEnabled] = useState(false);
  const [hasPin, setHasPin] = useState(false);
  const [blockedChannelIds, setBlockedChannelIds] = useState<Set<number>>(new Set());
  const [blockedCategories, setBlockedCategories] = useState<string[]>([]);
  const [parentalAutoDetect, setParentalAutoDetect] = useState(false);
  const [parentalVisibility, setParentalVisibility] = useState<ParentalVisibility>('hide');
  // While parental controls are on with a PIN, the Parental section shows
  // and changes nothing until the PIN was entered, once per visit to
  // Settings. Decided from what was loaded, not from the form: with the
  // controls off there is nothing to protect, and ticking Enable must not
  // lock the section under the one who ticked it.
  const [parentalLocked, setParentalLocked] = useState(false);

  // Modal state
  const [showSetPinModal, setShowSetPinModal] = useState(false);
  const [showChangePinModal, setShowChangePinModal] = useState(false);
  const [showOpenParentalModal, setShowOpenParentalModal] = useState(false);
  const [showResetPinConfirmation, setShowResetPinConfirmation] = useState(false);
  const [showChannelBlockingModal, setShowChannelBlockingModal] = useState(false);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [errorTitle, setErrorTitle] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [showRefreshModal, setShowRefreshModal] = useState(false);
  // The navigation waiting on "Discard changes?"; null while no one asks.
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  // Unsaved-edits tracking: every value Save writes, serialised, compared
  // against the same snapshot taken once loading finished. The EPG tab is
  // not here: its actions take effect at once, like Profiles.
  const savedValues = JSON.stringify({
    theme,
    playlistUserAgentMode,
    playlistUserAgentCustom,
    updateCheckEnabled,
    hardwareAcceleration,
    videoOutput,
    deinterlace,
    startFullscreen,
    preferredQuality,
    preferredLanguage,
    multipleWindows,
    cacheSecs,
    startVolume,
    audioLang,
    subtitleLang,
    tmdbEnabled,
    tmdbApiKey,
    tmdbLanguage,
    tmdbBackgroundEnrich,
    logoFallbackEnabled,
    showCast,
    parentalEnabled,
    blockedChannelIds: Array.from(blockedChannelIds).sort((a, b) => a - b),
    blockedCategories,
    parentalAutoDetect,
    parentalVisibility,
  });
  const [loadedValues, setLoadedValues] = useState<string | null>(null);
  useEffect(() => {
    if (!isLoading && loadedValues === null) setLoadedValues(savedValues);
  }, [isLoading, loadedValues, savedValues]);
  const dirty = loadedValues !== null && savedValues !== loadedValues;

  // Read through a ref so the Escape listener and the imperative handle
  // always see the latest dirty state without re-subscribing.
  const requestLeave = (leave: () => void) => {
    if (dirty) setPendingLeave(() => leave);
    else leave();
  };
  const requestLeaveRef = useRef(requestLeave);
  requestLeaveRef.current = requestLeave;
  useImperativeHandle(
    leaveRef,
    () => ({ requestLeave: (leave) => requestLeaveRef.current(leave) }),
    []
  );

  // Reserves room at the bottom of the scrolling content for the sticky
  // footer below, so its own natural flow height never sits under it -
  // sticky keeps the footer glued to the viewport bottom instead of
  // pushing content up, so without this the last ~footer-height of a long
  // section (e.g. Playback) renders behind it. Measured rather than
  // hardcoded since the footer's height depends on its own padding/button
  // sizing, not a value this component should have to know.
  const footerRef = useRef<globalThis.HTMLDivElement>(null);
  const [footerHeight, setFooterHeight] = useState(0);

  useEffect(() => {
    const measure = () => {
      if (footerRef.current) setFooterHeight(footerRef.current.getBoundingClientRect().height);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // A theme click previews at once (applyTheme, which also caches it for the
  // next launch), but only Save stores it. Whatever way Settings is left,
  // the stored theme is the one shown afterwards.
  const storedThemeRef = useRef<Theme | null>(null);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  useEffect(
    () => () => {
      const stored = storedThemeRef.current;
      if (stored !== null && themeRef.current !== stored) applyTheme(stored);
    },
    []
  );

  // Load settings on mount
  useEffect(() => {
    async function loadSettings() {
      try {
        const [
          savedTheme,
          savedAudioIso,
          savedSubtitleIso,
          savedPlaylistUserAgentMode,
          savedPlaylistUserAgentCustom,
          savedVideoOutput,
          savedDeinterlace,
          savedStartFullscreen,
          savedMultipleWindows,
          savedCacheSecs,
          savedStartVolume,
          savedHwAccel,
          savedUpdateCheck,
          savedTmdbEnabled,
          savedTmdbKey,
          savedTmdbLanguage,
          savedTmdbBackgroundEnrich,
          savedLogoFallback,
          savedShowCast,
          savedVersionQuality,
          savedVersionLanguage,
        ] = await Promise.all([
          getSetting('theme'),
          getSetting('audio_language'),
          getSetting('subtitle_language'),
          getSetting('playlist_user_agent_mode'),
          getSetting('playlist_user_agent_custom'),
          getSetting('mpv_video_output'),
          getSetting('mpv_deinterlace'),
          getSetting('mpv_start_fullscreen'),
          getSetting('mpv_multiple_windows'),
          getSetting('mpv_cache_secs'),
          getSetting('mpv_start_volume'),
          getSetting('mpv_hardware_acceleration'),
          getSetting('update_check_enabled'),
          getSetting('tmdb_enabled'),
          getSetting('tmdb_api_key'),
          getSetting('tmdb_language'),
          getSetting('tmdb_background_enrich'),
          getSetting('logo_fallback_enabled'),
          getSetting('detail_show_cast'),
          getSetting('version_quality'),
          getSetting('version_language'),
        ]);

        if (savedTheme) setTheme(savedTheme as Theme);
        storedThemeRef.current = (savedTheme as Theme | null) ?? 'system';

        if (
          savedPlaylistUserAgentMode &&
          USER_AGENT_OPTIONS.some((option) => option.mode === savedPlaylistUserAgentMode)
        ) {
          setPlaylistUserAgentMode(savedPlaylistUserAgentMode as UserAgentMode);
        }
        if (savedPlaylistUserAgentCustom) {
          setPlaylistUserAgentCustom(savedPlaylistUserAgentCustom);
        }
        // Absent means never saved, which is the default: on.
        if (savedUpdateCheck !== null) {
          setUpdateCheckEnabled(savedUpdateCheck !== 'false');
        }

        // Convert ISO codes back to language codes for UI
        if (savedAudioIso) {
          const audioLang = LANGUAGE_OPTIONS.find((l) => l.iso === savedAudioIso);
          if (audioLang) setAudioLang(audioLang.code);
        }
        if (savedSubtitleIso) {
          const subtitleLang = LANGUAGE_OPTIONS.find((l) => l.iso === savedSubtitleIso);
          if (subtitleLang) setSubtitleLang(subtitleLang.code);
        }

        // MPV settings
        if (savedVideoOutput) setVideoOutput(savedVideoOutput as VideoOutput);
        if (savedDeinterlace) setDeinterlace(savedDeinterlace as DeinterlaceMode);
        if (savedStartFullscreen) setStartFullscreen(savedStartFullscreen === 'true');
        setPreferredQuality(savedVersionQuality === 'standard' ? 'standard' : '4k');
        setPreferredLanguage(savedVersionLanguage || 'original');
        if (savedMultipleWindows) setMultipleWindows(savedMultipleWindows === 'true');
        if (savedCacheSecs) setCacheSecs(Number(savedCacheSecs) || 30);
        if (savedStartVolume) setStartVolume(Number(savedStartVolume));
        if (savedHwAccel !== null && savedHwAccel !== undefined) {
          setHardwareAcceleration(savedHwAccel !== 'false');
        }

        // Metadata (TMDB): absent enabled means on, absent language means en-US.
        setTmdbBackgroundEnrich(savedTmdbBackgroundEnrich === '1');
        const enabledValue = savedTmdbEnabled !== '0';
        setTmdbEnabled(enabledValue);
        setOriginalTmdbEnabled(enabledValue);
        setTmdbApiKey(savedTmdbKey ?? '');
        setOriginalTmdbKey(savedTmdbKey ?? '');
        const lang = TMDB_LANGUAGE_OPTIONS.some((l) => l.tag === savedTmdbLanguage)
          ? (savedTmdbLanguage as TmdbLanguage)
          : 'en-US';
        setTmdbLanguage(lang);
        setOriginalTmdbLanguage(lang);
        // Channel logos: absent means on.
        const logoFallbackValue = savedLogoFallback !== '0';
        setLogoFallbackEnabled(logoFallbackValue);
        setOriginalLogoFallback(logoFallbackValue);
        setShowCast(savedShowCast !== '0');
        // Only feeds the status line; a failure must not skip the loads below.
        setTmdbStatus(
          await getTmdbStatus().catch((err) => {
            logger.warn('Failed to load TMDB status:', err);
            return null;
          })
        );

        // Load parental controls settings
        const { getParentalSettings } = await import('../lib/tauri');
        const parentalSettings = await getParentalSettings();

        setParentalEnabled(parentalSettings.enabled);
        setHasPin(parentalSettings.has_pin);
        setParentalLocked(parentalSettings.enabled && parentalSettings.has_pin);
        setBlockedChannelIds(new Set(parentalSettings.blocked_channels));
        setBlockedCategories(parentalSettings.blocked_categories);
        setParentalAutoDetect(parentalSettings.auto_detect);
        setParentalVisibility(parentalSettings.visibility);
        setLoadFailed(false);
      } catch (err) {
        logger.error('Failed to load settings:', err);
        setLoadFailed(true);
      } finally {
        setIsLoading(false);
      }
    }

    loadSettings();
  }, []);

  // Keyboard navigation (Ctrl+1-7 for tab switching)
  useEffect(() => {
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        const tabMap: Record<string, string> = {
          '1': 'general',
          '2': 'playback',
          '3': 'epg',
          '4': 'metadata',
          '5': 'parental',
          '6': 'profiles',
          '7': 'about',
        };
        if (tabMap[e.key]) {
          e.preventDefault();
          selectTab(tabMap[e.key]);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Escape closes the view - but only when nothing "inner" wants the key
  // first. Unlike TopBar's profile menu (a self-contained popup), Settings
  // hosts arbitrary descendants - an inline profile rename input, PIN/
  // blocking/confirmation/refresh/error modals, ProfileManager's own Setup
  // overlay and delete confirmation - that must get to handle Escape
  // themselves (cancel the rename; a dialog takes it as its Cancel, see
  // useModalDialog). So this listener does NOT stopPropagation:
  // it only marks the event via `preventDefault` (capture phase, ahead of
  // useKeyboardShortcuts' bubble-phase handler, which treats a
  // defaultPrevented Escape as already spoken for and never stops
  // playback), then closes the view unless the target is a field one types
  // text in (a checkbox, slider or list has no use for Escape), one of
  // Settings' own modal flags is set, or any `aria-modal="true"` dialog
  // is open anywhere in the document (Settings' modals and ProfileManager's
  // overlay and dialogs all carry that attribute on their panel).
  useEffect(() => {
    const modalOpen =
      showSetPinModal ||
      showChangePinModal ||
      showOpenParentalModal ||
      showResetPinConfirmation ||
      showChannelBlockingModal ||
      showErrorModal ||
      showRefreshModal ||
      pendingLeave !== null;

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Already taken by a dialog (useModalDialog marks it the same way).
      // The dialog check below is not enough on its own: this listener is
      // subscribed again whenever its dependencies change, which can put it
      // behind an open dialog's listener, and by the time it runs then the
      // dialog has cancelled and left the page.
      if (e.defaultPrevented) return;
      e.preventDefault();

      if (isTextEntry(e.target)) return;

      if (modalOpen) return;
      if (document.querySelector('[aria-modal="true"]')) return;

      requestLeaveRef.current(onClose);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    onClose,
    showSetPinModal,
    showChangePinModal,
    showOpenParentalModal,
    showResetPinConfirmation,
    showChannelBlockingModal,
    showErrorModal,
    showRefreshModal,
    pendingLeave,
  ]);

  // Error helper
  const showError = (title: string, message: string) => {
    setErrorTitle(title);
    setErrorMessage(message);
    setShowErrorModal(true);
  };

  // Parental control handlers
  const handleConfirmReset = async () => {
    try {
      await resetParentalPin();
      setHasPin(false);
      setParentalEnabled(false);
      // The reset already turned parental controls off in the backend, so
      // that is not an unsaved edit.
      setLoadedValues((prev) => {
        if (prev === null) return prev;
        return JSON.stringify({ ...JSON.parse(prev), parentalEnabled: false });
      });
      // Written at once, like Set and Change PIN: the rest of the app must
      // see it now, not after a restart.
      await loadParentalSettings();
      logger.info('Parental PIN reset successfully');
    } catch (err) {
      logger.error('Failed to reset PIN:', err);
      showError('Failed to reset PIN', errorText(err));
    }
  };

  const handlePinSet = async () => {
    setHasPin(true);
    await loadParentalSettings();
    logger.info('Parental PIN set successfully');
  };

  const handleBlockedChannelsUpdate = (ids: Set<number>) => {
    setBlockedChannelIds(ids);
  };

  // Save handler
  const handleSave = async () => {
    if (loadFailed) return;

    // Checked before the first write, so a refused Save has stored nothing.
    const sanitizedCustomUserAgent = playlistUserAgentCustom.trim();
    if (playlistUserAgentMode === 'custom' && !sanitizedCustomUserAgent) {
      showError('Invalid User-Agent', 'Custom User-Agent cannot be empty when Custom is selected.');
      return;
    }
    if (/\r|\n/.test(sanitizedCustomUserAgent)) {
      showError('Invalid User-Agent', 'Custom User-Agent cannot contain line breaks.');
      return;
    }
    if (sanitizedCustomUserAgent.length > 512) {
      showError('Invalid User-Agent', 'Custom User-Agent cannot be longer than 512 characters.');
      return;
    }

    try {
      setIsSaving(true);
      await setSetting('theme', theme);
      storedThemeRef.current = theme;

      // Save language settings (store ISO codes for MPV)
      const audioIso = LANGUAGE_OPTIONS.find((l) => l.code === audioLang)?.iso || '';
      const subtitleIso = LANGUAGE_OPTIONS.find((l) => l.code === subtitleLang)?.iso || '';
      await setSetting('audio_language', audioIso);
      await setSetting('subtitle_language', subtitleIso);

      await setSetting('playlist_user_agent_mode', playlistUserAgentMode);
      await setSetting('playlist_user_agent_custom', sanitizedCustomUserAgent);
      await setSetting('update_check_enabled', updateCheckEnabled.toString());

      // Metadata (TMDB): a new language invalidates every cached record; any
      // change invalidates the cards already shown.
      await setSetting('tmdb_enabled', tmdbEnabled ? '1' : '0');
      await setSetting('tmdb_api_key', tmdbApiKey.trim());
      // After the key, so the backend sees it first; the flag cannot be on
      // without an own key (the backend refuses it too).
      const backgroundEnrichValue = tmdbApiKey.trim() !== '' && tmdbBackgroundEnrich;
      await setSetting('tmdb_background_enrich', backgroundEnrichValue ? '1' : '0');
      if (!backgroundEnrichValue) setTmdbBackgroundEnrich(false);
      await setSetting('tmdb_language', tmdbLanguage);
      if (tmdbLanguage !== originalTmdbLanguage) await deleteTmdbCache();
      if (
        tmdbLanguage !== originalTmdbLanguage ||
        tmdbApiKey.trim() !== originalTmdbKey ||
        tmdbEnabled !== originalTmdbEnabled
      ) {
        clearTmdbCards();
      }

      // Channel logos: a changed value drops the session's fallbacks and
      // reloads the channels, which carry the backend's logo overrides.
      await setSetting('logo_fallback_enabled', logoFallbackEnabled ? '1' : '0');
      await setSetting('detail_show_cast', showCast ? '1' : '0');
      if (logoFallbackEnabled !== originalLogoFallback) {
        setOriginalLogoFallback(logoFallbackEnabled);
        resetLogoFallbackSession();
        if (currentPlaylist?.id) await loadChannels(currentPlaylist.id);
      }

      // Save MPV playback settings
      await setSetting('mpv_hardware_acceleration', hardwareAcceleration.toString());
      await setSetting('mpv_video_output', videoOutput);
      await setSetting('mpv_deinterlace', deinterlace);
      await setSetting('mpv_start_fullscreen', startFullscreen.toString());
      await setSetting('version_quality', preferredQuality);
      await setSetting('version_language', preferredLanguage);
      usePlayerStore.getState().setVersionPrefs({
        quality: preferredQuality,
        language: preferredLanguage === 'original' ? null : preferredLanguage,
      });
      await setSetting('mpv_multiple_windows', multipleWindows.toString());
      await setSetting('mpv_cache_secs', cacheSecs.toString());
      await setSetting('mpv_start_volume', startVolume.toString());

      // Save parental controls settings
      await setSetting('parental_enabled', parentalEnabled.toString());
      await setSetting('parental_auto_detect', parentalAutoDetect.toString());
      await setSetting('parental_visibility', parentalVisibility);

      // Only the hand-picked channels: auto-detect is a rule applied when the
      // lists are shown (shouldBlockChannel), so turning it off unblocks its
      // matches again.
      const { setBlockedChannels } = await import('../lib/tauri');
      await setBlockedChannels(Array.from(blockedChannelIds));
      await setSetting('parental_blocked_categories', JSON.stringify(blockedCategories));

      await loadParentalSettings();

      logger.info('Settings saved successfully');
      onClose();
    } catch (err) {
      logger.error('Failed to save settings:', err);
      showError('Failed to save settings', errorText(err));
    } finally {
      setIsSaving(false);
    }
  };

  const activeSection = SECTIONS.find((s) => s.value === activeTab) ?? SECTIONS[0];

  return (
    <div id="settings-view" ref={viewRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Tabs value={activeTab} onValueChange={selectTab} orientation="vertical">
        <div className="flex gap-10 px-10 pt-7" style={{ paddingBottom: footerHeight }}>
          {/* Stays in place while a long section scrolls, so the other
              sections are always one click away */}
          <nav
            aria-label="Settings sections"
            className="sticky top-7 w-[240px] shrink-0 self-start"
          >
            <TabsList className="flex h-auto w-full flex-col items-stretch justify-start gap-1 border-b-0">
              {SECTIONS.map(({ value, name, description }) => {
                const active = activeTab === value;
                const descriptionId = `settings-section-${value}-description`;
                return (
                  <TabsTrigger
                    key={value}
                    value={value}
                    aria-label={name}
                    aria-describedby={descriptionId}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 rounded-lg border border-transparent px-4 py-3 text-left text-text-muted transition-colors hover:text-text',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                      'data-[state=active]:border-border-strong data-[state=active]:bg-text/5 data-[state=active]:text-text'
                    )}
                  >
                    <span className="text-sm font-semibold">{name}</span>
                    <span
                      id={descriptionId}
                      className={cn('text-xs', active ? 'text-text-muted' : 'text-text-faint')}
                    >
                      {description}
                    </span>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </nav>

          {/* Capped: on a wide window the fields ran the whole width, with a
              setting's switch a screen away from its label */}
          <div className="min-w-0 max-w-[880px] flex-1 pb-10">
            <h1 className="mb-6 font-display text-3xl font-semibold text-text">
              {activeSection.name}
            </h1>

            <TabsContent value="general" className="mt-0 min-h-0">
              <LoadedSection unknown={loadFailed}>
                <GeneralTab
                  theme={theme}
                  onThemeChange={(t) => {
                    setTheme(t);
                    applyTheme(t);
                  }}
                  playlistUserAgentMode={playlistUserAgentMode}
                  onPlaylistUserAgentModeChange={setPlaylistUserAgentMode}
                  playlistUserAgentCustom={playlistUserAgentCustom}
                  onPlaylistUserAgentCustomChange={setPlaylistUserAgentCustom}
                  onRefreshPlaylist={
                    currentPlaylist?.id ? () => setShowRefreshModal(true) : undefined
                  }
                  playlistName={currentPlaylist?.name}
                  updateCheckEnabled={updateCheckEnabled}
                  onUpdateCheckEnabledChange={setUpdateCheckEnabled}
                />
              </LoadedSection>
            </TabsContent>

            <TabsContent value="playback" className="mt-0 min-h-0">
              <LoadedSection unknown={loadFailed}>
                <PlaybackTab
                  hardwareAcceleration={hardwareAcceleration}
                  onHardwareAccelerationChange={setHardwareAcceleration}
                  videoOutput={videoOutput}
                  onVideoOutputChange={setVideoOutput}
                  deinterlace={deinterlace}
                  onDeinterlaceChange={setDeinterlace}
                  startFullscreen={startFullscreen}
                  onStartFullscreenChange={setStartFullscreen}
                  preferredQuality={preferredQuality}
                  onPreferredQualityChange={setPreferredQuality}
                  preferredLanguage={preferredLanguage}
                  onPreferredLanguageChange={setPreferredLanguage}
                  multipleWindows={multipleWindows}
                  onMultipleWindowsChange={setMultipleWindows}
                  cacheSecs={cacheSecs}
                  onCacheSecsChange={setCacheSecs}
                  startVolume={startVolume}
                  onStartVolumeChange={setStartVolume}
                  audioLang={audioLang}
                  onAudioLangChange={setAudioLang}
                  subtitleLang={subtitleLang}
                  onSubtitleLangChange={setSubtitleLang}
                />
              </LoadedSection>
            </TabsContent>

            <TabsContent value="epg" className="mt-0 min-h-0">
              <EpgTab />
            </TabsContent>

            <TabsContent value="metadata" className="mt-0 min-h-0">
              <LoadedSection unknown={loadFailed}>
                <MetadataTab
                  enabled={tmdbEnabled}
                  onEnabledChange={setTmdbEnabled}
                  apiKey={tmdbApiKey}
                  onApiKeyChange={setTmdbApiKey}
                  language={tmdbLanguage}
                  onLanguageChange={setTmdbLanguage}
                  savedApiKey={originalTmdbKey}
                  status={tmdbStatus}
                  onClearCache={async () => {
                    await deleteTmdbCache();
                    clearTmdbCards();
                  }}
                  backgroundEnrich={tmdbBackgroundEnrich}
                  onBackgroundEnrichChange={setTmdbBackgroundEnrich}
                  logoFallbackEnabled={logoFallbackEnabled}
                  onLogoFallbackEnabledChange={setLogoFallbackEnabled}
                  showCast={showCast}
                  onShowCastChange={setShowCast}
                />
              </LoadedSection>
            </TabsContent>

            <TabsContent value="parental" className="mt-0 min-h-0">
              <LoadedSection unknown={loadFailed}>
                <ParentalTab
                  locked={parentalLocked}
                  onUnlockRequest={() => setShowOpenParentalModal(true)}
                  enabled={parentalEnabled}
                  onEnabledChange={setParentalEnabled}
                  hasPin={hasPin}
                  onSetPin={() => setShowSetPinModal(true)}
                  onChangePin={() => setShowChangePinModal(true)}
                  onResetPin={() => setShowResetPinConfirmation(true)}
                  blockedCount={blockedChannelIds.size}
                  onOpenChannelBlocking={() => setShowChannelBlockingModal(true)}
                  autoDetect={parentalAutoDetect}
                  onAutoDetectChange={setParentalAutoDetect}
                  visibility={parentalVisibility}
                  onVisibilityChange={setParentalVisibility}
                />
              </LoadedSection>
            </TabsContent>

            <TabsContent value="profiles" className="mt-0 min-h-0">
              <ProfileManager onClose={onClose} />
            </TabsContent>

            <TabsContent value="about" className="mt-0 min-h-0">
              <AboutTab />
            </TabsContent>
          </div>
        </div>
      </Tabs>

      {/* Footer */}
      <div
        ref={footerRef}
        className="sticky bottom-0 border-t border-border bg-bg/90 px-10 py-6 backdrop-blur no-backdrop:bg-bg"
      >
        {/* As wide as the section list and the capped content above, so the
            buttons end where the settings do */}
        <div className="flex max-w-[1160px] items-center justify-end gap-3">
          {loadFailed && (
            <p role="alert" className="mr-auto text-sm text-danger">
              Settings could not be loaded, so saving is off. Reopening Settings retries.
            </p>
          )}
          <button
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-text-muted transition-colors hover:bg-surface-hover"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving || isLoading || loadFailed}
            className="rounded-lg bg-accent px-4 py-2 text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save changes'}
          </button>
        </div>
      </div>

      {/* Modals */}
      <PinEntryModal
        isOpen={showSetPinModal}
        onClose={() => setShowSetPinModal(false)}
        onSuccess={handlePinSet}
        mode="set"
      />

      <PinEntryModal
        isOpen={showChangePinModal}
        onClose={() => setShowChangePinModal(false)}
        onSuccess={handlePinSet}
        mode="change"
      />

      <PinEntryModal
        isOpen={showOpenParentalModal}
        onClose={() => setShowOpenParentalModal(false)}
        onSuccess={() => setParentalLocked(false)}
        mode="verify"
        title="Enter PIN to open parental controls"
      />

      <ConfirmationModal
        isOpen={showResetPinConfirmation}
        onClose={() => setShowResetPinConfirmation(false)}
        onConfirm={handleConfirmReset}
        title="Reset PIN?"
        message="Are you sure you want to reset the PIN? This will also disable parental controls."
        confirmText="Reset PIN"
        cancelText="Cancel"
        confirmVariant="danger"
      />

      <ChannelBlockingModal
        isOpen={showChannelBlockingModal}
        onClose={() => setShowChannelBlockingModal(false)}
        channels={channels}
        initialBlockedIds={blockedChannelIds}
        onUpdate={handleBlockedChannelsUpdate}
      />

      <ConfirmationModal
        isOpen={pendingLeave !== null}
        onClose={() => setPendingLeave(null)}
        onConfirm={() => pendingLeave?.()}
        title="Discard changes?"
        message="You have unsaved settings. Leave without saving?"
        confirmText="Discard"
        cancelText="Keep editing"
        confirmVariant="danger"
      />

      <ErrorModal
        isOpen={showErrorModal}
        onClose={() => setShowErrorModal(false)}
        title={errorTitle}
        message={errorMessage}
      />

      {currentPlaylist?.id && (
        <RefreshModal
          isOpen={showRefreshModal}
          onClose={() => setShowRefreshModal(false)}
          playlistId={currentPlaylist.id}
          playlistName={currentPlaylist.name}
          onRefreshComplete={() => reloadAfterPlaylistRefresh(currentPlaylist.id!)}
        />
      )}
    </div>
  );
}
