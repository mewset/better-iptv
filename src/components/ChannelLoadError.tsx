import { TriangleAlert } from 'lucide-react';

interface ChannelLoadErrorProps {
  onRetry: () => void;
  message?: string;
}

/** Shown in place of a channel list, or another list, that failed to load. Only render it in the 'error' state. */
export function ChannelLoadError({
  onRetry,
  message = "Couldn't load your channels.",
}: ChannelLoadErrorProps) {
  return (
    <div
      data-testid="channel-load-error"
      role="alert"
      className="flex flex-col items-center gap-4 py-16 text-center text-text-muted"
    >
      <TriangleAlert className="h-6 w-6" aria-hidden="true" />
      <p>{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="h-10 rounded-xl bg-accent px-4 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
      >
        Try again
      </button>
    </div>
  );
}
