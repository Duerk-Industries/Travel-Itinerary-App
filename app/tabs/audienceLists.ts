// Named audiences (docs/social-feed-and-stories-plan.md, step 4): a person's own lists of their Trip
// Followers, and who sees a blog post or photo. Server: audienceListRoutes.ts, blogRoutes.ts.

export type AudienceList = { id: string; name: string; memberUserIds: string[] };
/** `trips`: which of your trips they follow. Empty for someone on a list who no longer follows any. */
export type AudiencePerson = { userId: string; displayName: string; trips: string[] };
export type AudienceListSettings = { lists: AudienceList[]; people: AudiencePerson[]; limits: { lists: number; peoplePerList: number } };

/** `audienceListIds` only goes with 'followers': those lists instead of every follower. */
export type BlogAudienceChoice = { audience: 'public' | 'followers' | 'travelers'; audienceListIds: string[] };

export const DEFAULT_BLOG_AUDIENCE: BlogAudienceChoice = { audience: 'public', audienceListIds: [] };

/** What anything new starts as: showing it to more people is always the author's own choice. */
export const PRIVATE_BLOG_AUDIENCE: BlogAudienceChoice = { audience: 'travelers', audienceListIds: [] };

export const audienceOf = (item: { audience?: string | null; audienceListIds?: string[] } | null | undefined): BlogAudienceChoice => ({
  audience: item?.audience === 'travelers' || item?.audience === 'followers' ? item.audience : 'public',
  audienceListIds: item?.audience === 'followers' ? item.audienceListIds ?? [] : [],
});

export const sameBlogAudience = (first: BlogAudienceChoice, second: BlogAudienceChoice): boolean =>
  first.audience === second.audience && [...first.audienceListIds].sort().join() === [...second.audienceListIds].sort().join();

export const describeAudience = (choice: BlogAudienceChoice, lists: AudienceList[]): string => {
  if (choice.audience === 'travelers') return 'Travelers only';
  if (choice.audience === 'public') return 'Everyone';
  if (!choice.audienceListIds.length) return 'All Trip Followers';
  const names = choice.audienceListIds.map((id) => lists.find((list) => list.id === id)?.name).filter(Boolean);
  return names.length ? names.join(', ') : 'Some Trip Followers';
};

type Headers = Record<string, string>;
const base = (backendUrl: string) => `${backendUrl}/api/account/audience-lists`;

const errorFrom = async (response: Response, fallback: string): Promise<Error & { code?: string }> => {
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
  return Object.assign(new Error(body.error || fallback), { code: body.code });
};
const send = async (url: string, method: string, headers: Headers, fallback: string, body?: unknown): Promise<Response> => {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw await errorFrom(response, fallback);
  return response;
};

/** `null` when audience lists are switched off, so the caller can hide the section. */
export const fetchAudienceListSettings = async (backendUrl: string, headers: Headers): Promise<AudienceListSettings | null> => {
  const response = await fetch(base(backendUrl), { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw await errorFrom(response, 'Unable to load your lists');
  return response.json();
};

/** Just the lists, for the audience picker. */
export const fetchAudienceLists = async (backendUrl: string, headers: Headers): Promise<AudienceList[]> => {
  const response = await fetch(`${base(backendUrl)}?names=1`, { headers });
  if (!response.ok) return [];
  return (await response.json()).lists ?? [];
};

export const createAudienceList = async (backendUrl: string, headers: Headers, name: string): Promise<AudienceList> =>
  (await send(base(backendUrl), 'POST', headers, 'Unable to create the list', { name })).json();

export const renameAudienceList = async (backendUrl: string, headers: Headers, listId: string, name: string): Promise<void> => {
  await send(`${base(backendUrl)}/${encodeURIComponent(listId)}`, 'PATCH', headers, 'Unable to rename the list', { name });
};

export const deleteAudienceList = async (backendUrl: string, headers: Headers, listId: string): Promise<{ postsNowTravelersOnly: number }> =>
  (await send(`${base(backendUrl)}/${encodeURIComponent(listId)}`, 'DELETE', headers, 'Unable to delete the list')).json();

export const setPersonOnAudienceList = async (backendUrl: string, headers: Headers, listId: string, userId: string, on: boolean): Promise<void> => {
  await send(`${base(backendUrl)}/${encodeURIComponent(listId)}/people/${encodeURIComponent(userId)}`, on ? 'PUT' : 'DELETE', headers, 'Unable to update the list');
};

/** Changes who sees a post, photo, video or voice note. Only its author can. */
export const saveItemAudience = async (backendUrl: string, headers: Headers, tripId: string, itemId: string, choice: BlogAudienceChoice): Promise<void> => {
  await send(`${backendUrl}/api/trips/${tripId}/blog/items/${encodeURIComponent(itemId)}/audience`, 'PUT', headers, 'Unable to change who sees this', choice);
};
