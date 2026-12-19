import fs from 'fs';
import path from 'path';
import { diffAgainstLive, proposedFields } from '../../src/agents/core/itineraryDiff';
import { tripCalendar } from '../../src/agents/core/itinerarySchema';
import { liveToWbItinerary, normalizeName, projectLive } from '../../src/agents/core/liveProjection';
import type { LiveTripRaw } from '../../src/agents/store/draftStoreTypes';
import type { Activity, ItineraryDetail, Trip, WbItinerary, WbTarget } from '../../src/types';

// Plan task 1.12: the pure diff engine and live projection, table-driven. No database.

const trip: Trip = { id: 'trip_1', groupId: 'g', name: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14', startMonth: null, durationDays: 3, currency: 'EUR', createdAt: '2026-01-01' };
const calendar = tripCalendar(trip);

const activity = (over: Partial<Activity>): Activity => ({
  id: 'act_1', userId: 'u', tripId: trip.id, status: 'Proposed', activityType: 'Ticketed Attraction', date: '2027-04-12',
  name: 'Louvre Museum', startLocation: '', startTime: '09:30', duration: '3h', cost: 0, bookedOn: '', reference: '', notes: '',
  paidBy: [], travelerIds: [], createdAt: '2026-01-01', ...over,
});
const detail = (over: Partial<ItineraryDetail>): ItineraryDetail => ({ id: 'det_1', itineraryId: 'it_1', day: 1, activity: 'Note', kind: 'note', position: 0, checklistItems: [], ...over });
const raw = (activities: Activity[], details: ItineraryDetail[] = [], themes: Record<string, string> | null = null, guide: string | null = null): LiveTripRaw => ({
  trip,
  itinerary: { id: 'it_1', userId: 'u', tripId: trip.id, destination: 'Paris', days: 3, createdAt: '2026-01-01', dayThemes: themes, planMarkdown: guide },
  activities,
  details,
});

const payload = (days: WbItinerary['days'], extra: Partial<WbItinerary> = {}): WbItinerary => ({
  schema: 'wb-itinerary/v1', tripId: trip.id, basedOnRevision: null, days, ...extra,
});
const louvreItem = (over: Record<string, unknown> = {}) => ({
  ref: 'louvre', kind: 'activity' as const, title: 'Louvre Museum', time: '09:30', durationMinutes: 180, activityType: 'Ticketed Attraction' as const, ...over,
});
const target = (id = 'act_1'): WbTarget => ({ type: 'activity', id });

const diff = (p: WbItinerary, live: LiveTripRaw, base: LiveTripRaw = live, lineage: Record<string, string> = {}, lineageTargets = new Map<string, WbTarget>()) =>
  diffAgainstLive({
    draftId: 'd1',
    revision: { revision: 1, payload: p, lineage, baseSnapshot: projectLive(base) },
    live: projectLive(live),
    calendar,
    lineageTargets,
  });

describe('liveProjection', () => {
  it('hides legacy generator lines that duplicate an activity and shows the rest as notes', () => {
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/live-projection-legacy-duplicates.json'), 'utf8'));
    const t = { ...trip, ...fx.trip };
    const projection = projectLive({
      trip: t,
      itinerary: { id: 'it', userId: '', tripId: t.id, destination: 'x', days: 2, createdAt: '' },
      activities: fx.live.activities.map((a: Partial<Activity>) => activity({ ...a, tripId: t.id })),
      details: fx.live.itineraryDetails.map((d: Partial<ItineraryDetail>) => detail({ ...d })),
    });
    const keys = projection.items.map((item) => `${item.target.type}:${item.target.id}`);
    for (const hidden of fx.expectedProjection.hiddenDetailIds) expect(keys).not.toContain(`itinerary_detail:${hidden}`);
    const det2 = projection.items.find((item) => item.target.id === 'det_2')!;
    expect(det2.fields.kind).toBe('note');
    expect(det2.legacyActivityLine).toBe(true);
    // Booked: no longer locked, but every change to it needs a person (see diffAgainstLive below).
    const act2 = projection.items.find((item) => item.target.id === 'act_2')!;
    expect(act2.protected).toBe(false);
    expect(act2.status).toBe('Booked');
    const wb = liveToWbItinerary(projection);
    const text = JSON.stringify(wb);
    for (const secret of ['CONF-123']) expect(text).not.toContain(secret);
    expect(text).not.toContain('"cost"');
  });

  it('never shows a month-only placeholder date', () => {
    const month = { ...trip, startDate: '2027-06-01', endDate: '2027-06-04', startMonth: 6, durationDays: 4 };
    const wb = liveToWbItinerary(projectLive({ ...raw([activity({ date: '2027-06-02' })]), trip: month }));
    expect(wb.days.every((day) => day.date === null)).toBe(true);
    expect(wb.days[1].items[0].title).toBe('Louvre Museum');
  });

  it('changes the planning revision when the live trip changes, and only then', () => {
    const a = projectLive(raw([activity({})]));
    expect(projectLive(raw([activity({})])).planningRevision).toBe(a.planningRevision);
    expect(projectLive(raw([activity({ notes: 'x' })])).planningRevision).not.toBe(a.planningRevision);
  });

  it('normalizes names for duplicate detection', () => {
    expect(normalizeName('  Café  KITSUNÉ. ')).toBe('cafe kitsune');
  });
});

describe('diffAgainstLive', () => {
  const day1 = (items: unknown[], extra: Record<string, unknown> = {}) => [{ dayNumber: 1, date: '2027-04-12', items, ...extra }] as WbItinerary['days'];

  it.each([
    ['a new item is an add', payload(day1([louvreItem()])), raw([]), ['add']],
    ['an identical targeted item is a no-op', payload(day1([louvreItem({ wbTarget: target() })])), raw([activity({})]), []],
    ['a changed field is an update', payload(day1([louvreItem({ wbTarget: target(), notes: 'Go early' })])), raw([activity({})]), ['update']],
    ['an omitted field is no change', payload(day1([{ ref: 'louvre', kind: 'activity', title: 'Louvre Museum', wbTarget: target() }])), raw([activity({ notes: 'keep me', startTime: '11:00' })]), []],
    ['a moved day is an update marked moved', payload([{ dayNumber: 2, date: '2027-04-13', items: [louvreItem({ wbTarget: target() })] }]), raw([activity({})]), ['update']],
    ['omission never removes', payload(day1([])), raw([activity({})]), []],
    ['an explicit removal is a remove', payload(day1([]), { removals: [{ wbTarget: target() }] }), raw([activity({})]), ['remove']],
    ['a removal of a missing item is a no-op', payload(day1([]), { removals: [{ wbTarget: target('gone') }] }), raw([]), []],
    ['an unknown target is a conflict', payload(day1([louvreItem({ wbTarget: target('nope') })])), raw([]), ['conflict']],
    ['a kind mismatch is a conflict', payload(day1([{ ref: 'n', kind: 'note', title: 'x', wbTarget: target() }])), raw([activity({})]), ['conflict']],
  ])('%s', (_name, p, live, kinds) => {
    expect(diff(p, live).operations.map((op) => op.kind)).toEqual(kinds);
  });

  it('marks moves and keeps day changes as a field change', () => {
    const ops = diff(payload([{ dayNumber: 2, date: '2027-04-13', items: [louvreItem({ wbTarget: target() })] }]), raw([activity({})])).operations;
    expect(ops[0].moved).toBe(true);
    expect(ops[0].changes).toEqual([{ field: 'day', from: 1, to: 2 }]);
  });

  it('lets a later human edit win when the draft did not change that field', () => {
    const base = raw([activity({ notes: 'old' })]);
    const live = raw([activity({ notes: 'human edit' })]);
    expect(diff(payload(day1([louvreItem({ wbTarget: target(), notes: 'old' })])), live, base).operations).toEqual([]);
  });

  it('reports a concurrent edit of the same field as a selectable conflict', () => {
    const base = raw([activity({ notes: 'old' })]);
    const live = raw([activity({ notes: 'human edit' })]);
    const [op] = diff(payload(day1([louvreItem({ wbTarget: target(), notes: 'draft edit' })])), live, base).operations;
    expect(op.kind).toBe('conflict');
    expect(op.conflict).toEqual({ reason: 'CONCURRENT_EDIT', fields: ['notes'] });
    expect(op.changes).toEqual([{ field: 'notes', from: 'human edit', to: 'draft edit', base: 'old' }]);
    expect(op.selectable).toBe(true);
  });

  it.each(['Completed', 'Cancelled'] as const)('never changes a %s item', (status) => {
    const [op] = diff(payload(day1([louvreItem({ wbTarget: target(), notes: 'x' })])), raw([activity({ status })])).operations;
    expect(op.conflict?.reason).toBe('PROTECTED');
    expect(op.selectable).toBe(false);
  });

  it('changes a Booked item only when a person applies it', () => {
    const [op] = diff(payload(day1([louvreItem({ wbTarget: target(), notes: 'x' })])), raw([activity({ status: 'Booked' })])).operations;
    expect(op.kind).toBe('update');
    expect(op.selectable).toBe(true);
    expect(op.requiresHuman).toBe(true);
    expect(op.humanReason).toBe('booking');
  });

  it('never removes a Booked item', () => {
    const p = payload(day1([]), { removals: [{ wbTarget: target() }] });
    const [op] = diff(p, raw([activity({ status: 'Booked' })])).operations;
    expect(op.conflict?.reason).toBe('PROTECTED');
    expect(op.selectable).toBe(false);
  });

  it('only moves status between Proposed and Needs Booking', () => {
    const [op] = diff(payload(day1([louvreItem({ wbTarget: target(), needsBooking: true })])), raw([activity({})])).operations;
    expect(op.changes).toEqual([{ field: 'needsBooking', from: false, to: true }]);
  });

  it('treats an item resolved through lineage as already applied', () => {
    const p = payload(day1([louvreItem()]));
    const live = raw([activity({ id: 'act_9' })]);
    const ops = diff(p, live, raw([]), { louvre: 'lin_1' }, new Map([['lin_1', target('act_9')]])).operations;
    expect(ops).toEqual([]);
  });

  it('reports a lineage item deleted from the live trip', () => {
    const ops = diff(payload(day1([louvreItem()])), raw([]), raw([]), { louvre: 'lin_1' }, new Map([['lin_1', target('act_9')]])).operations;
    expect(ops[0].conflict?.reason).toBe('DELETED_IN_LIVE');
  });

  it('hints at a possible duplicate without matching it', () => {
    const [op] = diff(payload(day1([louvreItem({ ref: 'other' })])), raw([activity({})])).operations;
    expect(op.kind).toBe('add');
    expect(op.possibleDuplicateOf).toEqual(target());
  });

  it('diffs themes, the guide and checklists', () => {
    const live = raw([], [detail({ id: 'chk', kind: 'checklist', activity: 'Bag', checklistItems: [{ id: 'c1', detailId: 'chk', position: 0, label: 'Water', createdAt: '' }] })], { 1: 'Old theme' }, 'Old guide');
    const p = payload(day1([{ ref: 'bag', kind: 'checklist', title: 'Bag', entries: ['Water', 'Tickets'], wbTarget: { type: 'itinerary_detail', id: 'chk' } }], { theme: 'New theme' }), { tripGuideMarkdown: 'New guide' });
    const ops = diff(p, live).operations;
    expect(ops.map((op) => op.kind).sort()).toEqual(['set_guide', 'set_theme', 'update']);
    expect(ops.find((op) => op.kind === 'update')!.changes).toEqual([{ field: 'entries', from: ['Water'], to: ['Water', 'Tickets'] }]);
  });

  it('gives identical content the same operation id and changed content a new one', () => {
    const p = payload(day1([louvreItem({ wbTarget: target(), notes: 'x' })]));
    const a = diff(p, raw([activity({})])).operations[0].id;
    expect(diff(p, raw([activity({})])).operations[0].id).toBe(a);
    expect(diff(p, raw([activity({ startLocation: 'elsewhere', notes: 'y' })])).operations[0].id).not.toBe(a);
  });

  it('keeps "not disclosed" estimates distinct from zero', () => {
    const omitted = proposedFields(louvreItem() as never, 1, 0);
    expect(omitted.estimatedCost).toBeUndefined();
    const zero = proposedFields(louvreItem({ estimatedCost: 0 }) as never, 1, 0);
    expect(zero.estimatedCost).toBe(0);
  });

  it('appends location.mapsUrl into notes cleanly without duplicating it', () => {
    const mapsUrl = 'https://maps.app.goo.gl/louvre123';
    expect(proposedFields(louvreItem({ location: { name: 'Louvre', mapsUrl } }) as never, 1, 0).notes)
      .toBe(`Google Maps: ${mapsUrl}`);
    expect(proposedFields(louvreItem({ notes: 'Open 9-18', location: { name: 'Louvre', mapsUrl } }) as never, 1, 0).notes)
      .toBe(`Open 9-18\nGoogle Maps: ${mapsUrl}`);
    expect(proposedFields(louvreItem({ notes: `See ${mapsUrl}`, location: { name: 'Louvre', mapsUrl } }) as never, 1, 0).notes)
      .toBe(`See ${mapsUrl}`);
    expect(proposedFields(louvreItem({ location: { name: 'Louvre' } }) as never, 1, 0).notes).toBeUndefined();
  });

  it('formats only filled-in placeDetails into notes and omits every unfilled field', () => {
    const partial = proposedFields(louvreItem({
      notes: 'Try the hot chocolate.',
      location: { name: 'Cafe de Flore', mapsUrl: 'https://maps.app.goo.gl/flore' },
      placeDetails: {
        openingHours: '07:30-01:30 daily',
        neighborhood: 'Saint-Germain-des-Prés',
        rating: 4.3,
        reviewCount: 15200,
        priceTier: '$$$',
        transit: null,
        phone: '   ',
        websiteUrl: undefined,
      },
    }) as never, 1, 0).notes;
    expect(partial).toBe([
      'Try the hot chocolate.',
      'Rating: 4.3★ (15,200 reviews) · $$$',
      'Hours: 07:30-01:30 daily',
      'Neighborhood: Saint-Germain-des-Prés',
      'Google Maps: https://maps.app.goo.gl/flore',
    ].join('\n'));
    expect(partial).not.toMatch(/Transit|Phone|Website|Highlights|Booking tips|Accessibility|Saved list/);

    // Empty or all-null placeDetails leaves notes untouched (undefined stays undefined).
    expect(proposedFields(louvreItem({ placeDetails: { transit: null, phone: '' } }) as never, 1, 0).notes).toBeUndefined();

    // Price tier alone uses a clean label without rating.
    expect(proposedFields(louvreItem({ placeDetails: { priceTier: 'Free', savedList: 'Must See' } }) as never, 1, 0).notes)
      .toBe('Price tier: Free\nSaved list: Must See');
  });
});
