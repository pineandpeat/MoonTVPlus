import React from 'react';
import { act, render } from '@testing-library/react';
import { SiteProvider } from '@/components/SiteProvider';
import SmartRecommendations from '@/components/SmartRecommendations';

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

const originalFetch = global.fetch;
beforeEach(() => {
  localStorage.clear();
  global.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ recommendations: [] }),
  }));
});
afterEach(() => {
  global.fetch = originalFetch;
});

const mount = async (tmdbEnabled, doubanId) => {
  await act(async () => {
    render(
      <SiteProvider siteName='Test' tmdbEnabled={tmdbEnabled}>
        <SmartRecommendations videoTitle='Sample' doubanId={doubanId} />
      </SiteProvider>
    );
  });
  return global.fetch.mock.calls.map(([url]) => url);
};

test('a title without a Douban ID does not trigger unconfigured TMDB', async () => {
  expect(await mount(false)).toEqual([]);
});

test('an empty Douban response does not fall back to unconfigured TMDB', async () => {
  expect(await mount(false, 123)).toEqual([
    '/api/douban-recommendations?id=123',
  ]);
});

test('mixed mode retains the fallback when TMDB is configured', async () => {
  expect(await mount(true, 123)).toEqual([
    '/api/douban-recommendations?id=123',
    '/api/tmdb-recommendations?title=Sample',
  ]);
});
