import React from 'react';
import { act, render, screen } from '@testing-library/react';
import Home from '@/app/page';
import { getDoubanCategories } from '@/lib/douban.client';
import { GetBangumiCalendarData } from '@/lib/bangumi.client';
import { SiteProvider } from '@/components/SiteProvider';

jest.mock('@/lib/douban.client', () => ({ getDoubanCategories: jest.fn() }));
jest.mock('@/lib/bangumi.client', () => ({
  GetBangumiCalendarData: jest.fn(),
}));
jest.mock('@/lib/tmdb.client', () => ({ getTMDBImageUrl: (src) => src }));
jest.mock('@/lib/utils', () => ({ processImageUrl: (src) => src }));
jest.mock(
  '@/components/PageLayout',
  () =>
    ({ children }) =>
      children
);
jest.mock(
  '@/components/ScrollableRow',
  () =>
    ({ children }) =>
      children
);
jest.mock(
  '@/components/VideoCard',
  () =>
    ({ title }) =>
      title
);
jest.mock('@/components/BannerCarousel', () => () => null);
jest.mock('@/components/ContinueWatching', () => () => null);
jest.mock('@/components/FireworksCanvas', () => () => null);
jest.mock('@/components/HttpWarningDialog', () => () => null);
jest.mock('@/components/AIChatPanel', () => () => null);
jest.mock('@/components/Toast', () => () => null);

const originalFetch = global.fetch;
const mount = async (enabled = false) => {
  await act(async () => {
    render(
      <SiteProvider siteName='Test' tmdbEnabled={enabled}>
        <Home />
      </SiteProvider>
    );
  });
};
beforeEach(() => {
  localStorage.clear();
  getDoubanCategories
    .mockReset()
    .mockImplementation(async ({ kind, type }) => ({
      code: 200,
      list: [{ id: '1', title: kind + '-' + type }],
    }));
  GetBangumiCalendarData.mockReset().mockResolvedValue([]);
  global.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ code: 200, data: [] }),
  }));
});
afterEach(() => {
  global.fetch = originalFetch;
});

test('movie row renders without waiting for the short-drama service', async () => {
  global.fetch.mockImplementation((url) =>
    url.includes('duanju')
      ? new Promise(() => {})
      : Promise.resolve({ ok: false })
  );
  await mount();
  expect(screen.queryByText('movie-全部')).toBeInTheDocument();
});

test('movie row renders without waiting for the calendar service', async () => {
  GetBangumiCalendarData.mockImplementation(() => new Promise(() => {}));
  await mount();
  expect(screen.queryByText('movie-全部')).toBeInTheDocument();
});

test('do not call upcoming when TMDB is not configured', async () => {
  await mount();
  expect(global.fetch.mock.calls.map(([url]) => url)).not.toContain(
    '/api/tmdb/upcoming'
  );
});

test('configured TMDB still loads the upcoming row', async () => {
  await mount(true);
  expect(global.fetch.mock.calls.map(([url]) => url)).toContain(
    '/api/tmdb/upcoming'
  );
});

test('one uncached row does not invalidate a fresh movie row', async () => {
  localStorage.setItem(
    'homepage_movies',
    JSON.stringify({
      timestamp: Date.now(),
      data: [{ id: '2', title: '缓存电影' }],
    })
  );
  await mount();
  expect(
    getDoubanCategories.mock.calls.some(([params]) => params.kind === 'movie')
  ).toBe(false);
  expect(screen.getByText('缓存电影')).toBeInTheDocument();
});

test('disabled sections do not contact their data service', async () => {
  localStorage.setItem(
    'homeModules',
    JSON.stringify([
      { id: 'hotMovies', name: '热门电影', enabled: true, order: 0 },
      { id: 'hotDuanju', name: '热播短剧', enabled: false, order: 1 },
    ])
  );
  await mount(true);
  expect(global.fetch).not.toHaveBeenCalled();
  expect(GetBangumiCalendarData).not.toHaveBeenCalled();
  expect(getDoubanCategories).toHaveBeenCalledTimes(1);
  expect(screen.getByText('movie-全部')).toBeInTheDocument();
});

test('a working row stays visible after an optional service fails', async () => {
  global.fetch.mockResolvedValue({ ok: false });
  await mount(true);
  expect(screen.getByText('movie-全部')).toBeInTheDocument();
  expect(screen.getByText('tv-tv')).toBeInTheDocument();
});
