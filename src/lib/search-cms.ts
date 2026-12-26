import type { ApiSite } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import type { createSourceHealth } from '@/lib/source-health';
import type { SearchResult } from '@/lib/types';

// Shared by the JSON and streaming search routes. Never infer a failure from
// zero matching titles, a cached page, or a missing later page.
export async function searchCms(
  site: ApiSite,
  query: string,
  maxPages: number,
  health: Awaited<ReturnType<typeof createSourceHealth>>,
  signal: AbortSignal
): Promise<{ results: SearchResult[]; failed: boolean }> {
  let failed = false;
  try {
    const results = await searchFromApi(site, query, {
      signal,
      maxPages,
      recheck: !!health.stateFor(site)?.failures,
      observe(sample) {
        failed = sample.outcome !== 'ok';
        health.observe(site, sample);
      },
    });
    return { results, failed };
  } catch {
    // An unexpected local parsing/formatting error is not evidence of an outage.
    return { results: [], failed: true };
  }
}
