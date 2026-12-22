/** The controls every dialog shares, so they look the same in all of them. */
const button =
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50';

/** The dialog's main action. */
export const primaryButton = `${button} h-10 bg-accent px-4 text-on-accent hover:bg-accent-hover`;
/** Cancel, OK and other actions beside the main one. */
export const neutralButton = `${button} h-10 bg-text/10 px-4 text-text hover:bg-text/15`;
/** Only for an action that deletes or discards something. */
export const dangerButton = `${button} h-10 bg-danger px-4 text-on-danger hover:bg-danger/90`;
/** An action without a ground of its own, at the far end of the footer. */
export const quietButton = `${button} h-10 px-3 text-text-muted hover:bg-text/10 hover:text-text`;
/** The action on a list row. */
export const rowActionButton = `${button} h-9 bg-text/10 px-3 text-text hover:bg-text/15`;

export const textField =
  'h-11 w-full rounded-xl border border-border-strong bg-bg px-4 text-text placeholder:text-text-faint focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent';
