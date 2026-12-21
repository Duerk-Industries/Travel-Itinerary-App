import { normalizeFlightFromApi } from '../tabs/transfers';
import { normalizeLodgingFromApi } from '../tabs/lodging';
import { normalizeCarRentalFromApi } from '../tabs/carRentals';
import { normalizeActivityFromApi } from '../tabs/activities';
import { formatFlightDetails, formatLodgingDetails, formatTourDetails } from '../utils/overviewBuilder';
import { formatRentalDetails } from '../utils/carRentalDetails';
import { visiblePlanningDetails } from '../utils/planningPrivacy';

it('preserves redaction through API normalization and avoids invented booking details', () => {
  const raw = { id: 'item', tripId: 'trip', privateFieldsHidden: true, status: 'Booked', name: 'Place', date: '2099-01-01' };
  const cases = [
    formatFlightDetails(normalizeFlightFromApi(raw)),
    formatLodgingDetails(normalizeLodgingFromApi(raw)),
    formatTourDetails(normalizeActivityFromApi(raw)),
    formatRentalDetails(normalizeCarRentalFromApi(raw)),
  ];
  for (const rows of cases) {
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some(row => /cost|reference|booked on|refund|rooms|prepaid|notes/i.test(row.label))).toBe(false);
  }
});

it('preserves genuine zero costs for members, including read-only offline views', () => {
  const rows = formatFlightDetails(normalizeFlightFromApi({ id: 'flight', cost: 0, bookingReference: 'MEMBER-REFERENCE' }));
  expect(rows.find(row => row.label === 'Cost')?.value).toContain('0.00');
  expect(rows.find(row => row.label === 'Booking Reference')?.value).toBe('MEMBER-REFERENCE');
  expect(visiblePlanningDetails(undefined, [{ label: 'Cost', value: '0.00' }])).toHaveLength(1);
});
