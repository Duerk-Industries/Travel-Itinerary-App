/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { BlogJournalDetailsEditor, parseFactNumber } from '../components/BlogJournalDetails';

describe('BlogJournalDetailsEditor', () => {
  it('turns typed numbers into ones the server accepts', () => {
    expect(parseFactNumber('durationMinutes', '1.5')).toBe(2);
    expect(parseFactNumber('durationMinutes', '0.2')).toBe(1);
    expect(parseFactNumber('elevationGainM', '120.4')).toBe(120);
    expect(parseFactNumber('elevationGainM', '0')).toBe(0);
    expect(parseFactNumber('distanceKm', '7,5')).toBe(7.5);
    for (const text of ['', ' ', '0', '-3', 'far']) expect(parseFactNumber('distanceKm', text)).toBeUndefined();
  });

  it('says when an attached item has left the itinerary, and removing it clears the warning', () => {
    const onChange = jest.fn();
    const kept = { kind: 'activity' as const, sourceId: 'a', label: 'Harbor walk' };
    const gone = { kind: 'activity' as const, sourceId: 'b', label: 'Cancelled tour' };
    const editor = (facts: typeof kept[]) => <BlogJournalDetailsEditor value={{ recap: false, facts }} choices={[kept]} onChange={onChange} />;
    const view = render(editor([kept, gone]));
    expect(view.getAllByText(/no longer in the itinerary/)).toHaveLength(1);
    fireEvent.press(view.getByText('Remove Cancelled tour'));
    expect(onChange).toHaveBeenCalledWith({ recap: false, facts: [kept] });
    view.rerender(editor([kept]));
    expect(view.queryByText(/no longer in the itinerary/)).toBeNull();
  });
});
