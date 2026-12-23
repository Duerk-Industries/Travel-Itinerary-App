// Blog follows and public profiles (docs/social-feed-and-stories-plan.md, step 3). A blog follow is
// not a Trip Follower: it only ever shows what is already public. Server: blogFollowRoutes.ts.

export type PersonSummary = { handle: string; displayName: string };
export type ProfileTrip = { title: string; path: string; coverUrl: string | null; startDate: string | null; postCount: number };
export type PublicProfile = PersonSummary & {
  trips: ProfileTrip[];
  viewer: { signedIn: boolean; isSelf: boolean; following: boolean; postAlerts?: boolean | null };
};
/** `postAlerts` is null or missing when new-post alerts can't be used. */
export type FollowListEntry = PersonSummary & { since: string; postAlerts?: boolean | null };
export type PublicTraveler = PersonSummary & { following: boolean; isSelf: boolean };

const authHeaders = (token: string | null | undefined): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

const errorFrom = async (response: Response, fallback: string): Promise<Error> => {
  const body = await response.json().catch(() => ({}));
  return new Error((body as { error?: string }).error || fallback);
};

/** `null` when there is no such profile, or blog following is switched off. */
export const fetchPublicProfile = async (backendUrl: string, handle: string, token?: string | null): Promise<PublicProfile | null> => {
  const response = await fetch(`${backendUrl}/api/people/${encodeURIComponent(handle)}`, { headers: authHeaders(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await errorFrom(response, 'Unable to load this profile');
  return response.json();
};

export const followPerson = async (backendUrl: string, token: string, handle: string): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/account/blog-follows`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders(token) }, body: JSON.stringify({ handle }),
  });
  if (!response.ok) throw await errorFrom(response, 'Unable to follow');
};

export const unfollowPerson = async (backendUrl: string, token: string, handle: string): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/account/blog-follows/${encodeURIComponent(handle)}`, { method: 'DELETE', headers: authHeaders(token) });
  if (!response.ok) throw await errorFrom(response, 'Unable to unfollow');
};

/** `null` when blog following is switched off, so the caller can hide the section. */
export const fetchBlogFollowLists = async (backendUrl: string, headers: Record<string, string>): Promise<{ following: FollowListEntry[]; followers: FollowListEntry[] } | null> => {
  const [following, followers] = await Promise.all([
    fetch(`${backendUrl}/api/account/blog-follows`, { headers }),
    fetch(`${backendUrl}/api/account/blog-followers`, { headers }),
  ]);
  if (following.status === 404 || followers.status === 404) return null;
  if (!following.ok) throw await errorFrom(following, 'Unable to load who you follow');
  if (!followers.ok) throw await errorFrom(followers, 'Unable to load your followers');
  return { following: (await following.json()).following ?? [], followers: (await followers.json()).followers ?? [] };
};

export const unfollowWithHeaders = async (backendUrl: string, headers: Record<string, string>, handle: string): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/account/blog-follows/${encodeURIComponent(handle)}`, { method: 'DELETE', headers });
  if (!response.ok) throw await errorFrom(response, 'Unable to unfollow');
};

/** Resolves to the saved setting. */
export const setPostAlerts = async (backendUrl: string, headers: Record<string, string>, handle: string, postAlerts: boolean): Promise<boolean> => {
  const response = await fetch(`${backendUrl}/api/account/blog-follows/${encodeURIComponent(handle)}`, {
    method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ postAlerts }),
  });
  if (!response.ok) throw await errorFrom(response, 'Unable to change this alert');
  return (await response.json()).postAlerts === true;
};

export const removeBlogFollower = async (backendUrl: string, headers: Record<string, string>, handle: string): Promise<void> => {
  const response = await fetch(`${backendUrl}/api/account/blog-followers/${encodeURIComponent(handle)}`, { method: 'DELETE', headers });
  if (!response.ok) throw await errorFrom(response, 'Unable to remove this follower');
};

/** The travellers on a public trip blog. Empty when blog following is off. */
export const fetchPublicTravelers = async (backendUrl: string, username: string, tripSlug: string, token?: string | null): Promise<PublicTraveler[]> => {
  const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/travelers`, { headers: authHeaders(token), cache: 'no-store' });
  if (!response.ok) return [];
  return (await response.json()).travelers ?? [];
};
