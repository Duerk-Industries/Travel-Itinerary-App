// The rules AI Draft's text must pass before anyone sees it, and what it is told. No database, no network.
import { checkDraft, DraftRejectedError, findUnsupportedNames, removePrivateDetails, type DayEvidence } from '../src/services/blogAiDraftWriter';
import { groupIntoStops, parseNearbyArticles, type PlacePhoto } from '../src/services/blogAiDraftPlaces';
import { spreadPhotos } from '../src/services/blogAiDraftDay';
import { quoteAiSpend } from '../src/apis/providerBudgeting';

const filler = 'We walked slowly and looked at the stone walls, the long shadows and the bright windows. The path went on for some time, and we took a few more photos before turning back.';
const tower = { sourceId: 'stop1s1', title: 'Belém Tower', summary: 'Belém Tower is a fortification in Lisbon.', url: 'https://en.wikipedia.org/wiki/x' };
const evidence = (over: Partial<DayEvidence> = {}): DayEvidence => ({
  localDate: '2026-09-01', destinations: ['Lisbon'], photos: [{ photoId: 'p', caption: null, tags: [], timeOfDay: 'morning' }], otherPhotoCount: 0,
  activities: [{ id: 'a', name: 'Harbor cruise', status: 'Booked', timeOfDay: null, kind: 'activity' }, { id: 'b', name: 'Tile museum', status: 'Completed', timeOfDay: null, kind: 'activity' }],
  stops: [{ id: 'stop1', photoIds: ['p'], timeOfDay: 'morning', confirmedName: null, confirmedArticle: null, candidates: [tower] }], ...over,
});
const check = (body: string, stops: unknown[] = [], over: Partial<DayEvidence> = {}, names: string[] = []) => checkDraft(JSON.stringify({ headline: 'A slow day', body: `${filler} ${body}`, stops }), evidence(over), names);
const problems = (work: () => unknown): string => { try { work(); } catch (error) { if (error instanceof DraftRejectedError) return error.problems.join(' '); throw error; } return ''; };

describe('checking a draft', () => {
  it('accepts supported text and rejects a location known only from proximity', () => {
    expect(check('We visited the Tile museum in Lisbon.').needsCheck).toBe(false);
    expect(problems(() => check('We passed Belém Tower.', [{ stopId: 'stop1', sourceId: 'stop1s1', basis: 'photo' }]))).toContain('only nearby');
    expect(check('We passed Belém Tower.', [{ stopId: 'stop1', sourceId: 'stop1s1' }], { photos: [{ photoId: 'p', caption: 'belem tower!', tags: [], timeOfDay: null }] }).needsCheck).toBe(false);
  });
  it.each([
    ['a nearby place it did not account for', 'We passed Belém Tower.', [], 'only nearby'],
    ['a source from nowhere', 'We rested.', [{ stopId: 'stop1', sourceId: 'stop9s1' }], 'not supplied'],
    ['a planned item as done', 'We took the Harbor cruise at noon.', [], 'only planned'],
    ['an invented place', 'Later we visited the Colosseum, then left.', [], 'Colosseum'],
    ['an invented two-word place', 'We had lunch near Mercado Grande today.', [], 'Mercado Grande'],
    ['coordinates', 'It was at 38.6916, -9.2160 exactly.', [], 'coordinates'],
  ])('refuses %s', (_name, body, stops, expected) => { expect(problems(() => check(body, stops))).toContain(expected); });
  it('allows a planned item described as a plan, and refuses private names', () => {
    expect(problems(() => check('The Harbor cruise was planned for later.'))).toBe('');
    expect(problems(() => check('Then back to rest with Ottoline.', [], {}, ['Ottoline']))).toContain('names a traveler');
    expect(problems(() => check('We stayed near hotel aurora before heading out.', [], {}, ['Hotel Aurora']))).toContain('names a traveler');
  });
  it('refuses text that is not the JSON object, and keeps markup out', () => {
    expect(problems(() => checkDraft('Sure! Here you go.', evidence(), []))).toContain('JSON');
    expect(check('A sign <script>alert(1)</script> & more.').body).not.toContain('<script>');
  });
  it('does not mistake ordinary capitals for places', () => {
    expect(findUnsupportedNames('On Tuesday we walked. The Gothic arches were tall. I liked it. In September, the light is low.', '')).toEqual([]);
    expect(findUnsupportedNames('The Colosseum was crowded.', '')).toEqual(['The Colosseum']);
  });
});

describe('private details', () => {
  it('takes out coordinates, links, codes and names, keeping the rest', () => {
    expect(removePrivateDetails('Sunset with Ana at Pensão Azul 38.7223, -9.1393 https://x.y booking AB12CD9 +351 912 345 678', ['Ana', 'Pensão Azul'])).toBe('Sunset with at booking');
    expect(removePrivateDetails(`38°42'00"N 9°08'00"W view of Analog Street`, ['Ana'])).toBe('view of Analog Street');
  });
});

describe('places and photos', () => {
  const at = (id: string, lat: number, hour: number | null): PlacePhoto => ({ id, caption: null, tags: [], hour, location: { lat, lng: 1 }, mayLookUp: true });
  it('groups photos by place and time, and skips impossible positions', () => {
    const stops = groupIntoStops([at('a', 10, 9), at('b', 10.0005, 10), at('c', 10.1, 11), at('d', 10, 20), at('bad', 200, 9), { ...at('zero', 0, 9), location: { lat: 0, lng: 0 } }]);
    expect(stops.map((stop) => stop.map((photo) => photo.id))).toEqual([['a', 'b'], ['c'], ['d']]);
  });
  it('spreads the chosen photos over the stops', () => { expect(spreadPhotos([['a1', 'a2', 'a3'], ['b1'], ['c1', 'c2']], 5)).toEqual(['a1', 'b1', 'c1', 'a2', 'c2']); });
  it('leaves out sensitive places', () => {
    const page = (index: number, title: string) => ({ index, title, extract: `${title} is here.`, fullurl: 'https://en.wikipedia.org/wiki/x', coordinates: [{ lat: 1, lon: 1 }] });
    expect(parseNearbyArticles({ query: { pages: { 1: page(2, 'Old Bridge'), 2: page(1, 'City Hospital') } } }).map((article) => article.title)).toEqual(['Old Bridge']);
  });
});

describe('cost of a picture', () => {
  it('counts size, not encoded length, and a price exists for the default model', () => {
    const quote = (data: string) => quoteAiSpend('ANTHROPIC', { model: 'claude-haiku-5-5', max_tokens: 900, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data, width: 768, height: 576 }] }] });
    expect(quote('x'.repeat(400_000))).toBe(quote('x'));
    expect(quote('x')).toBeGreaterThan(0);
  });
});
