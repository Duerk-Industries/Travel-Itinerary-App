import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import NotificationInbox from '../components/NotificationInbox';

jest.mock('../utils/socket', () => ({ getSocket: () => { throw new Error('Not connected'); } }));
jest.mock('../utils/pushNotifications', () => ({ registerForPushNotificationsAsync: jest.fn(async () => true) }));
const props = { backendUrl: 'https://api.test', token: 'account-a', onOpen: jest.fn() };
const page = (id?: string): Response => ({ ok: true, json: async () => ({ unreadCount: id ? 1 : 0, nextCursor: null, notifications: id ? [{ id, title: id, body: 'Update body', category: 'import_result', createdAt: '2026-12-21T00:00:00Z', readAt: null }] : [] }) }) as Response;
afterEach(() => jest.restoreAllMocks());

it('lets an initially failed inbox recover without a socket and avoids a false empty state', async () => {
  const fetcher = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 503 } as Response);
  const view = render(<NotificationInbox {...props} />);
  fireEvent.press(await view.findByLabelText('Notifications, 0 unread'));
  await view.findByText('Updates could not load. Please refresh.');
  expect(view.queryByText('You’re all caught up.')).toBeNull();
  fetcher.mockResolvedValue(page());
  fireEvent.press(view.getByText('Refresh'));
  await view.findByText('You’re all caught up.');
});

it('does not let an older read replace the latest inbox refresh', async () => {
  let finish!: (response: Response) => void;
  const old = new Promise<Response>(resolve => { finish = resolve; });
  jest.spyOn(global, 'fetch').mockResolvedValueOnce(page('initial')).mockImplementationOnce(() => old).mockResolvedValue(page('latest'));
  const view = render(<NotificationInbox {...props} />);
  fireEvent.press(await view.findByLabelText('Notifications, 1 unread'));
  fireEvent.press(view.getByText('Refresh'));
  await view.findByText(/latest$/);
  await act(async () => { finish(page('outdated')); });
  expect(view.queryByText(/outdated/)).toBeNull();
  expect(view.getByText(/latest$/)).toBeTruthy();
});

it('removes the old account inbox immediately and ignores its pending read', async () => {
  let finish!: (response: Response) => void;
  const old = new Promise<Response>(resolve => { finish = resolve; });
  const fetcher = jest.spyOn(global, 'fetch').mockResolvedValueOnce(page('private-a')).mockImplementationOnce(() => old).mockResolvedValue(page('account-b'));
  const view = render(<NotificationInbox {...props} />);
  fireEvent.press(await view.findByLabelText('Notifications, 1 unread'));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  view.rerender(<NotificationInbox {...props} token="account-b" />);
  expect(view.queryByText(/private-a/)).toBeNull();
  await act(async () => { finish(page('private-a-delayed')); });
  fireEvent.press(await view.findByLabelText('Notifications, 1 unread'));
  await view.findByText(/account-b$/);
  expect(view.queryByText(/private-a/)).toBeNull();
});

it('does not make follow-up reads or navigate after an account switch during mark-read', async () => {
  let finish!: (response: Response) => void;
  const read = new Promise<Response>(resolve => { finish = resolve; });
  const fetcher = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
    if (String(url).endsWith('/open')) return { ok: true, json: async () => ({ tripId: 'trip-a', page: 'overview' }) } as Response;
    if (String(url).endsWith('/read')) return read;
    const token = (options?.headers as Record<string, string>)?.Authorization;
    return page(token === 'Bearer account-a' ? 'private-a' : 'account-b');
  });
  const onOpen = jest.fn();
  const view = render(<NotificationInbox {...props} onOpen={onOpen} />);
  fireEvent.press(await view.findByLabelText('Notifications, 1 unread'));
  fireEvent.press(await view.findByText(/private-a$/));
  await waitFor(() => expect(fetcher.mock.calls.some(call => String(call[0]).endsWith('/read'))).toBe(true));
  view.rerender(<NotificationInbox {...props} token="account-b" onOpen={onOpen} />);
  await view.findByLabelText('Notifications, 1 unread');
  const calls = fetcher.mock.calls.length;
  await act(async () => { finish({ ok: true, status: 204 } as Response); });
  expect(fetcher).toHaveBeenCalledTimes(calls);
  expect(onOpen).not.toHaveBeenCalled();
});
