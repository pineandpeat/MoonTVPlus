/** @jest-environment node */
import {
  searchFromApi,
  getDetailFromApi,
  getDetailFromApiV2,
} from '@/lib/downstream';
import { getCachedSearchPage } from '@/lib/search-cache';

jest.mock('@/lib/config', () => ({
  API_CONFIG: {
    search: { path: '?q=', pagePath: '?q={query}&pg={page}', headers: {} },
    detail: { path: '?id=', headers: {} },
  },
  getConfig: async () => ({ SiteConfig: { SearchDownstreamMaxPage: 2 } }),
}));
jest.mock('@/lib/utils', () => ({ cleanHtmlTags: (text) => text || '' }));

const site = {
  key: 'test-source',
  name: 'Test',
  api: 'https://example.invalid/films',
};
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});
const response = (id, url) => ({
  ok: true,
  text: async () =>
    JSON.stringify({
      pagecount: 2,
      list: [{ vod_id: id, vod_name: '示例', vod_play_url: '第一集$' + url }],
    }),
});

test('repeated searches leave each cached page unchanged', async () => {
  global.fetch = jest.fn(async (url) => {
    const pg = new URL(url).searchParams.get('pg') || '1';
    return response(pg, 'https://example.invalid/' + pg + '.m3u8');
  });
  const snapshots = [];
  for (let i = 0; i < 3; i++) {
    const results = await searchFromApi(site, '同一关键词');
    snapshots.push(results.map((v) => v.id));
  }
  expect(snapshots).toEqual([
    ['1', '2'],
    ['1', '2'],
    ['1', '2'],
  ]);
  expect(getCachedSearchPage(site.key, '同一关键词', 1).data).toHaveLength(1);
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

test('search and detail retain playlists with query parameters', async () => {
  const url = 'https://example.invalid/v/index.m3u8?expires=120&test=a%2Fb';
  global.fetch = jest.fn(async () => ({
    ...response(4, url),
    text: async () => {
      const obj = JSON.parse(await response(4, url).text());
      return JSON.stringify({ ...obj, pagecount: 1 });
    },
  }));
  const results = await searchFromApi(site, '含参数的示例');
  const detail = await getDetailFromApi(site, '4');
  const detailV2 = await getDetailFromApiV2(site, '4');
  expect([results[0]?.episodes, detail.episodes, detailV2.episodes]).toEqual([
    [url],
    [url],
    [url],
  ]);
});

test('playlist detection checks the extension of the path, not the query string', async () => {
  const playlist = 'https://example.invalid/v/stream.M3U8?lang=en';
  const other = 'https://example.invalid/info?name=trail.m3u8';
  global.fetch = jest.fn(async () =>
    response(5, playlist + '#另一集$' + other)
  );
  const detail = await getDetailFromApiV2(site, '5');
  expect(detail.episodes).toEqual([playlist]);
  expect(detail.episodes_titles).toEqual(['第一集']);
});
