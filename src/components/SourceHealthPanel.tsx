'use client';

import { useEffect, useState } from 'react';

import type { SourceHealthReport } from '@/lib/source-health';

function label(issue: SourceHealthReport['issues'][number]) {
  const reason = {
    http: 'HTTP ' + issue.status,
    network: '连接失败',
    invalid: '响应格式异常',
    timeout: '请求超时',
    ok: '响应偏慢',
  }[issue.outcome];
  const seconds = (issue.elapsedMs / 1000).toFixed(1);
  return issue.mode === 'slow'
    ? '响应偏慢 · ' + seconds + ' 秒'
    : reason + ' · 连续失败 ' + issue.failures + ' 次';
}

export default function SourceHealthPanel({
  checking,
  enabledCount,
}: {
  checking: boolean;
  enabledCount: number;
}) {
  const [revision, setRevision] = useState(0);
  const [report, setReport] = useState<SourceHealthReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (checking) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    fetch('/api/admin/source/health', { cache: 'no-store', signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法读取状态');
        const data: SourceHealthReport = await response.json();
        if (signal.aborted) return;
        setFailed(!data.available);
        setReport(data.available ? data : null);
      })
      .catch(() => {
        if (!signal.aborted) {
          setReport(null);
          setFailed(true);
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [checking, enabledCount, revision]);

  return (
    <section className='rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-200'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h4 className='font-semibold'>自动避开故障源</h4>
        <button
          type='button'
          onClick={() => setRevision((n) => n + 1)}
          disabled={checking || loading}
          className='rounded px-2 py-1 text-emerald-700 hover:underline disabled:opacity-60 dark:text-emerald-400'
        >
          {checking ? '正在复测…' : loading ? '读取中…' : '刷新状态'}
        </button>
      </div>
      <div aria-live='polite' className='mt-1'>
        {failed && <p>状态暂时不可用，搜索仍会尝试已启用的片源。</p>}
        {report && (
          <p>
            近 24 小时已检测 {report.checked}/{report.total} 个源 · 暂避{' '}
            {report.cooling} 个 · 偏慢 {report.slow} 个
            {!report.shared && '（仅当前服务实例）'}
          </p>
        )}
      </div>
      <p className='mt-2 text-xs leading-5 text-gray-500 dark:text-gray-400'>
        连续失败 3 次后暂停 15 分钟，再失败暂停 1
        小时。到期后随下次搜索重试，也可用「有效性检测」提前复测。未搜到影片不计失败。
      </p>
      {report && report.issues.length > 0 && (
        <details className='mt-2'>
          <summary className='cursor-pointer py-1 text-xs font-medium'>
            查看明细（{report.issues.length}）
          </summary>
          <ul className='mt-1 max-h-72 divide-y divide-gray-200 overflow-y-auto text-xs dark:divide-gray-700'>
            {report.issues.map((issue, i) => (
              <li
                key={i}
                className='flex flex-wrap items-center justify-between gap-1.5 py-2'
              >
                <span className='min-w-0 break-all font-medium'>
                  {issue.name}
                </span>
                <span className='text-gray-500 dark:text-gray-400'>
                  {label(issue)}
                </span>
                <span className='font-medium'>
                  {issue.mode === 'cooling'
                    ? '暂避至 ' +
                      new Date(issue.retryAt).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      })
                    : issue.mode === 'slow'
                    ? '保留，排在后面'
                    : '下次搜索重试'}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
