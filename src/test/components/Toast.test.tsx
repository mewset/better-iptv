import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Toast } from '../../components/Toast';
import { usePlayerStore } from '../../stores/player-store';

describe('Toast', () => {
  beforeEach(() => {
    usePlayerStore.setState({ toast: null });
    // jsdom only calls the page focused once an element was
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders nothing without a toast', () => {
    const { container } = render(<Toast />);
    expect(container).toBeEmptyDOMElement();
  });

  it('announces the message politely and can be dismissed', () => {
    usePlayerStore.getState().showToast("Couldn't play SVT1.");
    render(<Toast />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent("Couldn't play SVT1.");
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(usePlayerStore.getState().toast).toBeNull();
  });

  it('dismisses itself after six seconds', () => {
    vi.useFakeTimers();
    try {
      usePlayerStore.getState().showToast('Temporary');
      render(<Toast />);
      act(() => {
        vi.advanceTimersByTime(6000);
      });
      expect(usePlayerStore.getState().toast).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs its action once and goes away, leaving what the action says', () => {
    const run = vi.fn(() => usePlayerStore.getState().showToast('Restored'));
    usePlayerStore.getState().showToast('Removed Dune from Watch later', { label: 'Undo', run });
    render(<Toast />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Restored');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  describe('the six seconds', () => {
    const shown = () => screen.queryByRole('status') !== null;
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    const show = (message = 'Removed') =>
      act(() =>
        usePlayerStore.getState().showToast(message, { label: 'Undo', run: () => undefined })
      );

    beforeEach(() => {
      vi.useFakeTimers();
      render(<Toast />);
    });

    it('do not run while the window lacks focus, and carry on where they were', () => {
      show();
      wait(4000);
      fireEvent.blur(window);
      wait(60_000);
      expect(shown()).toBe(true);
      fireEvent.focus(window);
      wait(1999);
      expect(shown()).toBe(true);
      wait(1);
      expect(shown()).toBe(false);
    });

    it('do not start in a window that already lacks focus', () => {
      vi.mocked(document.hasFocus).mockReturnValue(false);
      show();
      wait(60_000);
      expect(shown()).toBe(true);
      fireEvent.focus(window);
      wait(6000);
      expect(shown()).toBe(false);
    });

    it('do not run while the pointer is on the toast', () => {
      show();
      fireEvent.mouseEnter(screen.getByRole('status'));
      wait(60_000);
      expect(shown()).toBe(true);
      fireEvent.mouseLeave(screen.getByRole('status'));
      wait(6000);
      expect(shown()).toBe(false);
    });

    it('do not run while the focus is in the toast', () => {
      show();
      act(() => screen.getByRole('button', { name: 'Undo' }).focus());
      wait(60_000);
      expect(shown()).toBe(true);
      act(() => screen.getByRole('button', { name: 'Undo' }).blur());
      wait(6000);
      expect(shown()).toBe(false);
    });

    it('start over for the next message', () => {
      show();
      wait(4000);
      show('Another');
      wait(5999);
      expect(shown()).toBe(true);
      wait(1);
      expect(shown()).toBe(false);
    });

    it('run for the next message when the focused button went with the last one', () => {
      show();
      act(() => screen.getByRole('button', { name: 'Undo' }).focus());
      act(() => usePlayerStore.getState().showToast('No action here'));
      wait(6000);
      expect(shown()).toBe(false);
    });
  });
});
