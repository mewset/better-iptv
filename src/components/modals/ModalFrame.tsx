import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import type { useModalDialog } from '../../hooks/useModalDialog';
import { cn } from '../../lib/utils';

interface ModalFrameProps {
  /** What `useModalDialog` returned for this dialog. */
  dialog: ReturnType<typeof useModalDialog>;
  title: string;
  /** Shown before the title. */
  icon?: ReactNode;
  /** One line under the title. */
  subtitle?: ReactNode;
  /** Left out while the dialog cannot be closed; the X is then hidden. */
  onClose?: () => void;
  /** The panel's size, when it is not the small one. */
  className?: string;
  children: ReactNode;
}

/** The backdrop, panel and heading every dialog in the app is drawn with. */
export default function ModalFrame({
  dialog,
  title,
  icon,
  subtitle,
  onClose,
  className,
  children,
}: ModalFrameProps) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-bg/70 p-4 backdrop-blur-sm">
      <div
        {...dialog.dialogProps}
        className={cn(
          'flex max-h-full w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-border-strong bg-surface p-6 shadow-xl outline-none dark:shadow-[0_20px_50px_rgba(0,0,0,.5)]',
          className
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-start gap-2.5">
              {icon}
              <h2
                id={dialog.titleId}
                className="min-w-0 break-words text-xl font-semibold leading-7 text-text"
              >
                {title}
              </h2>
            </div>
            {subtitle && <p className="mt-0.5 text-sm text-text-muted">{subtitle}</p>}
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1.5 -mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-text/10 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}
