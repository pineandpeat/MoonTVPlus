/* eslint-env jest */
import { fireEvent, render, screen } from '@testing-library/react';

import {
  enterNativeVideoFullscreen,
  usePlayerFullscreen,
} from '@/hooks/usePlayerFullscreen';

function Player({ visible = true, episode = 1 }) {
  const { frameRef, immersive, toggle } = usePlayerFullscreen();
  return (
    <>
      {!immersive && <nav>首页</nav>}
      {visible && (
        <div ref={frameRef} data-testid='frame'>
          <button key={episode} onClick={toggle}>
            全屏
          </button>
        </div>
      )}
    </>
  );
}

const toggle = () => fireEvent.click(screen.getByRole('button'));
const theme = () => document.querySelector('meta[name="theme-color"]');
const root = document.documentElement;

beforeEach(() => {
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = '#f9fbfe';
  document.head.appendChild(meta);
});

afterEach(() => {
  theme()?.remove();
  document.body.removeAttribute('style');
  root.scrollTop = 0;
  delete document.fullscreenEnabled;
  delete document.fullscreenElement;
  delete document.exitFullscreen;
  delete document.webkitFullscreenElement;
  delete document.webkitExitFullscreen;
});

test('网页全屏隐藏导航，旋转和换集不退出，退出恢复主题和原滚动位置', () => {
  document.body.style.overflow = 'auto';
  root.scrollTop = 97;
  const view = render(<Player />);
  toggle();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(theme().content).toBe('#000000');
  expect(root).toHaveClass('player-immersive');
  root.scrollTop = 0;
  fireEvent(window, new Event('resize'));
  view.rerender(<Player episode={2} />);
  expect(screen.queryByRole('navigation')).toBeNull();
  toggle();
  expect(screen.getByRole('navigation')).toBeVisible();
  expect(theme().content).toBe('#f9fbfe');
  expect(document.body.style.overflow).toBe('auto');
  expect(root).not.toHaveClass('player-immersive');
  expect(root.scrollTop).toBe(97);
});

test('iPad 支持系统全屏时直接请求播放器容器，系统手势退出后恢复页面', () => {
  render(<Player />);
  const frame = screen.getByTestId('frame');
  frame.requestFullscreen = jest.fn(() => {
    document.fullscreenElement = frame;
    return Promise.resolve();
  });
  document.exitFullscreen = jest.fn();
  toggle();
  expect(frame.requestFullscreen).toHaveBeenCalledTimes(1);
  fireEvent(document, new Event('fullscreenchange'));
  document.fullscreenElement = null;
  fireEvent(document, new Event('fullscreenchange'));
  expect(root).not.toHaveClass('player-immersive');
  expect(screen.getByRole('navigation')).toBeVisible();
  expect(document.exitFullscreen).not.toHaveBeenCalled();
});

test('旧版 WebKit 用自己的退出方法，卸载不遗留滚动锁', () => {
  const view = render(<Player />);
  const frame = screen.getByTestId('frame');
  frame.webkitRequestFullscreen = () => {
    document.webkitFullscreenElement = frame;
  };
  document.webkitExitFullscreen = jest.fn(() => {
    document.webkitFullscreenElement = null;
  });
  toggle();
  expect(document.webkitFullscreenElement).toBe(frame);
  view.unmount();
  expect(document.webkitExitFullscreen).toHaveBeenCalledTimes(1);
  expect(theme().content).toBe('#f9fbfe');
  expect(root).not.toHaveClass('player-immersive');
});

test.each(['disabled', 'throw', 'reject'])(
  '系统全屏不可用 (%s) 时仍能全屏，播放器消失时释放页面',
  async (mode) => {
    const view = render(<Player />);
    const frame = screen.getByTestId('frame');
    document.fullscreenEnabled = mode !== 'disabled';
    frame.requestFullscreen = jest.fn(() => {
      if (mode === 'throw') throw new Error('blocked');
      return Promise.reject(new Error('denied'));
    });
    toggle();
    await Promise.resolve();
    expect(frame.requestFullscreen).toHaveBeenCalledTimes(
      mode === 'disabled' ? 0 : 1
    );
    expect(root).toHaveClass('player-immersive');
    view.rerender(<Player visible={false} />);
    expect(root).not.toHaveClass('player-immersive');
    expect(screen.getByRole('navigation')).toBeVisible();
  }
);

test('没有主题标签时退出不留下临时标签，Escape 不影响其他页面', () => {
  theme().remove();
  render(<Player />);
  toggle();
  expect(theme().content).toBe('#000000');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(theme()).toBeNull();
  expect(root).not.toHaveClass('player-immersive');
});

test('系统全屏直接交给 iOS 视频播放器，优先使用视频专用接口', async () => {
  const video = document.createElement('video');
  video.webkitEnterFullscreen = jest.fn();
  video.requestFullscreen = jest.fn();
  await enterNativeVideoFullscreen(video);
  expect(video.webkitEnterFullscreen).toHaveBeenCalledTimes(1);
  expect(video.requestFullscreen).not.toHaveBeenCalled();
});

test('系统播放器无法打开时通知调用方，不伪装成已进入全屏', async () => {
  const video = document.createElement('video');
  video.requestFullscreen = jest.fn().mockRejectedValue(new Error('denied'));
  await expect(enterNativeVideoFullscreen(video)).rejects.toThrow('denied');
  expect(root).not.toHaveClass('player-immersive');
});
