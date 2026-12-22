import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import RefreshModal from '../../components/modals/RefreshModal';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('../../lib/tauri', () => ({
  refreshPlaylist: vi.fn(),
}));

import { listen } from '@tauri-apps/api/event';
import { refreshPlaylist } from '../../lib/tauri';

const props = { onClose: vi.fn(), playlistId: 1, playlistName: 'Home' };

describe('RefreshModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(refreshPlaylist).mockResolvedValue({
      added: 1,
      updated: 0,
      removed: 0,
      total: 1,
    } as never);
  });

  it('starts one refresh under StrictMode', async () => {
    render(
      <StrictMode>
        <RefreshModal {...props} isOpen={true} />
      </StrictMode>
    );
    await screen.findByText('Home is up to date');
    expect(refreshPlaylist).toHaveBeenCalledTimes(1);
  });

  it('names the outcome in its heading, and says it once', async () => {
    render(<RefreshModal {...props} isOpen={true} />);
    expect(await screen.findByRole('dialog', { name: 'Home is up to date' })).toBeInTheDocument();
    expect(screen.getAllByText(/up to date/)).toHaveLength(1);
  });

  it('counts what is new, what was removed and the total, not the rows that stayed', async () => {
    // "Updated" was every channel still in the playlist, changed or not
    vi.mocked(refreshPlaylist).mockResolvedValue({
      added: 49,
      updated: 26588,
      removed: 4,
      total: 26637,
    });
    render(<RefreshModal {...props} isOpen={true} />);
    expect(await screen.findByText('49')).toBeInTheDocument();
    expect(screen.getByText('4 removed. 26,637 in total.')).toBeInTheDocument();
    expect(screen.queryByText(/26,?588/)).not.toBeInTheDocument();
  });

  it('says so when nothing is new, and leaves out a removal of none', async () => {
    vi.mocked(refreshPlaylist).mockResolvedValue({
      added: 0,
      updated: 12,
      removed: 0,
      total: 12,
    });
    render(<RefreshModal {...props} isOpen={true} />);
    expect(await screen.findByText('Nothing new')).toBeInTheDocument();
    expect(screen.getByText('12 in total.')).toBeInTheDocument();
  });

  it('lists each section as it is in, and names the one being fetched', async () => {
    let send: (p: object) => void = () => {};
    vi.mocked(listen).mockImplementation(async (_name, handler) => {
      send = (payload) => act(() => handler({ payload } as never));
      return () => {};
    });
    vi.mocked(refreshPlaylist).mockReturnValue(new Promise(() => {}) as never);
    render(<RefreshModal {...props} isOpen={true} />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Downloading']);

    send({ live_count: 8412, vod_count: 0, series_count: 0 });
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Live TV8,412',
      'Movies',
    ]);

    // No movies at this provider: nothing to list for them
    send({ live_count: 8412, vod_count: 0, series_count: 0 });
    send({ live_count: 8412, vod_count: 0, series_count: 30 });
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Live TV8,412',
      'Series30',
      'Saving',
    ]);
  });

  it('says "Refresh failed" in the heading when the refresh failed', async () => {
    // It kept saying "Refreshing" over the error
    vi.mocked(refreshPlaylist).mockRejectedValue({ code: 'Http', details: 'no answer' } as never);
    render(<RefreshModal {...props} isOpen={true} />);
    expect(await screen.findByRole('dialog', { name: 'Refresh failed' })).toBeInTheDocument();
    expect(screen.getByText(/no answer/)).toBeInTheDocument();
    expect(screen.queryByText('Refreshing Home')).not.toBeInTheDocument();
  });

  it('reopening refreshes again', async () => {
    const { rerender } = render(<RefreshModal {...props} isOpen={true} />);
    await screen.findByText('Home is up to date');
    expect(refreshPlaylist).toHaveBeenCalledTimes(1);

    rerender(<RefreshModal {...props} isOpen={false} />);
    rerender(<RefreshModal {...props} isOpen={true} />);

    await waitFor(() => expect(refreshPlaylist).toHaveBeenCalledTimes(2));
  });

  it('does not show the previous result while a reopened dialog refreshes again', async () => {
    const { rerender } = render(<RefreshModal {...props} isOpen={true} />);
    await screen.findByText('Home is up to date');

    // The second refresh stays pending, so only a stale result could be on screen
    vi.mocked(refreshPlaylist).mockReturnValueOnce(new Promise(() => {}) as never);

    rerender(<RefreshModal {...props} isOpen={false} />);
    rerender(<RefreshModal {...props} isOpen={true} />);

    await waitFor(() => expect(refreshPlaylist).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Refreshing Home')).toBeInTheDocument();
    expect(screen.queryByText('Home is up to date')).not.toBeInTheDocument();
    expect(screen.queryByText('new')).not.toBeInTheDocument();
  });

  it("shows the backend's sentence when the refresh is refused, not raw JSON", async () => {
    vi.mocked(refreshPlaylist).mockRejectedValue({
      code: 'Http',
      details: 'The provider did not answer. Check the address.',
    });
    render(<RefreshModal {...props} isOpen={true} />);
    expect(
      await screen.findByText('The provider did not answer. Check the address.')
    ).toBeInTheDocument();
  });
});
