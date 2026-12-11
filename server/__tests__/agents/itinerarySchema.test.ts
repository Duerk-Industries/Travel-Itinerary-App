import fs from 'fs';
import path from 'path';
import {
  ITINERARY_LIMITS,
  dayNumberOf,
  isGoogleMapsUrl,
  isIsoDate,
  itineraryJsonSchema,
  patchRequestSchema,
  storedDateForDay,
  tripCalendar,
  validateItineraryPayload,
} from '../../src/agents/core/itinerarySchema';
import { formatDurationMinutes, parseDurationMinutes } from '../../src/utils/duration';

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'agents', name), 'utf8'));
const dated = fixture('wb-itinerary-dated.json');
const month = fixture('wb-itinerary-month-only.json');

const datedTrip = dated.trip;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const issuesOf = (raw: unknown, trip = datedTrip) => {
  const result = validateItineraryPayload(raw, trip);
  return result.ok ? [] : result.issues.map((issue) => `${issue.path}: ${issue.message}`);
};
const base = () => ({ schema: 'wb-itinerary/v1', tripId: 'trip_dated', basedOnRevision: null, days: [] as any[] });
const item = (ref: string, extra: Record<string, unknown> = {}) => ({ ref, kind: 'note', title: `Item ${ref}`, ...extra });

describe('fixtures', () => {
  it('accepts the dated-trip fixture', () => {
    const result = validateItineraryPayload(dated.payload, datedTrip);
    expect(result).toMatchObject({ ok: true, itemCount: 6 });
  });

  it('accepts the month-only fixture', () => {
    expect(validateItineraryPayload(month.payload, month.trip)).toMatchObject({ ok: true, itemCount: 2 });
  });

  it.each(month.invalid as Array<{ why: string; patch: { days: unknown[] } }>)('rejects month-only payload: $why', ({ patch }) => {
    const payload = { ...clone(month.payload), ...patch };
    expect(validateItineraryPayload(payload, month.trip).ok).toBe(false);
  });
});

describe('trip calendar', () => {
  it('treats a trip with a month as month-only even though a placeholder start is stored', () => {
    expect(tripCalendar(month.trip)).toEqual({ mode: 'month', startDate: '2027-06-01', durationDays: 4 });
  });

  it('derives a dated calendar from the range', () => {
    expect(tripCalendar(datedTrip)).toEqual({ mode: 'dated', startDate: '2027-04-12', durationDays: 3 });
  });

  it('maps days to day numbers and back to stored dates', () => {
    const calendar = tripCalendar(datedTrip);
    expect(dayNumberOf({ date: '2027-04-14' }, calendar)).toBe(3);
    expect(storedDateForDay(3, calendar)).toBe('2027-04-14');
    expect(storedDateForDay(null, calendar)).toBe('');
    const monthCalendar = tripCalendar(month.trip);
    expect(dayNumberOf({ dayNumber: 4, date: null }, monthCalendar)).toBe(4);
    expect(storedDateForDay(4, monthCalendar)).toBe('2027-06-04');
  });

  it('does not depend on the server time zone', () => {
    expect(storedDateForDay(1, tripCalendar({ id: 't', startDate: new Date('2027-03-28T00:00:00Z'), endDate: '2027-03-30' }))).toBe('2027-03-28');
  });
});

