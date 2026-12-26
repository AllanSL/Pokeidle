/**
 * Fallback para Opera / Chromium caso "world": "MAIN" do manifest não injete antes da página:
 * injeta dist/page-bridge.js via <script src="chrome-extension://..."> no document_start.
 */
(() => {
  'use strict';
  if (window.top !== window) return;
  const root = document.documentElement;
  if (!root || root.dataset.pihBridge === '1' || root.dataset.pihBridgeInjecting === '1') return;

  try {
    if (!globalThis.chrome?.runtime?.getURL) return;
    root.dataset.pihBridgeInjecting = '1';
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('dist/page-bridge.js');
    script.onload = () => script.remove();
    script.onerror = () => script.remove();
    (document.head || root).appendChild(script);
  } catch {
    // ignore
  }
})();
