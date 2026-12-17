/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { Platform } from 'react-native';
import { render, fireEvent, within, waitFor } from '@testing-library/react-native';
import LodgingTab, { formatShortDate } from '../tabs/LodgingTab';
import type { Lodging } from '../tabs/lodging';
import { getAppTheme } from '../theme/theme';

const styles = {
    card: {},
    row: {},
    sectionTitle: {},
    button: {},
    roundButton: {},
    buttonText: {},
    table: {},
    tableHeader: {},
    tableHeaderCell: {},
    tableRow: {},
    tableCell: {},
    tableScroll: {},
    tableScrollContent: {},
    modalOverlay: {},
    modalCard: {},
    input: {},
    modalRow: {},
    modalField: {},
    modalLabel: {},
    helperText: {},
    payerBox: {},
    payerChips: {},
    payerChip: {},
    removeText: {},
    payerOptions: {},
    smallButton: {},
    dangerButton: {},
    dangerButtonText: {},
    linkText: {},
    cellText: {},
    detailRow: {},
    detailLabel: {},
    detailValue: {},
};

const mockLodgings: Lodging[] = [
    { id: 'l1', userId: 'u1', tripId: 't1', status: 'Booked', name: 'Hotel 1', checkInDate: '2025-01-01', checkOutDate: '2025-01-05', rooms: '1', refundBy: '', totalCost: '400', costPerNight: '100', address: '123 Main St', paidBy: ['m1'], travelerIds: ['m1'] },
    { id: 'l2', userId: 'u1', tripId: 't1', status: 'Booked', name: 'Hotel 2', checkInDate: '2025-01-05', checkOutDate: '2025-01-10', rooms: '2', refundBy: '', totalCost: '1000', costPerNight: '100', address: '456 Oak Ave', paidBy: ['m2'], travelerIds: ['m1', 'm2'] },
];