describe('structural limits', () => {
  it('accepts exactly the per-day limit and rejects one more', () => {
    const ok = base(); ok.days = [{ date: '2027-04-12', items: Array.from({ length: ITINERARY_LIMITS.maxItemsPerDay }, (_, i) => item(`r${i}`)) }];
    expect(issuesOf(ok)).toEqual([]);
    const tooMany = clone(ok); tooMany.days[0].items.push(item('extra'));
    expect(issuesOf(tooMany).join()).toMatch(/items/);
  });

  it('rejects unknown fields at every level', () => {
    expect(issuesOf({ ...base(), surprise: 1 }).length).toBeGreaterThan(0);
    const inDay = base(); inDay.days = [{ date: '2027-04-12', items: [], mood: 'x' }];
    expect(issuesOf(inDay).length).toBeGreaterThan(0);
    const inItem = base(); inItem.days = [{ date: '2027-04-12', items: [item('a', { bogus: true })] }];
    expect(issuesOf(inItem).length).toBeGreaterThan(0);
  });

  it('rejects text over 2 KiB, counting bytes not characters', () => {
    const payload = base(); payload.days = [{ date: '2027-04-12', items: [item('a', { notes: 'é'.repeat(1025) })] }];
    expect(issuesOf(payload).join()).toMatch(/2048 bytes/);
    const fits = base(); fits.days = [{ date: '2027-04-12', items: [item('a', { notes: 'é'.repeat(1024) })] }];
    expect(issuesOf(fits)).toEqual([]);
  });

  it('rejects a payload over 256 KiB before parsing it', () => {
    const payload = { ...base(), summary: 'x'.repeat(ITINERARY_LIMITS.maxPayloadBytes) };
    expect(issuesOf(payload)[0]).toMatch(/bytes; the limit is 262144/);
  });

  it.each([
    ['a negative cost', { kind: 'activity', estimatedCost: -1 }],
    ['an infinite cost', { kind: 'activity', estimatedCost: Number.POSITIVE_INFINITY }],
    ['a bad currency', { kind: 'activity', estimatedCost: 3, estimatedCostCurrency: 'euro' }],
    ['a latitude out of range', { kind: 'place', location: { lat: 91, lng: 0 } }],
    ['a longitude out of range', { kind: 'place', location: { lat: 0, lng: 181 } }],
    ['a 12-hour time', { time: '9:30pm' }],
    ['time 24:00', { time: '24:00' }],
    ['an unknown activity type', { kind: 'activity', activityType: 'Sightseeing' }],
    ['an unknown kind', { kind: 'flight' }],
    ['an empty title', { title: '   ' }],
    ['a ref with spaces', { ref: 'my item' }],
  ])('rejects %s', (_label, extra) => {
    const payload = base(); payload.days = [{ date: '2027-04-12', items: [{ ...item('a'), ...extra }] }];
    expect(issuesOf(payload).length).toBeGreaterThan(0);
  });

  it('allows null to mean "clear" on optional fields', () => {
    const payload = base(); payload.days = [{ date: '2027-04-12', theme: null, items: [{ ref: 'a', kind: 'activity', title: 'A', time: null, notes: null, estimatedCost: null, location: null }] }];
    expect(issuesOf(payload)).toEqual([]);
  });
});

