/** @jest-environment node */
/* eslint-env jest */
import './web-globals';
import { NextRequest } from 'next/server';
import { GET as search } from '@/app/api/search/route';
import { GET as stream } from '@/app/api/search/ws/route';
import { GET as check } from '@/app/api/admin/source/validate/route';
import { GET as report } from '@/app/api/admin/source/health/route';
import { getAuthInfoFromCookie } from '@/lib/auth';
import { db } from '@/lib/db';
import { getConfig, getAvailableApiSites } from '@/lib/config';

jest.mock('@/lib/auth', () => ({ getAuthInfoFromCookie: jest.fn() }));
jest.mock('@/lib/db', () => ({ db: { getUserInfoV2: jest.fn() } }));
jest.mock('@/lib/permissions', () => ({
  hasFeaturePermission: async () => false,
}));
jest.mock('@/lib/emby-token', () => ({ getProxyToken: async () => null }));
jest.mock('@/lib/emby-manager', () => ({
  embyManager: { getAllClients: async () => new Map() },
}));
jest.mock('@/lib/source-script', () => ({
  listEnabledSourceScripts: async () => [],
}));
jest.mock('@/lib/tvbox-bridge.server', () => ({
  resolveTVBoxBridgeSites: async () => [],
}));
jest.mock('@/lib/config', () => ({
  API_CONFIG: {
    search: { path: '?q=', pagePath: '?q={query}&pg={page}', headers: {} },
  },
  getConfig: jest.fn(),
  getAvailableApiSites: jest.fn(),
}));
jest.mock('@/lib/yellow', () => ({ yellowWords: ['filtered'] }));
jest.mock('@/lib/utils', () => ({ cleanHtmlTags: (v) => v }));
const user = process.env.USERNAME,
  originalFetch = global.fetch,
  storage = process.env.NEXT_PUBLIC_STORAGE_TYPE;
const now = Date.UTC(2026, 11, 1);
const a = { key: 'failing', name: 'A', api: 'https://a.invalid/secret' };
const b = { key: 'up', name: 'B', api: 'https://b.invalid/secret' };
const excluded = {
  key: 'hidden',
  name: 'X',
  api: 'https://x.invalid/secret',
  disabled: true,
};
const ok = {
  ok: true,
  text: async () =>
    JSON.stringify({
      list: [
        {
          vod_id: 1,
          vod_name: '公开',
          vod_play_url: '一$https://b.invalid/1.m3u8',
        },
        {
          vod_id: 2,
          vod_name: '不显示',
          type_name: 'filtered',
          vod_play_url: '二$https://b.invalid/2.m3u8',
        },
      ],
    }),
};
beforeEach(() => {
  process.env.USERNAME = 'owner';
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localstorage';
  getAuthInfoFromCookie.mockReturnValue({ username: 'owner' });
  getConfig.mockResolvedValue({
    SourceConfig: [a, b, excluded],
    SiteConfig: { SearchDownstreamMaxPage: 5 },
  });
  getAvailableApiSites.mockResolvedValue([a, b]);
  db.getUserInfoV2.mockResolvedValue({ role: 'user' });
  global.fetch = jest.fn(async (url) =>
    url.startsWith(a.api) ? { ok: false, status: 503 } : ok
  );
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
  if (user === undefined) delete process.env.USERNAME;
  else process.env.USERNAME = user;
  if (storage === undefined) delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
  else process.env.NEXT_PUBLIC_STORAGE_TYPE = storage;
});
const req = (q = '公开') =>
  new NextRequest('https://example.invalid/api/search?q=' + q);
