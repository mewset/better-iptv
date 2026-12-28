import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SearchTypeTabs, type SearchType } from '../../components/SearchTypeTabs';

const tabs = () => screen.getAllByRole('button').map((b) => b.textContent);
const none: Record<SearchType, number> = { vod: 0, series: 0, live: 0 };

describe('SearchTypeTabs', () => {
  it('leaves out the types without a result', () => {
    render(<SearchTypeTabs counts={{ ...none, vod: 2 }} active="vod" onSelect={() => {}} />);
    expect(tabs()).toEqual(['Movies2']);
  });

  it('draws a type only TMDB has after the library’s, without a number', () => {
    const onSelect = vi.fn();
    render(
      <SearchTypeTabs
        counts={{ ...none, live: 3 }}
        alsoShow={new Set<SearchType>(['vod', 'live'])}
        active="live"
        onSelect={onSelect}
      />
    );
    expect(tabs()).toEqual(['Live TV3', 'Movies']);
    fireEvent.click(screen.getByRole('button', { name: 'Movies' }));
    expect(onSelect).toHaveBeenCalledWith('vod');
  });

  it('links to the titles further down', () => {
    const onShowMore = vi.fn();
    render(
      <SearchTypeTabs
        counts={{ ...none, vod: 1 }}
        active="vod"
        onSelect={() => {}}
        more={7}
        onShowMore={onShowMore}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '7 more not in library' }));
    expect(onShowMore).toHaveBeenCalledOnce();
  });
});
