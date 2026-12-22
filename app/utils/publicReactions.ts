// Reactions on a public trip blog belong to a browser, not an account: a random id for each blog, and
// the reactions chosen with it, kept in localStorage. Used by the public page and by the Home feed's
// blog cards, so a reaction made in one shows in the other.

/** `path` is the blog's public path, `/{username}/{tripSlug}`. */
const storageKey = (path: string): string => `wanderbunnies:public-reaction:${path.split('/').filter(Boolean).join(':')}`;

export const publicVisitorId = (path: string): string | null => {
  if (typeof window === 'undefined' || !window.localStorage || !window.crypto?.getRandomValues) return null;
  try {
    const key = `${storageKey(path)}:id`;
    let id = window.localStorage.getItem(key);
    if (id) return id;
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    window.localStorage.setItem(key, id);
    return id;
  } catch { return null; }
};

/** This browser's reactions on the blog: the day's date, or `item:{id}` / `asset:{id}`, to the emoji. */
export const readPublicSelections = (path: string): Record<string, string> => {
  try {
    const stored = window.localStorage.getItem(`${storageKey(path)}:selected`);
    return stored ? JSON.parse(stored) : {};
  } catch { return {}; /* Browsers may block storage. */ }
};

export const savePublicSelections = (path: string, selections: Record<string, string>): void => {
  try {
    const key = storageKey(path);
    if (Object.keys(selections).length) window.localStorage.setItem(`${key}:selected`, JSON.stringify(selections));
    else {
      window.localStorage.removeItem(`${key}:selected`);
      window.localStorage.removeItem(`${key}:id`);
    }
  } catch { /* The reaction is still saved on the server. */ }
};

export const sendPublicReaction = async (backendUrl: string, path: string, kind: 'day' | 'item' | 'asset', targetId: string, emoji: string, clear: boolean): Promise<any> => {
  const visitorId = publicVisitorId(path);
  if (!visitorId) throw new Error('Reactions are unavailable in this browser.');
  const [username, tripSlug] = path.split('/').filter(Boolean);
  const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/engagement/${kind}/${encodeURIComponent(targetId)}/reaction`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ visitorId, action: clear ? 'clear' : 'set', emoji }).toString(),
  });
  if (!response.ok) throw new Error(response.status === 429 ? 'Please wait a moment before reacting again.' : 'Could not save your reaction. Please try again.');
  return response.json();
};
