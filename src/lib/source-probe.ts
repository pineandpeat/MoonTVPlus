import { API_CONFIG, type ApiSite } from '@/lib/config';
import { parseJsonLosslessIntegers } from '@/lib/json';

export type SourceSample = {
  outcome: 'ok' | 'http' | 'network' | 'invalid' | 'timeout';
  elapsedMs: number;
  status?: number;
};

interface SearchItem {
  vod_id: string | number;
  vod_name: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_play_url?: string;
  vod_class?: string;
  vod_year?: string | number;
  vod_content?: string;
  vod_douban_id?: number;
  type_name?: string;
  vod_total?: number;
}

function isSearchItem(value: unknown): value is SearchItem {
  return (
    !!value &&
    typeof value === 'object' &&
    'vod_id' in value &&
    (typeof value.vod_id === 'string' || typeof value.vod_id === 'number') &&
    'vod_name' in value &&
    typeof value.vod_name === 'string'
  );
}

type ProbeResult =
  | {
      kind: 'success';
      sample: SourceSample;
      list: SearchItem[];
      pageCount: number;
    }
  | { kind: 'failure'; sample: SourceSample }
  | { kind: 'cancelled' };

// 普通搜索和管理员复测共用请求与判断逻辑。超时覆盖响应体，客户端取消不计故障。
export async function probeSource(
  site: ApiSite,
  query: string,
  page = 1,
  signal?: AbortSignal
): Promise<ProbeResult> {
  if (signal?.aborted) return { kind: 'cancelled' };
  const path =
    page === 1
      ? API_CONFIG.search.path + encodeURIComponent(query)
      : API_CONFIG.search.pagePath
          .replace('{query}', encodeURIComponent(query))
          .replace('{page}', String(page));
  const start = Date.now();
  const elapsed = () => Math.max(0, Date.now() - start);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 8000);
  signal?.addEventListener('abort', abort, { once: true });
  const invalid: () => ProbeResult = () => ({
    kind: 'failure',
    sample: { outcome: 'invalid', elapsedMs: elapsed() },
  });
  try {
    const response = await fetch(site.api + path, {
      headers: API_CONFIG.search.headers,
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) {
      controller.abort();
      return {
        kind: 'failure',
        sample: {
          outcome: 'http',
          status: response.status,
          elapsedMs: elapsed(),
        },
      };
    }
    const data = parseJsonLosslessIntegers(await response.text());
    if (!data || typeof data !== 'object') return invalid();
    // 部分 CMS 在总数为 0 时省略 list。没有明确成功标志的错误页不能当作空结果。
    const explicitlyEmpty =
      'total' in data &&
      (data.total === 0 || data.total === '0') &&
      'code' in data &&
      ['1', '200'].includes(String(data.code));
    const rows = 'list' in data ? data.list : explicitlyEmpty ? [] : undefined;
    if (!Array.isArray(rows)) return invalid();
    const list = rows.filter(isSearchItem);
    if (rows.length && !list.length) return invalid();
    const count = 'pagecount' in data ? Number(data.pagecount) : 1;
    return {
      kind: 'success',
      list,
      pageCount:
        list.length && Number.isSafeInteger(count) && count > 1 ? count : 1,
      sample: { outcome: 'ok', elapsedMs: elapsed() },
    };
  } catch (error) {
    if (signal?.aborted) return { kind: 'cancelled' };
    if (error instanceof SyntaxError) return invalid();
    return {
      kind: 'failure',
      sample: {
        outcome: controller.signal.aborted ? 'timeout' : 'network',
        elapsedMs: elapsed(),
      },
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
