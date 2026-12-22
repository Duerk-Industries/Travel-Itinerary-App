/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
// Blog follows and public profiles (docs/social-feed-and-stories-plan.md, step 3).
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import FollowButton from '../components/FollowButton';
import PublicProfilePage from '../components/PublicProfilePage';
import BlogFollowsSection from '../components/BlogFollowsSection';
import { isAllowedReturnTo, parsePublicBlogPath, parsePublicProfilePath, rememberReturnTo, takePublicPageReturnPath } from '../utils/appRoutes';
import { getAppTheme } from '../theme/theme';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));

const theme = getAppTheme('light' as any, 'light');
const json = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

const memoryStorage = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
};

describe('profile routes', () => {
  it('parses /people/{handle} and keeps it away from blog paths', () => {
    expect(parsePublicProfilePath('/people/Alex.Rivers')).toEqual({ handle: 'alex.rivers' });
    expect(parsePublicProfilePath('/people/')).toBeNull();
    expect(parsePublicProfilePath('/people/a/b')).toBeNull();
    expect(parsePublicProfilePath('/people/bad%2Fname')).toBeNull();
    expect(parsePublicBlogPath('/people/alex')).toBeNull();
  });

  it('returns to a public profile or blog after signing in, and only those', () => {
    expect(isAllowedReturnTo('/people/alex')).toBe(true);
    expect(isAllowedReturnTo('/alex/coast-trip')).toBe(true);
    expect(isAllowedReturnTo('/admin/x')).toBe(false);
    const storage = memoryStorage();
    expect(rememberReturnTo('/people/alex', 1_000, storage)).toBe(true);
    expect(takePublicPageReturnPath(2_000, storage)).toBe('/people/alex');
    expect(takePublicPageReturnPath(3_000, storage)).toBeNull();
    // A consent link saved for later is left for its own handler.
    rememberReturnTo('/oauth/consent?interaction=abc', 1_000, storage);
    expect(takePublicPageReturnPath(2_000, storage)).toBeNull();
  });
});

describe('FollowButton', () => {
  it('follows and unfollows by handle', async () => {
    const fetchMock = jest.fn(() => json({}, 201));
    (global as any).fetch = fetchMock;
    const onChange = jest.fn();
    const view = render(<FollowButton testID="follow" backendUrl="http://api.test" handle="alex" displayName="Alex R." following={false} token="t" onChange={onChange} />);
    expect(view.getByText('Follow')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('follow')); });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/account/blog-follows', expect.objectContaining({ method: 'POST', body: JSON.stringify({ handle: 'alex' }) }));
    expect(view.getByText('Following')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('follow')); });
    expect(fetchMock).toHaveBeenLastCalledWith('http://api.test/api/account/blog-follows/alex', expect.objectContaining({ method: 'DELETE' }));
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it('asks signed-out visitors to sign in, and shows nothing on your own profile', () => {
    const signedOut = render(<FollowButton testID="follow" backendUrl="http://api.test" handle="alex" displayName="Alex R." following={false} token={null} />);
    expect(signedOut.getByText('Sign in to follow')).toBeTruthy();
    const self = render(<FollowButton testID="me" backendUrl="http://api.test" handle="alex" displayName="Alex R." following={false} isSelf token="t" />);
    expect(self.queryByTestId('me')).not.toBeOnTheScreen();
  });

  it('shows the server error, such as the follow limit', async () => {
    (global as any).fetch = jest.fn(() => json({ error: 'You can follow up to 300 people.' }, 409));
    const view = render(<FollowButton testID="follow" backendUrl="http://api.test" handle="alex" displayName="Alex R." following={false} token="t" />);
    await act(async () => { fireEvent.press(view.getByTestId('follow')); });
    expect(view.getByText('You can follow up to 300 people.')).toBeTruthy();
    expect(view.getByText('Follow')).toBeTruthy();
  });
});

