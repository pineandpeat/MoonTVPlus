import type { SearchResult, SourceVideoInfo } from '@/lib/types';

const HINT_KEY = 'moontv:playback-hints:v1';
const HINT_TTL = 10 * 60000;
const SESSION_RESULTS_TTL = 5 * 60000;
const PRIORITY = { smooth: 0, unknown: 1, slow: 2, failed: 3 };
type Tier = keyof typeof PRIORITY;

export function isFreshSearch(updatedAt: number) {
  const age = Date.now() - updatedAt;
  return Number.isFinite(updatedAt) && age >= 0 && age < SESSION_RESULTS_TTL;
}

// Compare the measured download rate with this stream's own bitrate,
// leaving headroom for fluctuations. A low-bitrate video can still play well.
export function playbackTier(info: SourceVideoInfo): Tier {
  if (info.unsupported) return 'unknown';
  if (info.hasError) return 'failed';
  if (info.bufferRatio != null && Number.isFinite(info.bufferRatio)) {
    if (info.bufferRatio < 1.25 || (info.slowestRatio ?? Infinity) < 0.8)
      return 'slow';
    // 只下载了数据，还没有可解码的画面，不能提前结束其他候选的测速。
    return info.startupMs != null ? 'smooth' : 'unknown';
  }
  const speed = /^([\d.]+)\s*(KB|MB)\/s$/.exec(info.loadSpeed);
  if (!speed || !(Number(speed[1]) > 0)) return 'unknown';
  const kbps = Number(speed[1]) * (speed[2] === 'MB' ? 1024 : 1) * 8 * 1.024;
  const bitrate = /^([\d.]+)\s*(K|M)bps$/.exec(info.bitrate);
  const needed = bitrate
    ? Number(bitrate[1]) * (bitrate[2] === 'M' ? 1000 : 1)
    : 0;
  if (needed > 0) return kbps >= needed * 1.25 ? 'smooth' : 'slow';
  return kbps >= 4000 ? 'smooth' : 'unknown';
}

// 快速模式下先选能持续播放的源，带宽足够后降低极高峰值网速对评分的影响。
export function scoreQuickPlayback(info: SourceVideoInfo, base: number) {
  if (info.bufferRatio == null) return base;
  const startup = Math.max(0, 1 - (info.startupMs ?? 6000) / 6000);
  const margin = Math.min(1, (info.slowestRatio ?? info.bufferRatio) / 2);
  return base * 0.45 + startup * 40 + margin * 15;
}

type Hint = { source: string; at: number; priority: number };
function readHints(): Map<string, Hint> {
  const hints = new Map<string, Hint>();
  try {
    const rows: unknown = JSON.parse(sessionStorage.getItem(HINT_KEY) || '[]');
    if (Array.isArray(rows)) {
      const now = Date.now();
      rows.forEach((row) => {
        if (
          typeof row?.source === 'string' &&
          Number.isFinite(row.at) &&
          row.at <= now &&
          now - row.at < HINT_TTL &&
          [0, 2, 3].includes(row.priority)
        ) {
          hints.set(row.source, row);
        }
      });
    }
  } catch {
    /* Storage can be unavailable in private browsing. */
  }
  return hints;
}

export function rememberProbes(
  probes: { source: SearchResult; testResult: SourceVideoInfo }[]
) {
  const hints = readHints();
  const at = Date.now();
  for (const { source, testResult } of probes) {
    const priority = PRIORITY[playbackTier(testResult)];
    if (priority === PRIORITY.unknown) continue;
    hints.set(source.source, { source: source.source, at, priority });
  }
  try {
    sessionStorage.setItem(
      HINT_KEY,
      JSON.stringify(
        Array.from(hints.values())
          .sort((a, b) => b.at - a.at)
          .slice(0, 100)
      )
    );
  } catch {
    /* Playback must work without browser storage. */
  }
}

export function rankByRecentPlayback(sources: SearchResult[]) {
  const hints = readHints();
  const priority = (s: SearchResult) =>
    hints.get(s.source)?.priority ?? PRIORITY.unknown;
  return sources
    .slice()
    .sort(
      (a, b) => (b.weight ?? 0) - (a.weight ?? 0) || priority(a) - priority(b)
    );
}

// Limit simultaneous media transfers. Once a usable sample arrives, let
// close contenders finish, then cancel all remaining work (including HEAD).
export function runQuickProbes<T, R>(
  candidates: T[],
  probe: (item: T, signal: AbortSignal) => Promise<R>,
  sufficient: (value: R) => boolean,
  signal?: AbortSignal
): Promise<R[]> {
  if (!candidates.length || signal?.aborted) return Promise.resolve([]);
  return new Promise<R[]>((resolve) => {
    const stop = new AbortController();
    const results = new Map<number, R>();
    let next = 0;
    let active = 0;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(finish, 8000);

    function finish() {
      if (stop.signal.aborted) return;
      signal?.removeEventListener('abort', finish);
      clearTimeout(deadline);
      clearTimeout(grace);
      stop.abort();
      resolve(
        Array.from(results.entries())
          .sort(([a], [b]) => a - b)
          .map(([, v]) => v)
      );
    }

    async function worker() {
      active++;
      try {
        while (
          !stop.signal.aborted &&
          grace === undefined &&
          next < candidates.length
        ) {
          const index = next++;
          try {
            const result = await probe(candidates[index], stop.signal);
            if (stop.signal.aborted) return;
            results.set(index, result);
            if (grace === undefined && sufficient(result))
              grace = setTimeout(finish, 400);
          } catch {
            /* A single rejected probe must not block other candidates. */
          }
        }
      } finally {
        active--;
        if (!active) finish();
      }
    }
    signal?.addEventListener('abort', finish, { once: true });
    for (let i = 0; i < Math.min(3, candidates.length); i++) void worker();
  });
}
