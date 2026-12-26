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

it('shows the scheduled date and makes every action reachable on a phone', () => {
  const onAction = jest.fn();
  const screen = render(<BlogPublicationStatusLine status={status} compact busy={false} onAction={onAction} styles={{}} theme={theme} />);
  expect(screen.getByText('Goes public Dec 10')).toBeTruthy();
  fireEvent.press(screen.getByTestId('blog-publication-preview'));
  expect(screen.queryByText('Make private')).toBeNull();
  fireEvent.press(screen.getByTestId('blog-publication-more'));
  fireEvent.press(screen.getByTestId('blog-publication-make_private'));
  expect(onAction.mock.calls).toEqual([['preview'], ['make_private']]);
});

it('keeps the personal allow action available when the age rule is first', () => {
  const onAction = jest.fn();
  const screen = render(<BlogPublicationStatusLine status={{ ...status, state: 'age_blocked', actions: ['preview', 'allow_public'] }}
    compact={false} busy={false} onAction={onAction} styles={{}} theme={theme} />);
  expect(screen.getByText(/with a date of birth on file/)).toBeTruthy();
  expect(screen.queryByText('Make public now')).toBeNull();
  fireEvent.press(screen.getByTestId('blog-publication-allow_public'));
  expect(onAction).toHaveBeenCalledWith('allow_public');
});