describe('PublicProfilePage', () => {
  it('shows the name and a grid of public trip blogs', async () => {
    (global as any).fetch = jest.fn(() => json({
      handle: 'alex', displayName: 'Alex R.', viewer: { signedIn: false, isSelf: false, following: false },
      trips: [{ title: 'Coast Trip', path: '/alex/coast-trip', coverUrl: null, startDate: '2027-05-02', postCount: 3 }],
    }));
    const view = render(<PublicProfilePage handle="alex" backendUrlOverride="http://api.test" />);
    expect(await view.findByTestId('public-profile-name')).toHaveTextContent('Alex R.');
    expect(view.getByText('Coast Trip')).toBeTruthy();
    expect(view.getByText(/3 posts/)).toBeTruthy();
    expect(view.getByText('Sign in to follow')).toBeTruthy();
    expect((global as any).fetch).toHaveBeenCalledWith('http://api.test/api/people/alex', expect.anything());
  });

  it('reports and confirms a block using only the public handle', async () => {
    const session = jest.spyOn(require('../utils/session'), 'loadSession').mockReturnValue({ token: 't' });
    const send = jest.fn(async (_url: string, _init?: RequestInit) => json({
      handle: 'alex', displayName: 'Alex R.', trips: [], viewer: { signedIn: true, isSelf: false, following: false },
    }));
    global.fetch = send as typeof fetch;
    try {
      const view = render(<PublicProfilePage handle="alex" backendUrlOverride="http://api.test" />);
      fireEvent.press(await view.findByTestId('profile-report-open'));
      await act(async () => { fireEvent.press(view.getByTestId('profile-report-spam')); });
      expect(send).toHaveBeenCalledWith('http://api.test/api/safety/reports', expect.objectContaining({
        body: JSON.stringify({ targetKind: 'profile', targetId: 'alex', reason: 'spam' }),
      }));
      fireEvent.press(view.getByText('Block this person'));
      fireEvent.press(view.getByText('Confirm block'));
      expect(await view.findByTestId('public-profile-missing')).toBeTruthy();
      expect(send).toHaveBeenCalledWith('http://api.test/api/safety/blocks', expect.objectContaining({ body: JSON.stringify({ handle: 'alex' }) }));
    } finally { session.mockRestore(); }
  });

  it('says when a profile is not available', async () => {
    (global as any).fetch = jest.fn(() => json({ error: 'Profile not found' }, 404));
    const view = render(<PublicProfilePage handle="nobody" backendUrlOverride="http://api.test" />);
    expect(await view.findByTestId('public-profile-missing')).toBeTruthy();
  });
});

describe('BlogFollowsSection', () => {
  const styles = { modalLabel: {}, helperText: {} };

  it('is hidden while blog following is off', async () => {
    (global as any).fetch = jest.fn(() => json({ error: 'Not found' }, 404));
    const view = render(<BlogFollowsSection backendUrl="http://api.test" headers={{}} styles={styles} theme={theme} />);
    await waitFor(() => expect(view.queryByTestId('blog-follows-section')).not.toBeOnTheScreen());
  });

  it('lists both sides and unfollows or removes a follower', async () => {
    const fetchMock = jest.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') return json({}, 204);
      if (url.endsWith('/blog-follows')) return json({ following: [{ handle: 'sam', displayName: 'Sam K.', since: '2026-12-01' }] });
      return json({ followers: [{ handle: 'lee', displayName: 'Lee P.', since: '2026-12-02' }] });
    });
    (global as any).fetch = fetchMock;
    const view = render(<BlogFollowsSection backendUrl="http://api.test" headers={{ Authorization: 'Bearer t' }} styles={styles} theme={theme} />);
    expect(await view.findByText('Sam K.')).toBeTruthy();
    expect(view.getByText('Lee P.')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('blog-following-sam-remove')); });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/account/blog-follows/sam', expect.objectContaining({ method: 'DELETE' }));
    expect(view.getByTestId('blog-following-empty')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('blog-follower-lee-remove')); });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/account/blog-followers/lee', expect.objectContaining({ method: 'DELETE' }));
    expect(view.getByTestId('blog-followers-empty')).toBeTruthy();
  });
});