async function events(route, query) {
  const r = await route(req(query));
  expect(r.status).toBe(200);
  const chunks = (await r.text())
    .trim()
    .split('\n\n')
    .map((line) => JSON.parse(line.slice(5)));
  expect(chunks.filter((e) => e.type === 'complete')).toHaveLength(1);
  expect(chunks.at(-1)).toMatchObject({
    type: 'complete',
    completedSources: chunks[0].totalSources,
  });
  return chunks;
}
test('admin report and fresh probes reject anonymous, non-admin and banned users before any network request', async () => {
  for (const route of [report, check]) {
    getAuthInfoFromCookie.mockReturnValue(null);
    expect((await route(req())).status).toBe(401);
    getAuthInfoFromCookie.mockReturnValue({ username: 'anon' });
    db.getUserInfoV2.mockResolvedValue({ role: 'user' });
    expect((await route(req())).status).toBe(403);
    db.getUserInfoV2.mockResolvedValue({ role: 'admin', banned: true });
    expect((await route(req())).status).toBe(403);
  }
  expect(global.fetch).not.toHaveBeenCalled();
});
test('SSE and JSON skip the same failing CMS, keep filters, and recover after manual validation', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  for (let i = 0; i < 3; i++) {
    clock.mockReturnValue(now + i * 31000);
    const rows = await events(stream, '公开' + i);
    expect(rows[0].totalSources).toBe(2);
    expect(rows.find((e) => e.source === a.key)).toMatchObject({
      type: 'source_error',
    });
    expect(
      rows.find((e) => e.source === b.key).results.map((v) => v.id)
    ).toEqual(['1']);
  }
  clock.mockReturnValue(now + 95000);
  const res = await report(req());
  expect(res.headers.get('cache-control')).toContain('no-store');
  const admin = await res.json();
  expect(JSON.stringify(admin)).not.toContain('secret');
  expect(admin.cooling).toBe(1);
  expect(admin.total).toBe(2);
  global.fetch.mockClear();
  const chunks = await events(stream, '再搜');
  expect(chunks[0]).toMatchObject({ totalSources: 1, coolingSources: 1 });
  expect(chunks).toHaveLength(3);
  const json = await search(req('另一个词'));
  expect(json.headers.get('cache-control')).toContain('no-store');
  expect((await json.json()).results.map((v) => v.id)).toEqual(['1']);
  expect(global.fetch.mock.calls.every(([url]) => url.startsWith(b.api))).toBe(
    true
  );
  global.fetch.mockResolvedValue({ ok: true, text: async () => '{"list":[]}' });
  const fresh = await events(check, '无匹配');
  expect(fresh.find((e) => e.source === a.key)).toMatchObject({
    status: 'no_results',
  });
  expect((await (await report(req())).json()).cooling).toBe(0);
  const restored = await events(stream, '恢复');
  expect(restored[0].totalSources).toBe(2);
});
test('private-only, no authorized sources and empty admin all finish exactly once without network', async () => {
  expect((await events(stream, '私有&privateOnly=1'))[0].totalSources).toBe(0);
  getAvailableApiSites.mockResolvedValue([]);
  expect((await events(stream, '受限'))[0].totalSources).toBe(0);
  getConfig.mockResolvedValue({ SourceConfig: [], SiteConfig: {} });
  expect((await events(check, '空'))[0].totalSources).toBe(0);
  expect(global.fetch).not.toHaveBeenCalled();
});

test('special searches and JSON results stay inside the authorized subset', async () => {
  const site = {
    ...b,
    key: 'authorized-special',
    api: 'https://special.invalid/only',
  };
  getAvailableApiSites.mockResolvedValue([site]);
  const eventsOnly = await events(stream, '特别&special=1');
  expect(eventsOnly[0].totalSources).toBe(1);
  expect(eventsOnly[1].source).toBe(site.key);
  const res = await search(req('另一个特别&special=1'));
  expect((await res.json()).results.map((r) => r.source)).toEqual([site.key]);
  expect(getAvailableApiSites).toHaveBeenLastCalledWith('owner', true);
  expect(global.fetch.mock.calls.every(([u]) => u.startsWith(site.api))).toBe(
    true
  );
});

test('manual validation bypasses the pause but never polls manually disabled sources', async () => {
  getAuthInfoFromCookie.mockReturnValue({ username: 'manager' });
  db.getUserInfoV2.mockResolvedValue({ role: 'admin', banned: false });
  const items = await events(check, '管理员复测');
  expect(items[0].totalSources).toBe(2);
  expect(items.map((e) => e.source)).not.toContain(excluded.key);
  expect(
    global.fetch.mock.calls.some(([u]) => u.startsWith(excluded.api))
  ).toBe(false);
  const issue = items.find((e) => e.source === a.key);
  expect(issue).toMatchObject({
    status: 'invalid',
    reason: 'http',
    httpStatus: 503,
  });
  expect(JSON.stringify(items)).not.toContain('secret');
});
