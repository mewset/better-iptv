import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { usePlayerStore } from '../stores/player-store';

const AUTO_DISMISS_MS = 6000;

/** Whether the app's window has the focus. A film plays in mpv's window, over this one. */
function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
  return focused;
}

/**
 * The one transient notice the app shows, such as a stream the provider
 * refused, with at most one action. Glass, and placed above the now-playing
 * dock when that is visible.
 */
export function Toast({ aboveDock = false }: { aboveDock?: boolean }) {
  const toast = usePlayerStore((s) => s.toast);
  return toast && <Notice toast={toast} aboveDock={aboveDock} />;
}

function Notice({
  toast,
  aboveDock,
}: {
  toast: NonNullable<ReturnType<typeof usePlayerStore.getState>['toast']>;
  aboveDock: boolean;
}) {
  const dismissToast = usePlayerStore((s) => s.dismissToast);
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const windowFocused = useWindowFocused();

  // The time runs only while the notice can be read and nobody is about to
  // use it, and carries on where it was.
  const running = windowFocused && !hovered && !focusInside;
  const remainingMs = useRef(AUTO_DISMISS_MS);
  useEffect(() => {
    remainingMs.current = AUTO_DISMISS_MS;
    // A focused action that went with the last message sends no blur
    setFocusInside(ref.current?.contains(document.activeElement) ?? false);
  }, [toast]);
  useEffect(() => {
    if (!running) return;
    const startedAt = Date.now();
    const timer = setTimeout(dismissToast, remainingMs.current);
    return () => {
      clearTimeout(timer);
      remainingMs.current -= Date.now() - startedAt;
    };
  }, [toast, running, dismissToast]);

  const { action } = toast;
  return (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocusInside(true)}
      onBlur={() => setFocusInside(false)}
      className={`absolute left-1/2 z-20 flex w-[min(560px,calc(100%-80px))] -translate-x-1/2 items-center gap-3 rounded-2xl border border-border-strong bg-surface/90 py-3 pl-4 pr-2 shadow-[0_20px_50px_rgba(0,0,0,.5)] backdrop-blur-2xl no-backdrop:bg-surface ${
        aboveDock ? 'bottom-[128px]' : 'bottom-6'
      }`}
    >
      <p className="min-w-0 flex-1 text-sm text-text">{toast.message}</p>
      {action && (
        <button
          type="button"
          onClick={() => {
            dismissToast();
            action.run();
          }}
          className="h-8 shrink-0 rounded-lg px-3 text-sm font-semibold text-accent-text hover:bg-text/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={dismissToast}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-text/10 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
