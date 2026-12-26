/* eslint-disable @typescript-eslint/no-explicit-any */

import { API_CONFIG, ApiSite, getConfig } from '@/lib/config';
import { parseJsonLosslessIntegers } from '@/lib/json';
import { clearCachedSearchPage, getCachedSearchPage, setCachedSearchPage } from '@/lib/search-cache';
import { probeSource, type SourceSample } from '@/lib/source-probe';
import { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

function isPlaylistUrl(value: string): boolean {
  return /\.m3u8$/i.test(value.split('?', 1)[0]);
}

interface SearchOptions {
  maxPages?: number;
  observe?: (sample: SourceSample) => void;
  signal?: AbortSignal;
  recheck?: boolean;
}

async function searchWithCache(
  apiSite: ApiSite,
  query: string,
  page: number,
  options: SearchOptions
): Promise<{ results: SearchResult[]; pageCount?: number }> {
  // 订阅更新可能保留同一个 key，却更换地址或播放代理。
  const scope = JSON.stringify([apiSite.api, apiSite.name, !!apiSite.proxyMode]);
  if (options.recheck && page === 1) clearCachedSearchPage(apiSite.key, query, page);
  const cached = getCachedSearchPage(apiSite.key, query, page);
  if (cached?.scope === scope) {
    return { results: cached.data, pageCount: cached.pageCount };
  }

  const probe = await probeSource(apiSite, query, page, options.signal);
  if (probe.kind === 'cancelled') return { results: [] };
  if (page === 1) options.observe?.(probe.sample);
  if (probe.kind === 'failure' || !probe.list.length) return { results: [] };

  const allResults = probe.list.map((item) => {
    let episodes: string[] = [];
    let titles: string[] = [];

    // 使用正则表达式从 vod_play_url 提取 m3u8 链接
    if (typeof item.vod_play_url === 'string') {
      // 先用 $$$ 分割
      const vod_play_url_array = item.vod_play_url.split('$$$');
      // 分集之间#分割，标题和播放链接 $ 分割
      vod_play_url_array.forEach((url: string) => {
        const matchEpisodes: string[] = [];
        const matchTitles: string[] = [];
        const title_url_array = url.split('#');
        title_url_array.forEach((title_url: string) => {
          const episode_title_url = title_url.split('$');
          if (
            episode_title_url.length === 2 &&
            isPlaylistUrl(episode_title_url[1])
          ) {
            matchTitles.push(episode_title_url[0]);
            matchEpisodes.push(episode_title_url[1]);
          }
        });
        if (matchEpisodes.length > episodes.length) {
          episodes = matchEpisodes;
          titles = matchTitles;
        }
      });
    }

    return {
      id: item.vod_id.toString(),
      title: item.vod_name.trim().replace(/\s+/g, ' '),
      poster: typeof item.vod_pic === 'string' ? item.vod_pic : '',
      episodes,
      episodes_titles: titles,
      source: apiSite.key,
      source_name: apiSite.name,
      class: typeof item.vod_class === 'string' ? item.vod_class : undefined,
      year: item.vod_year
        ? String(item.vod_year).match(/\d{4}/)?.[0] || ''
        : 'unknown',
      desc: cleanHtmlTags(String(item.vod_content || '')),
      type_name: typeof item.type_name === 'string' ? item.type_name : '',
      douban_id: item.vod_douban_id,
      vod_remarks: typeof item.vod_remarks === 'string' ? item.vod_remarks : undefined,
      vod_total: item.vod_total,
      proxyMode: apiSite.proxyMode || false,
    };
  });

  const results = allResults.filter((result) => result.episodes.length > 0);
  const pageCount = page === 1 ? probe.pageCount : undefined;
  setCachedSearchPage(apiSite.key, query, page, scope, results, pageCount);
  return { results, pageCount };
}

export async function searchFromApi(
  apiSite: ApiSite,
  query: string,
  options: SearchOptions = {}
): Promise<SearchResult[]> {
  const first = await searchWithCache(apiSite, query, 1, options);
  const results = first.results.slice();
  if (!first.pageCount || first.pageCount <= 1 || options.signal?.aborted) {
    return results;
  }
  const maxPages = options.maxPages ??
    (await getConfig()).SiteConfig.SearchDownstreamMaxPage;
  const count = Number.isSafeInteger(maxPages) ? Math.min(first.pageCount, maxPages) : 1;
  const pages = await Promise.all(
    Array.from({ length: count - 1 }, (_, index) =>
      searchWithCache(apiSite, query, index + 2, options)
    )
  );
  pages.forEach(({ results: next }) => results.push(...next));
  return results;
}

// 匹配 m3u8 链接的正则
const M3U8_PATTERN = /(https?:\/\/[^"'\s]+?\.m3u8)/g;

export async function getDetailFromApi(
  apiSite: ApiSite,
  id: string
): Promise<SearchResult> {
  if (apiSite.detail) {
    return handleSpecialSourceDetail(id, apiSite);
  }

  const detailUrl = `${apiSite.api}${API_CONFIG.detail.path}${id}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const response = await fetch(detailUrl, {
    headers: API_CONFIG.detail.headers,
    signal: controller.signal,
  });

  clearTimeout(timeoutId);

  if (!response.ok) {
    throw new Error(`详情请求失败: ${response.status}`);
  }

  const data = parseJsonLosslessIntegers<any>(await response.text());

  if (
    !data ||
    !data.list ||
    !Array.isArray(data.list) ||
    data.list.length === 0
  ) {
    throw new Error('获取到的详情内容无效');
  }

  const videoDetail = data.list[0];
  let episodes: string[] = [];
  let titles: string[] = [];

  // 处理播放源拆分
  if (videoDetail.vod_play_url) {
    // 先用 $$$ 分割
    const vod_play_url_array = videoDetail.vod_play_url.split('$$$');
    // 分集之间#分割，标题和播放链接 $ 分割
    vod_play_url_array.forEach((url: string) => {
      const matchEpisodes: string[] = [];
      const matchTitles: string[] = [];
      const title_url_array = url.split('#');
      title_url_array.forEach((title_url: string) => {
        const episode_title_url = title_url.split('$');
        if (
          episode_title_url.length === 2 &&
          isPlaylistUrl(episode_title_url[1])
        ) {
          matchTitles.push(episode_title_url[0]);
          matchEpisodes.push(episode_title_url[1]);
        }
      });
      if (matchEpisodes.length > episodes.length) {
        episodes = matchEpisodes;
        titles = matchTitles;
      }
    });
  }

  // 如果播放源为空，则尝试从内容中解析 m3u8
  if (episodes.length === 0 && videoDetail.vod_content) {
    const matches = videoDetail.vod_content.match(M3U8_PATTERN) || [];
    episodes = matches.map((link: string) => link.replace(/^\$/, ''));
  }

  return {
    id: id.toString(),
    title: videoDetail.vod_name,
    poster: videoDetail.vod_pic,
    episodes,
    episodes_titles: titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: videoDetail.vod_class,
    year: videoDetail.vod_year
      ? videoDetail.vod_year.match(/\d{4}/)?.[0] || ''
      : 'unknown',
    desc: cleanHtmlTags(videoDetail.vod_content),
    type_name: videoDetail.type_name,
    douban_id: videoDetail.vod_douban_id,
    vod_remarks: videoDetail.vod_remarks,
    vod_total: videoDetail.vod_total,
    proxyMode: apiSite.proxyMode || false,
  };
}

export async function getDetailFromApiV2(
  apiSite: ApiSite,
  id: string
): Promise<SearchResult> {
  const detailUrl = `${apiSite.api}${API_CONFIG.detail.path}${id}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const response = await fetch(detailUrl, {
    headers: API_CONFIG.detail.headers,
    signal: controller.signal,
  });

  clearTimeout(timeoutId);

  if (!response.ok) {
    throw new Error(`详情请求失败: ${response.status}`);
  }

  const data = parseJsonLosslessIntegers<any>(await response.text());

  if (
    !data ||
    !data.list ||
    !Array.isArray(data.list) ||
    data.list.length === 0
  ) {
    throw new Error('获取到的详情内容无效');
  }

  const videoDetail = data.list[0];
  let episodes: string[] = [];
  let titles: string[] = [];

  if (videoDetail.vod_play_url) {
    const vodPlayUrlArray = videoDetail.vod_play_url.split('$$$');
    vodPlayUrlArray.forEach((url: string) => {
      const matchEpisodes: string[] = [];
      const matchTitles: string[] = [];
      const titleUrlArray = url.split('#');
      titleUrlArray.forEach((titleUrl: string) => {
        const episodeTitleUrl = titleUrl.split('$');
        if (
          episodeTitleUrl.length === 2 &&
          isPlaylistUrl(episodeTitleUrl[1])
        ) {
          matchTitles.push(episodeTitleUrl[0]);
          matchEpisodes.push(episodeTitleUrl[1]);
        }
      });
      if (matchEpisodes.length > episodes.length) {
        episodes = matchEpisodes;
        titles = matchTitles;
      }
    });
  }

  if (episodes.length === 0 && videoDetail.vod_content) {
    const matches = videoDetail.vod_content.match(M3U8_PATTERN) || [];
    episodes = matches.map((link: string) => link.replace(/^\$/, ''));
  }

  return {
    id: id.toString(),
    title: videoDetail.vod_name,
    poster: videoDetail.vod_pic,
    episodes,
    episodes_titles: titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: videoDetail.vod_class,
    year: videoDetail.vod_year
      ? videoDetail.vod_year.match(/\d{4}/)?.[0] || ''
      : 'unknown',
    desc: cleanHtmlTags(videoDetail.vod_content),
    type_name: videoDetail.type_name,
    douban_id: videoDetail.vod_douban_id,
    vod_remarks: videoDetail.vod_remarks,
    vod_total: videoDetail.vod_total,
    proxyMode: apiSite.proxyMode || false,
  };
}

async function handleSpecialSourceDetail(
  id: string,
  apiSite: ApiSite
): Promise<SearchResult> {
  const detailUrl = `${apiSite.detail}/index.php/vod/detail/id/${id}.html`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const response = await fetch(detailUrl, {
    headers: API_CONFIG.detail.headers,
    signal: controller.signal,
  });

  clearTimeout(timeoutId);

  if (!response.ok) {
    throw new Error(`详情页请求失败: ${response.status}`);
  }

  const html = await response.text();
  let matches: string[] = [];

  if (apiSite.key === 'ffzy') {
    const ffzyPattern =
      /\$(https?:\/\/[^"'\s]+?\/\d{8}\/\d+_[a-f0-9]+\/index\.m3u8)/g;
    matches = html.match(ffzyPattern) || [];
  }

  if (matches.length === 0) {
    const generalPattern = /\$(https?:\/\/[^"'\s]+?\.m3u8)/g;
    matches = html.match(generalPattern) || [];
  }

  // 去重并清理链接前缀
  matches = Array.from(new Set(matches)).map((link: string) => {
    link = link.substring(1); // 去掉开头的 $
    const parenIndex = link.indexOf('(');
    return parenIndex > 0 ? link.substring(0, parenIndex) : link;
  });

  // 根据 matches 数量生成剧集标题
  const episodes_titles = Array.from({ length: matches.length }, (_, i) =>
    (i + 1).toString()
  );

  // 提取标题
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const titleText = titleMatch ? titleMatch[1].trim() : '';

  // 提取描述
  const descMatch = html.match(
    /<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/
  );
  const descText = descMatch ? cleanHtmlTags(descMatch[1]) : '';

  // 提取封面
  const coverMatch = html.match(/(https?:\/\/[^"'\s]+?\.jpg)/g);
  const coverUrl = coverMatch ? coverMatch[0].trim() : '';

  // 提取年份
  const yearMatch = html.match(/>(\d{4})</);
  const yearText = yearMatch ? yearMatch[1] : 'unknown';

  return {
    id,
    title: titleText,
    poster: coverUrl,
    episodes: matches,
    episodes_titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: '',
    year: yearText,
    desc: descText,
    type_name: '',
    douban_id: 0,
    vod_remarks: undefined,
    vod_total: undefined,
    proxyMode: apiSite.proxyMode || false,
  };
}
