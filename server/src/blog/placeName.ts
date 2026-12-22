// Which blog notes name a place someone can save (docs/social-feed-and-stories-plan.md, step 6):
// the notes the app wrote from an itinerary stop.

/** Notes written before the name was stored with them still start with it, in the wording of narrative.ts. */
const LINKED_STOP = /^(.{1,200}?) is (?:a stop your group may enjoy because |included as a stop on your day\.)/;

const plain = (value: string): string => value.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** Null once the author has edited the name out of the note: only what a reader can see may be saved. */
export const placeNameOf = (item: { sourceType?: string | null; placeName?: string | null; body?: string | null }): string | null => {
  if (item.sourceType !== 'itinerary_detail') return null;
  const body = plain(String(item.body ?? ''));
  const name = item.placeName ? plain(String(item.placeName)) : LINKED_STOP.exec(body)?.[1]?.trim();
  return name && body.toLowerCase().includes(name.toLowerCase()) ? name.slice(0, 200) : null;
};
