/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { EmailSignupsSection } from '../tabs/AdminTab';
import { getAppTheme } from '../theme/theme';

const theme = getAppTheme('light' as any, 'light');

describe('Admin email signups section', () => {
  it('lists signups with subscribed and unsubscribed counts', async () => {
    const fetchMock = jest.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => ({
        total: 2,
        subscribed: 1,
        signups: [
          { email: 'sunny@example.com', source: 'homepage', createdAt: '2026-12-18T10:00:00.000Z', unsubscribedAt: null },
          { email: 'gone@example.com', source: 'homepage', createdAt: '2026-12-17T10:00:00.000Z', unsubscribedAt: '2026-12-18T09:00:00.000Z' },
        ],
      }),
    }));
    (global as any).fetch = fetchMock;
    const screen = render(<EmailSignupsSection backendUrl="http://api.test" headers={{ Authorization: 'Bearer admin' }} theme={theme} />);
    await waitFor(() => expect(screen.getByText('sunny@example.com')).toBeTruthy());
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.test/api/admin/marketing/signups');
    expect(screen.getByText('1 subscribed · 1 unsubscribed')).toBeTruthy();
    expect(screen.getByText('Subscribed · from homepage')).toBeTruthy();
    expect(screen.getByText(/^Unsubscribed /)).toBeTruthy();
  });

  it('says so when nobody has signed up', async () => {
    (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ total: 0, subscribed: 0, signups: [] }) }));
    const screen = render(<EmailSignupsSection backendUrl="http://api.test" headers={{}} theme={theme} />);
    await waitFor(() => expect(screen.getByText('No signups yet.')).toBeTruthy());
  });

  it('deletes an address only with a reason, then reloads the list', async () => {
    let listed = [{ email: 'forget@example.com', source: 'homepage', createdAt: '2026-12-18T10:00:00.000Z', unsubscribedAt: null }];
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') { listed = []; return { ok: true, status: 200, json: async () => ({ deleted: true }) }; }
      return { ok: true, status: 200, json: async () => ({ total: listed.length, subscribed: listed.length, signups: listed }) };
    });
    (global as any).fetch = fetchMock;
    const screen = render(<EmailSignupsSection backendUrl="http://api.test" headers={{ Authorization: 'Bearer admin' }} theme={theme} />);
    await waitFor(() => expect(screen.getByText('forget@example.com')).toBeTruthy());

    await act(async () => { fireEvent.press(screen.getByTestId('admin-email-signups-delete-forget@example.com')); });
    expect(screen.getByText(/Enter a reason/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

    fireEvent.changeText(screen.getByTestId('admin-email-signups-reason'), 'Privacy request');
    await act(async () => { fireEvent.press(screen.getByTestId('admin-email-signups-delete-forget@example.com')); });
    const del = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE')!;
    expect(del[0]).toBe('http://api.test/api/admin/marketing/signups');
    expect(JSON.parse(String(del[1]!.body))).toEqual({ email: 'forget@example.com', reason: 'Privacy request' });
    await waitFor(() => expect(screen.getByText('No signups yet.')).toBeTruthy());
  });
});
