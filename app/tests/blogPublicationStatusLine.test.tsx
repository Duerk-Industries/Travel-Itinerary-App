import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import BlogPublicationStatusLine from '../components/BlogPublicationStatusLine';
import { getAppTheme } from '../theme/theme';
import type { BlogPublicationStatus } from '../../server/src/blog/visibilityTypes';

const status: BlogPublicationStatus = {
  state: 'scheduled', isPublic: false, date: '2027-12-10', publicPath: null,
  actions: ['preview', 'make_public_now', 'make_private'],
};
const theme = getAppTheme('light', 'light');

it('shows the scheduled date and the private preview button', () => {
  const onPreview = jest.fn();
  const screen = render(<BlogPublicationStatusLine status={status} busy={false} onPreview={onPreview} theme={theme} />);
  expect(screen.getByText('Goes public Dec 10')).toBeTruthy();
  fireEvent.press(screen.getByTestId('blog-publication-preview'));
  expect(onPreview).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('blog-publication-make_private')).toBeNull();
});

it('explains the age rule when that is the reason the blog is private', () => {
  const screen = render(<BlogPublicationStatusLine status={{ ...status, state: 'age_blocked', actions: ['preview', 'allow_public'] }}
    busy={false} onPreview={jest.fn()} theme={theme} />);
  expect(screen.getByText(/with a date of birth on file/)).toBeTruthy();
});
