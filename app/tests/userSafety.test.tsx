/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
// Blocking and reporting in the app (docs/social-feed-and-stories-plan.md, step 1).
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import BlogCommentThread from '../components/BlogCommentThread';
import ReportContentButton from '../components/ReportContentButton';
import BlockedPeopleSection from '../components/BlockedPeopleSection';
import { ReportsSection, reasonSummary } from '../components/admin/ReportsSection';
import { getAppTheme } from '../theme/theme';

const theme = getAppTheme('light' as any, 'light');
const styles = { modalLabel: {}, helperText: {} };
const json = (body: unknown, ok = true, status = ok ? 200 : 400) => Promise.resolve({ ok, status, json: async () => body } as Response);

const comment = (overrides: any = {}) => ({
  id: 'c1', tripId: 'trip-1', targetKind: 'day' as const, targetId: 'day-1', parentCommentId: null,
  authorUserId: 'user-2', authorRole: 'traveler' as const, authorDisplayName: 'Maya', body: 'Hello',
  audience: 'public' as const, editedAt: null, deletedAt: null, hiddenAt: null, hiddenByUserId: null,
  replyCount: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), replies: [],
  ...overrides,
});

const renderThread = (props: any = {}) => {
  const noop = jest.fn().mockResolvedValue(undefined);
  return render(
    <BlogCommentThread
      comments={[comment()]} targetKind="day" targetId="day-1" currentUserId="user-1" canModerate={false} canEngage
      onPostTopLevel={noop} onReply={noop} onEdit={noop} onDelete={noop} onReport={noop} onHide={noop} onUnhide={noop}
      onError={jest.fn()} textColor="#111" mutedColor="#666" borderColor="#ccc" backgroundColor="#fff" testID="thread"
      {...props}
    />
  );
};

describe('Block in the comment menu', () => {
  it('asks before blocking someone else, then calls onBlock with their id and name', async () => {
    const onBlock = jest.fn().mockResolvedValue(undefined);
    const view = renderThread({ onBlock });
    fireEvent.press(view.getByTestId('thread-comment-c1-menu'));
    fireEvent.press(view.getByTestId('thread-comment-c1-block-action'));
    expect(view.getByTestId('thread-comment-c1-block-confirm')).toBeTruthy();
    expect(view.getByText(/They won't be told/)).toBeTruthy();
    expect(onBlock).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('thread-comment-c1-block-confirm-action')); });
    expect(onBlock).toHaveBeenCalledWith('user-2', 'Maya');
  });

  it('can be cancelled, and is not offered on your own comments or without onBlock', () => {
    const onBlock = jest.fn();
    const view = renderThread({ onBlock });
    fireEvent.press(view.getByTestId('thread-comment-c1-menu'));
    fireEvent.press(view.getByTestId('thread-comment-c1-block-action'));
    fireEvent.press(view.getByTestId('thread-comment-c1-block-cancel'));
    expect(view.queryByTestId('thread-comment-c1-block-confirm')).not.toBeOnTheScreen();

    const own = renderThread({ onBlock, comments: [comment({ id: 'c2', authorUserId: 'user-1' })] });
    fireEvent.press(own.getByTestId('thread-comment-c2-menu'));
    expect(own.queryByTestId('thread-comment-c2-block-action')).not.toBeOnTheScreen();

    const without = renderThread({ comments: [comment({ id: 'c3' })] });
    fireEvent.press(without.getByTestId('thread-comment-c3-menu'));
    expect(without.queryByTestId('thread-comment-c3-block-action')).not.toBeOnTheScreen();
  });

  it('offers Inappropriate as a report reason', async () => {
    const onReport = jest.fn().mockResolvedValue(undefined);
    const view = renderThread({ onReport });
    fireEvent.press(view.getByTestId('thread-comment-c1-menu'));
    fireEvent.press(view.getByTestId('thread-comment-c1-report-action'));
    await act(async () => { fireEvent.press(view.getByTestId('thread-comment-c1-report-inappropriate')); });
    expect(onReport).toHaveBeenCalledWith('c1', 'inappropriate');
  });
});

