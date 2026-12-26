/** @jest-environment node */
/* eslint-env jest */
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

test('reports upstream failures, does not cache them as a ten-minute miss', async () => {
  const observe = jest.fn();
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 403 })
    .mockResolvedValueOnce({ ok: true, text: async () => '{"list":[]}' });
  await searchFromApi(site, '重试', { observe });
  await searchFromApi(site, '重试', { observe });
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(observe.mock.calls.map(([r]) => r.outcome)).toEqual(['http', 'ok']);
  expect(observe.mock.calls[0][0].status).toBe(403);
  expect(global.fetch.mock.calls[0][1].cache).toBe('no-store');
});

test('a cache hit or a page two failure does not produce another sample', async () => {
  const observe = jest.fn();
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(response(1, 'https://example.invalid/1.m3u8'))
    .mockResolvedValueOnce({ ok: false, status: 502 });
  const first = await searchFromApi(site, '只测首页', { observe, maxPages: 2 });
  await searchFromApi(site, '只测首页', { observe, maxPages: 1 });
  expect(first).toHaveLength(1);
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({ outcome: 'ok' })
  );
});

test('a new endpoint reusing the same source key cannot inherit old results', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(response(1, 'https://example.invalid/1.m3u8'))
    .mockResolvedValueOnce(response(2, 'https://example.invalid/2.m3u8'));
  await searchFromApi(site, '换源', { maxPages: 1 });
  const second = await searchFromApi(
    { ...site, api: site.api + '/v2' },
    '换源',
    { maxPages: 1 }
  );
  expect(second.map((item) => item.id)).toEqual(['2']);
});

test('a hanging response body times out and is classified once', async () => {
  jest.useFakeTimers('modern');
  const observe = jest.fn();
  global.fetch = jest.fn(async (_, { signal }) => ({
    ok: true,
    text: () =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () =>
          reject(new Error('body aborted'))
        )
      ),
  }));
  try {
    const search = searchFromApi(site, '超时', { observe });
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(8001);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    await expect(search).resolves.toEqual([]);
    expect(observe).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'timeout' })
    );
  } finally {
    jest.useRealTimers();
  }
});

test.each([
  ['正常空列表', '{"code":0,"list":[]}', 'ok'],
  ['错误页面', '<html>error</html>', 'invalid'],
  ['结构错误', '{"error":"upstream failed"}', 'invalid'],
  ['错误行', '{"list":[null,{"foo":"bar"}]}', 'invalid'],
])(
  '%s is classified independently of the result count',
  async (term, payload, outcome) => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      text: async () => payload,
    }));
    const observe = jest.fn();
    await expect(searchFromApi(site, term, { observe })).resolves.toEqual([]);
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ outcome }));
  }
);

test('an explicitly empty upstream response without a list is not an outage', async () => {
  global.fetch = jest.fn(async () => ({
    ok: true,
    text: async () =>
      JSON.stringify({ code: 1, total: 0, msg: '查询结果为空' }),
  }));
  const observe = jest.fn();
  await expect(searchFromApi(site, '确实无结果', { observe })).resolves.toEqual(
    []
  );
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({ outcome: 'ok' })
  );
});

test('a fresh empty recovery check supersedes an older cached match', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(response(1, 'https://example.invalid/1.m3u8'))
    .mockResolvedValue({ ok: true, text: async () => '{"list":[]}' });
  const initial = await searchFromApi(site, '过期测试', { maxPages: 1 });
  expect(initial).toHaveLength(1);
  await searchFromApi(site, '过期测试', { maxPages: 1, recheck: true });
  expect(await searchFromApi(site, '过期测试', { maxPages: 1 })).toEqual([]);
});

test('a cancelled search does not update shared health or leave its timeout pending', async () => {
  jest.useFakeTimers('modern');
  try {
    const stopped = new AbortController();
    const observe = jest.fn();
    global.fetch = jest.fn(
      (_, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')))
        )
    );
    const search = searchFromApi(site, '取消的搜索', {
      signal: stopped.signal,
      observe,
    });
    stopped.abort();
    await expect(search).resolves.toEqual([]);
    expect(observe).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test('bad optional fields and rows do not discard playable matches or break category filtering', async () => {
  global.fetch = jest.fn(async () => ({
    ok: true,
    text: async () =>
      JSON.stringify({
        list: [
          null,
          { foo: 'bar' },
          {
            vod_id: 1,
            vod_name: '片名',
            vod_pic: {},
            type_name: {},
            vod_year: 2026,
            vod_play_url: '一$https://example.invalid/1.m3u8',
          },
        ],
      }),
  }));
  const rows = await searchFromApi(site, '返回结构');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    title: '片名',
    year: '2026',
    type_name: '',
    poster: '',
  });
});
