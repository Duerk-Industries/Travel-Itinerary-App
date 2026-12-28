import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ConnectedAppsSection, OAuthConsentTab } from '../tabs/oauthConsent';
import { buildStyles, getAppTheme } from '../theme/theme';

const styles = buildStyles(getAppTheme('light', 'light'));
const details = {
  interaction: 'abcdefghij1234',
  client: { id: 'client-1', name: 'Claude', verified: false, clientUriHost: null, redirectHost: 'claude.ai', metadataDocumentHost: null },
  scopes: [{ scope: 'trips:read', description: 'See the trips you choose.' }],
  trips: [{ id: 't1', name: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }, { id: 't2', name: 'Rome', startDate: null, endDate: null }],
};
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('OAuthConsentTab', () => {
  beforeEach(() => { (global as any).fetch = jest.fn(); });

  const renderTab = (overrides: Partial<React.ComponentProps<typeof OAuthConsentTab>> = {}) => {
    const navigate = jest.fn();
    const view = render(<OAuthConsentTab backendUrl="http://x" headers={{ Authorization: 'Bearer t' }} interaction="abcdefghij1234" styles={styles} onCancel={jest.fn()} navigate={navigate} {...overrides} />);
    return { navigate, ...view };
  };

  it('labels the client unverified, requires a trip choice, and sends the selection', async () => {
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(200, details))
      .mockResolvedValueOnce(json(200, { redirectTo: 'https://api.example/oauth/auth/abc?approval=zzz' }));
    const { findByTestId, getByTestId, getByText, navigate } = renderTab();
    expect(await findByTestId('oauth-consent')).toBeTruthy();
    expect(getByText(/Connect Claude to WanderBunnies/)).toBeTruthy();
    expect(getByTestId('oauth-consent-unverified').props.children).toMatch(/Unverified.*claude\.ai/);
    expect(getByTestId('oauth-consent-scope-trips:read')).toBeTruthy();
    expect(getByTestId('oauth-consent-approve').props.accessibilityState.disabled).toBe(true);
    fireEvent.press(getByTestId('oauth-consent-trip-t1'));
    await waitFor(() => expect(getByTestId('oauth-consent-approve').props.accessibilityState.disabled).toBe(false));
    fireEvent.press(getByTestId('oauth-consent-approve'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('https://api.example/oauth/auth/abc?approval=zzz'));
    const post = ((global as any).fetch as jest.Mock).mock.calls[1];
    expect(post[0]).toBe('http://x/api/agents/consent/abcdefghij1234/approve');
    expect(JSON.parse(post[1].body)).toEqual({ tripIds: ['t1'], allTrips: false });
  });

  it('shows a vouched-for assistant as verified, without the warning', async () => {
    ((global as any).fetch as jest.Mock).mockResolvedValueOnce(json(200, { ...details, client: { ...details.client, verified: true } }));
    const { findByTestId, queryByTestId } = renderTab();
    expect((await findByTestId('oauth-consent-verified')).props.children).toMatch(/Verified.*Claude.*claude\.ai/);
    expect(queryByTestId('oauth-consent-unverified')).not.toBeOnTheScreen();
  });

  it('says it cannot change trips only when that is true', async () => {
    ((global as any).fetch as jest.Mock).mockResolvedValueOnce(json(200, details));
    const readOnly = renderTab();
    expect(await readOnly.findByText(/It cannot change your trips\. We exclude saved identity fields, booking notes/)).toBeTruthy();
    readOnly.unmount();
    ((global as any).fetch as jest.Mock).mockResolvedValueOnce(json(200, { ...details, scopes: [...details.scopes, { scope: 'itinerary:apply', description: 'Apply its own drafts.' }] }));
    const applies = renderTab();
    expect(await applies.findByText(/We exclude saved identity fields, booking notes and confirmation-number fields/)).toBeTruthy();
    applies.unmount();
    ((global as any).fetch as jest.Mock).mockResolvedValueOnce(json(200, { ...details, scopes: [...details.scopes, { scope: 'blog:upload', description: 'Add photos.' }] }));
    const uploads = renderTab();
    await uploads.findByTestId('oauth-consent-scope-blog:upload');
    expect(uploads.queryByText(/It cannot change your trips/)).not.toBeOnTheScreen();
  });

  it('treats all trips as a separate opt-in with a warning', async () => {
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(200, details))
      .mockResolvedValueOnce(json(200, { redirectTo: 'https://api.example/r' }));
    const { findByTestId, getByTestId, queryByTestId, navigate } = renderTab();
    await findByTestId('oauth-consent');
    expect(queryByTestId('oauth-consent-all-trips-warning')).not.toBeOnTheScreen();
    fireEvent.press(getByTestId('oauth-consent-all-trips'));
    expect(await findByTestId('oauth-consent-all-trips-warning')).toBeTruthy();
    fireEvent.press(getByTestId('oauth-consent-approve'));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(JSON.parse(((global as any).fetch as jest.Mock).mock.calls[1][1].body)).toEqual({ tripIds: [], allTrips: true });
  });

  it('declines without choosing trips', async () => {
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(200, details))
      .mockResolvedValueOnce(json(200, { redirectTo: 'https://api.example/deny' }));
    const onDecided = jest.fn();
    const { findByTestId, getByTestId, navigate } = renderTab({ onDecided });
    await findByTestId('oauth-consent');
    fireEvent.press(getByTestId('oauth-consent-deny'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('https://api.example/deny'));
    expect(onDecided).toHaveBeenCalled();
    expect(((global as any).fetch as jest.Mock).mock.calls[1][0]).toContain('/deny');
  });

  it('explains an expired request and lets the person go back', async () => {
    ((global as any).fetch as jest.Mock).mockResolvedValueOnce(json(404, { error: 'This sign-in request has expired.' }));
    const onCancel = jest.fn();
    const { findByTestId, getByText } = renderTab({ onCancel });
    expect(await findByTestId('oauth-consent-error')).toBeTruthy();
    expect(getByText('This sign-in request has expired.')).toBeTruthy();
    fireEvent.press(await findByTestId('oauth-consent-close'));
    expect(onCancel).toHaveBeenCalled();
  });

  it('shows a refusal from the server and stays on the screen', async () => {
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(200, details))
      .mockResolvedValueOnce(json(403, { error: 'You can only share trips you are a traveler on.', code: 'TRIP_NOT_ALLOWED' }));
    const { findByTestId, getByTestId, findByText, navigate } = renderTab();
    await findByTestId('oauth-consent');
    fireEvent.press(getByTestId('oauth-consent-trip-t2'));
    fireEvent.press(getByTestId('oauth-consent-approve'));
    expect(await findByText('You can only share trips you are a traveler on.')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('ConnectedAppsSection', () => {
  beforeEach(() => { (global as any).fetch = jest.fn(); });
  const apps = [{ id: 'g1', clientName: 'Claude', clientId: 'c1', scopes: ['trips:read'], allTrips: false, trips: [{ id: 't1', name: 'Paris' }], tripIds: ['t1'], createdAt: '2027-01-01T00:00:00Z', lastUsedAt: null }];

  it.each([402, 404, 500])('keeps management visible on a %s load failure and retries', async status => {
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(status, { error: 'Unavailable' }))
      .mockResolvedValueOnce(json(200, { grants: apps }));
    const screen = render(<ConnectedAppsSection backendUrl="http://x" headers={{}} styles={styles} />);
    fireEvent.press(await screen.findByTestId('connected-apps-retry'));
    expect(await screen.findByTestId('connected-app-g1')).toBeTruthy();
    expect(screen.getByTestId('connected-apps')).toBeTruthy();
    expect(screen.queryByTestId('connected-apps-retry')).toBeNull();
  });

  it('shows a retryable error after a network failure', async () => {
    ((global as any).fetch as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    const screen = render(<ConnectedAppsSection backendUrl="http://x" headers={{}} styles={styles} />);
    expect(await screen.findByTestId('connected-apps-retry')).toBeTruthy();
    expect(screen.queryByTestId('connected-apps-empty')).toBeNull();
  });

  it('switches a photo permission on for an app that is already connected', async () => {
    const permissions = [{ scope: 'blog:upload', on: false, description: 'Add photos you give it.' }];
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(200, { grants: [{ ...apps[0], permissions }] }))
      .mockResolvedValueOnce(json(200, { scopes: ['trips:read', 'blog:upload'] }))
      .mockResolvedValueOnce(json(404, { error: 'Not found' }));
    const { findByTestId, getByTestId, findByText } = render(<ConnectedAppsSection backendUrl="http://x" headers={{}} styles={styles} />);
    const box = () => getByTestId('connected-app-permission-g1-blog:upload');
    expect((await findByTestId('connected-app-permission-g1-blog:upload')).props.accessibilityState.checked).toBe(false);
    fireEvent.press(box());
    await waitFor(() => expect(box().props.accessibilityState).toEqual({ checked: true, disabled: false }));
    const [url, init] = ((global as any).fetch as jest.Mock).mock.calls[1];
    expect([url, init.method, JSON.parse(init.body)]).toEqual(['http://x/api/agents/grants/g1/permissions', 'PATCH', { scope: 'blog:upload', allowed: true }]);
    fireEvent.press(box());
    expect(await findByText('Not found')).toBeTruthy();
    expect(box().props.accessibilityState.checked).toBe(true);
  });

  it('lists connected apps and disconnects one', async () => {
    ((global as any).fetch as jest.Mock)
      .mockResolvedValueOnce(json(200, { grants: apps }))
      .mockResolvedValueOnce({ ok: true, status: 204, json: async () => ({}) });
    const { findByTestId, getByTestId, queryByTestId, getByText } = render(<ConnectedAppsSection backendUrl="http://x" headers={{}} styles={styles} />);
    expect(await findByTestId('connected-app-g1')).toBeTruthy();
    expect(getByText(/1 trip · not used yet/)).toBeTruthy();
    fireEvent.press(getByTestId('connected-app-revoke-g1'));
    await waitFor(() => expect(queryByTestId('connected-app-g1')).not.toBeOnTheScreen());
    expect(((global as any).fetch as jest.Mock).mock.calls[1][1].method).toBe('DELETE');
    expect(getByTestId('connected-apps-empty')).toBeTruthy();
  });
});
