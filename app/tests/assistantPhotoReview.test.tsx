import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import AssistantPhotoReview from '../components/AssistantPhotoReview';

it('lets the traveler edit a proposed location caption before applying it', async () => {
  const original = global.fetch;
  const suggestion = {id:'draft',date:'2027-04-03',assistant:'Test AI',caption:'Lisbon — Along the river',
    tags:['Waterfront'],existingCaption:'Original caption',existingTags:[],thumbnailUrl:null,available:true,dayCover:true};
  const fetchMock = jest.fn(async (_url:string, init?:RequestInit) => ({
    ok:true,json:async()=>init?.method==='POST' ? null : {suggestions:[suggestion]},
  } as Response));
  global.fetch = fetchMock as jest.Mock;
  const applied = jest.fn();
  try {
    const screen = render(<AssistantPhotoReview tripId="trip" backendUrl="https://test.example" headers={{Authorization:'Bearer test'}} onApplied={applied} />);
    fireEvent.press(screen.getByText('Review photo suggestions'));
    await screen.findByText('Current caption · Original caption');
    fireEvent.changeText(screen.getByLabelText('Suggested caption'),'Our evening on the Tagus');
    fireEvent.press(screen.getByText('Day cover selected'));
    fireEvent.press(screen.getByText('Apply to photo'));
    await waitFor(()=>expect(applied).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      action:'apply',edits:{caption:'Our evening on the Tagus',tags:['Waterfront'],dayCover:false},
    });
    expect(screen.getByText('No photo suggestions to review.')).toBeTruthy();
  } finally { global.fetch = original; }
});