describe('ReportContentButton', () => {
  it('sends the chosen reason and thanks the person', async () => {
    const onReport = jest.fn().mockResolvedValue(undefined);
    const view = render(<ReportContentButton testID="report" label="Report photo" onReport={onReport} textColor="#111" mutedColor="#666" borderColor="#ccc" theme={theme} />);
    expect(view.getByText('Report photo')).toBeTruthy();
    fireEvent.press(view.getByTestId('report-open'));
    await act(async () => { fireEvent.press(view.getByTestId('report-harassment')); });
    expect(onReport).toHaveBeenCalledWith('harassment');
    expect(view.getByTestId('report-sent')).toBeTruthy();
  });

  it('shows the error and stays open when sending fails', async () => {
    const onReport = jest.fn().mockRejectedValue(new Error('Please wait a while before trying that again.'));
    const view = render(<ReportContentButton testID="report" onReport={onReport} textColor="#111" mutedColor="#666" borderColor="#ccc" theme={theme} />);
    fireEvent.press(view.getByTestId('report-open'));
    await act(async () => { fireEvent.press(view.getByTestId('report-spam')); });
    expect(view.getByText('Please wait a while before trying that again.')).toBeTruthy();
    expect(view.queryByTestId('report-sent')).not.toBeOnTheScreen();
  });
});

describe('BlockedPeopleSection', () => {
  it('lists the people you blocked and unblocks one', async () => {
    const fetchMock = jest.fn((url: string, init?: RequestInit) => init?.method === 'DELETE'
      ? json({}, true, 204)
      : json({ people: [{ userId: 'u-9', displayName: 'Sam Rivers', blockedAt: '2026-12-01T00:00:00Z' }] }));
    (global as any).fetch = fetchMock;
    const view = render(<BlockedPeopleSection backendUrl="http://api.test" headers={{ Authorization: 'Bearer t' }} styles={styles} theme={theme} />);
    expect(await view.findByText('Sam Rivers')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('blocked-person-unblock-u-9')); });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/safety/blocks/u-9', expect.objectContaining({ method: 'DELETE' }));
    await waitFor(() => expect(view.queryByText('Sam Rivers')).not.toBeOnTheScreen());
    expect(view.getByTestId('blocked-people-empty')).toBeTruthy();
  });
});

describe('Admin ReportsSection', () => {
  const entry = {
    targetKind: 'comment', targetId: 'c-1', tripId: 't-1', targetUserId: 'u-2', targetUserName: 'Maya', targetUserPostingSuspended: false,
    reportCount: 3, reasons: { spam: 1, harassment: 2 }, details: ['Rude'], firstReportedAt: '2026-12-01T00:00:00Z',
    lastReportedAt: '2026-12-02T00:00:00Z', resolution: null, actions: ['hide', 'restore', 'dismiss'],
    preview: { text: 'Rude words', imageUrl: null, status: 'visible' },
  };

  it('summarises reasons, most common first', () => {
    expect(reasonSummary({ spam: 1, harassment: 2, private_info: 1 })).toBe('2 harassment, 1 spam, 1 private info');
  });

  it('needs a reason before acting, then sends the decision and reloads', async () => {
    const fetchMock = jest.fn((url: string, init?: RequestInit) => init?.method === 'POST'
      ? json({ closedReports: 3 })
      : json({ entries: [entry] }));
    (global as any).fetch = fetchMock;
    const view = render(<ReportsSection backendUrl="http://api.test" headers={{}} theme={theme} />);
    expect(await view.findByText('Rude words')).toBeTruthy();
    expect(view.getByText(/3 reports \(2 harassment, 1 spam\)/)).toBeTruthy();
    // Restore only shows for hidden content.
    expect(view.queryByTestId('admin-report-restore-c-1')).not.toBeOnTheScreen();
    expect(view.getByTestId('admin-report-hide-c-1').props.accessibilityState?.disabled).toBe(true);

    fireEvent.changeText(view.getByTestId('admin-reports-reason'), 'Harassment confirmed');
    await act(async () => { fireEvent.press(view.getByTestId('admin-report-hide-c-1')); });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/admin/reports/resolve', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ targetKind: 'comment', targetId: 'c-1', action: 'hide', reason: 'Harassment confirmed' }),
    }));
    expect(await view.findByTestId('admin-reports-message')).toBeTruthy();
  });

  it('suspends posting for the author', async () => {
    const fetchMock = jest.fn((url: string, init?: RequestInit) => init?.method === 'PUT'
      ? json({ suspendedAt: '2026-12-03T00:00:00Z' })
      : json({ entries: [entry] }));
    (global as any).fetch = fetchMock;
    const view = render(<ReportsSection backendUrl="http://api.test" headers={{}} theme={theme} />);
    await view.findByText('Rude words');
    fireEvent.changeText(view.getByTestId('admin-reports-reason'), 'Repeated harassment');
    await act(async () => { fireEvent.press(view.getByTestId('admin-report-suspend-c-1')); });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/admin/users/u-2/posting-suspension', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ suspended: true, reason: 'Repeated harassment' }),
    }));
  });
});
