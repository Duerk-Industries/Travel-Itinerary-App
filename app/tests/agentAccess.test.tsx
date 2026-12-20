import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ShareRequestReview, TripAssistantAccess, TripAssistantsNotice } from '../tabs/agentAccess';
import { buildStyles, getAppTheme } from '../theme/theme';

const styles = buildStyles(getAppTheme('light', 'light'));
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const request = (over: any = {}) => ({
  id: 'abcdef12', tripId: 't1', mode: 'invites', status: 'pending', clientName: 'Claude', planningRevision: 'rev1',
  expiresAt: '2027-01-01T00:00:00.000Z', receipt: null,
  recipients: [{ email: 'a@example.com', role: 'member' }], ...over,
});
const fetchMock = () => (global as any).fetch as jest.Mock;

describe('ShareRequestReview', () => {
  beforeEach(() => { (global as any).fetch = jest.fn(); });
  const open = () => render(<ShareRequestReview backendUrl="http://x" headers={{ Authorization: 'Bearer t' }} styles={styles} onClose={jest.fn()} requestId="abcdef12" />);

  it('shows recipients and approves with the planning revision', async () => {
    fetchMock()
      .mockResolvedValueOnce(json(200, { isOwner: true, request: request() }))
      .mockResolvedValueOnce(json(200, { request: request({ status: 'executed', receipt: { kind: 'invites', results: [{ email: 'a@example.com', role: 'member', inviteId: 'i1', error: null }] } }) }));
    const { findByTestId, getByTestId, queryByTestId } = open();
    expect(await findByTestId('share-request-recipient-a@example.com')).toBeTruthy();
    fireEvent.press(getByTestId('share-request-approve'));
    await waitFor(() => expect(queryByTestId('share-request-approve')).not.toBeOnTheScreen());
    expect(JSON.parse(fetchMock().mock.calls[1][1].body)).toEqual({ planningRevision: 'rev1' });
    expect(fetchMock().mock.calls[1][0]).toBe('http://x/api/agents/share-requests/abcdef12/approve');
  });

  it('shows a follow code once after approval', async () => {
    fetchMock()
      .mockResolvedValueOnce(json(200, { isOwner: true, request: request({ mode: 'follow_link', recipients: [] }) }))
      .mockResolvedValueOnce(json(200, { followCode: 'CODE-123', request: request({ mode: 'follow_link', recipients: [], status: 'executed', receipt: { kind: 'follow_link', revealed: true } }) }));
    const { findByTestId, getByTestId, findByText } = open();
    await findByTestId('share-request');
    fireEvent.press(getByTestId('share-request-approve'));
    expect(await findByText('CODE-123')).toBeTruthy();
  });

  it('offers a non-owner only withdrawal', async () => {
    fetchMock().mockResolvedValueOnce(json(200, { isOwner: false, request: request() }));
    const { findByTestId, queryByTestId, getByText } = open();
    await findByTestId('share-request');
    expect(queryByTestId('share-request-approve')).not.toBeOnTheScreen();
    expect(getByText('Withdraw')).toBeTruthy();
  });

  it('explains an error instead of the request', async () => {
    fetchMock().mockResolvedValueOnce(json(404, { error: 'Request not found', code: 'REQUEST_NOT_FOUND' }));
    const { findByTestId } = open();
    expect(await findByTestId('share-request-error')).toBeTruthy();
  });
});

describe('TripAssistantAccess', () => {
  beforeEach(() => { (global as any).fetch = jest.fn(); });
  const overview = (over: any = {}) => ({
    isOwner: true, allowDirectApply: false, featureOn: true,
    connections: [{ grantId: 'g1', clientName: 'Claude', person: 'Sam', approved: false, approvedAt: null }], ...over,
  });
  const open = () => render(<TripAssistantAccess backendUrl="http://x" headers={{ Authorization: 'Bearer t' }} styles={styles} onClose={jest.fn()} tripId="trip-1234" />);

  it('lets the owner switch on direct apply and approve a connection', async () => {
    fetchMock()
      .mockResolvedValueOnce(json(200, overview()))
      .mockResolvedValueOnce(json(200, overview({ allowDirectApply: true })))
      .mockResolvedValueOnce(json(200, overview({ allowDirectApply: true, connections: [{ grantId: 'g1', clientName: 'Claude', person: 'Sam', approved: true, approvedAt: 'x' }] })));
    const { findByTestId, getByTestId, getByText } = open();
    fireEvent.press(await findByTestId('trip-assistants-switch'));
    await waitFor(() => expect(getByTestId('trip-assistants-switch').props.accessibilityState.checked).toBe(true));
    expect(JSON.parse(fetchMock().mock.calls[1][1].body)).toEqual({ allow: true });
    fireEvent.press(getByTestId('trip-assistants-toggle-g1'));
    await waitFor(() => expect(getByText('Revoke')).toBeTruthy());
    expect(fetchMock().mock.calls[2][0]).toBe('http://x/api/agents/trips/trip-1234/direct-apply/connections/g1');
    expect(fetchMock().mock.calls[2][1].method).toBe('POST');
  });

  it('tells every traveler which assistants can read the trip, and shows nothing when there are none', async () => {
    const assistants = [{ clientName: 'Claude', clientVerified: true, redirectHost: 'claude.ai', person: 'Sam' }, { clientName: 'Claude', clientVerified: false, redirectHost: 'evil.example', person: 'Pat' }];
    fetchMock().mockResolvedValueOnce(json(200, overview({ isOwner: false, connections: [], assistants })));
    const notice = render(<TripAssistantsNotice backendUrl="http://x" headers={{}} styles={styles} tripId="trip-1234" />);
    await notice.findByTestId('trip-assistants-notice');
    expect(notice.getByTestId('trip-assistant-0').props.children).toBe('• Claude, connected by Sam');
    expect(notice.getByTestId('trip-assistant-1').props.children).toBe('• Claude (unverified, evil.example), connected by Pat');

    fetchMock().mockResolvedValueOnce(json(200, overview()));
    const none = render(<TripAssistantsNotice backendUrl="http://x" headers={{}} styles={styles} tripId="trip-5678" />);
    await waitFor(() => expect(fetchMock()).toHaveBeenCalledTimes(2));
    expect(none.queryByTestId('trip-assistants-notice')).not.toBeOnTheScreen();
  });

  it('shows non-owners a read-only message', async () => {
    fetchMock().mockResolvedValueOnce(json(200, overview({ isOwner: false, connections: [] })));
    const { findByTestId, queryByTestId } = open();
    expect(await findByTestId('trip-assistants-not-owner')).toBeTruthy();
    expect(queryByTestId('trip-assistants-switch')).not.toBeOnTheScreen();
  });

  it('distinguishes verified vs unverified assistant connections for the group owner', async () => {
    fetchMock().mockResolvedValueOnce(json(200, overview({
      connections: [
        { grantId: 'g-ver', clientName: 'Claude', clientVerified: true, redirectHost: 'claude.ai', person: 'Sam', approved: false, approvedAt: null },
        { grantId: 'g-unv', clientName: 'Claude', clientVerified: false, redirectHost: 'evil.example', person: 'Pat', approved: false, approvedAt: null },
      ],
    })));
    const { findByTestId } = open();
    expect(await findByTestId('trip-assistants-verified-g-ver')).toBeTruthy();
    const unverified = await findByTestId('trip-assistants-unverified-g-unv');
    expect(unverified.props.children).toContain('evil.example');
  });
});
