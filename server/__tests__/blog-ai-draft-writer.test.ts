// The rules AI Draft's text must pass before anyone sees it, and what it is told. No database, no network.
import { trimDraft, DraftRejectedError, findUnsupportedNames, removePrivateDetails, type DayEvidence } from '../src/services/blogAiDraftWriter';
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
const trim = (body: string, over: Partial<DayEvidence> = {}, names: string[] = [], headline = 'A slow day') => trimDraft(JSON.stringify({ headline, body: `${filler} ${body}` }), evidence(over), names);

describe('checking a draft', () => {
  it('keeps supported text, and a nearby name only when a caption has it', () => {
    expect(trim('We visited the Tile museum in Lisbon.')).toMatchObject({ problems: [], draft: { needsCheck: false } });
    expect(trim('We passed Belém Tower.', { photos: [{ photoId: 'p', caption: 'belem tower!', tags: [], timeOfDay: null }] }).draft?.sources).toEqual([{ title: tower.title, url: tower.url }]);
  });
  it.each([
    ['a nearby place', 'We passed Belém Tower.', 'only nearby', 'Belém'],
    ['a planned item as done', 'We took the Harbor cruise at noon.', 'only planned', 'Harbor'],
    ['an invented place', 'Later we visited the Colosseum, then left.', 'Colosseum', 'Colosseum'],
    ['an invented two-word place', 'We had lunch near Mercado Grande today.', 'Mercado Grande', 'Mercado'],
    ['coordinates', 'It was at 38.6916, -9.2160 exactly.', 'coordinates', '38.69'],
    ['a traveler', 'Then back to rest with Ottoline.', 'names a traveler', 'Ottoline'],
    ['a stay', 'We stayed near hotel aurora before heading out.', 'names a traveler', 'aurora'],
  ])('takes out only the sentence with %s', (_name, body, problem, gone) => {
    const { draft, problems } = trim(`${body} Then the light faded over the water.`, {}, ['Ottoline', 'Hotel Aurora']);
    expect(problems.join(' ')).toContain(problem);
    expect(draft?.body).not.toContain(gone);
    expect(draft?.body).toBe(`<p>${filler} Then the light faded over the water.</p>`);
  });
  it('allows a planned item described as a plan', () => { expect(trim('The Harbor cruise was planned for later.').problems).toEqual([]); });
  it('keeps nothing when too little is left', () => {
    expect(trimDraft(JSON.stringify({ headline: 'A day', body: 'We spent the whole long and happy morning walking around the Colosseum. It was fun.' }), evidence(), []).draft).toBeNull();
  });
  it('reads a reply with real line breaks, refuses one that is not JSON, and keeps markup out', () => {
    expect(trimDraft(`{"headline": "A slow day", "body": "${filler}\n\nThen we left."}`, evidence(), []).draft?.body).toContain('Then we left.');
    expect(() => trimDraft('Sure! Here you go.', evidence(), [])).toThrow(DraftRejectedError);
    expect(trim('A sign <script>alert(1)</script> & more.').draft?.body).not.toContain('<script>');
  });
  it('keeps a landmark recognized in a photo, and asks for a check', () => {
    const see = (body: string, landmarks: unknown, names: string[] = [], headline = 'A slow day') => trimDraft(JSON.stringify({ headline, body: `${filler} ${body}`, landmarks }), evidence(), names).draft;
    const fuji = [{ name: 'Mount Fuji', photo: 'photo1' }];
    expect(see('Mount Fuji rose above Red Leaves.', fuji)?.body).not.toContain('Fuji'); // The other name wasn't supplied.
    expect(see('We saw Mount Fuji above the trees.', fuji, [], 'Red Leaves and a View of Mount Fuji')).toMatchObject({ needsCheck: true, headline: 'Red leaves and a view of Mount Fuji', body: expect.stringContaining('Mount Fuji') });
    expect(see('We saw a mountain above the trees.', fuji)?.needsCheck).toBe(false);
    // Not listed, tied to a photo that wasn't shown, private, or sensitive.
    expect(see('We saw Mount Fuji above the trees.', [])?.body).not.toContain('Fuji');
    expect(see('We saw Mount Fuji above the trees.', [{ name: 'Mount Fuji', photo: 'photo2' }])?.body).not.toContain('Fuji');
    expect(see('We saw Hotel Aurora above the trees.', [{ name: 'Hotel Aurora', photo: 'photo1' }], ['Hotel Aurora'])?.body).not.toContain('Aurora');
    expect(see('We saw Ueno General Hospital there.', [{ name: 'Ueno General Hospital', photo: 'photo1' }])?.body).not.toContain('Ueno');
    // Seeing the harbor doesn't mean the planned cruise happened.
    expect(see('We took the Harbor cruise at noon.', [{ name: 'Harbor', photo: 'photo1' }])?.body).not.toContain('cruise');
  });
  it('accepts a headline in title case, but not an invented place in one', () => {
    const headline = (value: string, body = '') => trim(body, {}, [], value).draft?.headline;
    expect(headline('Red Leaves and a Quiet Mountain View')).toBe('Red leaves and a quiet mountain view');
    expect(headline('Long Shadows on a Morning in Lisbon')).toBe('Long shadows on a morning in Lisbon');
    expect(headline('Bright Windows Along the Stone Path')).toBe('Bright windows along the stone path');
    expect(headline('A Quiet Morning at Kinkakuji')).toBe('Our day in photos');
    expect(headline('Exploring Quiet Mercado Grande', 'We had lunch near Mercado Grande today.')).toBe('Our day in photos');
    expect(headline('')).toBe('Our day in photos');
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
