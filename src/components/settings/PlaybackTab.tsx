import { useId } from 'react';
import { LANGUAGES, type Quality } from '../../lib/versions';
import ToggleRow from './ToggleRow';
import {
  LANGUAGE_OPTIONS,
  VIDEO_OUTPUT_OPTIONS,
  DEINTERLACE_OPTIONS,
  CACHE_SECONDS_OPTIONS,
  type LanguageCode,
  type VideoOutput,
  type DeinterlaceMode,
} from './constants';

interface PlaybackTabProps {
  // Video
  hardwareAcceleration: boolean;
  onHardwareAccelerationChange: (enabled: boolean) => void;
  videoOutput: VideoOutput;
  onVideoOutputChange: (vo: VideoOutput) => void;
  deinterlace: DeinterlaceMode;
  onDeinterlaceChange: (mode: DeinterlaceMode) => void;
  startFullscreen: boolean;
  onStartFullscreenChange: (enabled: boolean) => void;
  /** Which version of a film plays by default */
  preferredQuality: Quality;
  onPreferredQualityChange: (quality: Quality) => void;
  /** 'original', or a language name from LANGUAGES */
  preferredLanguage: string;
  onPreferredLanguageChange: (language: string) => void;
  multipleWindows: boolean;
  onMultipleWindowsChange: (enabled: boolean) => void;

  // Cache
  cacheSecs: number;
  onCacheSecsChange: (secs: number) => void;

  // Volume
  startVolume: number;
  onStartVolumeChange: (vol: number) => void;

  // Language
  audioLang: LanguageCode;
  onAudioLangChange: (lang: LanguageCode) => void;
  subtitleLang: LanguageCode;
  onSubtitleLangChange: (lang: LanguageCode) => void;
}

export default function PlaybackTab({
  hardwareAcceleration,
  onHardwareAccelerationChange,
  videoOutput,
  onVideoOutputChange,
  deinterlace,
  onDeinterlaceChange,
  startFullscreen,
  onStartFullscreenChange,
  preferredQuality,
  onPreferredQualityChange,
  preferredLanguage,
  onPreferredLanguageChange,
  multipleWindows,
  onMultipleWindowsChange,
  cacheSecs,
  onCacheSecsChange,
  startVolume,
  onStartVolumeChange,
  audioLang,
  onAudioLangChange,
  subtitleLang,
  onSubtitleLangChange,
}: PlaybackTabProps) {
  const id = useId();

  return (
    <div className="space-y-6">
      {/* Video Settings */}
      <section>
        <h3 className="mb-4 text-lg font-semibold text-text">Video</h3>
        <div className="space-y-4">
          {/* Hardware acceleration */}
          <ToggleRow
            title="Hardware acceleration"
            description="Use GPU for video decoding (recommended)"
            checked={hardwareAcceleration}
            onChange={onHardwareAccelerationChange}
          />

          {/* Video output */}
          <div>
            <label
              htmlFor={`${id}-video-output`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Video output
            </label>
            <select
              id={`${id}-video-output`}
              value={videoOutput}
              onChange={(e) => onVideoOutputChange(e.target.value as VideoOutput)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              {VIDEO_OUTPUT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-faint">
              {VIDEO_OUTPUT_OPTIONS.find((o) => o.value === videoOutput)?.description}
            </p>
          </div>

          {/* Deinterlacing */}
          <div>
            <label
              htmlFor={`${id}-deinterlace`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Deinterlacing
            </label>
            <select
              id={`${id}-deinterlace`}
              value={deinterlace}
              onChange={(e) => onDeinterlaceChange(e.target.value as DeinterlaceMode)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              {DEINTERLACE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-faint">
              {DEINTERLACE_OPTIONS.find((o) => o.value === deinterlace)?.description}
            </p>
          </div>

          {/* Start Fullscreen */}
          <ToggleRow
            title="Start in fullscreen"
            description="Open video player in fullscreen mode"
            checked={startFullscreen}
            onChange={onStartFullscreenChange}
          />

          <ToggleRow
            title="Allow multiple player windows"
            description="Open each new channel in its own player window. The app follows the first one; close the others in the player."
            checked={multipleWindows}
            onChange={onMultipleWindowsChange}
          />
        </div>
      </section>

      {/* Preferred version */}
      <section>
        <h3 className="mb-1 text-lg font-semibold text-text">Preferred version</h3>
        <p className="mb-4 text-xs text-text-faint">
          When a film comes in several versions (standard, 4K, dubbed), Play uses this one. You can
          pick another on the film&apos;s page.
        </p>
        <div className="space-y-4">
          <div>
            <label
              htmlFor={`${id}-version-quality`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Quality
            </label>
            <select
              id={`${id}-version-quality`}
              value={preferredQuality}
              onChange={(e) => onPreferredQualityChange(e.target.value as Quality)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              <option value="4k">4K when available</option>
              <option value="standard">Standard</option>
            </select>
          </div>
          <div>
            <label
              htmlFor={`${id}-version-language`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Audio language
            </label>
            <select
              id={`${id}-version-language`}
              value={preferredLanguage}
              onChange={(e) => onPreferredLanguageChange(e.target.value)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              <option value="original">Original</option>
              {LANGUAGES.map((lang) => (
                <option key={lang.name} value={lang.name}>
                  {lang.name} dub when available
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Audio & subtitles */}
      <section>
        <h3 className="mb-4 text-lg font-semibold text-text">Audio & subtitles</h3>
        <div className="space-y-4">
          <div>
            <label
              htmlFor={`${id}-audio`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Default audio language
            </label>
            <select
              id={`${id}-audio`}
              value={audioLang}
              onChange={(e) => onAudioLangChange(e.target.value as LanguageCode)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              {LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-faint">
              Preferred audio track language (if available in stream)
            </p>
          </div>

          <div>
            <label
              htmlFor={`${id}-subtitles`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Default subtitles language
            </label>
            <select
              id={`${id}-subtitles`}
              value={subtitleLang}
              onChange={(e) => onSubtitleLangChange(e.target.value as LanguageCode)}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              {LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-faint">
              Preferred subtitle language (if available in stream)
            </p>
          </div>

          {/* Start volume */}
          <div>
            <label
              htmlFor={`${id}-volume`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Start volume: {startVolume}%
            </label>
            <input
              id={`${id}-volume`}
              type="range"
              min={0}
              max={100}
              value={startVolume}
              onChange={(e) => onStartVolumeChange(Number(e.target.value))}
              className="w-full accent-accent"
            />
            <div className="mt-1 flex justify-between text-xs text-text-faint">
              <span>Muted</span>
              <span>100%</span>
            </div>
          </div>
        </div>
      </section>

      {/* Buffering */}
      <section>
        <h3 className="mb-4 text-lg font-semibold text-text">Buffering</h3>
        <div className="space-y-4">
          <div>
            <label
              htmlFor={`${id}-cache`}
              className="mb-2 block text-sm font-medium text-text-muted"
            >
              Cache duration
            </label>
            <select
              id={`${id}-cache`}
              value={cacheSecs}
              onChange={(e) => onCacheSecsChange(Number(e.target.value))}
              className="w-full rounded-lg border border-border-strong bg-surface px-4 py-2 text-text focus:border-transparent focus:ring-2 focus:ring-accent dark:[color-scheme:dark]"
            >
              {CACHE_SECONDS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-faint">
              How much stream data to buffer. Increase if you experience frequent buffering.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
