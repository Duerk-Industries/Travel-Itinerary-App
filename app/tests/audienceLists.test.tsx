/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
// Named audiences (docs/social-feed-and-stories-plan.md, step 4).
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AudienceListsSection from '../components/AudienceListsSection';
import BlogAudiencePicker from '../components/BlogAudiencePicker';
import BlogItemAudienceEditor from '../components/BlogItemAudienceEditor';
import { audienceOf, describeAudience } from '../tabs/audienceLists';
import { uploadBlogFiles } from '../utils/blogUpload';
import { getAppTheme } from '../theme/theme';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));

const theme = getAppTheme('light' as any, 'light');
const json = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
const family = { id: 'fam', name: 'Family', memberUserIds: ['ines'] };
const friends = { id: 'fri', name: 'Friends', memberUserIds: [] };

describe('audience labels', () => {
  it('describes a choice in plain words, without inventing a list it does not know', () => {
    expect(describeAudience(audienceOf({ audience: 'public' }), [])).toBe('Everyone');
    expect(describeAudience(audienceOf({ audience: 'travelers' }), [])).toBe('Travelers only');
    expect(describeAudience(audienceOf({ audience: 'followers' }), [family])).toBe('All Trip Followers');
    expect(describeAudience(audienceOf({ audience: 'followers', audienceListIds: ['fam', 'fri'] }), [family, friends])).toBe('Family, Friends');
    expect(describeAudience(audienceOf({ audience: 'followers', audienceListIds: ['gone'] }), [family])).toBe('Some Trip Followers');
  });
});

describe('BlogAudiencePicker', () => {
  it('offers lists only under Followers, and never widens by switching off the last list', () => {
    const onChange = jest.fn();
    const view = render(<BlogAudiencePicker testID="pick" value={{ audience: 'public', audienceListIds: [] }} onChange={onChange} lists={[family, friends]} />);
    expect(view.queryByTestId('pick-list-fam')).not.toBeOnTheScreen();
    fireEvent.press(view.getByTestId('pick-followers'));
    expect(onChange).toHaveBeenLastCalledWith({ audience: 'followers', audienceListIds: [] });

    view.rerender(<BlogAudiencePicker testID="pick" value={{ audience: 'followers', audienceListIds: ['fam'] }} onChange={onChange} lists={[family, friends]} />);
    onChange.mockClear();
    fireEvent.press(view.getByTestId('pick-list-fam'));
    fireEvent.press(view.getByTestId('pick-followers'));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('pick-list-fri'));
    expect(onChange).toHaveBeenLastCalledWith({ audience: 'followers', audienceListIds: ['fam', 'fri'] });
    fireEvent.press(view.getByTestId('pick-all-followers'));
    expect(onChange).toHaveBeenLastCalledWith({ audience: 'followers', audienceListIds: [] });
  });
});

describe('BlogItemAudienceEditor', () => {
  it('changes nothing until Save, and keeps the choice when saving fails', async () => {
    const onSave = jest.fn().mockRejectedValueOnce(new Error('One of those lists no longer exists. Choose again.')).mockResolvedValueOnce(undefined);
    const view = render(<BlogItemAudienceEditor testID="ed" item={{ audience: 'travelers' }} lists={[family]} onSave={onSave} />);
    expect(view.getByTestId('ed-summary')).toHaveTextContent('Visible to: Travelers only');
    fireEvent.press(view.getByTestId('ed-change'));
    fireEvent.press(view.getByTestId('ed-picker-followers'));
    fireEvent.press(view.getByTestId('ed-picker-list-fam'));
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('ed-save')); });
    expect(onSave).toHaveBeenCalledWith({ audience: 'followers', audienceListIds: ['fam'] });
    expect(view.getByTestId('ed-error')).toHaveTextContent(/no longer exists/);
    await act(async () => { fireEvent.press(view.getByTestId('ed-save')); });
    expect(view.queryByTestId('ed-picker')).not.toBeOnTheScreen();
  });
});