const groupMembers = [
    { id: 'm1', firstName: 'John', lastName: 'Doe', email: 'john@doe.com', status: 'active' as const },
    { id: 'm2', firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com', status: 'active' as const },
];

const formatMemberName = (member: any) => `${member.firstName} ${member.lastName}`;
const payerName = (id: string) => groupMembers.find(m => m.id === id)?.firstName ?? 'Unknown';

describe('LodgingTab', () => {
    const trip = { id: 't1', startDate: '2025-01-01' };

    it('opens web row details with edit/delete actions and hides the Actions column until editing', () => {
        const originalOS = Platform.OS;
        Platform.OS = 'web';
        try {
            const view = render(<LodgingTab backendUrl="" jsonHeaders={{}} requestHeaders={{}} trip={trip}
                lodgings={mockLodgings} groupMembers={groupMembers} defaultPayerId="m1" styles={styles}
                onRefreshLodgings={() => {}} onOpenMap={() => {}} formatMemberName={formatMemberName} payerName={payerName} />);
            expect(view.queryByText('Actions')).toBeNull();
            fireEvent.press(view.getByTestId('lodging-row-l1'));
            const details = view.getByTestId('lodging-details-dialog');
            expect(within(details).getByText('Edit')).toBeTruthy();
            fireEvent.press(within(details).getByText('Delete'));
            expect(view.getByText('Delete Lodging')).toBeTruthy();
            view.unmount();
        } finally { Platform.OS = originalOS; }
    });

    it('renders the lodging table correctly', () => {
        const { getByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        const tableScroll = getByTestId('lodging-table-horizontal-scroll');
        expect(tableScroll.props.horizontal).toBe(true);
        expect(tableScroll.props.nestedScrollEnabled).toBe(true);
        expect(tableScroll.props.showsHorizontalScrollIndicator).toBe(false);
        expect(tableScroll.props.directionalLockEnabled).toBe(true);
        const row1 = getByTestId('lodging-row-l1');
        expect(within(row1).getByText('Hotel 1')).toBeTruthy();
        expect(within(row1).getByText(formatShortDate('2025-01-01'))).toBeTruthy();
        expect(within(row1).getByText(formatShortDate('2025-01-05'))).toBeTruthy();

        const row2 = getByTestId('lodging-row-l2');
        expect(within(row2).getByText('Hotel 2')).toBeTruthy();
        expect(within(row2).getByText(formatShortDate('2025-01-05'))).toBeTruthy();
        expect(within(row2).getByText(formatShortDate('2025-01-10'))).toBeTruthy();
    });

    it('opens the add dialog when add button is clicked', () => {
        const { getByText, getByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(getByTestId('lodging-add'));
        const dialog = getByTestId('lodging-editor-dialog');
        expect(within(dialog).getByText('Add Lodging')).toBeTruthy();
    });

    it('opens native date pickers for check-in and check-out while adding lodging', () => {
        const theme = getAppTheme('dark', 'light');
        const { getByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                theme={theme}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(getByTestId('lodging-add'));
        fireEvent.press(getByTestId('lodging-check-in-date'));
        const checkInPicker = getByTestId('native-date-time-picker');
        expect(checkInPicker).toBeTruthy();
        expect(checkInPicker.props.themeVariant).toBe('dark');
        expect(checkInPicker.props.textColor).toBe(theme.colors.text);
        fireEvent.press(getByTestId('lodging-check-in-date-cancel'));

        fireEvent.press(getByTestId('lodging-check-out-date'));
        expect(getByTestId('native-date-time-picker')).toBeTruthy();
        fireEvent.press(getByTestId('lodging-check-out-date-cancel'));
    });

    it('opens the details dialog when a lodging is clicked', () => {
        const { getByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(within(getByTestId('lodging-row-l1')).getByText('Hotel 1'));
        const dialog = getByTestId('lodging-details-dialog');
        expect(within(dialog).getByText('Hotel 1')).toBeTruthy();
        expect(within(dialog).getByText('Edit')).toBeTruthy();
        expect(within(dialog).getByText('Delete')).toBeTruthy();
    });

    it('opens the edit dialog from the details dialog', () => {
        const { getByTestId, queryByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(within(getByTestId('lodging-row-l1')).getByText('Hotel 1'));
        const detailsDialog = getByTestId('lodging-details-dialog');
        fireEvent.press(within(detailsDialog).getByText('Edit'));

        expect(queryByTestId('lodging-details-dialog')).toBeNull();
        const editDialog = getByTestId('lodging-editor-dialog');
        expect(within(editDialog).getByText('Lodging Details')).toBeTruthy();
    });

    it('shows delete confirmation when delete is clicked', async () => {
        const { getByTestId, toJSON } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(within(getByTestId('lodging-row-l1')).getByText('Hotel 1'));
        const detailsDialog = getByTestId('lodging-details-dialog');
        fireEvent.press(within(detailsDialog).getByText('Delete'));
        await waitFor(() => {
            expect(JSON.stringify(toJSON())).toContain('Are you sure you want to delete Hotel 1?');
        });
    });

    it('opens the edit dialog when any non-name cell in a row is clicked', () => {
        const { getByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(within(getByTestId('lodging-row-l1')).getByText(formatShortDate('2025-01-01')));
        expect(getByTestId('lodging-editor-dialog')).toBeTruthy();
    });

    it('does not open the edit dialog on row tap when featureTapToEditTables is disabled', () => {
        // Kill-switch coverage for implementation-plan-ux-remediation.md Initiative A.
        const { getByTestId, queryByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
                featureTapToEditTables={false}
            />
        );

        fireEvent.press(within(getByTestId('lodging-row-l1')).getByText(formatShortDate('2025-01-01')));
        expect(queryByTestId('lodging-editor-dialog')).toBeNull();
    });

    it('opens the sortable editable lodging grid', () => {
        const { getByTestId, getByText } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(getByTestId('lodging-table-edit'));
        expect(getByTestId('lodging-table-save')).toBeTruthy();
        expect(getByText('Check-In')).toBeTruthy();
    });

    it('opens a native date picker from the editable lodging grid', () => {
        const { getByTestId, getByText } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
            />
        );

        fireEvent.press(getByTestId('lodging-table-edit'));
        fireEvent.press(getByTestId('grid-checkInDate-l1'));
        expect(getByTestId('native-date-time-picker')).toBeTruthy();
        fireEvent.press(getByTestId('grid-checkInDate-l1-done'));
    });

    it('updates paid by and saves the lodging', async () => {
        const originalFetch = global.fetch;
        const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as any);
        (global as any).fetch = fetchMock;

        try {
            const onRefreshLodgings = jest.fn();

            const { getByTestId, getAllByText, getByText } = render(
                <LodgingTab
                    backendUrl="http://example.com"
                    jsonHeaders={{ 'Content-Type': 'application/json' }}
                    requestHeaders={{}}
                    trip={trip}
                    lodgings={mockLodgings}
                    groupMembers={groupMembers}
                    defaultPayerId="m1"
                    styles={styles}
                    onRefreshLodgings={onRefreshLodgings}
                    onOpenMap={() => { }}
                    formatMemberName={formatMemberName}
                    payerName={payerName}
                />
            );

            fireEvent.press(within(getByTestId('lodging-row-l1')).getByText('Edit'));
            const editDialog = getByTestId('lodging-editor-dialog');
            expect(within(editDialog).getByText('Lodging Details')).toBeTruthy();

            fireEvent.press(within(editDialog).getByLabelText('Payer'));
            fireEvent.press(getByTestId('lodging-payer-option-m2'));

            fireEvent.press(getByText('Save'));

            await waitFor(() => expect(fetchMock).toHaveBeenCalled());
            const [url, options] = fetchMock.mock.calls[0];
            expect(String(url)).toContain('/api/lodgings/l1');
            expect(options.method).toBe('PUT');
            const payload = JSON.parse(options.body);
            expect(payload.paidBy).toEqual(['m2']);
            expect(onRefreshLodgings).toHaveBeenCalled();
        } finally {
            (global as any).fetch = originalFetch;
        }
    });

    it('renders followed-trip lodging as view only', () => {
        const { getByTestId, queryByTestId } = render(
            <LodgingTab
                backendUrl=""
                jsonHeaders={{}}
                requestHeaders={{}}
                trip={trip}
                lodgings={mockLodgings}
                groupMembers={groupMembers}
                defaultPayerId="m1"
                styles={styles}
                onRefreshLodgings={() => { }}
                onOpenMap={() => { }}
                formatMemberName={formatMemberName}
                payerName={payerName}
                readOnly
            />
        );

        expect(queryByTestId('lodging-add')).toBeNull();
        expect(queryByTestId('lodging-edit-l1')).toBeNull();
        expect(queryByTestId('lodging-delete-l1')).toBeNull();

        fireEvent.press(within(getByTestId('lodging-row-l1')).getByText('Hotel 1'));
        const dialog = getByTestId('lodging-details-dialog');
        expect(within(dialog).queryByText('Edit')).toBeNull();
        expect(within(dialog).queryByText('Delete')).toBeNull();
    });
});
