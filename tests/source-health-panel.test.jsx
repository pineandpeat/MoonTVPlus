/* eslint-env jest */
import { fireEvent, render, screen } from '@testing-library/react';

import SourceHealthPanel from '@/components/SourceHealthPanel';

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

test('admin panel identifies temporary pauses, allows a refresh and presents recovery', async () => {
  const sample = {
    available: true,
    shared: true,
    total: 69,
    checked: 69,
    cooling: 1,
    slow: 0,
    issues: [
      {
        name: '测试源',
        failures: 3,
        mode: 'cooling',
        retryAt: Date.now() + 60000,
        outcome: 'http',
        status: 503,
        elapsedMs: 345,
      },
    ],
  };
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => sample })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...sample, cooling: 0, issues: [] }),
    });
  render(<SourceHealthPanel checking={false} enabledCount={69} />);
  expect(await screen.findByText(/暂避 1 个/)).toBeInTheDocument();
  fireEvent.click(screen.getByText(/查看明细/));
  expect(screen.getByText('测试源')).toBeInTheDocument();
  expect(screen.getByText(/HTTP 503/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
  expect(await screen.findByText(/暂避 0 个/)).toBeInTheDocument();
  expect(screen.queryByText('测试源')).not.toBeInTheDocument();
});

test('missing health storage is never reported as healthy', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ available: false }) });
  render(<SourceHealthPanel checking={false} enabledCount={2} />);
  expect(await screen.findByText(/状态暂时不可用/)).toBeInTheDocument();
  expect(screen.queryByText(/暂避 0 个/)).not.toBeInTheDocument();
});
