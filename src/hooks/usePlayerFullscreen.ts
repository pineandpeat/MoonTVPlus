import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type WebKitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
  webkitFullscreenEnabled?: boolean;
};

type PlayerFrame = HTMLDivElement & {
  webkitRequestFullscreen?: () => void;
};

// iOS 的视频专用接口会打开系统播放器，和保留弹幕的容器全屏分开。
export async function enterNativeVideoFullscreen(
  video: HTMLVideoElement & { webkitEnterFullscreen?: () => void }
) {
  if (video.webkitEnterFullscreen) return video.webkitEnterFullscreen();
  return video.requestFullscreen();
}

function fullscreenElement() {
  return (
    document.fullscreenElement ||
    (document as WebKitDocument).webkitFullscreenElement
  );
}

// 必须在用户点击的同一个调用栈内请求。iPhone 或受限的 Web App 会保留网页全屏。
function requestSystemFullscreen(frame: PlayerFrame) {
  const doc = document as WebKitDocument;
  try {
    if (frame.requestFullscreen && doc.fullscreenEnabled !== false) {
      void frame.requestFullscreen()?.catch(() => undefined);
    } else if (doc.webkitFullscreenEnabled !== false) {
      frame.webkitRequestFullscreen?.();
    }
  } catch {
    // 旧版 WebKit 可能同步拒绝普通元素的全屏请求。
  }
}

function leaveSystemFullscreen(frame: PlayerFrame) {
  if (fullscreenElement() !== frame) return;
  const doc = document as WebKitDocument;
  if (doc.exitFullscreen) {
    void doc.exitFullscreen()?.catch(() => undefined);
  } else {
    doc.webkitExitFullscreen?.();
  }
}

export function usePlayerFullscreen() {
  const frame = useRef<PlayerFrame | null>(null);
  const [active, setActive] = useState<PlayerFrame | null>(null);
  const position = useRef({ root: 0, body: 0 });

  const exit = useCallback(() => setActive(null), []);
  // 绑定 React 持有的外框。换集会重建 Artplayer，但不应退出全屏。
  const frameRef = useCallback((node: PlayerFrame | null) => {
    frame.current = node;
    if (!node) setActive(null);
  }, []);

  const toggle = useCallback(() => {
    const node = frame.current;
    if (!node) return;
    const root = document.documentElement;
    if (root.classList.contains('player-immersive')) {
      exit();
      return;
    }
    position.current = { root: root.scrollTop, body: document.body.scrollTop };
    setActive(node);
    requestSystemFullscreen(node);
  }, [exit]);

  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]'
    );
    const theme = meta ?? document.createElement('meta');
    const previousColor = theme.content;
    if (!meta) {
      theme.name = 'theme-color';
      document.head.appendChild(theme);
    }
    theme.content = '#000000';
    root.classList.add('player-immersive');

    let native = fullscreenElement() === active;
    const sync = () => {
      if (fullscreenElement() === active) native = true;
      else if (native) exit();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') exit();
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    document.addEventListener('keydown', onKeyDown);
    window.dispatchEvent(new Event('resize'));

    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
      document.removeEventListener('keydown', onKeyDown);
      root.classList.remove('player-immersive');
      if (meta) meta.content = previousColor;
      else theme.remove();
      leaveSystemFullscreen(active);
      if (frame.current === active) {
        root.scrollTop = position.current.root;
        document.body.scrollTop = position.current.body;
        window.dispatchEvent(new Event('resize'));
      }
    };
  }, [active, exit]);

  return { frameRef, immersive: !!active, toggle, exit };
}