describe('AudienceListsSection', () => {
  const settings = {
    lists: [family],
    people: [{ userId: 'ines', displayName: 'Ines R.', trips: ['Coast Trip'] }, { userId: 'otto', displayName: 'Otto K.', trips: ['Coast Trip'] }],
    limits: { lists: 2, peoplePerList: 200 },
  };
  const calls: Array<[string, string]> = [];
  const mount = (overrides: Record<string, () => Promise<Response>> = {}) => {
    calls.length = 0;
    (global as any).fetch = jest.fn((url: string, init: any = {}) => {
      const method = init.method ?? 'GET';
      calls.push([method, String(url).replace('http://api.test/api/account/audience-lists', '')]);
      if (overrides[method]) return overrides[method]();
      if (method === 'GET') return json(settings);
      if (method === 'POST') return json({ ...friends, name: JSON.parse(init.body).name }, 201);
      if (method === 'DELETE' && !String(url).includes('/people/')) return json({ postsNowTravelersOnly: 2 });
      return json({}, 204);
    });
    return render(<AudienceListsSection backendUrl="http://api.test" headers={{}} styles={{}} theme={theme} />);
  };

  it('is hidden while the feature is off', async () => {
    const view = mount({ GET: () => json({ error: 'Not found' }, 404) });
    await waitFor(() => expect(view.queryByTestId('audience-lists-section')).not.toBeOnTheScreen());
  });

  it('adds and removes people, renames, and stops at the list limit', async () => {
    const view = mount();
    fireEvent.press(await view.findByTestId('audience-list-edit-fam'));
    await act(async () => { fireEvent.press(view.getByTestId('audience-list-person-fam-otto')); });
    await act(async () => { fireEvent.press(view.getByTestId('audience-list-person-fam-ines')); });
    fireEvent.changeText(view.getByTestId('audience-list-rename-fam'), 'Relatives');
    await act(async () => { fireEvent.press(view.getByTestId('audience-list-rename-save-fam')); });
    expect(calls.slice(1)).toEqual([['PUT', '/fam/people/otto'], ['DELETE', '/fam/people/ines'], ['PATCH', '/fam']]);
    expect(view.getByText('Relatives')).toBeTruthy();

    fireEvent.changeText(view.getByTestId('audience-list-new-name'), 'Friends');
    await act(async () => { fireEvent.press(view.getByTestId('audience-list-create')); });
    expect(view.getByTestId('audience-list-manage-fri')).toBeTruthy();
    expect(view.queryByTestId('audience-list-new-name')).not.toBeOnTheScreen();
  });

  it('asks before deleting, then says which posts became travelers-only', async () => {
    const view = mount();
    fireEvent.press(await view.findByTestId('audience-list-edit-fam'));
    fireEvent.press(view.getByTestId('audience-list-delete-fam'));
    expect(calls).toHaveLength(1);
    expect(view.getByText(/become visible to travelers only/)).toBeTruthy();
    const confirm = view.getAllByText('Delete list');
    await act(async () => { fireEvent.press(confirm[confirm.length - 1]); });
    expect(calls[1]).toEqual(['DELETE', '/fam']);
    expect(view.getByTestId('audience-lists-notice')).toHaveTextContent(/2 posts or photos .* travelers only/);
    expect(view.queryByTestId('audience-list-fam')).not.toBeOnTheScreen();
  });
});

describe('uploads', () => {
  it('sends the chosen audience with each photo, and none when no choice was offered', async () => {
    const bodies: any[] = [];
    (global as any).fetch = jest.fn((url: string, init: any) => {
      if (String(url).endsWith('/upload-init')) { bodies.push(JSON.parse(init.body)); return json({ asset: { id: 'a' }, uploadUrl: null }, 201); }
      return json({ id: 'a', state: 'ready', mediaKind: 'photo' });
    });
    const context = { backendUrl: 'http://api.test', headers: {}, tripId: 't' };
    const file: any = { blob: {}, mimeType: 'image/jpeg', size: 10, name: 'x.jpg' };
    await uploadBlogFiles(context, '2027-01-01', [file], { audience: { audience: 'followers', audienceListIds: ['fam'] } });
    await uploadBlogFiles(context, '2027-01-01', [file]);
    expect(bodies[0]).toMatchObject({ audience: 'followers', audienceListIds: ['fam'] });
    expect(bodies[1]).not.toHaveProperty('audience');
  });
});
