// Blocking and reporting (docs/social-feed-and-stories-plan.md, step 1). Fetch helpers shared by the
// comment menu, the photo viewer, the trip blog and Account → Privacy. The server decides what a
// block hides; these only send the request.
import { screenFetch as fetch } from '../cache/screenFetch';

export type ReportReason = 'spam' | 'harassment' | 'inappropriate' | 'private_info' | 'other';
export type ReportTargetKind = 'comment' | 'item' | 'asset' | 'story' | 'user' | 'profile';

export const REPORT_REASONS: Array<{ value: ReportReason; label: string }> = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'inappropriate', label: 'Inappropriate' },
  { value: 'private_info', label: 'Private info' },
  { value: 'other', label: 'Other' },
];

export type BlockedPerson = { userId: string; displayName: string; blockedAt: string };

type Headers = Record<string, string>;

const errorFrom = async (response: Response, fallback: string): Promise<Error> =>
  new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || fallback);

/** Whether people can be blocked at the moment. False when that can't be read, so no dead button shows. */
export const fetchBlockingEnabled = async (backendUrl: string, headers: Headers): Promise<boolean> => {
  try {
    const response = await fetch(`${backendUrl}/api/safety/capabilities`, { headers });
    return response.ok && (await response.json()).blocking === true;
  } catch {
    return false;
  }
};

export const fetchBlockedPeople = async (backendUrl: string, headers: Headers): Promise<BlockedPerson[]> => {
  const response = await fetch(`${backendUrl}/api/safety/blocks`, { headers });
  if (!response.ok) throw await errorFrom(response, 'Unable to load the people you blocked');
  const data = await response.json();
  return Array.isArray(data.people) ? data.people : [];
};

export const blockPerson = async (backendUrl: string, headers: Headers, person: string | { handle: string }): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/safety/blocks`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(typeof person === 'string' ? { userId: person } : person),
  });
  if (!response.ok) throw await errorFrom(response, 'Unable to block this person');
};

export const unblockPerson = async (backendUrl: string, headers: Headers, userId: string): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/safety/blocks/${encodeURIComponent(userId)}`, { method: 'DELETE', headers });
  if (!response.ok && response.status !== 204) throw await errorFrom(response, 'Unable to unblock this person');
};

export const reportContent = async (
  backendUrl: string,
  headers: Headers,
  report: { targetKind: ReportTargetKind; targetId: string; tripId?: string | null; reason: ReportReason; detail?: string | null }
): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/safety/reports`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(report),
  });
  if (!response.ok) throw await errorFrom(response, 'Unable to send your report');
};
