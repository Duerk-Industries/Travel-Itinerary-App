/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ActivityTab, type Tour } from '../tabs/activities';

const styles = {
  card: {},
  sectionHeaderRow: {},
  sectionTitle: {},
  button: {},
  roundButton: {},
  buttonText: {},
  tableScroll: {},
  tableScrollContent: {},
  table: {},
  tableRow: {},
  tableHeader: {},
  cell: {},
  lastCell: {},
  headerText: {},
  actionCell: {},
  smallButton: {},
  dangerButton: {},
  dangerButtonText: {},
  cellText: {},
  flightTitle: {},
  helperText: {},
  modalOverlay: {},
  passengerOverlayBackdrop: {},
  modalCard: {},
  modalLabel: {},
  modalRow: {},
  linkText: {},
};

const tour: Tour = {
  id: 'tour-1',
  status: 'Proposed',
  activityType: 'Tour',
  date: '2026-09-02',
  name: 'Walking Tour',
  startLocation: 'Old Town',
  startTime: '10:00',
  duration: '2h',
  cost: '40',
  freeCancelBy: '',
  bookedOn: '',
  reference: 'TOUR1',
  notes: 'Meet at the fountain.',
  paidBy: ['member-1'],
  travelerIds: ['member-1'],
  netVotes: 0,
  userVote: null,
  averageRating: null,
  ratingCount: 0,
  userStars: null,
};

const groupMembers = [
  { id: 'member-1', firstName: 'Bryan', lastName: 'Traveler', email: 'bryan@example.com', status: 'active' as const },
];

test.each([false, true])('redacted activities do not invent costs or booking details (standard dialog: %s)', featureStandardizedItemDialogs => {
  const view = render(<ActivityTab backendUrl="http://localhost" userToken="token" activeTripId="trip-1" groupMembers={[]}
    setTours={jest.fn()} defaultPayerId={null} formatMemberName={member => member.id} jsonHeaders={{}}
    tours={[{ ...tour, privateFieldsHidden: true, cost: '', reference: '', notes: '', paidBy: [], travelerIds: [] }]}
    payerName={() => 'Member'} payerTotals={{}} toursTotal={0} styles={styles} fetchTours={jest.fn().mockResolvedValue(undefined)}
    featureStandardizedItemDialogs={featureStandardizedItemDialogs} readOnly />);
  expect(view.getByText('Booking details are private to travelers.')).toBeTruthy();
  expect(view.queryByText(/Total activity cost:/)).toBeNull();
  fireEvent.press(view.getByTestId('activity-details-tour-1'));
  expect(view.queryByText('Cost')).toBeNull();
  expect(view.queryByText('Reference')).toBeNull();
  expect(view.queryByText('Description')).toBeNull();
  expect(view.queryByText('Attendees')).toBeNull();
});

describe('ActivityTab read-only mode', () => {
  test('removes add, edit, and delete controls for followed trips', () => {
    const { getByTestId, getByText, queryByTestId } = render(
      <ActivityTab
        backendUrl="http://localhost"
        userToken={null}
        activeTripId="trip-1"
        tours={[tour]}
        setTours={jest.fn()}
        defaultPayerId="member-1"
        payerName={() => 'Bryan Traveler'}
        formatMemberName={(member) => `${member.firstName} ${member.lastName}`}
        groupMembers={groupMembers}
        jsonHeaders={{}}
        payerTotals={{ 'member-1': 40 }}
        toursTotal={40}
        styles={styles as any}
        fetchTours={jest.fn().mockResolvedValue(undefined)}
        readOnly
      />
    );

    expect(queryByTestId('activity-add')).toBeNull();
    expect(queryByTestId('activity-edit-tour-1')).toBeNull();
    expect(queryByTestId('activity-delete-tour-1')).toBeNull();

    fireEvent.press(getByTestId('activity-details-tour-1'));

    expect(getByTestId('activity-details-modal')).toBeTruthy();
    expect(getByText('View only')).toBeTruthy();
    expect(queryByTestId('activity-details-edit-tour-1')).toBeNull();
    expect(queryByTestId('activity-details-delete-tour-1')).toBeNull();
  });
});
