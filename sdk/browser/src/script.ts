import { parseLinkRequests } from './capture';
import kimmi, { type KimmiApi } from './index';

declare global {
  interface Window {
    kimmi?: KimmiApi;
  }
}

try {
  if (!window.kimmi) {
    window.kimmi = kimmi;
    const script = document.currentScript as HTMLScriptElement | null;
    const key = script?.dataset.key;
    if (script && key) {
      const { host, release, linkRequests } = script.dataset;
      const link = parseLinkRequests(linkRequests);
      kimmi.init({
        key,
        host: host || new URL(script.src, location.href).origin,
        ...(release ? { release } : {}),
        ...(link ? { linkRequests: link } : {}),
      });
    }
  }
} catch {
  // never break the page that included the script
}