describe('trip-dependent rules', () => {
  it('requires dates inside the trip for a dated trip', () => {
    const outside = base(); outside.days = [{ date: '2027-04-15', items: [] }];
    expect(issuesOf(outside).join()).toMatch(/within the trip/);
    const missing = base(); missing.days = [{ dayNumber: 1, items: [] }];
    expect(issuesOf(missing).join()).toMatch(/date: is required/);
  });

  it('rejects impossible calendar dates', () => {
    expect(isIsoDate('2027-02-30')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
    const payload = base(); payload.days = [{ date: '2027-02-30', items: [] }];
    expect(issuesOf(payload).length).toBeGreaterThan(0);
  });

  it('requires dayNumber to agree with the date', () => {
    const payload = base(); payload.days = [{ dayNumber: 2, date: '2027-04-12', items: [] }];
    expect(issuesOf(payload).join()).toMatch(/must be 1/);
  });

  it('rejects the same day twice', () => {
    const payload = base(); payload.days = [{ date: '2027-04-12', items: [] }, { dayNumber: 1, date: '2027-04-12', items: [] }];
    expect(issuesOf(payload).join()).toMatch(/more than once/);
  });

  it('rejects duplicate refs across days and the unscheduled list', () => {
    const payload: any = base();
    payload.days = [{ date: '2027-04-12', items: [item('dup')] }];
    payload.unscheduled = [{ ref: 'dup', kind: 'activity', title: 'Again' }];
    expect(issuesOf(payload).join()).toMatch(/"dup" is used more than once/);
  });

  it('rejects a trip id that does not match', () => {
    expect(issuesOf({ ...base(), tripId: 'other' }).join()).toMatch(/does not match/);
  });

  it('only allows activities to be unscheduled', () => {
    const payload: any = base(); payload.unscheduled = [{ ref: 'n', kind: 'note', title: 'Note' }];
    expect(issuesOf(payload).length).toBeGreaterThan(0);
  });

  it('rejects asking to keep and remove the same live item', () => {
    const target = { type: 'activity', id: 'act_1' };
    const payload: any = base();
    payload.days = [{ date: '2027-04-12', items: [{ ...item('a'), wbTarget: target }] }];
    payload.removals = [{ wbTarget: target }];
    expect(issuesOf(payload).join()).toMatch(/both kept and removed/);
  });

  it('rejects duplicate open-question ids', () => {
    const payload: any = { ...base(), openQuestions: [{ id: 'q1', text: 'A?' }, { id: 'q1', text: 'B?' }] };
    expect(issuesOf(payload).join()).toMatch(/q1/);
  });

  it('counts at most 1,000 items across the whole payload', () => {
    const trip = { id: 'long', startMonth: 5, startDate: '2027-05-01', durationDays: 60 };
    const payload: any = { schema: 'wb-itinerary/v1', tripId: 'long', basedOnRevision: null, unscheduled: [] };
    payload.days = Array.from({ length: 26 }, (_, d) => ({ dayNumber: d + 1, items: Array.from({ length: 39 }, (_, i) => item(`d${d}i${i}`)) }));
    expect(validateItineraryPayload(payload, trip).ok).toBe(false);
    payload.days.pop();
    expect(validateItineraryPayload(payload, trip)).toMatchObject({ ok: true, itemCount: 975 });
  });
});

describe('patch operations', () => {
  it('accepts the five operations and bounds their number', () => {
    const request = {
      draftId: 'd1', basedOnRevision: 2, operationKey: 'op-12345678',
      operations: [
        { op: 'add_item', day: { dayNumber: 1 }, item: item('n1') },
        { op: 'update_item', ref: 'n1', set: { title: 'New' } },
        { op: 'move_item', ref: 'n1', toDay: 'unscheduled' },
        { op: 'set_day_theme', day: { date: '2027-04-12' }, theme: null },
        { op: 'remove_item', ref: 'n1' },
      ],
    };
    expect(patchRequestSchema.safeParse(request).success).toBe(true);
    const tooMany = { ...request, operations: Array.from({ length: 101 }, () => ({ op: 'remove_item', ref: 'x' })) };
    expect(patchRequestSchema.safeParse(tooMany).success).toBe(false);
  });
});

describe('duration text', () => {
  it.each([[180, '3h'], [150, '2h 30m'], [45, '45m'], [0, '0m']])('formats %d minutes as %s and reads it back', (minutes, textValue) => {
    expect(formatDurationMinutes(minutes)).toBe(textValue);
    expect(parseDurationMinutes(textValue)).toBe(minutes);
  });

  it('reads common spellings and rejects nonsense', () => {
    expect(parseDurationMinutes('1.5 hours')).toBe(90);
    expect(parseDurationMinutes('90 min')).toBe(90);
    expect(parseDurationMinutes('90')).toBe(90);
    expect(parseDurationMinutes('a while')).toBeNull();
    expect(parseDurationMinutes('48h')).toBeNull();
  });
});

describe('location.mapsUrl validation', () => {
  it.each([
    'https://maps.app.goo.gl/abc123XYZ',
    'https://goo.gl/maps/abc123XYZ',
    'https://www.google.com/maps/place/Louvre+Museum/@48.8606,2.3376,17z',
    'https://google.co.uk/maps/search/?api=1&query=Louvre',
    'https://maps.google.com/?q=48.8606,2.3376',
    'https://maps.google.co.jp/?q=Senso-ji',
  ])('accepts valid Google Maps URL %s', (mapsUrl) => {
    expect(isGoogleMapsUrl(mapsUrl)).toBe(true);
    const payload = {
      schema: 'wb-itinerary/v1',
      tripId: 't1',
      basedOnRevision: null,
      days: [{ date: '2027-04-12', items: [item('m1', { kind: 'activity', location: { name: 'Spot', mapsUrl } })] }],
    };
    expect(validateItineraryPayload(payload, { id: 't1', startDate: '2027-04-12', endDate: '2027-04-14' }).ok).toBe(true);
  });

  it.each([
    'http://maps.google.com/?q=Louvre',
    'javascript:alert(1)',
    'https://evil.example.com/maps/place/Louvre',
    'https://www.google.com/search?q=Louvre',
    'https://goo.gl/not-maps',
    'https://user:pass@maps.google.com/?q=Louvre',
    `https://maps.app.goo.gl/${'a'.repeat(1100)}`,
  ])('rejects disallowed URL %s', (mapsUrl) => {
    expect(isGoogleMapsUrl(mapsUrl)).toBe(false);
    const payload = {
      schema: 'wb-itinerary/v1',
      tripId: 't1',
      basedOnRevision: null,
      days: [{ date: '2027-04-12', items: [item('m1', { kind: 'activity', location: { name: 'Spot', mapsUrl } })] }],
    };
    expect(validateItineraryPayload(payload, { id: 't1', startDate: '2027-04-12', endDate: '2027-04-14' }).ok).toBe(false);
  });
});

describe('placeDetails validation', () => {
  it('accepts omitted, partial, or full optional placeDetails', () => {
    const trip = { id: 't1', startDate: '2027-04-12', endDate: '2027-04-14' };
    const minimal = {
      schema: 'wb-itinerary/v1', tripId: 't1', basedOnRevision: null,
      days: [{ date: '2027-04-12', items: [item('p1', { kind: 'activity', placeDetails: {} })] }],
    };
    const full = {
      schema: 'wb-itinerary/v1', tripId: 't1', basedOnRevision: null,
      days: [{ date: '2027-04-12', items: [item('p2', {
        kind: 'activity',
        placeDetails: {
          openingHours: '09:00-18:00; closed Tuesdays',
          neighborhood: 'Saint-Germain-des-Prés',
          transit: '2 min from Mabillon metro',
          rating: 4.6,
          reviewCount: 12400,
          priceTier: '$$',
          highlights: 'Iconic terrace seating; best before 09:00',
          bookingTips: 'Walk-ins only for terrace',
          websiteUrl: 'https://cafedeflore.fr/',
          phone: '+33 1 45 48 55 26',
          accessibility: 'Step-free patio',
          savedList: 'Paris Coffee',
        },
      })] }],
    };
    expect(validateItineraryPayload(minimal, trip).ok).toBe(true);
    expect(validateItineraryPayload(full, trip).ok).toBe(true);
  });

  it.each([
    { rating: 5.5 },
    { rating: -1 },
    { reviewCount: -5 },
    { reviewCount: 12.5 },
    { priceTier: 'expensive' },
    { websiteUrl: 'http://cafedeflore.fr' },
    { websiteUrl: 'javascript:alert(1)' },
    { unknownField: 'nope' },
  ])('rejects invalid placeDetails %j', (placeDetails) => {
    const trip = { id: 't1', startDate: '2027-04-12', endDate: '2027-04-14' };
    const payload = {
      schema: 'wb-itinerary/v1', tripId: 't1', basedOnRevision: null,
      days: [{ date: '2027-04-12', items: [item('p1', { kind: 'activity', placeDetails })] }],
    };
    expect(validateItineraryPayload(payload, trip).ok).toBe(false);
  });
});

describe('published JSON Schema', () => {
  it('matches the checked-in snapshot (change the schema on purpose, then update it)', () => {
    expect(itineraryJsonSchema()).toMatchSnapshot();
  });

  it('forbids unknown properties', () => {
    const schema = itineraryJsonSchema() as { additionalProperties?: unknown };
    expect(schema.additionalProperties).toBe(false);
  });
});
