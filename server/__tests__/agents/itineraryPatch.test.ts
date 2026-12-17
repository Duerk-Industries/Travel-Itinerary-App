import fs from 'fs';
import path from 'path';
import { applyPatchOperations, type PatchOperation } from '../../src/agents/core/itineraryPatch';
import { tripCalendar } from '../../src/agents/core/itinerarySchema';

// Plan 3.1: the pure patch engine behind revise_itinerary.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const calendar = tripCalendar({ id: 't', startDate: '2027-04-12', endDate: '2027-04-14' });
const base = () => JSON.parse(JSON.stringify(fixture.payload));
const run = (operations: PatchOperation[], allowEstimates = true, payload = base()) => applyPatchOperations(payload, operations, { calendar, allowEstimates });
const refsOf = (payload: any) => [...payload.days.flatMap((d: any) => d.items.map((i: any) => i.ref)), ...(payload.unscheduled ?? []).map((i: any) => i.ref)];

describe('applyPatchOperations', () => {
  it('does not change its input', () => {
    const input = base();
    const snapshot = JSON.stringify(input);
    run([{ op: 'set_day_theme', day: { date: '2027-04-12' }, theme: 'x' }], true, input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('adds at a position, creating a day the draft lacked', () => {
    const out = run([
      { op: 'add_item', day: { date: '2027-04-12' }, position: 0, item: { ref: 'first', kind: 'note', title: 'First' } as any },
      { op: 'add_item', day: { dayNumber: 3 }, item: { ref: 'late', kind: 'note', title: 'Late' } as any },
    ]);
    expect(out.days.find((d: any) => d.date === '2027-04-12').items[0].ref).toBe('first');
    expect(out.days.find((d: any) => d.dayNumber === 3 || d.date === '2027-04-14').items.map((i: any) => i.ref)).toContain('late');
  });

  it('moves an item to another day or to unscheduled, which clears its time', () => {
    const out = run([{ op: 'move_item', ref: 'itm_louvre', toDay: 'unscheduled' }]);
    expect(refsOf(out)).toContain('itm_louvre');
    expect(out.unscheduled.find((i: any) => i.ref === 'itm_louvre').time).toBeNull();
    expect(() => run([{ op: 'move_item', ref: 'itm_note_metro', toDay: 'unscheduled' }])).toThrow(/Only activities can be unscheduled/);
  });

  it('treats removing a live-linked item as an explicit removal and a draft-only item as a plain delete', () => {
    const payload = base();
    payload.days[0].items[0].wbTarget = { type: 'activity', id: 'live-1' };
    const out = run([{ op: 'remove_item', ref: 'itm_louvre' }, { op: 'remove_item', ref: 'itm_falafel' }], true, payload);
    expect(refsOf(out)).not.toContain('itm_louvre');
    expect(refsOf(out)).not.toContain('itm_falafel');
    expect(out.removals).toEqual([{ wbTarget: { type: 'activity', id: 'live-1' }, reason: null }]);
  });

  it('updates fields, clears one with null and refuses identity fields', () => {
    const out = run([{ op: 'update_item', ref: 'itm_louvre', set: { time: '11:00', notes: null } }]);
    const item = out.days[0].items.find((i: any) => i.ref === 'itm_louvre');
    expect(item.time).toBe('11:00');
    expect(item).not.toHaveProperty('notes');
    for (const field of ['ref', 'kind', 'wbTarget']) {
      expect(() => run([{ op: 'update_item', ref: 'itm_louvre', set: { [field]: 'x' } }])).toThrow(/cannot be changed/);
    }
  });

  it('drops estimates when the caller may not write them, and keeps stored ones', () => {
    const out = run([
      { op: 'update_item', ref: 'itm_louvre', set: { estimatedCost: 99, notes: 'kept' } },
      { op: 'add_item', day: { date: '2027-04-12' }, item: { ref: 'new', kind: 'place', title: 'New', estimatedCost: 5 } as any },
    ], false);
    const louvre = out.days[0].items.find((i: any) => i.ref === 'itm_louvre');
    expect(louvre.estimatedCost).toBe(22); // the stored estimate stays
    expect(louvre.notes).toBe('kept');
    expect(out.days[0].items.find((i: any) => i.ref === 'new')).not.toHaveProperty('estimatedCost');
  });

  it('rejects unknown refs and duplicate refs', () => {
    expect(() => run([{ op: 'update_item', ref: 'ghost', set: {} }])).toThrow(/no item "ghost"/);
    expect(() => run([{ op: 'add_item', day: { date: '2027-04-12' }, item: { ref: 'itm_louvre', kind: 'note', title: 'Dup' } as any }])).toThrow(/already used/);
  });
});
