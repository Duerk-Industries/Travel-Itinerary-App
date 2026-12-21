import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import TripAssistantToolsDialog from '../components/TripAssistantToolsDialog';

jest.mock('../tabs/agentAccess', () => {
  const { Text } = require('react-native');
  return { TripAssistantsNotice: () => <Text>Assistant access notice</Text>, AskAssistantPanel: () => <Text>Ask assistant controls</Text> };
});
jest.mock('../components/DailyTripReview', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: ({ onOpenDraft }: { onOpenDraft: (id: string) => void }) => <Text onPress={() => onOpenDraft('latest-review')}>Daily review controls</Text> };
});
const props = { trip: { id: 'trip', name: 'Test trip' }, backendUrl: 'https://api.test', headers: {}, styles: {}, onClose: jest.fn(), onOpenDraft: jest.fn() };
beforeEach(() => jest.clearAllMocks());

it('opens ask controls separately from assistant access', () => {
  const view = render(<TripAssistantToolsDialog {...props} tool="assistant" />);
  expect(view.getByText('Ask about this trip')).toBeTruthy();
  expect(view.queryByText('Assistant access notice')).toBeNull();
  expect(view.getByText('Ask assistant controls')).toBeTruthy();
  expect(view.queryByText('Daily review controls')).toBeNull();
  fireEvent.press(view.getByLabelText('Close trip assistant popup'));
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

it('shows connected assistant access in its own popup', () => {
  const view = render(<TripAssistantToolsDialog {...props} tool="access" />);
  expect(view.getByText('Assistant access notice')).toBeTruthy();
  expect(view.queryByText('Ask assistant controls')).toBeNull();
  expect(view.queryByText('Daily review controls')).toBeNull();
});

it('keeps daily review separate and opens its latest draft', () => {
  const view = render(<TripAssistantToolsDialog {...props} tool="daily" />);
  expect(view.getByText('Daily trip review')).toBeTruthy();
  expect(view.queryByText('Assistant access notice')).toBeNull();
  fireEvent.press(view.getByText('Daily review controls'));
  expect(props.onOpenDraft).toHaveBeenCalledWith('latest-review');
});
