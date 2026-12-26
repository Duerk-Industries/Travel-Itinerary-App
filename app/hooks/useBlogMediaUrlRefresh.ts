import { useEffect, useMemo, useRef } from 'react';
import { AppState, Platform } from 'react-native';

// Blog media read URLs last one hour. Refresh the document before they expire,
// including when a phone resumes after its timers were suspended.
const REFRESH_AFTER_MS = 45 * 60_000;

type BlogWithMedia = {
  tripPhotos?: Array<{ primaryUrl?: string | null; thumbnailUrl?: string | null }>;
  days?: Array<{ items?: Array<{ primaryUrl?: string | null; thumbnailUrl?: string | null; assets?: Array<{ primaryUrl?: string | null; thumbnailUrl?: string | null }> }> }>;
} | null;

export const useBlogMediaUrlRefresh = (blog: BlogWithMedia, refresh: () => Promise<unknown> | void): void => {
  const mediaUrls = useMemo(() => {
    const media = [...(blog?.tripPhotos ?? []), ...(blog?.days ?? []).flatMap(day =>
      (day.items ?? []).flatMap(item => [item, ...(item.assets ?? [])]))];
    return media.flatMap(item => [item.primaryUrl, item.thumbnailUrl]).filter(Boolean).join('\n');
  }, [blog]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const receivedAt = useRef(Date.now());
  const inFlight = useRef(false);

  useEffect(() => {
    if (!mediaUrls) return;
    receivedAt.current = Date.now();
    const check = () => {
      if (inFlight.current || Date.now() - receivedAt.current < REFRESH_AFTER_MS) return;
      inFlight.current = true;
      Promise.resolve(refreshRef.current()).catch(() => undefined).finally(() => { inFlight.current = false; });
    };
    const timer = setInterval(check, 60_000);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const onVisible = () => { if (!document.hidden) check(); };
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('focus', check);
      return () => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', check);
      };
    }
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') check(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [mediaUrls]);
};
