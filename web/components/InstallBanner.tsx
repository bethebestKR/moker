import { useEffect, useState } from 'react';

// Captured globally so the prompt isn't lost if it fires before the lobby mounts (Android Chrome).
let deferred: any = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e;
  window.dispatchEvent(new Event('moker:installable'));
});

const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isSamsung = () => /SamsungBrowser/i.test(navigator.userAgent);
const isMobile = () => /android|iphone|ipad|ipod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;

/** "Add to home screen" hint for phones; hidden once installed or dismissed. */
export default function InstallBanner() {
  const [canPrompt, setCanPrompt] = useState(!!deferred);
  const [hidden, setHidden] = useState(() => standalone() || !isMobile() || localStorage.getItem('moker_install_dismissed') === '1');

  useEffect(() => {
    const on = () => setCanPrompt(true);
    window.addEventListener('moker:installable', on);
    return () => window.removeEventListener('moker:installable', on);
  }, []);

  if (hidden) return null;
  const dismiss = () => {
    localStorage.setItem('moker_install_dismissed', '1');
    setHidden(true);
  };
  const install = async () => {
    if (!deferred) return;
    deferred.prompt();
    const r = await deferred.userChoice.catch(() => null);
    deferred = null;
    if (r?.outcome === 'accepted') setHidden(true);
  };

  return (
    <div className="install-banner">
      <img src="/apple-touch-icon.png" alt="" />
      <div>
        <b>홈 화면에 추가하면 앱처럼 전체 화면으로</b>
        <span>
          {canPrompt
            ? '주소창 없이 바로 열립니다'
            : isIOS()
              ? '사파리 아래 공유 버튼(□↑) → "홈 화면에 추가"'
              : isSamsung()
                ? '아래 메뉴(≡) → "현재 페이지 추가" → "홈 화면"'
                : '크롬 오른쪽 위 메뉴(⋮) → "홈 화면에 추가" → "설치"'}
        </span>
      </div>
      {canPrompt && <button className="btn btn-sm btn-primary" onClick={install}>설치</button>}
      <button className="x" aria-label="닫기" onClick={dismiss}>✕</button>
    </div>
  );
}
